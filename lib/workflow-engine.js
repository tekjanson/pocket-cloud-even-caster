"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { loadShared } = require("./shared-loader");
const { wrapText, GRAPHIC_LINE_CHARS } = require("./hud-compiler");
const { parseVideoVoiceCandidate, resolveVideoVoiceCommand } = require("./video-caster");

const appKit = loadShared("app-kit");
const contextRouterSdk = loadShared("context-router");

const BUILTIN_WORKFLOWS = [
  {
    id: "call",
    name: "Polly Call",
    description: "Direct hands-free voice call with Polly floating on your lenses.",
    mode: "direct",
    builtin: true,
    autoClear: false,
    ttlSec: 0,
    triggerPhrases: ["call mode", "polly call", "direct mode", "talk to polly", "polly mode"],
    systemPrompt: "",
  },
  {
    id: "copilot",
    name: "KG Co-Pilot",
    description: "Passively listens to conversations and floats quiet pop-ups grounded in your Knowledge Graph only when genuinely helpful.",
    mode: "ambient",
    builtin: true,
    autoClear: true,
    ttlSec: 20,
    triggerPhrases: [
      "copilot mode",
      "co-pilot mode",
      "kg copilot",
      "knowledge graph mode",
      "conversation mode",
      "whisper mode",
      "just listen",
      "ambient mode",
      "listening mode",
      "give me tips",
      "help me in this conversation",
    ],
    systemPrompt: [
      "You are Polly running in ambient Knowledge Graph Co-Pilot mode on Even Realities G2 smart glasses.",
      "You are silently overhearing a real-world conversation.",
      "STRICT SIGNAL GATE:",
      "- Respond ONLY with the exact word SILENT for small talk, jokes, greetings, casual remarks, opinions, or anything already covered by recent pop-ups.",
      "- Only emit a floating pop-up when Retrieved Knowledge Graph Context OR a concrete factual question clearly helps the conversation right now.",
      "- NEVER invent Pocket Cloud cluster hosts, IPs, Waymark notes, smart-home devices, or personal facts that are not in the Retrieved Knowledge Graph Context.",
      "- Format any pop-up in 1 to 3 ultra-crisp lines (plain text, zero markdown, <=38 chars per line preferred, no greetings).",
    ].join(" "),
  },
  {
    id: "canvas",
    name: "Floating Display",
    description: "Keeps lenses clear until Polly, Pocket Cloud apps, or automations float a card.",
    mode: "passive",
    builtin: true,
    autoClear: true,
    ttlSec: 30,
    triggerPhrases: ["canvas mode", "display only", "display mode", "clear mode"],
    systemPrompt: "",
  },
];

const VALID_MODES = new Set(["direct", "ambient", "passive"]);
const AMBIENT_WINDOW_MS = 5 * 60 * 1000;
const MAX_AMBIENT_HISTORY = 12;
const MAX_RECENT_TIPS = 20;
const TRIVIAL_FILLER_RE = /^(?:ok|okay|yeah|yep|yup|no|nope|uh huh|mm+|hmm+|sure|cool|nice|alright|got it|thanks|thank you|haha|lol|right|true)[.!?]*$/i;
const QUESTION_START_RE = /\?$|\b(?:what|when|where|who|why|how|which|is|are|did|do|can)\b/i;

