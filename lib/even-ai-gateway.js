"use strict";

const crypto = require("crypto");
const { loadShared } = require("./shared-loader");

const appKit = loadShared("app-kit");
const contextRouterSdk = loadShared("context-router");
const { resolveVideoVoiceCommand, buildVideoRouterAttachment } = require("./video-caster");
const { resolveShutterVoiceCommand } = require("./shutter-config");

const DEFAULT_MODEL_ALIAS = "pocket-cloud-agy";
const FAST_MODEL_ALIAS = "pocket-cloud-fast";
const DEFAULT_WORKSPACE = process.env.POCKET_CLOUD_AGY_WORKSPACE || "android-server-cluster-setup";
const VALID_SESSION_MODES = new Set(["default", "pinned", "rolling", "follow_active"]);

function extractMessageText(content) {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
      } else if (part && typeof part === "object") {
        if (typeof part.text === "string") parts.push(part.text);
        else if (typeof part.content === "string") parts.push(part.content);
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

function formatForGlasses(rawText) {
  let text = String(rawText ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";

  // Remove meta trailers and fenced code markers while preserving inner lines
  text = text.replace(/<<<META>>>[\s\S]*?(?:<<<END_META>>>|$)/gi, "");
  text = text.replace(/<<<END_META>>>/gi, "");
  text = text.replace(/```[a-zA-Z0-9_-]*\n?/g, "");
  text = text.replace(/```/g, "");

  // Remove inline backticks and markdown links (keep label)
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
  text = text.replace(/`([^`]*)`/g, "$1").replace(/`/g, "");

  // Strip markdown heading prefixes
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");

  // Strip bold/italic emphasis markers without breaking snake_case identifiers
  text = text.replace(/\*\*([\s\S]*?)\*\*/g, "$1");
  text = text.replace(/__([\s\S]*?)__/g, "$1");
  text = text.replace(/(^|\s)\*([^\s*][^*]*?)\*(?=\s|$|[.,!?;:])/g, "$1$2");
  text = text.replace(/(^|\s)_([^\s_][^_]*?)_(?=\s|$|[.,!?;:])/g, "$1$2");

  // Normalize markdown '*' bullets and robotic telemetry arrows
  text = text.replace(/^\s*\*\s+/gm, "- ");
  text = text.replace(/\s*(?:->|→)\s*/g, ": ");

  // Strip leading chatbot filler when remaining text exists
  const openerMatch = text.trim().match(/^(?:got it|sure(?: thing)?|certainly|absolutely|of course)[,!.\s—–-]+([\s\S]+)$/i);
  if (openerMatch && openerMatch[1] && openerMatch[1].trim()) {
    const rest = openerMatch[1].trim();
    text = rest.charAt(0).toUpperCase() + rest.slice(1);
  }

  // Trim trailing spaces per line and collapse excessive blank lines
  text = text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

function resolveTargetModel(requestedModel, liveModels = [], defaultModel = "gemini-helium-medium") {
  const reqId = String(requestedModel || "").trim();
  const list = Array.isArray(liveModels) ? liveModels : [];

  const pickDefault = () => {
    if (list.length > 0 && !list.some((m) => m && m.id === defaultModel)) {
      const heliumMedium = list.find((m) => m && m.id === "gemini-helium-medium");
      if (heliumMedium && heliumMedium.id) return heliumMedium.id;
      const heliumLow = list.find((m) => m && m.id === "gemini-helium-low");
      if (heliumLow && heliumLow.id) return heliumLow.id;
      const preferredDefault = list.find((m) => m && m.id === "gemini-4-carbon-low");
      if (preferredDefault && preferredDefault.id) return preferredDefault.id;
      const anyOrch = list.find((m) => m && /orchestrator/i.test(String(m.id || "")));
      if (anyOrch && anyOrch.id) return anyOrch.id;
      const neonLow = list.find((m) => m && m.id === "gemini-4-neon-low");
      if (neonLow && neonLow.id) return neonLow.id;
      const flash = list.find((m) => m && /gemini-flash/i.test(String(m.id || "")));
      if (flash && flash.id) return flash.id;
      const geminiLow = list.find((m) => m && /gemini.*-low$/i.test(String(m.id || "")));
      if (geminiLow && geminiLow.id) return geminiLow.id;
      const anyLow = list.find((m) => m && /-low$/i.test(String(m.id || "")));
      if (anyLow && anyLow.id) return anyLow.id;
    }
    return defaultModel;
  };

  if (!reqId || reqId === DEFAULT_MODEL_ALIAS || reqId.toLowerCase() === "openclaw") {
    return pickDefault();
  }
  if (reqId === FAST_MODEL_ALIAS) {
    const primaryFlash = list.find((m) => m && /flash/i.test(String(m.id || "")) && !/lite/i.test(String(m.id || "")));
    if (primaryFlash && primaryFlash.id) return primaryFlash.id;
    const anyFlash = list.find((m) => m && /flash/i.test(String(m.id || "")));
    if (anyFlash && anyFlash.id) return anyFlash.id;
    const geminiLow = list.find((m) => m && /gemini.*-low$/i.test(String(m.id || "")));
    if (geminiLow && geminiLow.id) return geminiLow.id;
    const anyLow = list.find((m) => m && /-low$/i.test(String(m.id || "")));
    if (anyLow && anyLow.id) return anyLow.id;
    return defaultModel;
  }
  if (list.length > 0) {
    return list.some((m) => m && m.id === reqId) ? reqId : pickDefault();
  }
  return /^(?:gemini|claude)-/i.test(reqId) ? reqId : defaultModel;
}

function buildGlassesPrompt({ userText, systemPrompt = "", priorMessages = [], isNewSession = true } = {}) {
  const cleanUser = String(userText || "").trim();
  if (!isNewSession) {
    return `[Even Realities G2 — crisp plain text, no markdown, no 'Got it' or echoing user]\n${cleanUser}`;
  }

  const parts = [
    "You are Polly (Polly Pocket Cloud) answering directly on the user's Even Realities G2 smart glasses via Even AI.",
    "RULES FOR GLASSES READABILITY:",
    "- Reply in crisp plain text ONLY (no markdown bold **, no backticks, no code fences, no tables, no URLs unless asked).",
    "- Lead with the direct answer first. Never open with 'Got it', 'Sure thing', 'Certainly', or echo the user's question.",
    "- Keep lines short and scannable; use simple '- ' bullets when listing items.",
    "- Act fast: answer general questions directly or use search_web; use Pocket Cloud tools (Waymark, Home Hub, Sound/Media Caster, Knowledge Graph, cluster status) when relevant, and do NOT scan the repo unless asked about code or files.",
  ];

  if (systemPrompt) {
    parts.push(`Caller instruction: ${systemPrompt}`);
  }

  const recentPrior = Array.isArray(priorMessages) ? priorMessages.slice(-4) : [];
  if (recentPrior.length > 0) {
    parts.push("Recent conversation context:");
    for (const m of recentPrior) {
      const role = m.role === "assistant" ? "Assistant" : "User";
      const txt = extractMessageText(m.content);
      if (txt) parts.push(`${role}: ${txt}`);
    }
  }

  parts.push(`User: ${cleanUser}`);
  return parts.join("\n\n");
}

function createEvenAiGateway({
  clusterAgentUrl = process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
  defaultModel = process.env.EVEN_AI_MODEL || "gemini-helium-medium",
  workspace = DEFAULT_WORKSPACE,
  store = null,
  videoCaster = null,
  shutterConfig = null,
  fetchFn = null,
  keepaliveIntervalMs = parseInt(process.env.EVEN_AI_KEEPALIVE_MS || "3000", 10) || 3000,
  softTimeoutMs = parseInt(process.env.EVEN_AI_SOFT_TIMEOUT_MS || "18000", 10) || 18000,
  responseTimeoutMs = parseInt(process.env.EVEN_AI_TIMEOUT_MS || "90000", 10) || 90000,
  backgroundTimeoutMs = parseInt(process.env.EVEN_AI_BG_TIMEOUT_MS || "180000", 10) || 180000,
  sessionTtlMs = parseInt(process.env.EVEN_AI_SESSION_TTL_MS || String(15 * 60 * 1000), 10) || 15 * 60 * 1000,
} = {}) {
  const cleanAgentUrl = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
  const doFetch = fetchFn || global.fetch;
  const routerClient = contextRouterSdk.createContextRouterClient({
    clusterAgentUrl: cleanAgentUrl,
    surface: "even-ai",
    app: "even-caster",
    fetchFn: doFetch,
    resolveToken: appKit.resolveClusterToken,
  });

  const sessionsByBucket = new Map();
  const pendingByBucket = new Map();
  const announcedSessionIds = new Set();
  const recentExchanges = [];
  const MAX_RECENT = 20;

  let fallbackConfig = {
    sessionMode: "default",
    pinnedSessionId: null,
    pinnedSessionTitle: null,
    updatedAt: null,
  };
  let lastListedSessions = [];
  let cachedLiveModels = [];
  let lastModelsFetchMs = 0;

  function getConfig() {
    if (store && typeof store.getEvenAiConfig === "function") {
      return store.getEvenAiConfig();
    }
    return { ...fallbackConfig };
  }

  function updateConfig(patch = {}) {
    if (store && typeof store.setEvenAiConfig === "function") {
      return store.setEvenAiConfig(patch);
    }
    const next = { ...fallbackConfig };
    if (patch.sessionMode !== undefined) {
      const m = String(patch.sessionMode || "").trim().toLowerCase();
      if (!VALID_SESSION_MODES.has(m)) {
        throw Object.assign(new Error(`Invalid sessionMode '${patch.sessionMode}'`), { statusCode: 400 });
      }
      next.sessionMode = m;
    }
    if (patch.pinnedSessionId !== undefined) {
      next.pinnedSessionId = patch.pinnedSessionId ? String(patch.pinnedSessionId).trim() : null;
      if (!next.pinnedSessionId && patch.pinnedSessionTitle === undefined) {
        next.pinnedSessionTitle = null;
      }
    }
    if (patch.pinnedSessionTitle !== undefined) {
      next.pinnedSessionTitle = patch.pinnedSessionTitle ? String(patch.pinnedSessionTitle).trim() : null;
    }
    next.updatedAt = new Date().toISOString();
    fallbackConfig = next;
    return { ...fallbackConfig };
  }

  function makeHeaders(extra = {}) {
    const headers = { ...extra };
    const tok = appKit.resolveClusterToken();
    if (tok && !headers["X-Cluster-Token"]) {
      headers["X-Cluster-Token"] = tok;
    }
    return headers;
  }

  function recordExchange({ bucket, prompt, reply, model, fastPath, latencyMs, sessionId = null }) {
    const entry = {
      id: `ea_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      ts: new Date().toISOString(),
      bucket,
      model,
      fastPath: Boolean(fastPath),
      latencyMs: Math.max(0, Math.round(latencyMs || 0)),
      sessionId: sessionId || null,
      prompt: String(prompt || "").slice(0, 240),
      reply: String(reply || "").slice(0, 600),
    };
    recentExchanges.unshift(entry);
    if (recentExchanges.length > MAX_RECENT) {
      recentExchanges.length = MAX_RECENT;
    }
    if (store && typeof store.logActivity === "function") {
      store.logActivity("even-ai", `${fastPath ? "[fast] " : ""}${entry.prompt}`, {
        model,
        latencyMs: entry.latencyMs,
      });
    }
    return entry;
  }

  function pruneExpiredSessions(now = Date.now()) {
    for (const [k, rec] of sessionsByBucket.entries()) {
      if (!rec || now - rec.lastUsedAt > sessionTtlMs) {
        sessionsByBucket.delete(k);
      }
    }
  }

  function getActiveSession(bucket) {
    pruneExpiredSessions();
    const rec = sessionsByBucket.get(bucket);
    if (!rec) return null;
    rec.lastUsedAt = Date.now();
    return rec;
  }

  function setActiveSession(bucket, sessionId) {
    if (!sessionId) return;
    sessionsByBucket.set(bucket, {
      sessionId: String(sessionId),
      lastUsedAt: Date.now(),
    });
  }

  function resetSession(bucket = null) {
    if (bucket && String(bucket).trim()) {
      const key = String(bucket).trim();
      const prev = sessionsByBucket.get(key);
      if (prev && prev.sessionId) announcedSessionIds.delete(prev.sessionId);
      const existed = sessionsByBucket.delete(key);
      pendingByBucket.delete(key);
      return { ok: true, cleared: existed ? 1 : 0, bucket: key };
    }
    const count = sessionsByBucket.size;
    for (const rec of sessionsByBucket.values()) {
      if (rec && rec.sessionId) announcedSessionIds.delete(rec.sessionId);
    }
    sessionsByBucket.clear();
    pendingByBucket.clear();
    return { ok: true, cleared: count, bucket: null };
  }

  async function fetchDefaultSessionFromAgy() {
    if (typeof doFetch !== "function") {
      return { reachable: false, defaultSessionId: null, session: null };
    }
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/default-session`, {
        method: "GET",
        headers: makeHeaders(),
        signal: AbortSignal.timeout(4000),
      });
      if (!res || !res.ok) {
        return { reachable: false, defaultSessionId: null, session: null };
      }
      const data = await res.json().catch(() => ({}));
      return {
        reachable: true,
        defaultSessionId: data.defaultSessionId || null,
        session: data.session || null,
      };
    } catch {
      return { reachable: false, defaultSessionId: null, session: null };
    }
  }

  async function setDefaultSessionInAgy(sessionId) {
    if (typeof doFetch !== "function") {
      return { ok: false, status: 0, defaultSessionId: null, session: null, error: "AGY fetch unavailable" };
    }
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/default-session`, {
        method: "POST",
        headers: makeHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ sessionId: sessionId || null }),
        signal: AbortSignal.timeout(5000),
      });
      const data = await res.json().catch(() => ({}));
      return {
        ok: Boolean(res && res.ok),
        status: res ? res.status : 0,
        defaultSessionId: data.defaultSessionId || null,
        session: data.session || null,
        error: data.error || (res && !res.ok ? `AGY HTTP ${res.status}` : null),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        defaultSessionId: null,
        session: null,
        error: (err && err.message) || "AGY unreachable",
      };
    }
  }

  async function fetchSessionsFromAgy() {
    if (typeof doFetch !== "function") {
      return { ok: false, defaultSessionId: null, sessions: [] };
    }
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/sessions`, {
        method: "GET",
        headers: makeHeaders(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res || !res.ok) {
        return { ok: false, defaultSessionId: null, sessions: [] };
      }
      const data = await res.json().catch(() => ({}));
      const defId = data.defaultSessionId || null;
      const raw = Array.isArray(data.sessions) ? data.sessions : [];
      const sessions = raw
        .slice()
        .sort((a, b) => String((b && b.updatedAt) || "").localeCompare(String((a && a.updatedAt) || "")))
        .map((s) => ({
          id: String((s && s.id) || "").trim(),
          title: String((s && (s.title || s.workspaceName || s.id)) || "").trim(),
          workspaceName: String((s && s.workspaceName) || "").trim(),
          runStatus: (s && (s.runStatus || s.status)) || "idle",
          needsAttention: Boolean(s && s.needsAttention),
          isDefault: Boolean((s && s.isDefault) || (defId && s && s.id === defId)),
          updatedAt: (s && s.updatedAt) || null,
          messageCount: Number((s && s.messageCount) || 0) || 0,
        }))
        .filter((s) => s.id);
      return { ok: true, defaultSessionId: defId, sessions };
    } catch {
      return { ok: false, defaultSessionId: null, sessions: [] };
    }
  }

  function resolveSessionQuery(rawQuery, sessions) {
    const q = String(rawQuery || "").trim();
    if (!q) return null;
    const numMatch = q.match(/^(?:session\s+)?#?(\d+)$/i);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      const pool = lastListedSessions.length ? lastListedSessions : sessions;
      return idx >= 0 && idx < pool.length ? pool[idx] : null;
    }
    const lower = q.toLowerCase();
    const byId = sessions.find((s) => s.id.toLowerCase() === lower);
    if (byId) return byId;
    const byExact = sessions.find((s) => s.title.toLowerCase() === lower);
    if (byExact) return byExact;
    const byPrefix = sessions.find((s) => s.title.toLowerCase().startsWith(lower));
    if (byPrefix) return byPrefix;
    const bySub = sessions.find(
      (s) => s.title.toLowerCase().includes(lower) || s.workspaceName.toLowerCase().includes(lower)
    );
    if (bySub) return bySub;
    const tokens = lower.split(/\s+/).filter((t) => t.length >= 2);
    if (tokens.length > 0) {
      const byTokens = sessions.find((s) => {
        const hay = `${s.title} ${s.workspaceName}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
      if (byTokens) return byTokens;
    }
    return null;
  }

  function resolveEffectiveTarget(cfg, agyDef, sessions = []) {
    if (cfg.sessionMode === "pinned") {
      const id = cfg.pinnedSessionId || null;
      const match = id ? sessions.find((s) => s.id === id) : null;
      return {
        effectiveSessionId: id,
        effectiveSessionTitle: (match && match.title) || cfg.pinnedSessionTitle || id || null,
      };
    }
    if (cfg.sessionMode === "default") {
      const id = (agyDef && agyDef.defaultSessionId) || null;
      const match = id ? sessions.find((s) => s.id === id) : null;
      return {
        effectiveSessionId: id,
        effectiveSessionTitle:
          (agyDef && agyDef.session && agyDef.session.title) || (match && match.title) || id || null,
      };
    }
    const rollingRec = getActiveSession("main") || getActiveSession("default");
    const id = rollingRec ? rollingRec.sessionId : null;
    const match = id ? sessions.find((s) => s.id === id) : null;
    return {
      effectiveSessionId: id,
      effectiveSessionTitle: (match && match.title) || id || null,
    };
  }

  async function trySessionControlCommand(userText, { bucket } = {}) {
    const text = String(userText || "").trim();
    if (!text) return null;
    const cfg = getConfig();

    // 0. Unified AI Context Router handoff & active-thread commands
    if (/^(?:continue from (?:pocket call|polly|poly)|continue with (?:polly|poly)|follow active thread|switch to active thread|sync active thread)[.!?]*$/i.test(text)) {
      updateConfig({ sessionMode: "follow_active" });
      try {
        const active = await routerClient.getActiveThread();
        const thr = active && active.thread;
        if (thr && thr.threadId) {
          return `Following active AI thread "${thr.title || thr.threadId}" on Even Realities G2.`;
        }
      } catch {}
      return "Switched Even AI to follow Polly's active Pocket Cloud AI thread.";
    }
    if (/^(?:hand ?off to web|send to web(?: agy)?|move to web)[.!?]*$/i.test(text)) {
      try {
        const active = await routerClient.getActiveThread();
        const tid = active && (active.activeThreadId || (active.thread && active.thread.threadId));
        if (!tid) return "No active AI thread to hand off to Web AGY.";
        await routerClient.handoff(tid, { mode: "attach", targetSurface: "web-agy" });
        return "Handed off the active thread to Web AGY.";
      } catch (err) {
        return `Could not hand off to Web AGY: ${err && err.message ? err.message : "router unavailable"}`;
      }
    }
    if (/^(?:send to e-?paper|hand ?off to e-?paper|cast to e-?paper)[.!?]*$/i.test(text)) {
      try {
        const active = await routerClient.getActiveThread();
        const tid = active && (active.activeThreadId || (active.thread && active.thread.threadId));
        if (!tid) return "No active AI thread to send to e-paper.";
        await routerClient.handoff(tid, {
          mode: "attach",
          targetSurface: "esp-epaper",
          replySinks: [{ type: "paper_caster" }],
        });
        return "Sent active thread summary to e-paper.";
      } catch (err) {
        return `Could not send to e-paper: ${err && err.message ? err.message : "router unavailable"}`;
      }
    }

    // 1. Inspect current session
    if (
      /^(?:which|what)(?:'s| is)?(?: the)?(?: current| active)? session(?: am i (?:on|in|using|talking to))?[.!?]*$/i.test(text) ||
      /^(?:current session|active session|default session|session status|session info)[.!?]*$/i.test(text)
    ) {
      if (cfg.sessionMode === "default") {
        const agyDef = await fetchDefaultSessionFromAgy();
        if (agyDef.reachable && agyDef.defaultSessionId) {
          const title = (agyDef.session && agyDef.session.title) || agyDef.defaultSessionId;
          return `Session mode: default (shared with Whisper Flow). Active session: "${title}".`;
        }
        if (agyDef.reachable) {
          return "Session mode: default (shared with Whisper Flow). No default session pinned yet; your next message will create and pin one.";
        }
        const existing = getActiveSession(bucket);
        return existing
          ? `Session mode: default. Active session: ${existing.sessionId}.`
          : "Session mode: default. Waiting for next message.";
      }
      if (cfg.sessionMode === "pinned") {
        return cfg.pinnedSessionId
          ? `Session mode: dedicated Even AI. Active session: "${cfg.pinnedSessionTitle || cfg.pinnedSessionId}".`
          : "Session mode: dedicated Even AI. No session pinned yet; your next message will create and pin one.";
      }
      const existing = getActiveSession(bucket);
      return existing
        ? `Session mode: rolling (15m auto-reset). Active session: ${existing.sessionId}.`
        : "Session mode: rolling (15m auto-reset). Next message starts a new chat.";
    }

    // 2. List sessions
    if (/^(?:list|show|what are)(?: my| all| the| available)? (?:agy )?(?:sessions|chats)[.!?]*$/i.test(text)) {
      const res = await fetchSessionsFromAgy();
      if (!res.ok || res.sessions.length === 0) {
        return "No AGY sessions found.";
      }
      lastListedSessions = res.sessions.slice(0, 6);
      const agyDef = cfg.sessionMode === "default" ? { defaultSessionId: res.defaultSessionId } : null;
      const eff = resolveEffectiveTarget(cfg, agyDef, res.sessions);
      const lines = ["AGY Sessions:"];
      for (let i = 0; i < lastListedSessions.length; i += 1) {
        const s = lastListedSessions[i];
        const tags = [];
        if (eff.effectiveSessionId && s.id === eff.effectiveSessionId) tags.push("active");
        if (s.isDefault && (!eff.effectiveSessionId || s.id !== eff.effectiveSessionId)) tags.push("default");
        const suffix = tags.length ? ` (${tags.join(", ")})` : "";
        lines.push(`- ${i + 1}. ${s.title}${suffix}`);
      }
      lines.push('Say "switch to 2" or "switch to <name>".');
      return lines.join("\n");
    }

    // 3. Switch mode to shared default
    if (
      /^(?:use|follow|switch to) (?:the )?(?:default|whisper(?: flow)?) session[.!?]*$/i.test(text) ||
      /^(?:set )?(?:session )?mode(?: to)? default[.!?]*$/i.test(text)
    ) {
      updateConfig({ sessionMode: "default" });
      const agyDef = await fetchDefaultSessionFromAgy();
      if (agyDef.defaultSessionId) {
        const title = (agyDef.session && agyDef.session.title) || agyDef.defaultSessionId;
        return `Switched to default AGY session mode. Active session: "${title}".`;
      }
      return "Switched to default AGY session mode (shared with Whisper Flow).";
    }

    // 4. Switch mode to rolling
    if (
      /^(?:use|switch to) rolling (?:session|sessions|chat)[.!?]*$/i.test(text) ||
      /^(?:set )?(?:session )?mode(?: to)? rolling[.!?]*$/i.test(text) ||
      /^unpin session[.!?]*$/i.test(text)
    ) {
      updateConfig({ sessionMode: "rolling" });
      return "Switched to rolling chat mode (15m auto-reset).";
    }

    // 5. Switch / set default / pin to a specific session by index or name
    let verb = "";
    let rawQuery = "";
    const namedMatch = text.match(
      /^(set default(?: session)?(?: to)?|pin(?: even ai)? session(?: to)?|switch(?: session)? to|use session|talk to session|select session)\s+(.+?)[.!?]*$/i
    );
    if (namedMatch) {
      verb = namedMatch[1];
      rawQuery = namedMatch[2];
    } else {
      const numShortcut = text.match(/^switch to\s+(?:session\s+)?#?(\d+)[.!?]*$/i);
      if (numShortcut) {
        verb = "switch to";
        rawQuery = numShortcut[1];
      }
    }

    if (rawQuery) {
      const res = await fetchSessionsFromAgy();
      if (!res.ok || res.sessions.length === 0) {
        return "No AGY sessions available right now.";
      }
      const match = resolveSessionQuery(rawQuery, res.sessions);
      if (!match) {
        const sample = res.sessions.slice(0, 3).map((s) => s.title).join(", ");
        return `No session matched "${rawQuery}".${sample ? ` Available: ${sample}.` : ""}`;
      }
      const verbLower = verb.toLowerCase();
      const shouldSetDefault =
        verbLower.startsWith("set default") || (cfg.sessionMode === "default" && !verbLower.startsWith("pin"));
      if (shouldSetDefault) {
        const setRes = await setDefaultSessionInAgy(match.id);
        if (!setRes.ok) {
          return `Could not set default session: ${setRes.error || "AGY error"}`;
        }
        updateConfig({ sessionMode: "default" });
        setActiveSession(bucket, match.id);
        return `Default AGY session set to "${match.title}". Even AI and Whisper Flow now route here.`;
      }
      updateConfig({ sessionMode: "pinned", pinnedSessionId: match.id, pinnedSessionTitle: match.title });
      setActiveSession(bucket, match.id);
      return `Even AI pinned to "${match.title}".`;
    }

    return null;
  }

  async function fetchLiveModels(force = false) {
    const now = Date.now();
    if (!force && cachedLiveModels.length > 0 && now - lastModelsFetchMs < 60000) {
      return cachedLiveModels;
    }
    if (typeof doFetch !== "function") return cachedLiveModels;
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/models`, {
        method: "GET",
        headers: makeHeaders(),
        signal: AbortSignal.timeout(4000),
      });
      if (res && res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data && Array.isArray(data.models)) {
          cachedLiveModels = data.models.filter((m) => m && m.id);
          lastModelsFetchMs = Date.now();
        }
      }
    } catch {}
    return cachedLiveModels;
  }

  async function listModels() {
    const live = await fetchLiveModels(false);
    const created = Math.floor(Date.now() / 1000);
    const seen = new Set();
    const data = [];

    const pushModel = (id, ownedBy = "pocket-cloud") => {
      const cleanId = String(id || "").trim();
      if (!cleanId || seen.has(cleanId)) return;
      seen.add(cleanId);
      data.push({
        id: cleanId,
        object: "model",
        created,
        owned_by: ownedBy,
      });
    };

    pushModel(DEFAULT_MODEL_ALIAS, "pocket-cloud");
    pushModel(FAST_MODEL_ALIAS, "pocket-cloud");
    for (const m of live) {
      pushModel(m.id, "pocket-cloud-agy");
    }

    return {
      object: "list",
      data,
    };
  }

  function writeSseChunk(res, payload) {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  }

  function openSseHeaders(res) {
    if (res.socket && typeof res.socket.setTimeout === "function") {
      res.socket.setTimeout(0);
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }
  }

  function sendCompletionResponse(req, res, { wantsStream, model, content, bucket, prompt, fastPath, startMs, sessionId }) {
    const cleanText = formatForGlasses(content) || String(content || "").trim() || "Done.";
    const latencyMs = Date.now() - startMs;
    recordExchange({ bucket, prompt, reply: cleanText, model, fastPath, latencyMs, sessionId });

    const id = `chatcmpl-${crypto.randomBytes(8).toString("hex")}`;
    const created = Math.floor(Date.now() / 1000);

    if (!wantsStream) {
      return appKit.sendJson(
        res,
        200,
        {
          id,
          object: "chat.completion",
          created,
          model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: cleanText,
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
          },
        },
        { req }
      );
    }

    openSseHeaders(res);
    writeSseChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
    });
    writeSseChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: { content: cleanText }, finish_reason: null }],
    });
    writeSseChunk(res, {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  async function tryVoiceCommandFastPath(userText) {
    if (typeof doFetch !== "function") return null;
    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/voice-command`, {
        method: "POST",
        headers: makeHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ text: userText }),
        signal: AbortSignal.timeout(4500),
      });
      if (!res || !res.ok) return null;
      const data = await res.json().catch(() => ({}));
      if (data && data.matched && data.ok) {
        return data.summary || "Done.";
      }
    } catch {}
    return null;
  }

  async function handleChatCompletions(req, res, body) {
    const startMs = Date.now();
    const messages = body && Array.isArray(body.messages) ? body.messages : null;
    if (!messages || messages.length === 0) {
      return appKit.sendJson(
        res,
        400,
        { error: { message: "Missing user message in messages[]", type: "invalid_request_error" } },
        { req }
      );
    }

    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i] && messages[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const userText = lastUserIdx >= 0 ? extractMessageText(messages[lastUserIdx].content) : "";
    if (!userText) {
      return appKit.sendJson(
        res,
        400,
        { error: { message: "Missing user message in messages[]", type: "invalid_request_error" } },
        { req }
      );
    }

    const systemPrompt = messages
      .filter((m) => m && m.role === "system")
      .map((m) => extractMessageText(m.content))
      .filter(Boolean)
      .join("\n");
    const priorMessages = messages.slice(0, lastUserIdx).filter((m) => m && m.role !== "system");

    const requestedModel = String((body && body.model) || DEFAULT_MODEL_ALIAS).trim() || DEFAULT_MODEL_ALIAS;
    const wantsStream = Boolean(body && body.stream === true);
    const headerBucket = req && req.headers ? req.headers["x-openclaw-agent-id"] : "";
    const bucket = String((body && body.user) || headerBucket || "default").trim() || "default";

    // Fast-path 1: reset session
    if (/^(?:new chat|fresh chat|reset chat|reset conversation|start over|clear chat)[.!?]*$/i.test(userText)) {
      resetSession(bucket);
      const cfg = getConfig();
      let resetReply = "Started a fresh Pocket Cloud chat.";
      if (cfg.sessionMode === "default") {
        await setDefaultSessionInAgy(null);
        resetReply = "Started a fresh Pocket Cloud chat. Your next message will open and pin a new default session.";
      } else if (cfg.sessionMode === "pinned") {
        updateConfig({ pinnedSessionId: null, pinnedSessionTitle: null });
        resetReply = "Started a fresh Pocket Cloud chat. Your next message will pin a new Even AI session.";
      }
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: resetReply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: null,
      });
    }

    // Fast-path 2: instant status / background reply retrieval
    if (
      /^(?:status|update|any update|is it done|are you done|did (?:it|that) finish|what(?:'s| is) the (?:status|answer|reply|update)|what did you say|repeat(?: that)?|last (?:answer|reply|response)|check (?:status|result))[.!?]*$/i.test(
        userText
      )
    ) {
      const rec = pendingByBucket.get(bucket);
      let statusReply = "No recent Pocket Cloud task in progress.";
      if (rec && rec.status === "running") {
        const elapsedSec = Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000));
        statusReply = `Still working on "${rec.prompt.slice(0, 60)}" (${elapsedSec}s). Ask status again in a moment.`;
      } else if (rec && rec.status === "done" && rec.reply) {
        rec.delivered = true;
        statusReply = rec.reply;
      } else if (rec && rec.status === "error") {
        rec.delivered = true;
        statusReply = `Last task failed: ${rec.error || "AGY error"}`;
      } else if (recentExchanges.length > 0) {
        statusReply = recentExchanges[0].reply;
      }
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: statusReply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: rec ? rec.sessionId : null,
      });
    }

    // Fast-path 2.5: voice session inspection & switching
    const sessionCmdReply = await trySessionControlCommand(userText, { bucket });
    if (sessionCmdReply) {
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: sessionCmdReply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: null,
      });
    }

    // Fast-path 2.75: camera / live video stream voice control
    const videoCmd = await resolveVideoVoiceCommand(videoCaster, userText).catch(() => null);
    if (videoCmd && videoCmd.reply) {
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: videoCmd.reply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: null,
      });
    }

    // Fast-path 2.8: AB Shutter3 / camera button AGY prompt wrapper voice control
    const shutterCmd = resolveShutterVoiceCommand(shutterConfig, userText);
    if (shutterCmd && shutterCmd.reply) {
      if (store && typeof store.pushToast === "function" && shutterCmd.action !== "shutter_inspect") {
        store.pushToast({
          title: "Shutter Updated",
          body: (shutterCmd.shutter && shutterCmd.shutter.label) || shutterCmd.reply.slice(0, 80),
          ttlMs: 3500,
        });
      }
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: shutterCmd.reply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: null,
      });
    }

    // Fast-path 3: instant smart-home voice command
    const fastSummary = await tryVoiceCommandFastPath(userText);
    if (fastSummary) {
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: fastSummary,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: null,
      });
    }

    if (typeof doFetch !== "function") {
      return appKit.sendJson(
        res,
        502,
        { error: { message: "AGY upstream fetch unavailable", type: "server_error" } },
        { req }
      );
    }

    const liveModels = await fetchLiveModels(false);
    const targetModel = resolveTargetModel(requestedModel, liveModels, defaultModel);
    const cfg = getConfig();
    let targetSessionId;
    let useDefaultSession = false;

    if (cfg.sessionMode === "pinned" && cfg.pinnedSessionId) {
      targetSessionId = cfg.pinnedSessionId;
      useDefaultSession = false;
    } else if (cfg.sessionMode === "default") {
      const agyDef = await fetchDefaultSessionFromAgy();
      if (agyDef.reachable) {
        targetSessionId = agyDef.defaultSessionId || undefined;
        useDefaultSession = true;
      } else {
        const existingSession = getActiveSession(bucket);
        targetSessionId = existingSession ? existingSession.sessionId : undefined;
        useDefaultSession = true;
      }
    } else {
      const existingSession = getActiveSession(bucket);
      targetSessionId = existingSession ? existingSession.sessionId : undefined;
      useDefaultSession = false;
    }

    const isNewSession = !targetSessionId || !announcedSessionIds.has(targetSessionId);
    const prompt = buildGlassesPrompt({
      userText,
      systemPrompt,
      priorMessages,
      isNewSession,
    });

    let started;
    let streamBasePath = "/api/agy/stream";
    let routedFastReply = null;
    let routedDone = false;

    const routerSessionPolicy =
      cfg.sessionMode === "follow_active"
        ? "follow_active"
        : cfg.sessionMode === "pinned"
          ? "pinned"
          : cfg.sessionMode === "default"
            ? "agy_default"
            : "thread_bound";

    const videoAttachment = buildVideoRouterAttachment(videoCaster, userText);

    try {
      const routed = await routerClient.route(
        {
          source: {
            surface: "even-ai",
            app: "even-caster",
            surfaceSessionId: bucket || "default",
          },
          routing: {
            sessionPolicy: routerSessionPolicy,
            targetAgySessionId: targetSessionId || null,
            workspace,
            model: targetModel,
            mode: "auto",
            tier: "full_agy",
            allowFastPath: false,
          },
          input: {
            modality: videoAttachment ? "image" : "text",
            text: userText,
            ...(videoAttachment ? { images: videoAttachment.images } : {}),
          },
          context: {
            extraSystemNotes: [
              ...(systemPrompt ? [`Upstream system instructions:\n${systemPrompt}`] : []),
              ...(videoAttachment ? [videoAttachment.extraNote] : []),
              ...(Array.isArray(priorMessages) && priorMessages.length
                ? [
                    `Recent Even AI conversation context:\n${priorMessages
                      .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${extractMessageText(m.content) || m.text || ""}`)
                      .filter((line) => !line.endsWith(": "))
                      .join("\n")}`,
                  ]
                : []),
            ],
          },
          outputContract: {
            format: "glasses_plain",
            allowMetaBlock: false,
          },
        },
        { timeoutMs: 15000 }
      );
      if (routed && routed.fastPath) {
        routedFastReply = String(routed.reply || routed.summary || "Done.").trim();
      } else if (routed && routed.runId) {
        started = routed;
        streamBasePath = "/api/ai/stream";
        routedDone = true;
      }
    } catch (err) {
      if (err && err.statusCode && err.statusCode !== 404 && err.statusCode !== 501) {
        // Fall through cleanly to legacy /api/agy/chat if router is unavailable or errors
      }
    }

    if (routedFastReply !== null) {
      return sendCompletionResponse(req, res, {
        wantsStream,
        model: requestedModel,
        content: routedFastReply,
        bucket,
        prompt: userText,
        fastPath: true,
        startMs,
        sessionId: targetSessionId || null,
      });
    }

    if (!routedDone) {
      try {
        const chatRes = await doFetch(`${cleanAgentUrl}/api/agy/chat`, {
          method: "POST",
          headers: makeHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            prompt,
            sessionId: targetSessionId,
            ...(useDefaultSession ? { useDefaultSession: true } : {}),
            workspace,
            model: targetModel,
            mode: "auto",
            source: "even-ai",
            via: "even-ai",
          }),
          signal: AbortSignal.timeout(15000),
        });
        started = await chatRes.json().catch(() => ({}));
        if (!chatRes.ok || !started.runId) {
          return appKit.sendJson(
            res,
            502,
            { error: { message: started.error || `AGY chat HTTP ${chatRes.status}`, type: "server_error" } },
            { req }
          );
        }
      } catch (err) {
        return appKit.sendJson(
          res,
          502,
          { error: { message: err && err.message ? err.message : "AGY upstream unreachable", type: "server_error" } },
          { req }
        );
      }
    }

    if (started.sessionId) {
      announcedSessionIds.add(started.sessionId);
      setActiveSession(bucket, started.sessionId);
      if (cfg.sessionMode === "pinned" && !cfg.pinnedSessionId) {
        updateConfig({ pinnedSessionId: started.sessionId });
      }
    }
    const activeSessionId = started.sessionId || targetSessionId || null;

    const pendingRec = {
      runId: started.runId,
      sessionId: activeSessionId,
      prompt: userText,
      model: requestedModel,
      status: "running",
      reply: "",
      error: "",
      startedAt: Date.now(),
      completedAt: null,
      delivered: false,
    };
    pendingByBucket.set(bucket, pendingRec);

    const bgController = new AbortController();
    const bgTimer = setTimeout(() => {
      try {
        bgController.abort();
      } catch {}
    }, backgroundTimeoutMs);
    if (typeof bgTimer.unref === "function") bgTimer.unref();

    const id = `chatcmpl-${crypto.randomBytes(8).toString("hex")}`;
    const created = Math.floor(Date.now() / 1000);
    let sseOpened = false;
    let streamedText = "";
    let finalPayload = null;
    let receivedRealDelta = false;
    let httpFinished = false;
    let clientClosed = false;

    let keepaliveTimer = null;
    let softTimer = null;
    let hardTimer = null;
    let resolveForeground = null;

    const cleanupForeground = () => {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      if (softTimer) {
        clearTimeout(softTimer);
        softTimer = null;
      }
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
      if (res && typeof res.removeListener === "function") {
        res.removeListener("close", onClientClose);
      }
      if (req && typeof req.removeListener === "function") {
        req.removeListener("close", onClientClose);
      }
    };

    const finishWithHandoff = (text) => {
      if (httpFinished || clientClosed) return;
      httpFinished = true;
      cleanupForeground();
      recordExchange({
        bucket,
        prompt: userText,
        reply: text,
        model: requestedModel,
        fastPath: false,
        latencyMs: Date.now() - startMs,
        sessionId: activeSessionId,
      });
      if (sseOpened) {
        const deltaText = streamedText ? `\n\n${text}` : text;
        writeSseChunk(res, {
          id,
          object: "chat.completion.chunk",
          created,
          model: requestedModel,
          choices: [{ index: 0, delta: { content: deltaText }, finish_reason: null }],
        });
        writeSseChunk(res, {
          id,
          object: "chat.completion.chunk",
          created,
          model: requestedModel,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        });
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        appKit.sendJson(
          res,
          200,
          {
            id,
            object: "chat.completion",
            created,
            model: requestedModel,
            choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          },
          { req }
        );
      }
      if (resolveForeground) resolveForeground();
    };

    const onClientClose = () => {
      if (!httpFinished && !res.writableEnded && !res.writableFinished) {
        clientClosed = true;
        cleanupForeground();
        if (resolveForeground) resolveForeground();
      }
    };
    if (res && typeof res.on === "function") {
      res.on("close", onClientClose);
    }

    if (wantsStream) {
      openSseHeaders(res);
      sseOpened = true;
      writeSseChunk(res, {
        id,
        object: "chat.completion.chunk",
        created,
        model: requestedModel,
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      });
      keepaliveTimer = setInterval(() => {
        if (httpFinished || clientClosed || res.writableEnded || res.destroyed) return;
        try {
          res.write(": keepalive\n\n");
          writeSseChunk(res, {
            id,
            object: "chat.completion.chunk",
            created,
            model: requestedModel,
            choices: [{ index: 0, delta: { content: "" }, finish_reason: null }],
          });
        } catch {}
      }, keepaliveIntervalMs);
      if (typeof keepaliveTimer.unref === "function") keepaliveTimer.unref();
    }

    const handoffMessage =
      "Still working on that in the background. Say 'status' in a few seconds or open Pocket Cloud for the answer.";

    const foregroundTimeoutPromise = new Promise((resolve) => {
      resolveForeground = resolve;
      softTimer = setTimeout(() => {
        if (httpFinished || clientClosed) return;
        if (wantsStream && receivedRealDelta) return;
        finishWithHandoff(handoffMessage);
      }, softTimeoutMs);
      if (typeof softTimer.unref === "function") softTimer.unref();

      hardTimer = setTimeout(() => {
        if (httpFinished || clientClosed) return;
        finishWithHandoff(handoffMessage);
      }, responseTimeoutMs);
      if (typeof hardTimer.unref === "function") hardTimer.unref();
    });

    const bgPromise = (async () => {
      try {
        const streamRes = await doFetch(`${cleanAgentUrl}${streamBasePath}/${encodeURIComponent(started.runId)}`, {
          method: "GET",
          headers: makeHeaders({ Accept: "text/event-stream" }),
          signal: bgController.signal,
        });

        if (!streamRes || !streamRes.ok || !streamRes.body) {
          throw new Error(`AGY stream HTTP ${streamRes ? streamRes.status : 0}`);
        }

        const reader = streamRes.body.getReader();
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
              if (line.startsWith("data:")) {
                dataStr += line.slice(5).trim();
              }
            }
            if (!dataStr) continue;
            let ev;
            try {
              ev = JSON.parse(dataStr);
            } catch {
              continue;
            }
            if (!ev || typeof ev !== "object") continue;

            if (ev.type === "delta" && typeof ev.text === "string" && ev.text) {
              const cleanChunk = ev.text.replace(/\*\*|__|```[a-zA-Z0-9_-]*\n?|```|`/g, "");
              streamedText += cleanChunk;
              if (cleanChunk) receivedRealDelta = true;
              if (sseOpened && cleanChunk && !httpFinished && !clientClosed) {
                writeSseChunk(res, {
                  id,
                  object: "chat.completion.chunk",
                  created,
                  model: requestedModel,
                  choices: [{ index: 0, delta: { content: cleanChunk }, finish_reason: null }],
                });
              }
            } else if (ev.type === "done" || ev.type === "error" || ev.type === "cancelled") {
              finalPayload = ev;
            }
          }
        }
      } catch (err) {
        const errMsg = err && err.name === "AbortError" ? "AGY background timeout" : (err && err.message) || "AGY stream failed";
        pendingRec.status = "error";
        pendingRec.error = errMsg;
        pendingRec.completedAt = Date.now();
        if (!httpFinished && !clientClosed) {
          httpFinished = true;
          cleanupForeground();
          pendingRec.delivered = true;
          if (sseOpened) {
            writeSseChunk(res, {
              id,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [{ index: 0, delta: { content: `Error: ${errMsg}` }, finish_reason: null }],
            });
            writeSseChunk(res, {
              id,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            });
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            appKit.sendJson(res, 502, { error: { message: errMsg, type: "server_error" } }, { req });
          }
        } else {
          pendingRec.delivered = false;
        }
        return;
      } finally {
        clearTimeout(bgTimer);
      }

      if (finalPayload && finalPayload.sessionId) {
        announcedSessionIds.add(finalPayload.sessionId);
        setActiveSession(bucket, finalPayload.sessionId);
        if (cfg.sessionMode === "pinned" && !getConfig().pinnedSessionId) {
          updateConfig({ pinnedSessionId: finalPayload.sessionId });
        }
        pendingRec.sessionId = finalPayload.sessionId;
      }

      if (finalPayload && (finalPayload.type === "error" || finalPayload.type === "cancelled")) {
        const errMsg = finalPayload.error || (finalPayload.type === "cancelled" ? "Request cancelled" : "AGY run error");
        pendingRec.status = "error";
        pendingRec.error = errMsg;
        pendingRec.completedAt = Date.now();
        if (!httpFinished && !clientClosed) {
          httpFinished = true;
          cleanupForeground();
          pendingRec.delivered = true;
          if (sseOpened) {
            writeSseChunk(res, {
              id,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [{ index: 0, delta: { content: errMsg }, finish_reason: null }],
            });
            writeSseChunk(res, {
              id,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            });
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            appKit.sendJson(res, 502, { error: { message: errMsg, type: "server_error" } }, { req });
          }
        } else {
          pendingRec.delivered = false;
        }
        return;
      }

      const finalTextRaw =
        finalPayload && finalPayload.message && typeof finalPayload.message.text === "string"
          ? finalPayload.message.text
          : "";
      const finalText = formatForGlasses(finalTextRaw || streamedText) || "Done.";
      const resolvedSessionId = (finalPayload && finalPayload.sessionId) || activeSessionId;

      pendingRec.status = "done";
      pendingRec.reply = finalText;
      pendingRec.completedAt = Date.now();

      if (!httpFinished && !clientClosed) {
        httpFinished = true;
        cleanupForeground();
        pendingRec.delivered = true;
        if (sseOpened) {
          if (!streamedText && finalText) {
            writeSseChunk(res, {
              id,
              object: "chat.completion.chunk",
              created,
              model: requestedModel,
              choices: [{ index: 0, delta: { content: finalText }, finish_reason: null }],
            });
          }
          writeSseChunk(res, {
            id,
            object: "chat.completion.chunk",
            created,
            model: requestedModel,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          });
          res.write("data: [DONE]\n\n");
          res.end();
          recordExchange({
            bucket,
            prompt: userText,
            reply: finalText,
            model: requestedModel,
            fastPath: false,
            latencyMs: Date.now() - startMs,
            sessionId: resolvedSessionId,
          });
        } else {
          sendCompletionResponse(req, res, {
            wantsStream: false,
            model: requestedModel,
            content: finalText,
            bucket,
            prompt: userText,
            fastPath: false,
            startMs,
            sessionId: resolvedSessionId,
          });
        }
        return;
      }

      // Background completion after soft handoff or client disconnect
      pendingRec.delivered = false;
      recordExchange({
        bucket,
        prompt: userText,
        reply: finalText,
        model: requestedModel,
        fastPath: false,
        latencyMs: Date.now() - startMs,
        sessionId: resolvedSessionId,
      });
      if (store && finalText) {
        if (typeof store.pushToast === "function") {
          store.pushToast({ title: "AGY Ready", body: finalText.slice(0, 80), ttlMs: 8000 });
        }
        if (typeof store.getSnapshot === "function" && typeof store.pushScene === "function") {
          const cur = store.getSnapshot().activeScene;
          if (!cur || !cur.pinned) {
            store.pushScene({
              type: "card",
              title: "AGY Reply",
              lines: finalText.split("\n"),
              footer: "Ask Even AI 'status' or swipe",
              source: "even-ai:bg",
            });
          }
        }
      }
    })();

    bgPromise.catch(() => {});
    await Promise.race([bgPromise, foregroundTimeoutPromise]);
  }

  function getStatus() {
    pruneExpiredSessions();
    const activeSessions = [];
    for (const [bucket, rec] of sessionsByBucket.entries()) {
      activeSessions.push({
        bucket,
        sessionId: rec.sessionId,
        lastUsedAt: new Date(rec.lastUsedAt).toISOString(),
      });
    }
    const pending = [];
    for (const [bucket, rec] of pendingByBucket.entries()) {
      pending.push({
        bucket,
        runId: rec.runId,
        sessionId: rec.sessionId,
        prompt: rec.prompt.slice(0, 80),
        status: rec.status,
        delivered: Boolean(rec.delivered),
        startedAt: new Date(rec.startedAt).toISOString(),
        completedAt: rec.completedAt ? new Date(rec.completedAt).toISOString() : null,
      });
    }
    return {
      ok: true,
      defaultModel,
      aliases: [DEFAULT_MODEL_ALIAS, FAST_MODEL_ALIAS],
      keepaliveIntervalMs,
      softTimeoutMs,
      sessionTtlMs,
      config: getConfig(),
      activeSessions,
      pending,
      recent: recentExchanges.slice(),
    };
  }

  async function getDetailedStatus() {
    const base = getStatus();
    const [agyDef, sessRes] = await Promise.all([fetchDefaultSessionFromAgy(), fetchSessionsFromAgy()]);
    const effective = resolveEffectiveTarget(base.config, agyDef, sessRes.sessions);
    return {
      ...base,
      agyDefaultSessionId: agyDef.defaultSessionId || null,
      agyDefaultSession: agyDef.session || null,
      ...effective,
    };
  }

  async function getConfigPayload() {
    const cfg = getConfig();
    const [agyDef, sessRes] = await Promise.all([fetchDefaultSessionFromAgy(), fetchSessionsFromAgy()]);
    const effective = resolveEffectiveTarget(cfg, agyDef, sessRes.sessions);
    return {
      ok: true,
      config: cfg,
      agyDefaultSessionId: agyDef.defaultSessionId || null,
      agyDefaultSession: agyDef.session || null,
      ...effective,
      sessions: sessRes.sessions,
    };
  }

  async function applyConfigUpdate(body = {}) {
    if (body && body.sessionMode !== undefined) {
      const m = String(body.sessionMode || "").trim().toLowerCase();
      if (!VALID_SESSION_MODES.has(m)) {
        throw Object.assign(
          new Error(`Invalid sessionMode '${body.sessionMode}' (expected default|pinned|rolling)`),
          { statusCode: 400 }
        );
      }
    }

    const sessRes = await fetchSessionsFromAgy();

    if (body && body.defaultSessionId !== undefined) {
      const targetDef = body.defaultSessionId ? String(body.defaultSessionId).trim() : null;
      const setRes = await setDefaultSessionInAgy(targetDef);
      if (!setRes.ok) {
        throw Object.assign(new Error(setRes.error || "Failed updating AGY default session"), {
          statusCode: setRes.status === 404 ? 404 : 502,
        });
      }
    }

    const patch = {};
    if (body && body.sessionMode !== undefined) {
      patch.sessionMode = body.sessionMode;
    }
    if (body && body.pinnedSessionId !== undefined) {
      const pid = body.pinnedSessionId ? String(body.pinnedSessionId).trim() : null;
      patch.pinnedSessionId = pid;
      if (body.pinnedSessionTitle !== undefined) {
        patch.pinnedSessionTitle = body.pinnedSessionTitle;
      } else if (pid) {
        const match = sessRes.sessions.find((s) => s.id === pid);
        patch.pinnedSessionTitle = match ? match.title : pid;
      } else {
        patch.pinnedSessionTitle = null;
      }
    } else if (body && body.pinnedSessionTitle !== undefined) {
      patch.pinnedSessionTitle = body.pinnedSessionTitle;
    }

    if (Object.keys(patch).length > 0) {
      updateConfig(patch);
    }

    return await getConfigPayload();
  }

  return {
    listModels,
    handleChatCompletions,
    getStatus,
    getDetailedStatus,
    getConfig,
    updateConfig,
    getConfigPayload,
    applyConfigUpdate,
    resetSession,
    resolveTargetModel: (reqModel) => resolveTargetModel(reqModel, cachedLiveModels, defaultModel),
  };
}

module.exports = {
  createEvenAiGateway,
  formatForGlasses,
  extractMessageText,
  resolveTargetModel,
  buildGlassesPrompt,
};
