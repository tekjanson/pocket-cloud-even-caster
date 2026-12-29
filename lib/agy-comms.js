"use strict";

const { loadShared } = require("./shared-loader");
const appKit = loadShared("app-kit");
const contextRouterSdk = loadShared("context-router");

function createAgyComms({
  clusterAgentUrl = process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
  defaultModel = process.env.HUD_AGY_MODEL || "gemini-helium-medium",
  store,
  waymarkClient = null,
  bus = null,
  fetchFn = null,
  disablePollers = false,
  isQuietWorkflow = () => false,
} = {}) {
  const cleanAgentUrl = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
  const doFetch = fetchFn || global.fetch;
  const knownStatuses = new Map();
  const activeWatchers = new Set();
  let pollTimer = null;

  function cleanLinesFromText(rawText) {
    return String(rawText || "")
      .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, "")
      .replace(/```/g, "")
      .replace(/[*_`#]/g, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-•]\s*/, "").trim())
      .filter(Boolean);
  }

  async function agentFetch(p, { method = "GET", body = undefined, timeoutMs = 8000 } = {}) {
    if (typeof doFetch !== "function") {
      throw new Error("fetch unavailable");
    }
    const tok = appKit.resolveClusterToken();
    const headers = {};
    if (tok) headers["X-Cluster-Token"] = tok;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${cleanAgentUrl}${p}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `AGY HTTP ${res.status}`), { statusCode: res.status });
    }
    return data;
  }

  function formatSessionBadge(s) {
    if (s.needsAttention || s.runStatus === "attention") return "ASK";
    if (s.runStatus === "running") return "RUN";
    if (s.runStatus === "error") return "ERR";
    return "OK";
  }

  async function listLiveSessions({ limit = 8 } = {}) {
    const data = await agentFetch("/api/agy/sessions");
    const raw = Array.isArray(data.sessions) ? data.sessions : [];
    const defaultSessionId = data.defaultSessionId || null;
    const rank = (s) => {
      if (s.needsAttention) return 0;
      if (s.runStatus === "running") return 1;
      return 2;
    };
    return raw
      .slice()
      .sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        if (ra !== rb) return ra - rb;
        return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
      })
      .slice(0, limit)
      .map((s) => ({
        id: s.id,
        title: String(s.title || s.workspaceName || s.id).trim(),
        workspaceName: s.workspaceName || "",
        runStatus: s.runStatus || "idle",
        needsAttention: Boolean(s.needsAttention),
        isDefault: Boolean(s.isDefault || (defaultSessionId && s.id === defaultSessionId)),
        badge: formatSessionBadge(s),
        activeTool: s.activeTool || null,
        lastMessagePreview: String(s.lastMessagePreview || "").trim(),
        updatedAt: s.updatedAt || null,
        source: s.source || "agy",
      }));
  }

  async function getSessionDetail(sessionId) {
    const data = await agentFetch(`/api/agy/sessions/${encodeURIComponent(sessionId)}`);
    const sess = data.session || data;
    const msgs = Array.isArray(sess.messages)
      ? sess.messages
      : Array.isArray(data.messages)
        ? data.messages
        : [];
    const lastAssistant = [...msgs].reverse().find((m) => m && m.role === "assistant");
    const runStatus = sess.runStatus || sess.status || (lastAssistant && lastAssistant.status) || "idle";
    const rawText = String(
      (lastAssistant && lastAssistant.text) ||
        (lastAssistant && lastAssistant.error ? `Error: ${lastAssistant.error}` : "") ||
        sess.attentionSnippet ||
        sess.lastMessagePreview ||
        ""
    ).trim();
    const cleanLines = cleanLinesFromText(rawText);
    const lines = cleanLines.length
      ? cleanLines
      : [runStatus === "running" ? "AGY is actively working…" : "No assistant output yet."];

    return {
      id: sess.id || sessionId,
      title: String(sess.title || sess.workspaceName || sessionId).trim(),
      runStatus,
      needsAttention: Boolean(sess.needsAttention),
      activeTool: sess.activeTool || null,
      lines,
      summary: cleanLines[0] || "",
      updatedAt: sess.updatedAt || null,
    };
  }

  function buildCardFromResult({ sessionId, id, title, runStatus, needsAttention, activeTool, lines }) {
    const sid = sessionId || id || "unknown";
    const headerNote = activeTool ? `[${activeTool}] ` : "";
    const statusPrefix = runStatus === "running" ? "RUN" : needsAttention ? "ASK" : runStatus === "error" ? "ERR" : "AGY";
    return {
      type: "card",
      title: `${statusPrefix}: ${String(title || sid).slice(0, 24)}`,
      lines: [
        ...(headerNote ? [headerNote.trim()] : []),
        ...(Array.isArray(lines) && lines.length ? lines.slice(0, 12) : ["No assistant output yet."]),
      ],
      footer: "Tap to reply · Swipe pages · Menu: Back",
      source: `comms:session:${sid}`,
      sessionId: sid,
    };
  }

  async function watchDispatchedRun(runId, sessionId, prompt) {
    if (!runId || typeof doFetch !== "function") return;
    const ac = new AbortController();
    const timeoutId = setTimeout(() => ac.abort(), 600000);
    if (typeof timeoutId.unref === "function") timeoutId.unref();
    activeWatchers.add(ac);

    const tok = appKit.resolveClusterToken();
    const headers = { Accept: "text/event-stream" };
    if (tok) headers["X-Cluster-Token"] = tok;

    let finalPayload = null;
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/stream/${encodeURIComponent(runId)}`, {
        method: "GET",
        headers,
        signal: ac.signal,
      });
      if (!res || !res.ok || !res.body) return;

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let dataStr = "";
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            const ev = JSON.parse(dataStr);
            if (ev && ev.type === "tool" && ev.tool && ev.tool.name) {
              const snap = store.getSnapshot();
              if (snap.activeScene && snap.activeScene.source === `comms:session:${sessionId}`) {
                const toolCard = buildCardFromResult({
                  sessionId,
                  title: String(prompt || sessionId).slice(0, 24),
                  runStatus: "running",
                  needsAttention: false,
                  activeTool: ev.tool.name,
                  lines: [`Working on: ${String(prompt || "").slice(0, 72)}`, `Tool: ${ev.tool.name}`],
                });
                store.pushScene(toolCard, { pushHistory: false });
              }
            } else if (ev && (ev.type === "done" || ev.type === "error" || ev.type === "cancelled")) {
              finalPayload = ev;
            }
          } catch {}
        }
      }

      if (ac.signal.aborted) return;

      const finalStatus =
        finalPayload && finalPayload.type === "error"
          ? "error"
          : finalPayload && finalPayload.type === "cancelled"
            ? "cancelled"
            : "done";

      let updatedCard = null;
      if (sessionId) {
        try {
          const detail = await getSessionDetail(sessionId);
          const hasRealText =
            detail.lines.length > 0 &&
            detail.lines[0] !== "AGY is actively working…" &&
            detail.lines[0] !== "No assistant output yet.";
          if (hasRealText || !finalPayload) {
            updatedCard = buildCardFromResult(detail);
          }
        } catch {}
      }

      if (!updatedCard) {
        const rawText =
          finalPayload && finalPayload.message && typeof finalPayload.message.text === "string"
            ? finalPayload.message.text
            : finalPayload && finalPayload.error
              ? `Error: ${finalPayload.error}`
              : finalPayload && finalPayload.type === "cancelled"
                ? "Run cancelled."
                : "Completed.";
        const lines = cleanLinesFromText(rawText);
        updatedCard = buildCardFromResult({
          sessionId: sessionId || runId,
          title: String(prompt || sessionId || "AGY").slice(0, 24),
          runStatus: finalStatus,
          needsAttention: finalStatus === "error",
          activeTool: null,
          lines: lines.length ? lines : [rawText.slice(0, 200)],
        });
      }

      const sid = sessionId || (finalPayload && finalPayload.sessionId) || null;
      if (sid) {
        knownStatuses.set(sid, finalStatus);
      }

      const activeSnap = store.getSnapshot();
      const curSource = (activeSnap.activeScene && activeSnap.activeScene.source) || "";
      if (
        (sid && curSource === `comms:session:${sid}`) ||
        curSource === "comms:sessions" ||
        curSource === "comms:confirm" ||
        curSource === "preset:home-menu"
      ) {
        store.pushScene(updatedCard, { pushHistory: false });
      }

      const summaryLine = (updatedCard.lines && updatedCard.lines[0]) || String(prompt || "").slice(0, 60);
      const toastTitle =
        finalStatus === "error"
          ? "AGY Error"
          : finalStatus === "cancelled"
            ? "AGY Cancelled"
            : "AGY Finished";
      store.pushToast({
        title: toastTitle,
        body: summaryLine.slice(0, 100),
        priority: finalStatus === "error" ? "high" : "normal",
        ttlMs: 6500,
        source: "agy-comms",
      });

      if (waymarkClient && summaryLine) {
        waymarkClient
          .appendMemory({
            title: `AGY: ${String(prompt || sid || "Task").slice(0, 48)}`,
            category: "AGY Result",
            content: (updatedCard.lines || []).slice(0, 6).join(" | "),
            tags: ["agy", "even-g2"],
            source: `agy:${sid || runId}`,
          })
          .catch(() => {});
      }
    } catch {
      // Stream errors are non-fatal; pollOnce will catch session completion
    } finally {
      clearTimeout(timeoutId);
      activeWatchers.delete(ac);
    }
  }

  async function dispatchToSession({ sessionId = null, prompt, model = null } = {}) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) {
      throw Object.assign(new Error("Missing AGY prompt"), { statusCode: 400 });
    }
    const payload = {
      prompt: cleanPrompt,
      workspace: process.env.POCKET_CLOUD_AGY_WORKSPACE || "android-server-cluster-setup",
      model: model || defaultModel,
      mode: "auto",
      source: "even-g2-comms",
    };
    if (sessionId) payload.sessionId = sessionId;

    const started = await agentFetch("/api/agy/chat", {
      method: "POST",
      body: payload,
      timeoutMs: 15000,
    });
    const targetSessionId = started.sessionId || sessionId || null;
    if (targetSessionId) {
      knownStatuses.set(targetSessionId, "running");
      store.setAgySessionId(targetSessionId);
    }
    store.logActivity("comms", `Dispatched to ${targetSessionId || "AGY"}: ${cleanPrompt.slice(0, 60)}`);
    store.pushToast({
      title: "AGY Dispatched",
      body: cleanPrompt.slice(0, 80),
      ttlMs: 4000,
      source: "agy-comms",
    });
    if (started.runId) {
      watchDispatchedRun(started.runId, targetSessionId, cleanPrompt).catch(() => {});
    }
    return {
      ok: true,
      dispatched: true,
      runId: started.runId,
      sessionId: targetSessionId,
    };
  }

  async function buildSessionsListScene() {
    let sessions = [];
    try {
      sessions = await listLiveSessions({ limit: 6 });
    } catch {}
    const items = [
      {
        id: "comms_new_task",
        label: "+ New AGY Task (Voice)",
        value: "G2 Mic",
        action: { type: "voice_prompt", mode: "agy_new" },
      },
    ];
    for (const s of sessions) {
      items.push({
        id: `sess_${s.id}`,
        label: s.title.slice(0, 26),
        value: s.badge,
        action: { type: "comms_open", sessionId: s.id },
      });
    }
    return {
      type: "list",
      title: "AGY Comms · Sessions",
      items,
      footer: "Tap to view/reply · Double-tap back",
      source: "comms:sessions",
    };
  }

  async function buildSessionCardScene(sessionId) {
    const d = await getSessionDetail(sessionId);
    return buildCardFromResult(d);
  }

  async function pollOnce() {
    try {
      const sessions = await listLiveSessions({ limit: 8 });
      const activeSnap = store.getSnapshot();
      const activeSource = (activeSnap.activeScene && activeSnap.activeScene.source) || "";
      let refreshedActiveCard = false;

      for (const s of sessions) {
        const prev = knownStatuses.get(s.id);
        const cur = s.needsAttention ? "attention" : s.runStatus;
        knownStatuses.set(s.id, cur);

        if (prev === "running" && cur !== "running") {
          const title = cur === "attention" ? "AGY Needs Input" : cur === "error" ? "AGY Error" : "AGY Finished";
          let summary = s.lastMessagePreview || "";
          if (activeSource === `comms:session:${s.id}`) {
            try {
              const updated = await buildSessionCardScene(s.id);
              store.pushScene(updated, { pushHistory: false });
              refreshedActiveCard = true;
              if (!summary && updated.lines && updated.lines[0]) {
                summary = updated.lines[0];
              }
            } catch {}
          }
          const body = `${s.title.slice(0, 42)}${summary ? `: ${summary.slice(0, 60)}` : ""}`;
          if (typeof isQuietWorkflow !== "function" || !isQuietWorkflow()) {
            store.pushToast({
              title,
              body,
              priority: cur === "attention" || cur === "error" ? "high" : "normal",
              ttlMs: 6500,
              source: "agy-comms",
            });
          }
          if (waymarkClient) {
            waymarkClient
              .appendMemory({
                title: `AGY: ${s.title.slice(0, 48)}`,
                category: "AGY Result",
                content: summary || s.title,
                tags: ["agy", s.workspaceName || "cluster"].filter(Boolean),
                source: `agy:${s.id}`,
              })
              .catch(() => {});
          }
        }
      }

      if (!refreshedActiveCard && activeSource.startsWith("comms:session:")) {
        const viewingSid = activeSource.slice("comms:session:".length);
        if (viewingSid) {
          const updated = await buildSessionCardScene(viewingSid);
          const curScene = activeSnap.activeScene;
          const prevText = Array.isArray(curScene.lines) ? curScene.lines.join("\n") : "";
          const nextText = Array.isArray(updated.lines) ? updated.lines.join("\n") : "";
          if (updated.title !== curScene.title || nextText !== prevText) {
            store.pushScene(updated, { pushHistory: false });
          }
        }
      }
    } catch {}
  }

  function handleThreadEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    if (typeof isQuietWorkflow === "function" && isQuietWorkflow()) return;
    const type = String(ev.type || "");
    if (type === "handoff") {
      const target = ev.targetSurface || "HUD";
      const title = ev.title ? String(ev.title).slice(0, 32) : "AI Thread";
      store.pushToast({
        title: `Handoff -> ${target}`,
        body: title,
        priority: "normal",
        ttlMs: 5500,
        source: "context-router",
      });
      if (target === "even-ai" || target === "even-hud") {
        const lines = contextRouterSdk
          .formatOutputForSurface(ev.capsulePreview || ev.title || "Thread handed off to glasses.", "glasses_hud", {
            maxLines: 6,
          })
          .split("\n")
          .filter(Boolean);
        store.pushScene({
          type: "card",
          title: `Thread: ${title.slice(0, 22)}`,
          lines: lines.length ? lines : ["Active AI thread handed off."],
          footer: "Even G2 · Active Thread",
          source: `comms:thread:${ev.threadId || "active"}`,
        });
      }
      return;
    }
    if (type === "turn_completed" && ev.replyPreview) {
      store.pushToast({
        title: "AGY Update",
        body: String(ev.replyPreview).slice(0, 100),
        priority: "normal",
        ttlMs: 5500,
        source: "context-router",
      });
    } else if (type === "needs_input") {
      store.pushToast({
        title: "AGY Needs Input",
        body: String(ev.note || ev.replyPreview || "Worker waiting for reply").slice(0, 100),
        priority: "high",
        ttlMs: 7000,
        source: "context-router",
      });
    } else if (type === "workload_updated" && ev.resultSummary) {
      store.pushToast({
        title: `Worker ${ev.status || "Update"}`,
        body: String(ev.resultSummary).slice(0, 100),
        priority: "normal",
        ttlMs: 6000,
        source: "context-router",
      });
    }
  }

  let mqttSubscribed = false;
  function attachBus(busClient) {
    if (!busClient || typeof busClient.subscribe !== "function" || mqttSubscribed) return;
    mqttSubscribed = true;
    try {
      busClient.subscribe(contextRouterSdk.AI_MQTT_TOPICS.threadEventsFilter, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handleThreadEvent(payload);
      });
    } catch {}
  }

  if (bus) {
    attachBus(bus);
  }

  function startPolling() {
    if (disablePollers || pollTimer) return;
    pollOnce().catch(() => {});
    const intervalMs = bus ? 30000 : 5000;
    pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, intervalMs);
    if (typeof pollTimer.unref === "function") pollTimer.unref();
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const ac of Array.from(activeWatchers)) {
      try {
        ac.abort();
      } catch {}
    }
    activeWatchers.clear();
  }

  return {
    listLiveSessions,
    getSessionDetail,
    dispatchToSession,
    buildSessionsListScene,
    buildSessionCardScene,
    handleThreadEvent,
    attachBus,
    pollOnce,
    startPolling,
    stopPolling,
  };
}

module.exports = {
  createAgyComms,
};