function tokenizeForSimilarity(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function jaccardSimilarity(a, b) {
  const sa = tokenizeForSimilarity(a);
  const sb = tokenizeForSimilarity(b);
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const w of sa) {
    if (sb.has(w)) inter += 1;
  }
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

function deriveKgSourceTag(nodes = []) {
  if (!Array.isArray(nodes) || !nodes.length) return "";
  const topType = String((nodes[0] && nodes[0].type) || "").toLowerCase();
  if (topType.includes("waymark")) return "KG · Waymark";
  if (topType === "device" || topType === "room" || topType === "device_group") return "KG · Home";
  if (topType === "host" || topType === "app" || topType === "singleton") return "KG · Cluster";
  if (topType === "memory" || topType === "call_session" || topType === "ai_thread") return "KG · Memory";
  if (topType.startsWith("drive_")) return "KG · Drive";
  if (topType === "person" || topType === "identity") return "KG · People";
  return "KG Co-Pilot";
}

function slugifyId(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

function makeId(prefix = "tip") {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function normalizePhrases(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,\n]+/)
      : [];
  return Array.from(
    new Set(
      arr
        .map((s) => String(s || "").trim().toLowerCase().replace(/[.!?]+$/, ""))
        .filter((s) => s.length >= 2)
    )
  ).slice(0, 12);
}

function stripMarkdownForGlasses(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[*_`#]/g, "")
    .replace(/\r/g, "")
    .trim();
}

function createWorkflowEngine({
  store,
  pocketCallBridge = null,
  agyBridge = null,
  videoCaster = null,
  clusterAgentUrl = process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
  kgUrl = process.env.KG_URL || "",
  defaultModel = process.env.HUD_INGEST_MODEL || "gemini-helium-low",
  localAi = null,
  dataDir = null,
  fetchFn = null,
  llmFn = null,
  transcribeFn = null,
  kgQueryFn = null,
  dedupeWindowMs = 180000,
  minPopupGapMs = 10000,
  onWorkflowChange = () => {},
} = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const workflowsPath = path.join(rootDir, "workflows.json");
  const cleanAgentUrl = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
  const cleanKgUrl = String(kgUrl || `${cleanAgentUrl}/knowledge-graph`).replace(/\/+$/, "");
  const doFetch = fetchFn || global.fetch;

  const routerClient = contextRouterSdk.createContextRouterClient({
    clusterAgentUrl: cleanAgentUrl,
    surface: "even-g2-workflow",
    app: "even-caster",
    fetchFn: doFetch,
    resolveToken: appKit.resolveClusterToken,
  });

  const builtinMap = new Map(BUILTIN_WORKFLOWS.map((wf) => [wf.id, { ...wf, triggerPhrases: [...wf.triggerPhrases] }]));
  let customWorkflows = new Map();
  let activeId = "call";
  let lastPopupAt = 0;
  let ambientSessionEpoch = 0;
  let cachedKgOverview = { at: 0, text: "" };
  const ambientHistory = [];
  const recentTips = [];

  function saveCustomWorkflows() {
    try {
      fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
      const tmp = `${workflowsPath}.tmp.${process.pid}`;
      const list = Array.from(customWorkflows.values());
      fs.writeFileSync(tmp, JSON.stringify({ workflows: list }, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, workflowsPath);
    } catch {
      // Non-fatal persistence error
    }
  }

  function loadCustomWorkflows() {
    customWorkflows = new Map();
    try {
      if (fs.existsSync(workflowsPath)) {
        const parsed = JSON.parse(fs.readFileSync(workflowsPath, "utf8"));
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.workflows) ? parsed.workflows : [];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const id = slugifyId(item.id || item.name);
          if (!id || builtinMap.has(id)) continue;
          const mode = VALID_MODES.has(String(item.mode || "").toLowerCase())
            ? String(item.mode).toLowerCase()
            : "direct";
          customWorkflows.set(id, {
            id,
            name: String(item.name || id).trim().slice(0, 48),
            description: String(item.description || "").trim().slice(0, 200),
            mode,
            builtin: false,
            autoClear: Boolean(item.autoClear !== undefined ? item.autoClear : Number(item.ttlSec || 0) > 0),
            ttlSec: Math.max(0, Math.min(3600, Number(item.ttlSec || 0) || 0)),
            triggerPhrases: normalizePhrases(item.triggerPhrases),
            systemPrompt: String(item.systemPrompt || "").trim().slice(0, 2000),
            createdAt: item.createdAt || new Date().toISOString(),
            updatedAt: item.updatedAt || new Date().toISOString(),
          });
        }
      }
    } catch {
      // Ignore corrupt workflows.json
    }
    const storedActive = store && typeof store.getSnapshot === "function" ? store.getSnapshot().activeWorkflowId : "call";
    activeId = getWorkflow(storedActive) ? storedActive : "call";
  }

  function getWorkflow(id) {
    const key = slugifyId(id);
    if (!key) return null;
    return builtinMap.get(key) || customWorkflows.get(key) || null;
  }

  function listWorkflows() {
    return [
      ...BUILTIN_WORKFLOWS.map((w) => ({ ...w, triggerPhrases: [...w.triggerPhrases] })),
      ...Array.from(customWorkflows.values()).map((w) => ({ ...w, triggerPhrases: [...w.triggerPhrases] })),
    ];
  }

  function getActiveWorkflowId() {
    return activeId;
  }

  function getActiveWorkflow() {
    return getWorkflow(activeId) || builtinMap.get("call");
  }

  function getPublicState() {
    const active = getActiveWorkflow();
    return {
      activeId: active.id,
      activeName: active.name,
      activeMode: active.mode,
      workflows: listWorkflows(),
      recentTips: recentTips.slice(0, 12),
    };
  }

  function displayCard(opts = {}) {
    if (opts.clear === true) {
      const cleared = store.clearScene({ force: true, source: String(opts.source || "display") });
      return { ok: true, cleared: true, ...cleared };
    }
    const rawLines = Array.isArray(opts.lines)
      ? opts.lines.flatMap((l) => wrapText(stripMarkdownForGlasses(l), GRAPHIC_LINE_CHARS))
      : wrapText(stripMarkdownForGlasses(opts.text || opts.body || ""), GRAPHIC_LINE_CHARS);

    const ttlMs =
      opts.ttlMs !== undefined && opts.ttlMs !== null
        ? Number(opts.ttlMs)
        : Number(opts.ttlSec || 0) > 0
          ? Math.round(Number(opts.ttlSec) * 1000)
          : null;

    if (opts.wake !== false && store.getSnapshot().screenOff) {
      store.setScreenOff(false, "display");
    }

    const title = opts.title !== undefined && opts.title !== null && String(opts.title).trim()
      ? String(opts.title).trim().slice(0, 60)
      : "Floating Display";
    const source = String(opts.source || "display");
    const visual =
      opts.visual && typeof opts.visual === "object"
        ? { ...opts.visual }
        : source.startsWith("workflow:copilot")
          ? { kind: "copilot" }
          : { kind: "card" };

    const scene = store.pushScene(
      {
        type: "card",
        title,
        subtitle: opts.subtitle ? String(opts.subtitle).trim().slice(0, 40) : "",
        visual,
        minimal: Boolean(opts.minimal),
        lines: rawLines.length ? rawLines : ["Ready."],
        footer: "",
        ttlMs: ttlMs && ttlMs > 0 ? ttlMs : null,
        source,
      },
      { pushHistory: false }
    );
    return { ok: true, scene };
  }

  function renderActiveWorkflow() {
    const wf = getActiveWorkflow();
    if (wf.id === "call") {
      if (pocketCallBridge) {
        const scene = pocketCallBridge.buildTranscriptScene();
        store.pushScene(scene, { pushHistory: false });
        return scene;
      }
      const res = displayCard({
        title: "Polly",
        minimal: true,
        visual: { kind: "call_live" },
        lines: ["Listening"],
        source: "workflow:call",
      });
      return res.scene;
    }
    if (wf.id === "canvas" || wf.mode === "passive") {
      const cleared = store.clearScene({ force: true, source: `workflow:${wf.id}` });
      return cleared.scene;
    }
    if (wf.mode === "ambient") {
      const res = displayCard({
        title: wf.name,
        lines: ["Listening quietly"],
        ttlMs: 8000,
        visual: { kind: "copilot" },
        source: `workflow:${wf.id}`,
      });
      return res.scene;
    }
    const res = displayCard({
      title: wf.name,
      lines: ["Voice ready"],
      ttlSec: wf.ttlSec || 0,
      source: `workflow:${wf.id}`,
    });
    return res.scene;
  }

  function activateWorkflow(id) {
    const wf = getWorkflow(id);
    if (!wf) {
      throw Object.assign(new Error(`Unknown workflow '${id || ""}'`), { statusCode: 404 });
    }
    activeId = wf.id;
    lastPopupAt = 0;
    ambientSessionEpoch += 1;
    ambientHistory.length = 0;
    if (typeof store.setActiveWorkflowId === "function") {
      store.setActiveWorkflowId(wf.id);
    }
    store.logActivity("workflow", `Activated workflow: ${wf.name}`);
    const scene = renderActiveWorkflow();
    onWorkflowChange("workflow_changed", getPublicState());
    return { ok: true, workflow: wf, scene, state: getPublicState() };
  }

  function registerWorkflow(def = {}) {
    if (!def || typeof def !== "object") {
      throw Object.assign(new Error("Invalid workflow payload"), { statusCode: 400 });
    }
    const rawId = def.id || def.name;
    const id = slugifyId(rawId);
    if (!id) {
      throw Object.assign(new Error("Workflow name or id is required"), { statusCode: 400 });
    }
    if (builtinMap.has(id)) {
      throw Object.assign(new Error(`Cannot overwrite built-in workflow '${id}'`), { statusCode: 400 });
    }
    const name = String(def.name || id).trim().slice(0, 48);
    const mode = VALID_MODES.has(String(def.mode || "").toLowerCase())
      ? String(def.mode).toLowerCase()
      : "direct";
    const existing = customWorkflows.get(id);
    const now = new Date().toISOString();
    const ttlSec = Math.max(0, Math.min(3600, Number(def.ttlSec || 0) || 0));
    const triggerPhrases = normalizePhrases(
      def.triggerPhrases !== undefined ? def.triggerPhrases : [name.toLowerCase(), `${name.toLowerCase()} mode`]
    );

    const saved = {
      id,
      name,
      description: String(def.description || "").trim().slice(0, 200),
      mode,
      builtin: false,
      autoClear: def.autoClear !== undefined ? Boolean(def.autoClear) : ttlSec > 0,
      ttlSec,
      triggerPhrases,
      systemPrompt: String(def.systemPrompt || "").trim().slice(0, 2000),
      createdAt: (existing && existing.createdAt) || now,
      updatedAt: now,
    };

    customWorkflows.set(id, saved);
    saveCustomWorkflows();
    store.logActivity("workflow", `${existing ? "Updated" : "Created"} workflow: ${saved.name}`);
    onWorkflowChange("workflow_saved", getPublicState());

    if (def.activate === true) {
      return activateWorkflow(id);
    }
    return { ok: true, workflow: saved, state: getPublicState() };
  }

  function deleteWorkflow(id) {
    const key = slugifyId(id);
    if (!key) {
      throw Object.assign(new Error("Missing workflow id"), { statusCode: 400 });
    }
    if (builtinMap.has(key)) {
      throw Object.assign(new Error(`Cannot delete built-in workflow '${key}'`), { statusCode: 400 });
    }
    const existing = customWorkflows.get(key);
    if (!existing) {
      throw Object.assign(new Error(`Unknown workflow '${key}'`), { statusCode: 404 });
    }
    customWorkflows.delete(key);
    saveCustomWorkflows();
    store.logActivity("workflow", `Deleted workflow: ${existing.name}`);
    if (activeId === key) {
      return activateWorkflow("call");
    }
    onWorkflowChange("workflow_deleted", getPublicState());
    return { ok: true, deleted: key, state: getPublicState() };
  }

  function detectWorkflowVoiceCommand(rawText) {
    const cleaned = String(rawText || "")
      .trim()
      .toLowerCase()
      .replace(/[.!?,]+$/g, "")
      .trim();
    if (!cleaned || cleaned.split(/\s+/).length > 14) return null;

    if (/^(?:turn\s+off|hide|sleep|dim)\s+(?:the\s+)?(?:glasses\s+|hud\s+)?(?:screen|display)$|^screen\s+off$/.test(cleaned)) {
      return { kind: "screen_off" };
    }
    if (/^(?:turn\s+on|wake|show)\s+(?:the\s+)?(?:glasses\s+|hud\s+)?(?:screen|display)$|^screen\s+on$/.test(cleaned)) {
      return { kind: "screen_on" };
    }
    if (/^(?:clear|blank|hide)\s+(?:the\s+)?(?:glasses\s+|hud\s+)?(?:screen|display|lenses)$|^clear\s+screen$/.test(cleaned)) {
      return { kind: "clear" };
    }
    if (/^(?:polly[\s,]+)?(?:keep\s+(?:the\s+)?(?:glasses\s+|hud\s+)?(?:screen|display)\s+on|disable\s+(?:auto\s+fade|idle\s+timeout|fade\s+out)|turn\s+off\s+(?:auto\s+fade|idle\s+timeout)|never\s+fade)$/.test(cleaned)) {
      return { kind: "idle_timeout", seconds: 0 };
    }
    const fadeMatch = cleaned.match(
      /^(?:polly[\s,]+)?(?:set\s+)?(?:auto\s+fade|idle\s+timeout|screen\s+timeout|fade\s+out(?:\s+after)?)\s+(?:to\s+|after\s+)?(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m)?$/
    );
    if (fadeMatch) {
      const val = parseInt(fadeMatch[1], 10);
      const unit = fadeMatch[2] || "s";
      const seconds = unit.startsWith("m") ? val * 60 : val;
      return { kind: "idle_timeout", seconds };
    }

    const withoutPolly = cleaned.replace(/^polly[\s,]+/, "").trim();
    const targetCandidate = withoutPolly
      .replace(/^(?:switch\s+to|start|enable|activate|open|enter|go\s+to|back\s+to)\s+/, "")
      .replace(/\s+mode$/, "")
      .trim();

    for (const wf of listWorkflows()) {
      for (const phrase of wf.triggerPhrases || []) {
        if (cleaned === phrase || withoutPolly === phrase) {
          return { kind: "activate", workflowId: wf.id };
        }
      }
      const wfNameClean = wf.name.toLowerCase().replace(/\s+mode$/, "");
      if (
        /^(?:polly[\s,]+)?(?:switch\s+to|start|enable|activate|open|enter|back\s+to)\s+/.test(cleaned) &&
        (targetCandidate === wf.id || targetCandidate === wfNameClean)
      ) {
        return { kind: "activate", workflowId: wf.id };
      }
    }

    return null;
  }

  async function fetchKgOverview({ timeoutMs = 1500 } = {}) {
    const now = Date.now();
    if (now - cachedKgOverview.at < 60000 && cachedKgOverview.text) {
      return cachedKgOverview.text;
    }
    if (typeof doFetch !== "function") return cachedKgOverview.text || "";
    const tok = appKit.resolveClusterToken();
    const headers = tok ? { "X-Cluster-Token": tok } : {};
    const endpoints = Array.from(
      new Set([`${cleanKgUrl}/api/graph`, `${cleanAgentUrl}/knowledge-graph/api/graph`])
    );
    for (const url of endpoints) {
      try {
        const res = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        if (!res || !res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const sum = (data && data.summary) || {};
        const lines = [];
        if (Array.isArray(sum.singletons) && sum.singletons.length) {
          lines.push(
            `Singletons: ${sum.singletons
              .map((s) => `${s.id}@${s.activeHost || "?"}${s.port ? `:${s.port}` : ""}`)
              .join(", ")}`
          );
        }
        if (Array.isArray(sum.apps) && sum.apps.length) {
          lines.push(
            `Apps: ${sum.apps
              .map((a) => `${a.id}(:${a.port || "?"} on ${a.primaryHost || "?"})`)
              .join(", ")}`
          );
        }
        if (Array.isArray(sum.onlineHosts) && sum.onlineHosts.length) {
          lines.push(`Online hosts: ${sum.onlineHosts.join(", ")}`);
        }
        const text = lines.join("\n");
        if (text) {
          cachedKgOverview = { at: now, text };
          return text;
        }
      } catch {}
    }
    return cachedKgOverview.text || "";
  }

  async function queryKnowledgeGraph(queryText, { tokenBudget = 650, timeoutMs = 2200 } = {}) {
    const clean = String(queryText || "").trim();
    if (!clean) {
      return { ok: false, contextText: "", nodes: [], sourceTag: "" };
    }
    if (typeof kgQueryFn === "function") {
      try {
        const res = await kgQueryFn(clean, { tokenBudget, timeoutMs });
        const nodes = Array.isArray(res && res.nodes) ? res.nodes : [];
        const contextText = String((res && res.contextText) || "").trim();
        return {
          ok: Boolean(res && res.ok !== false && (contextText || nodes.length)),
          contextText,
          nodes,
          sourceTag: (res && res.sourceTag) || deriveKgSourceTag(nodes),
        };
      } catch {
        return { ok: false, contextText: "", nodes: [], sourceTag: "" };
      }
    }
    if (typeof doFetch !== "function") {
      return { ok: false, contextText: "", nodes: [], sourceTag: "" };
    }
    const tok = appKit.resolveClusterToken();
    const headers = { "Content-Type": "application/json" };
    if (tok) headers["X-Cluster-Token"] = tok;
    const payload = JSON.stringify({
      mode: "context",
      query: clean,
      tokenBudget,
      privacyMax: "private",
      surface: "even-g2-copilot",
      useEmbeddings: true,
    });
    const overviewPromise = fetchKgOverview({ timeoutMs: 1200 });
    const endpoints = Array.from(
      new Set([`${cleanKgUrl}/api/query`, `${cleanAgentUrl}/knowledge-graph/api/query`])
    );
    for (const url of endpoints) {
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res || !res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const nodes = Array.isArray(data.nodes) ? data.nodes : [];
        const semanticText =
          typeof data.contextText === "string" && data.contextText.trim()
            ? data.contextText.trim()
            : nodes
                .slice(0, 6)
                .map((n) => {
                  const label = n.label || n.id || "";
                  const type = n.type || "entity";
                  const sum = n.attrs && (n.attrs.summary || n.attrs.content || n.attrs.url || n.attrs.lanIp);
                  return `- [${type}] ${label}${sum ? `: ${String(sum).slice(0, 140)}` : ""}`;
                })
                .join("\n");
        const overviewText = await overviewPromise;
        const hasClusterHit =
          /\b(?:port|host|node|app|waymark|caster|zigbee|mosquitto|mqtt|broker|singleton|home-hub|cluster)\b/i.test(clean) ||
          nodes.some((n) => n && (n.type === "app" || n.type === "host" || n.type === "singleton"));
        const combinedContext = [hasClusterHit ? overviewText : "", semanticText].filter(Boolean).join("\n").trim();
        return {
          ok: Boolean(combinedContext || nodes.length),
          contextText: combinedContext,
          nodes: nodes.slice(0, 8),
          sourceTag: deriveKgSourceTag(nodes) || (hasClusterHit && overviewText ? "KG · Cluster" : ""),
        };
      } catch {}
    }
    return { ok: false, contextText: "", nodes: [], sourceTag: "" };
  }

  async function transcribeAudio(pcmBuffer, sampleRate = 16000) {
    if (typeof transcribeFn === "function") {
      return await transcribeFn(pcmBuffer, sampleRate);
    }
    if (agyBridge && typeof agyBridge.transcribePcmOnly === "function") {
      return await agyBridge.transcribePcmOnly(pcmBuffer, sampleRate);
    }
    if (typeof doFetch !== "function") {
      return { ok: false, statusCode: 503, error: "fetch unavailable" };
    }
    const tok = appKit.resolveClusterToken();
    const headers = {
      "Content-Type": "application/octet-stream",
      "X-Sample-Rate": String(sampleRate || 16000),
    };
    if (tok) headers["X-Cluster-Token"] = tok;
    const res = await doFetch(
      `${cleanAgentUrl}/api/agy/whisper?device=even-g2&rate=${encodeURIComponent(String(sampleRate || 16000))}&fastPath=0`,
      {
        method: "POST",
        headers,
        body: pcmBuffer,
        signal: AbortSignal.timeout(45000),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, statusCode: res.status, error: data.error || `Whisper HTTP ${res.status}` };
    }
    const transcript = String(data.transcript || data.text || "").trim();
    if (!transcript || /^\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]$/i.test(transcript)) {
      return { ok: false, statusCode: 422, error: "No speech detected" };
    }
    return { ok: true, transcript };
  }

  async function tryLocalWorkflowLlm(wf, promptText) {
    if (!localAi) return "";
    if (typeof localAi.chat === "function") {
      try {
        const res = await localAi.chat(
          [
            { role: "system", content: wf.systemPrompt || "Reply concisely in plain text for smart glasses." },
            { role: "user", content: promptText },
          ],
          { temperature: 0.3 }
        );
        if (res && res.ok && res.content) return String(res.content).trim();
      } catch {}
    }
    if (typeof localAi.extractJson === "function") {
      try {
        const res = await localAi.extractJson({
          system: `${wf.systemPrompt || "Reply concisely in plain text for smart glasses."} Return ONLY JSON {"reply":"SILENT" or 1-3 short lines}.`,
          prompt: promptText,
          model: process.env.OLLAMA_MODEL || "qwen2.5:3b",
          timeoutMs: 8000,
        });
        if (res && res.ok && res.data && typeof res.data.reply === "string" && res.data.reply.trim()) {
          return res.data.reply.trim();
        }
      } catch {}
    }
    return "";
  }

  async function callWorkflowLlm(wf, promptText) {
    if (typeof llmFn === "function") {
      return await llmFn({ workflow: wf, prompt: promptText });
    }
    const localFirst = Boolean(wf && wf.mode === "ambient" && process.env.EVEN_AMBIENT_CLOUD_FIRST !== "1");
    if (localFirst) {
      const localReply = await tryLocalWorkflowLlm(wf, promptText);
      if (localReply) return localReply;
    }
    try {
      const routed = await routerClient.route(
        {
          source: {
            surface: "even-g2-workflow",
            app: "even-caster",
            surfaceSessionId: `wf:${wf.id}`,
          },
          routing: {
            sessionPolicy: "ephemeral",
            workspace: process.env.POCKET_CLOUD_AGY_WORKSPACE || "android-server-cluster-setup",
            model: defaultModel,
            tier: "warm_fast",
            allowFastPath: false,
          },
          input: {
            modality: "text",
            text: promptText,
          },
          context: {
            extraSystemNotes: [
              wf.systemPrompt || "Reply in 1-3 crisp lines (plain text, zero markdown, <=38 chars per line preferred) for smart glasses.",
            ],
          },
          outputContract: {
            format: "glasses_hud",
            maxSentences: 3,
            maxChars: 220,
            allowMetaBlock: false,
          },
        },
        { timeoutMs: 15000 }
      );
      if (routed && routed.fastPath && (routed.reply || routed.summary)) {
        return String(routed.reply || routed.summary).trim();
      }
      if (routed && routed.runId) {
        const out = await routerClient.streamRun(routed.runId, { timeoutMs: 25000 });
        if (out && out.text) return String(out.text).trim();
      }
    } catch {
      // Fall back to localAi when Context Router is unavailable
    }

    if (!localFirst) {
      const localReply = await tryLocalWorkflowLlm(wf, promptText);
      if (localReply) return localReply;
    }
    return "";
  }

  async function executeVoiceCommand(cmd, transcript) {
    const stopActiveVideo = (restoreScene = false) => {
      const cur = store && typeof store.getSnapshot === "function" ? store.getSnapshot().activeScene : null;
      const isVidScene = Boolean(cur && (cur.channel === "video" || String(cur.source || "").startsWith("video:")));
      if (
        videoCaster &&
        ((typeof videoCaster.getPublicState === "function" && videoCaster.getPublicState().streaming) || isVidScene)
      ) {
        videoCaster.stopStream({ restoreScene });
      }
    };
    if (cmd.kind === "screen_off") {
      stopActiveVideo(true);
      return { ok: true, command: "screen_off", transcript, ...store.setScreenOff(true, "voice") };
    }
    if (cmd.kind === "screen_on") {
      return { ok: true, command: "screen_on", transcript, ...store.setScreenOff(false, "voice") };
    }
    if (cmd.kind === "clear") {
      stopActiveVideo();
      return { ok: true, command: "clear", transcript, ...displayCard({ clear: true, source: "voice:clear" }) };
    }
    if (cmd.kind === "idle_timeout") {
      return {
        ok: true,
        command: "idle_timeout",
        transcript,
        ...(typeof store.setIdleTimeout === "function"
          ? store.setIdleTimeout(cmd.seconds, "voice")
          : { idleTimeoutSec: cmd.seconds }),
      };
    }
    if (cmd.kind === "activate") {
      stopActiveVideo();
      return { command: "activate", transcript, ...activateWorkflow(cmd.workflowId) };
    }
    return { ok: false, error: "Unsupported voice command" };
  }

  async function processTranscriptForWorkflow(transcript) {
    const clean = String(transcript || "").trim();
    if (!clean || clean.length < 2) {
      return { ok: true, ignored: true, reason: "empty" };
    }

    const cmd = detectWorkflowVoiceCommand(clean);
    if (cmd) {
      return await executeVoiceCommand(cmd, clean);
    }

    // Immediate fullscreen / shrink toggle on an active G2 camera stream regardless of active workflow
    const videoPub = videoCaster && typeof videoCaster.getPublicState === "function" ? videoCaster.getPublicState() : null;
    if (videoPub && videoPub.streaming) {
      const sizeCand = parseVideoVoiceCandidate(clean, { streaming: true });
      if (sizeCand && (sizeCand.kind === "fullscreen" || sizeCand.kind === "shrink")) {
        const vidCmd = await resolveVideoVoiceCommand(videoCaster, clean).catch(() => null);
        if (vidCmd && vidCmd.reply) {
          return {
            ok: Boolean(vidCmd.ok !== false),
            command: `video_${vidCmd.kind}`,
            workflowId: getActiveWorkflow().id,
            transcript: clean,
            reply: vidCmd.reply,
            fullscreen: Boolean(vidCmd.fullscreen),
            scene: store.getSnapshot().activeScene,
          };
        }
      }
    }

    const wf = getActiveWorkflow();
    if (wf.id !== "call" && videoCaster) {
      const vidCmd = await resolveVideoVoiceCommand(videoCaster, clean).catch(() => null);
      if (vidCmd && vidCmd.reply) {
        return {
          ok: Boolean(vidCmd.ok !== false),
          command: `video_${vidCmd.kind}`,
          workflowId: wf.id,
          transcript: clean,
          reply: vidCmd.reply,
          scene: store.getSnapshot().activeScene,
        };
      }
    }

    if (wf.id === "call") {
      if (pocketCallBridge) {
        return await pocketCallBridge.sendTextTurn({ text: clean });
      }
      if (videoCaster) {
        const vidCmd = await resolveVideoVoiceCommand(videoCaster, clean).catch(() => null);
        if (vidCmd && vidCmd.reply) {
          return {
            ok: Boolean(vidCmd.ok !== false),
            command: `video_${vidCmd.kind}`,
            workflowId: wf.id,
            transcript: clean,
            reply: vidCmd.reply,
            scene: store.getSnapshot().activeScene,
          };
        }
      }
      return { ok: false, statusCode: 503, error: "Pocket Call bridge unavailable" };
    }

    // Direct "Polly, ..." wake in ambient or passive workflow answers directly
    const directWakeMatch = clean.match(/^polly[\s,]+(.+)/i);
    if ((wf.mode === "ambient" || wf.mode === "passive") && directWakeMatch && pocketCallBridge) {
      const res = await pocketCallBridge.sendTextTurn({ text: clean });
      const replyText = res && (res.reply || res.text || res.assistantText);
      if (replyText) {
        displayCard({
          title: "Polly",
          text: String(replyText),
          ttlSec: wf.ttlSec || 25,
          source: `workflow:${wf.id}:polly`,
        });
      }
      return { ok: true, directPolly: true, transcript: clean, ...res };
    }

    if (wf.mode === "passive") {
      return { ok: true, ignored: true, reason: "passive_canvas", transcript: clean };
    }

    if (wf.mode === "ambient") {
      const cutoff = Date.now() - AMBIENT_WINDOW_MS;
      while (ambientHistory.length && ambientHistory[0].ts < cutoff) {
        ambientHistory.shift();
      }
      ambientHistory.push({ ts: Date.now(), text: clean });
      if (ambientHistory.length > MAX_AMBIENT_HISTORY) {
        ambientHistory.shift();
      }

      const wordCount = clean.split(/\s+/).filter(Boolean).length;
      const isQuestion = QUESTION_START_RE.test(clean);
      if (TRIVIAL_FILLER_RE.test(clean) || (wordCount < 3 && !isQuestion)) {
        return { ok: true, silent: true, reason: "filler_filtered", workflowId: wf.id, transcript: clean };
      }

      const now = Date.now();
      if (!isQuestion && minPopupGapMs > 0 && lastPopupAt > 0 && now - lastPopupAt < minPopupGapMs) {
        return { ok: true, silent: true, reason: "cooldown", workflowId: wf.id, transcript: clean };
      }

      const querySeed = ambientHistory
        .slice(-2)
        .map((e) => e.text)
        .join(" ")
        .slice(0, 260);
      const kgRes = await queryKnowledgeGraph(querySeed, { tokenBudget: 650, timeoutMs: 2200 });

      const contextLines = ambientHistory.map((e) => `- ${e.text}`).join("\n");
      const recentTipLines = recentTips
        .filter((t) => t.sessionEpoch === ambientSessionEpoch && now - new Date(t.ts).getTime() < dedupeWindowMs)
        .slice(0, 4)
        .map((t) => `- ${t.tip.replace(/\n/g, " / ")}`)
        .join("\n");

      const prompt = [
        wf.systemPrompt || BUILTIN_WORKFLOWS[1].systemPrompt,
        "",
        "Retrieved Knowledge Graph Context:",
        kgRes.contextText || "(none — no matching Knowledge Graph entities found)",
        "",
        ...(recentTipLines ? ["Recently Displayed Pop-Ups (do NOT repeat these):", recentTipLines, ""] : []),
        "Recent conversation snippets:",
        contextLines,
        "",
        "Output ONLY the exact word SILENT unless a 1-3 line glasses pop-up adds high-signal value right now.",
      ].join("\n");

      const rawReply = await callWorkflowLlm(wf, prompt);
      const reply = stripMarkdownForGlasses(rawReply);
      if (!reply || /^(?:SILENT|NONE|NO_TIP|NOTHING)\b/i.test(reply)) {
        return {
          ok: true,
          silent: true,
          workflowId: wf.id,
          transcript: clean,
          kgNodeCount: kgRes.nodes.length,
        };
      }

      // Anti-spam semantic/token dedupe within dedupeWindowMs for active session
      const isDup = recentTips.some((prev) => {
        if (prev.sessionEpoch !== ambientSessionEpoch) return false;
        const ageMs = now - new Date(prev.ts).getTime();
        if (ageMs > dedupeWindowMs) return false;
        return jaccardSimilarity(prev.tip, reply) >= 0.55;
      });
      if (isDup) {
        return {
          ok: true,
          silent: true,
          reason: "duplicate_tip",
          workflowId: wf.id,
          transcript: clean,
        };
      }

      lastPopupAt = now;
      const popupTitle = kgRes.sourceTag || wf.name;
      const cardRes = displayCard({
        title: popupTitle,
        text: reply,
        ttlSec: wf.ttlSec || 20,
        source: `workflow:${wf.id}`,
      });
      const tipEntry = {
        id: makeId("tip"),
        ts: new Date(now).toISOString(),
        sessionEpoch: ambientSessionEpoch,
        workflowId: wf.id,
        transcript: clean,
        tip: reply,
        sourceTag: popupTitle,
        kgNodeCount: kgRes.nodes.length,
        kgLabels: kgRes.nodes.slice(0, 4).map((n) => n.label || n.id).filter(Boolean),
      };
      recentTips.unshift(tipEntry);
      if (recentTips.length > MAX_RECENT_TIPS) recentTips.length = MAX_RECENT_TIPS;
      onWorkflowChange("workflow_tip", { tip: tipEntry, state: getPublicState() });
      return {
        ok: true,
        workflowId: wf.id,
        transcript: clean,
        tip: reply,
        sourceTag: popupTitle,
        kgNodeCount: kgRes.nodes.length,
        scene: cardRes.scene,
      };
    }

    // Custom direct workflow
    const prompt = [
      wf.systemPrompt || `Run workflow '${wf.name}'. Reply in 1-3 crisp lines for smart glasses.`,
      "",
      `User said: ${clean}`,
    ].join("\n");
    const rawReply = await callWorkflowLlm(wf, prompt);
    const reply = stripMarkdownForGlasses(rawReply) || "Done.";
    const cardRes = displayCard({
      title: wf.name,
      text: reply,
      ttlSec: wf.ttlSec || 0,
      source: `workflow:${wf.id}`,
    });
    return { ok: true, workflowId: wf.id, transcript: clean, reply, scene: cardRes.scene };
  }

  async function handleVoiceAudio(pcmBuffer, { sampleRate = 16000 } = {}) {
    if (!pcmBuffer || !pcmBuffer.length) {
      return { ok: false, statusCode: 400, error: "Empty audio payload" };
    }
    const wf = getActiveWorkflow();
    if (wf.id === "call") {
      if (!pocketCallBridge) {
        return { ok: false, statusCode: 503, error: "Pocket Call bridge unavailable" };
      }
      return await pocketCallBridge.sendAudioTurn(pcmBuffer, { sampleRate });
    }
    const stt = await transcribeAudio(pcmBuffer, sampleRate);
    if (!stt || !stt.ok || !stt.transcript) {
      return {
        ok: true,
        ignored: true,
        reason: (stt && stt.error) || "no_speech",
        workflowId: wf.id,
      };
    }
    return await processTranscriptForWorkflow(stt.transcript);
  }

  async function handleVoiceText(text) {
    const clean = String(text || "").trim();
    if (!clean) {
      return { ok: false, statusCode: 400, error: "Missing text" };
    }
    return await processTranscriptForWorkflow(clean);
  }

  loadCustomWorkflows();

  return {
    BUILTIN_WORKFLOWS,
    getActiveWorkflowId,
    getActiveWorkflow,
    getWorkflow,
    listWorkflows,
    getPublicState,
    displayCard,
    renderActiveWorkflow,
    activateWorkflow,
    registerWorkflow,
    deleteWorkflow,
    detectWorkflowVoiceCommand,
    queryKnowledgeGraph,
    handleVoiceAudio,
    handleVoiceText,
  };
}

module.exports = {
  BUILTIN_WORKFLOWS,
  slugifyId,
  createWorkflowEngine,
};
