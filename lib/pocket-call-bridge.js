"use strict";

const { loadShared } = require("./shared-loader");
const { wrapText, MAX_LINE_CHARS, GRAPHIC_LINE_CHARS, LINES_PER_PAGE } = require("./hud-compiler");

const appKit = loadShared("app-kit");

function trunc(text, maxLen = MAX_LINE_CHARS) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function formatClock(ts) {
  if (!ts) return "";
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return d.toTimeString().slice(0, 5);
  } catch {
    return "";
  }
}

function isCallSceneSource(source) {
  const s = String(source || "");
  return (
    s === "boot" ||
    s === "call:transcript" ||
    s === "call:logs" ||
    s === "call:workers" ||
    s === "call:brief" ||
    s === "preset:call-transcript" ||
    s === "channel:pocket-call"
  );
}

function createPocketCallBridge({
  store,
  pocketCallUrl = process.env.POCKET_CALL_URL || "http://127.0.0.1:4400/pocket-call",
  fetchFn = null,
  disablePollers = false,
  shouldRenderToHud = () => true,
  onCallChange = () => {},
  onCustomEvent = () => {},
} = {}) {
  const cleanUrl = String(pocketCallUrl || "http://127.0.0.1:4400/pocket-call").replace(/\/+$/, "");
  const doFetch = fetchFn || global.fetch;

  const state = {
    callId: null,
    title: "Polly · Pocket Call",
    state: "idle", // idle | listening | paused | transcribing | thinking | speaking
    listeningPaused: false,
    brief: {},
    turns: [],
    streamingText: "",
    workloads: [],
    activityLogs: [],
    vision: { cameraActive: false, observations: [] },
    activeView: "transcript", // transcript | logs | workers | brief | menu
    audioEnabled: false, // Explicit toggle ON only; defaults OFF
    connected: false,
    lastSyncAt: null,
    lastError: null,
    transcriptPageOffset: 0,
  };

  let stopped = false;
  let sseAbort = null;
  let reconnectTimer = null;
  let deltaSyncTimer = null;

  function makeHeaders(extra = {}) {
    const headers = { ...extra };
    const tok = appKit.resolveClusterToken();
    if (tok) headers["X-Cluster-Token"] = tok;
    return headers;
  }

  async function apiRequest(apiPath, { method = "GET", body = null, rawBody = null, contentType = null, timeoutMs = 15000 } = {}) {
    if (typeof doFetch !== "function") {
      return { ok: false, status: 503, error: "fetch unavailable" };
    }
    const headers = makeHeaders();
    let payload = undefined;
    if (rawBody !== null && rawBody !== undefined) {
      headers["Content-Type"] = contentType || "application/octet-stream";
      payload = rawBody;
    } else if (body !== null && body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    try {
      const res = await doFetch(`${cleanUrl}${apiPath}`, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const ct = String((res.headers && res.headers.get && res.headers.get("content-type")) || "").toLowerCase();
      if (ct.includes("audio/") || ct.includes("application/octet-stream")) {
        const ab = await res.arrayBuffer();
        return { ok: Boolean(res.ok), status: res.status, buffer: Buffer.from(ab), contentType: ct };
      }
      const data = await res.json().catch(() => ({}));
      return { ok: Boolean(res.ok), status: res.status, data, error: data && data.error ? data.error : null };
    } catch (err) {
      return { ok: false, status: 502, error: err && err.message ? err.message : String(err) };
    }
  }

  function getStatusBadge() {
    if (state.listeningPaused) return "PAUSED";
    const s = String(state.state || "idle").toLowerCase();
    if (s === "speaking") return "SPEAK";
    if (s === "thinking") return "THINK";
    if (s === "transcribing") return "STT";
    if (s === "listening") return "LIVE";
    return state.connected ? "LIVE" : "IDLE";
  }

  function getLinesPerPage() {
    const snap = store.getSnapshot();
    return snap && snap.displayMode === "compact" ? 4 : state.listeningPaused ? 5 : 6;
  }

  function buildCallVisualSpec(kindOverride = "") {
    const wls = Array.isArray(state.workloads) ? state.workloads : [];
    let running = 0;
    let pending = 0;
    let done = 0;
    let failed = 0;
    for (const w of wls) {
      if (!w || w.status === "dismissed") continue;
      if (w.status === "running") running += 1;
      else if (w.status === "pending_approval") pending += 1;
      else if (w.status === "completed") done += 1;
      else if (w.status === "failed") failed += 1;
    }
    let kind = kindOverride;
    if (!kind) {
      const s = String(state.state || "idle").toLowerCase();
      if (s === "speaking") kind = "call_speak";
      else if (s === "thinking") kind = "call_think";
      else if (s === "transcribing") kind = "call_stt";
      else if (s === "listening" || state.connected) kind = "call_live";
      else kind = "call_idle";
    }
    return {
      kind,
      cam: Boolean(state.vision && state.vision.cameraActive),
      audio: Boolean(state.audioEnabled),
      running,
      pending,
      done,
      failed,
      total: running + pending + done + failed,
    };
  }

  function buildTranscriptScene() {
    const recentTurns = Array.isArray(state.turns) ? state.turns.filter((t) => t && t.text).slice(-12) : [];
    const stream = String(state.streamingText || "").trim();
    const linesPerPage = getLinesPerPage();

    const historyLines = [];
    for (const t of recentTurns) {
      const prefix = t.role === "assistant" ? "" : "› ";
      historyLines.push(...wrapText(`${prefix}${t.text}`, GRAPHIC_LINE_CHARS));
    }
    if (stream) {
      historyLines.push(...wrapText(`${stream}…`, GRAPHIC_LINE_CHARS));
    }
    if (!historyLines.length) {
      historyLines.push(state.listeningPaused ? "Paused" : "Listening");
    }

    const totalPages = Math.max(1, Math.ceil(historyLines.length / linesPerPage));
    const clampedOffset = Math.max(0, Math.min(totalPages - 1, Number(state.transcriptPageOffset) || 0));
    state.transcriptPageOffset = clampedOffset;

    let lines;
    let page;
    if (clampedOffset === 0) {
      lines = [];
      if (stream) {
        lines.push(...wrapText(`${stream}…`, GRAPHIC_LINE_CHARS).slice(-5));
      } else if (recentTurns.length > 0) {
        const lastTurn = recentTurns[recentTurns.length - 1];
        if (lastTurn.role === "assistant") {
          const prevTurn = recentTurns.length >= 2 ? recentTurns[recentTurns.length - 2] : null;
          if (prevTurn && prevTurn.role === "user") {
            lines.push(`› ${trunc(prevTurn.text, GRAPHIC_LINE_CHARS - 2)}`);
          }
          lines.push(...wrapText(lastTurn.text, GRAPHIC_LINE_CHARS).slice(0, 5));
        } else {
          lines.push(...wrapText(`› ${lastTurn.text}`, GRAPHIC_LINE_CHARS).slice(0, 5));
        }
      } else {
        lines.push(state.listeningPaused ? "Paused" : "Listening");
      }
      page = 0;
    } else {
      lines = historyLines;
      page = Math.max(0, totalPages - 1 - clampedOffset);
    }

    return {
      type: "card",
      channel: "pocket-call",
      title: "Polly",
      subtitle: "",
      minimal: true,
      visual: buildCallVisualSpec(),
      lines,
      page,
      footer: "",
      source: "call:transcript",
    };
  }

  function buildLogsScene() {
    const lines = [];
    const logs = Array.isArray(state.activityLogs) ? state.activityLogs.slice(-6).reverse() : [];
    for (const entry of logs.slice(0, 5)) {
      if (!entry || !entry.summary) continue;
      const tm = formatClock(entry.ts);
      lines.push(trunc(`${tm ? `${tm} · ` : ""}${entry.summary}`.trim(), GRAPHIC_LINE_CHARS));
    }
    if (!lines.length) {
      const wls = Array.isArray(state.workloads) ? state.workloads.slice(0, 5) : [];
      for (const w of wls) {
        const glyph = w.status === "running" ? "●" : w.status === "pending_approval" ? "◆" : w.status === "failed" ? "✕" : "✓";
        lines.push(trunc(`${glyph} ${w.title}`, GRAPHIC_LINE_CHARS));
      }
    }
    if (!lines.length) {
      lines.push("No recent activity");
    }
    return {
      type: "card",
      channel: "pocket-call",
      title: "Activity",
      subtitle: "",
      visual: { kind: "logs", count: logs.length },
      lines,
      page: 0,
      footer: "",
      source: "call:logs",
    };
  }

  function buildWorkersScene() {
    const wls = Array.isArray(state.workloads) ? state.workloads : [];
    const active = wls.filter((w) => w && w.status !== "dismissed").slice(0, 10);
    let running = 0;
    let pending = 0;
    let done = 0;
    let failed = 0;
    for (const w of active) {
      if (w.status === "running") running += 1;
      else if (w.status === "pending_approval") pending += 1;
      else if (w.status === "completed") done += 1;
      else if (w.status === "failed") failed += 1;
    }
    const activeCount = running + pending;
    if (!active.length) {
      return {
        type: "card",
        channel: "pocket-call",
        title: "Workers",
        subtitle: "",
        visual: { kind: "workers", running: 0, pending: 0, done: 0, failed: 0, total: 0 },
        lines: ["No active workers"],
        footer: "",
        source: "call:workers",
      };
    }
    const lines = active.slice(0, 5).map((w) => {
      const glyph =
        w.status === "pending_approval"
          ? "◆"
          : w.status === "running"
            ? "●"
            : w.status === "failed"
              ? "✕"
              : "✓";
      return trunc(`${glyph} ${w.title || "Worker"}`, GRAPHIC_LINE_CHARS);
    });
    return {
      type: "card",
      channel: "pocket-call",
      title: activeCount ? `Workers · ${activeCount}` : "Workers",
      subtitle: "",
      visual: { kind: "workers", running, pending, done, failed, total: active.length },
      lines,
      footer: "",
      source: "call:workers",
    };
  }

  function buildBriefScene() {
    const b = state.brief || {};
    const lines = [
      trunc(b.title || state.title || "Active Call", GRAPHIC_LINE_CHARS),
      b.goal ? trunc(b.goal, GRAPHIC_LINE_CHARS) : "Talk to build a spec brief",
      ...(Array.isArray(b.constraints) ? b.constraints.slice(0, 2).map((c) => `· ${trunc(c, GRAPHIC_LINE_CHARS - 2)}`) : []),
    ].filter(Boolean);
    return {
      type: "card",
      channel: "pocket-call",
      title: "Brief",
      subtitle: "",
      visual: { kind: "brief" },
      lines,
      footer: "",
      source: "call:brief",
    };
  }

  function buildSceneForView(view = state.activeView) {
    const v = String(view || "transcript").toLowerCase();
    if (v === "logs") return buildLogsScene();
    if (v === "workers") return buildWorkersScene();
    if (v === "brief") return buildBriefScene();
    return buildTranscriptScene();
  }

  function buildSceneSignature(scene) {
    if (!scene) return "";
    const linesStr = Array.isArray(scene.lines) ? scene.lines.join("\n") : "";
    const itemsStr = Array.isArray(scene.items) ? scene.items.map((i) => `${i.id}:${i.label}:${i.value || ""}`).join("|") : "";
    const visualStr = scene.visual ? JSON.stringify(scene.visual) : "";
    return `${scene.type}|${scene.title}|${scene.subtitle || ""}|${scene.footer || ""}|${scene.page || 0}|${scene.minimal ? 1 : 0}|${scene.source || ""}|${visualStr}|${linesStr}|${itemsStr}`;
  }

  function renderActiveViewToHud({ force = false, pushHistory = false } = {}) {
    if (!force && typeof shouldRenderToHud === "function" && !shouldRenderToHud()) {
      return null;
    }
    if (force && typeof store.noteActivity === "function") {
      store.noteActivity("call_view", { wake: true });
    }
    const snap = store.getSnapshot();
    const curScene = snap && snap.activeScene ? snap.activeScene : null;
    const curSource = curScene ? curScene.source : "";
    if (!force && !isCallSceneSource(curSource)) {
      return null;
    }
    const scene = buildSceneForView(state.activeView);
    if (!force && curScene && buildSceneSignature(curScene) === buildSceneSignature(scene)) {
      return curScene;
    }
    return store.pushScene(scene, { pushHistory });
  }

  function setView(view, { force = true, pushHistory = false } = {}) {
    const clean = ["transcript", "logs", "workers", "brief", "menu"].includes(String(view || "").toLowerCase())
      ? String(view).toLowerCase()
      : "transcript";
    state.activeView = clean;
    if (clean === "transcript") state.transcriptPageOffset = 0;
    onCallChange("call_view", getPublicState());
    if (clean === "menu") return null;
    return renderActiveViewToHud({ force, pushHistory });
  }

  function scrollTranscript(dir) {
    const linesPerPage = getLinesPerPage();
    const scene = buildTranscriptScene();
    const totalPages = Math.max(1, Math.ceil((scene.lines || []).length / linesPerPage));
    if (dir < 0) {
      // Scroll up -> older messages (higher offset)
      state.transcriptPageOffset = Math.min(totalPages - 1, (state.transcriptPageOffset || 0) + 1);
    } else {
      // Scroll down -> newer messages (lower offset toward 0)
      state.transcriptPageOffset = Math.max(0, (state.transcriptPageOffset || 0) - 1);
    }
    return renderActiveViewToHud({ force: true, pushHistory: false });
  }

  function scheduleDeltaHudRender() {
    if (deltaSyncTimer) return;
    deltaSyncTimer = setTimeout(() => {
      deltaSyncTimer = null;
      if (state.activeView === "transcript") {
        renderActiveViewToHud({ force: false, pushHistory: false });
      }
      onCallChange("call_delta", getPublicState());
    }, 180);
    if (typeof deltaSyncTimer.unref === "function") deltaSyncTimer.unref();
  }

  function applyHydratedState(data) {
    if (!data || typeof data !== "object") return;
    if (data.call) {
      state.callId = data.call.id || state.callId;
      state.title = data.call.title || state.title;
      state.brief = data.call.brief || state.brief;
    }
    if (data.callState) {
      state.state = data.callState.state || state.state;
      state.listeningPaused = Boolean(data.callState.listeningPaused);
      if (data.callState.callId) state.callId = data.callState.callId;
    }
    if (Array.isArray(data.turns)) state.turns = data.turns.slice(-40);
    if (Array.isArray(data.workloads)) state.workloads = data.workloads.slice(0, 20);
    if (Array.isArray(data.activityLogs)) state.activityLogs = data.activityLogs.slice(-30);
    if (data.visual) state.vision = data.visual;
    state.connected = true;
    state.lastSyncAt = new Date().toISOString();
    state.lastError = null;
    renderActiveViewToHud({ force: false, pushHistory: false });
    onCallChange("call_state", getPublicState());
  }

  async function hydrate() {
    const qs = state.callId ? `?callId=${encodeURIComponent(state.callId)}` : "";
    const res = await apiRequest(`/api/state${qs}`, { timeoutMs: 4000 });
    if (res.ok && res.data && res.data.ok) {
      applyHydratedState(res.data);
      return { ok: true, state: getPublicState() };
    }
    state.connected = false;
    state.lastError = res.error || `HTTP ${res.status}`;
    return { ok: false, error: state.lastError };
  }

  function handleSseEvent(eventName, data) {
    if (!data || typeof data !== "object") data = {};
    if (eventName === "call_state") {
      const prevState = String(state.state || "idle").toLowerCase();
      if (data.state) state.state = data.state;
      if (typeof data.listeningPaused === "boolean") state.listeningPaused = data.listeningPaused;
      if (data.callId) state.callId = data.callId;
      const nextState = String(state.state || "idle").toLowerCase();
      if (typeof store.noteActivity === "function") {
        if (nextState === "transcribing" || nextState === "thinking" || nextState === "speaking") {
          store.noteActivity(`call:${nextState}`, { wake: true });
        } else if (prevState === "transcribing" || prevState === "thinking" || prevState === "speaking") {
          store.noteActivity("call:settled", { wake: false });
        }
      }
      renderActiveViewToHud({ force: false });
      onCallChange("call_state", getPublicState());
      return;
    }
    if (eventName === "listening_mode") {
      state.listeningPaused = Boolean(data.paused);
      state.state = state.listeningPaused ? "paused" : state.state === "paused" ? "listening" : state.state;
      if (typeof store.noteActivity === "function") {
        store.noteActivity("listening_mode", { wake: true });
      }
      renderActiveViewToHud({ force: false });
      onCallChange("call_state", getPublicState());
      return;
    }
    if (eventName === "assistant_delta") {
      if (data.delta) {
        state.streamingText += data.delta;
        if (typeof store.noteActivity === "function") {
          store.noteActivity("assistant_delta", { wake: true });
        }
        scheduleDeltaHudRender();
      }
      return;
    }
    if (eventName === "turn_added") {
      state.streamingText = "";
      state.transcriptPageOffset = 0;
      if (typeof store.noteActivity === "function") {
        store.noteActivity("turn_added", { wake: true });
      }
      if (data.turn && data.turn.id) {
        if (!state.turns.some((t) => t && t.id === data.turn.id)) {
          state.turns.push(data.turn);
          if (state.turns.length > 40) state.turns = state.turns.slice(-40);
        }
        renderActiveViewToHud({ force: false });
        onCallChange("call_turn", getPublicState());
      } else {
        hydrate().catch(() => {});
      }
      return;
    }
    if (eventName === "activity_log" && data.entry) {
      if (!state.activityLogs.some((e) => e && e.id === data.entry.id)) {
        state.activityLogs.push(data.entry);
        if (state.activityLogs.length > 30) state.activityLogs = state.activityLogs.slice(-30);
      }
      if (state.activeView === "logs") renderActiveViewToHud({ force: false });
      onCallChange("call_activity", getPublicState());
      return;
    }
    if (eventName === "brief_updated" && data.brief) {
      state.brief = data.brief;
      if (state.activeView === "brief") renderActiveViewToHud({ force: false });
      onCallChange("call_state", getPublicState());
      return;
    }
    if (eventName.startsWith("workload_") && data.workload) {
      const idx = state.workloads.findIndex((w) => w && w.id === data.workload.id);
      if (idx >= 0) state.workloads[idx] = data.workload;
      else state.workloads.unshift(data.workload);
      if (state.workloads.length > 20) state.workloads.length = 20;
      renderActiveViewToHud({ force: false });
      onCallChange("call_workload", getPublicState());
      return;
    }
    if (eventName === "visual_observation" && data.observation) {
      state.vision = {
        ...state.vision,
        cameraActive: true,
        observations: [data.observation, ...(state.vision.observations || [])].slice(0, 12),
      };
      if (typeof store.noteActivity === "function") {
        store.noteActivity("visual_observation", { wake: true });
      }
      renderActiveViewToHud({ force: false });
      onCallChange("call_vision", getPublicState());
      return;
    }
    if (eventName === "visual_cleared") {
      state.vision = { ...state.vision, observations: [] };
      onCallChange("call_vision", getPublicState());
      return;
    }
    if (eventName === "camera_requested") {
      store.pushToast({
        title: "Open Phone Camera",
        body: "Tap Camera on your phone to show Polly",
        ttlMs: 4500,
        source: "pocket-call",
      });
      onCustomEvent("camera_requested", data);
      return;
    }
    if (eventName === "camera_stopped") {
      state.vision = { ...state.vision, cameraActive: false };
      onCustomEvent("camera_stopped", data);
      onCallChange("call_vision", getPublicState());
      return;
    }
    if (eventName === "hud_control") {
      const act = String(data.action || "");
      if (act === "workflow_switch" && data.workflowId) {
        onCustomEvent("workflow_switch", data);
      } else if (act === "display_card") {
        onCustomEvent("display_card", data);
      } else if (act === "create_workflow") {
        onCustomEvent("create_workflow", data);
      } else if (act === "view" && data.view) {
        if (data.view === "menu") {
          onCustomEvent("open_menu", data);
        } else {
          setView(data.view, { force: true });
        }
      } else if (act === "scroll_up") {
        scrollTranscript(-1);
      } else if (act === "scroll_down") {
        scrollTranscript(1);
      } else if (act === "screen_off") {
        store.setScreenOff(true, "voice");
      } else if (act === "screen_on") {
        store.setScreenOff(false, "voice");
      } else if (act === "idle_timeout" && typeof store.setIdleTimeout === "function") {
        store.setIdleTimeout(data.seconds, "voice");
      } else if (act === "compact_mode") {
        store.setDisplayMode("compact");
      } else if (act === "full_mode") {
        store.setDisplayMode("full");
      } else if (act === "audio_on" || act === "audio_off") {
        setAudioEnabled(act === "audio_on");
      }
      return;
    }
    if (eventName === "call_created") {
      if (data && data.call && data.call.id) {
        state.callId = data.call.id;
      }
      hydrate().catch(() => {});
      return;
    }
    if (eventName === "call_ended") {
      if (!data || !data.call || !state.callId || data.call.id === state.callId) {
        state.callId = null;
        state.state = "idle";
        state.listeningPaused = false;
        state.streamingText = "";
        state.transcriptPageOffset = 0;
        state.turns = [];
        onCallChange("call_ended", getPublicState());
      }
    }
  }

  async function runSseLoop() {
    if (stopped || disablePollers || typeof doFetch !== "function") return;
    await hydrate().catch(() => {});
    if (stopped) return;
    sseAbort = new AbortController();
    try {
      const res = await doFetch(`${cleanUrl}/api/events`, {
        method: "GET",
        headers: makeHeaders({ Accept: "text/event-stream" }),
        signal: sseAbort.signal,
      });
      if (!res || !res.ok || !res.body) {
        throw new Error(`SSE HTTP ${res ? res.status : 0}`);
      }
      state.connected = true;
      state.lastError = null;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let evName = "message";
          let dataStr = "";
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            handleSseEvent(evName, JSON.parse(dataStr));
          } catch {}
        }
      }
    } catch (err) {
      if (!stopped && (!err || err.name !== "AbortError")) {
        state.connected = false;
        state.lastError = err && err.message ? err.message : "SSE disconnected";
        onCallChange("call_state", getPublicState());
      }
    } finally {
      sseAbort = null;
      if (!stopped && !disablePollers) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          runSseLoop().catch(() => {});
        }, 3500);
        if (typeof reconnectTimer.unref === "function") reconnectTimer.unref();
      }
    }
  }

  function start() {
    stopped = false;
    if (disablePollers) return;
    runSseLoop().catch(() => {});
  }

  function stop() {
    stopped = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (deltaSyncTimer) {
      clearTimeout(deltaSyncTimer);
      deltaSyncTimer = null;
    }
    if (sseAbort) {
      try { sseAbort.abort(); } catch {}
      sseAbort = null;
    }
  }

  async function startCall({ title = "" } = {}) {
    if (title) {
      await apiRequest("/api/calls", { method: "POST", body: { title } });
    }
    await hydrate().catch(() => {});
    state.activeView = "transcript";
    state.transcriptPageOffset = 0;
    const scene = renderActiveViewToHud({ force: true, pushHistory: false });
    return { ok: true, state: getPublicState(), scene };
  }

  async function endCall({ reason = "glasses_long_press" } = {}) {
    let targetCallId = state.callId;
    if (!targetCallId) {
      const listRes = await apiRequest("/api/calls", { timeoutMs: 4000 });
      if (listRes.ok && listRes.data && Array.isArray(listRes.data.calls)) {
        const active = listRes.data.calls.find((c) => c && c.id && c.status !== "ended" && !c.endedAt);
        if (active) targetCallId = active.id;
      }
    }
    let remoteRes = null;
    if (targetCallId) {
      remoteRes = await apiRequest(`/api/calls/${encodeURIComponent(targetCallId)}/end`, {
        method: "POST",
        body: { reason },
        timeoutMs: 8000,
      });
    }
    state.callId = null;
    state.state = "idle";
    state.listeningPaused = false;
    state.streamingText = "";
    state.transcriptPageOffset = 0;
    state.turns = [];
    store.logActivity("call", `Ended Pocket Call (${reason})`);
    onCallChange("call_ended", getPublicState());
    return {
      ok: true,
      ended: Boolean(targetCallId),
      callId: targetCallId || null,
      remoteOk: Boolean(remoteRes && remoteRes.ok),
      state: getPublicState(),
    };
  }

  async function sendAudioTurn(pcmBuf, { sampleRate = 16000 } = {}) {
    if (!pcmBuf || !pcmBuf.length) {
      return { ok: false, status: 400, error: "Empty audio payload" };
    }
    state.state = state.listeningPaused ? "paused" : "transcribing";
    if (!state.listeningPaused && typeof store.noteActivity === "function") {
      store.noteActivity("voice_audio", { wake: true });
    }
    onCallChange("call_state", getPublicState());
    const qs = new URLSearchParams({
      rate: String(Number(sampleRate) || 16000),
      speak: state.audioEnabled ? "1" : "0",
      surface: "even-g2",
    });
    if (state.callId) qs.set("callId", state.callId);
    const res = await apiRequest(`/api/turn/audio?${qs.toString()}`, {
      method: "POST",
      rawBody: pcmBuf,
      contentType: "application/octet-stream",
      timeoutMs: 45000,
    });
    if (res.data && typeof res.data.listeningPaused === "boolean") {
      state.listeningPaused = res.data.listeningPaused;
    }
    state.state = state.listeningPaused ? "paused" : "listening";
    if (res.ok && res.data && res.data.text && !res.data.dropped) {
      if (state.connected) {
        hydrate().catch(() => {});
      } else {
        await hydrate().catch(() => {});
      }
    } else {
      renderActiveViewToHud({ force: false });
      onCallChange("call_state", getPublicState());
    }
    return {
      ok: Boolean(res.ok),
      status: res.status,
      ...(res.data && typeof res.data === "object" ? res.data : {}),
      audioEnabled: state.audioEnabled,
      state: getPublicState(),
    };
  }

  async function sendTextTurn({ text } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, status: 400, error: "Missing text" };
    if (typeof store.noteActivity === "function") {
      store.noteActivity("voice_text", { wake: true });
    }
    const res = await apiRequest("/api/turn/text", {
      method: "POST",
      body: { callId: state.callId, text: clean, speak: state.audioEnabled, surface: "even-g2" },
      timeoutMs: 45000,
    });
    if (res.ok) {
      await hydrate().catch(() => {});
    }
    return {
      ok: Boolean(res.ok),
      status: res.status,
      ...(res.data && typeof res.data === "object" ? res.data : {}),
      audioEnabled: state.audioEnabled,
      state: getPublicState(),
    };
  }

  async function setListeningPaused({ paused, trigger = "glasses", playChime = false } = {}) {
    const target = paused === undefined ? !state.listeningPaused : Boolean(paused);
    // Optimistically flip local pause state immediately so lenses react with zero HTTP wait.
    state.listeningPaused = target;
    state.state = target ? "paused" : "listening";
    if (typeof store.noteActivity === "function") {
      store.noteActivity("listening_paused", { wake: true });
    }
    renderActiveViewToHud({ force: false });
    onCallChange("call_state", getPublicState());
    const res = await apiRequest("/api/listening", {
      method: "POST",
      body: {
        callId: state.callId,
        paused: target,
        trigger,
        playChime: Boolean(playChime && state.audioEnabled),
      },
      timeoutMs: 2500,
    });
    if (res.ok && res.data && typeof res.data.paused === "boolean" && res.data.paused !== state.listeningPaused) {
      state.listeningPaused = res.data.paused;
      state.state = state.listeningPaused ? "paused" : "listening";
      renderActiveViewToHud({ force: false });
      onCallChange("call_state", getPublicState());
    }
    return { ok: true, paused: state.listeningPaused, state: getPublicState(), remoteOk: Boolean(res.ok) };
  }

  function setAudioEnabled(enabled) {
    state.audioEnabled = Boolean(enabled);
    store.logActivity("audio", `Phone audio ${state.audioEnabled ? "enabled" : "muted"}`);
    renderActiveViewToHud({ force: false });
    onCallChange("call_state", getPublicState());
    return { ok: true, audioEnabled: state.audioEnabled, state: getPublicState() };
  }

  async function synthesizeTtsWav({ text } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, status: 400, error: "Missing text" };
    return await apiRequest("/api/tts/preview", {
      method: "POST",
      body: { text: clean },
      timeoutMs: 25000,
    });
  }

  async function handleWorkloadDecision(id, decision) {
    if (!id) return { ok: false, status: 400, error: "Missing workload id" };
    const act = decision === "dismiss" ? "dismiss" : "approve";
    const res = await apiRequest(`/api/workloads/${encodeURIComponent(id)}/${act}`, {
      method: "POST",
      body: {},
      timeoutMs: 8000,
    });
    if (res.ok) await hydrate().catch(() => {});
    return { ok: Boolean(res.ok), status: res.status, ...(res.data || {}), state: getPublicState() };
  }

  async function proxyVision(endpoint, payload = {}) {
    const cleanEp = String(endpoint || "").replace(/^\/+/, "");
    const cacheOnly = Boolean(payload && payload.cacheOnly);
    const bodyPayload = { ...(payload && typeof payload === "object" ? payload : {}) };
    if (payload.callId || state.callId) {
      bodyPayload.callId = payload.callId || state.callId;
    }
    const res = await apiRequest(`/api/vision/${cleanEp}`, {
      method: "POST",
      body: bodyPayload,
      timeoutMs: cacheOnly ? 8000 : 25000,
    });
    if (cacheOnly) {
      return { ok: Boolean(res.ok), status: res.status, ...(res.data || {}) };
    }
    if (cleanEp === "camera") {
      state.vision = { ...state.vision, cameraActive: Boolean(payload && payload.active) };
      renderActiveViewToHud({ force: false });
      onCallChange("call_vision", getPublicState());
    } else if (res.ok && res.data && res.data.observation) {
      state.vision = {
        ...state.vision,
        observations: [res.data.observation, ...(state.vision.observations || [])].slice(0, 12),
      };
      onCallChange("call_vision", getPublicState());
    }
    return { ok: Boolean(res.ok), status: res.status, ...(res.data || {}), state: getPublicState() };
  }

  function getPublicState() {
    return {
      callId: state.callId,
      title: state.title,
      state: state.state,
      listeningPaused: state.listeningPaused,
      brief: state.brief,
      turns: state.turns.slice(-25),
      streamingText: state.streamingText,
      workloads: state.workloads.slice(0, 12),
      activityLogs: state.activityLogs.slice(-20),
      vision: state.vision,
      activeView: state.activeView,
      audioEnabled: state.audioEnabled,
      connected: state.connected,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
    };
  }

  return {
    start,
    stop,
    hydrate,
    handleSseEvent,
    buildTranscriptScene,
    buildLogsScene,
    buildWorkersScene,
    buildBriefScene,
    buildSceneForView,
    renderActiveViewToHud,
    setView,
    scrollTranscript,
    startCall,
    endCall,
    sendAudioTurn,
    sendTextTurn,
    setListeningPaused,
    setAudioEnabled,
    synthesizeTtsWav,
    handleWorkloadDecision,
    proxyVision,
    getPublicState,
  };
}

module.exports = {
  createPocketCallBridge,
  isCallSceneSource,
};
