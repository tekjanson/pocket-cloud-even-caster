"use strict";

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { loadShared } = require("./lib/shared-loader");
const { createHudStore } = require("./lib/hud-store");
const { compileScene } = require("./lib/hud-compiler");
const { createTelemetry } = require("./lib/telemetry");
const { createWaymarkClient, slugify } = require("./lib/waymark-client");
const palaceDistiller = require("./lib/palace-distiller");
const { createAgyComms } = require("./lib/agy-comms");
const { createActionRunner } = require("./lib/action-runner");
const { createAgyHudBridge } = require("./lib/agy-hud-bridge");
const { createEvenAiGateway } = require("./lib/even-ai-gateway");
const { createHudDispatcher } = require("./lib/hud-bus");
const { createPocketCallBridge } = require("./lib/pocket-call-bridge");
const { createWorkflowEngine } = require("./lib/workflow-engine");
const { createVideoCaster } = require("./lib/video-caster");
const { createRtmpIngest, decodeH264ToJpeg } = require("./lib/rtmp-ingest");
const { createCaptureStore } = require("./lib/capture-store");
const { createShutterConfig, resolveShutterVoiceCommand } = require("./lib/shutter-config");

const appKit = loadShared("app-kit");
const eventBus = loadShared("event-bus");
const commandBus = loadShared("command-bus");

const PUBLIC_DIR = path.join(__dirname, "public");
const EVENHUB_DIST_DIR = path.join(__dirname, "evenhub", "dist");
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "1.0.0";
  } catch {
    return "1.0.0";
  }
})();

function readRawBuffer(req, maxBytes = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        try { req.destroy(); } catch {}
        reject(Object.assign(new Error("Audio payload too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function createEvenCasterApp(opts = {}) {
  const port = opts.port !== undefined ? opts.port : parseInt(process.env.PORT || "4100", 10) || 4100;
  const basePath = appKit.normalizeBasePath(
    opts.basePath !== undefined ? opts.basePath : process.env.BASE_PATH || "/even-caster"
  );
  const nodeId = opts.nodeId || process.env.NODE_ID || os.hostname().replace(/\.local$/i, "");
  const clusterAgentUrl = opts.clusterAgentUrl || process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080";
  const homeHubUrl = opts.homeHubUrl || process.env.HOME_HUB_URL || "http://127.0.0.1:3100/home-hub";
  const soundCasterUrl = opts.soundCasterUrl || process.env.SOUND_CASTER_URL || "http://127.0.0.1:3600/sound-caster";
  const mediaCasterUrl = opts.mediaCasterUrl || process.env.MEDIA_CASTER_URL || "http://127.0.0.1:3900/media-caster";
  const paperCasterUrl = opts.paperCasterUrl || process.env.PAPER_CASTER_URL || "http://127.0.0.1:4000/paper-caster";
  const pocketCallUrl = opts.pocketCallUrl || process.env.POCKET_CALL_URL || "http://127.0.0.1:4400/pocket-call";
  const defaultAgyModel = opts.defaultModel || process.env.HUD_AGY_MODEL || "gemini-helium-medium";
  const defaultEvenAiModel = opts.evenAiModel || process.env.EVEN_AI_MODEL || defaultAgyModel;

  const sseClients = new Map();

  let pocketCallBridge = null;
  let workflowEngine = null;
  let videoCaster = null;
  let rtmpIngest = null;
  let captureStore = null;
  let shutterConfig = null;
  let lastSyncedCallPaused = false;

  function withLiveContext(snapshot = store.getSnapshot()) {
    return {
      ...snapshot,
      touchInputEnabled: Boolean(snapshot.touchInputEnabled),
      workflows: workflowEngine ? workflowEngine.getPublicState() : null,
      video: videoCaster ? videoCaster.getPublicState() : null,
      rtmp: rtmpIngest ? rtmpIngest.getStatus() : null,
      captures: captureStore ? captureStore.list(24) : [],
      shutter: shutterConfig ? shutterConfig.get() : null,
      call: pocketCallBridge ? pocketCallBridge.getPublicState() : snapshot.call || null,
    };
  }

  function compileCurrentSnapshot(snapshot = store.getSnapshot()) {
    return compileScene(withLiveContext(snapshot));
  }

  function buildPublicState(snapshot) {
    const withCall = withLiveContext(snapshot);
    return {
      ...withCall,
      compiled: compileScene(withCall),
    };
  }

  function broadcastState(reason, snapshot) {
    if (!sseClients.size) return;
    const isVideoFrame = reason === "video_frame";
    let fastFrame = null;
    let fullFrame = null;

    for (const [client, meta] of Array.from(sseClients.entries())) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        if (isVideoFrame && meta && meta.fastVideo) {
          if (fastFrame === null) {
            const compiled = compileCurrentSnapshot(snapshot);
            const vid = videoCaster ? videoCaster.getPublicState() : null;
            const tiles = (compiled.imageUpdates || []).map((u) => ({
              containerID: u.containerID,
              containerName: u.containerName,
              key: u.key,
              changed: u.changed !== false,
              b64: u.changed === false ? null : Buffer.from(u.imageData || []).toString("base64"),
            }));
            fastFrame = `event: video_frame\ndata: ${JSON.stringify({
              sceneId: compiled.sceneId,
              sceneType: compiled.sceneType,
              fullscreen: Boolean(compiled.fullscreen),
              pauseIndicator: Boolean(compiled.pauseIndicator),
              screenOff: Boolean(compiled.screenOff),
              previewDataUrl: (compiled.visual && compiled.visual.dataUrl) || "",
              tiles,
              video: vid
                ? {
                    streaming: vid.streaming,
                    paused: vid.paused,
                    fullscreen: vid.fullscreen,
                    sourceId: vid.sourceId,
                    title: vid.title,
                    fps: vid.fps,
                    frameCount: vid.frameCount,
                  }
                : null,
            })}\n\n`;
          }
          client.write(fastFrame);
        } else {
          if (fullFrame === null) {
            const payload = JSON.stringify({ reason, state: buildPublicState(snapshot) });
            fullFrame = `event: state\ndata: ${payload}\n\n`;
          }
          client.write(fullFrame);
        }
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function broadcastCustomSse(eventName, data) {
    if (!sseClients.size) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data || {})}\n\n`;
    for (const client of Array.from(sseClients.keys())) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const store =
    opts.store ||
    createHudStore({
      dataDir: opts.dataDir || null,
      idleTimeoutSec: opts.idleTimeoutSec,
      idleFadeStepMs: opts.idleFadeStepMs,
      onChange: (reason, snapshot) => broadcastState(reason, snapshot),
    });

  const telemetry =
    opts.telemetry ||
    createTelemetry({
      clusterAgentUrl,
      homeHubUrl,
      basePath,
      clusterDir: opts.clusterDir || path.join(os.homedir(), ".cluster"),
      fetchFn: opts.fetchFn || null,
    });

  const waymarkClient =
    opts.waymarkClient ||
    createWaymarkClient({
      dataDir: opts.dataDir || null,
      oauthTokenPath: opts.oauthTokenPath || null,
      fetchFn: opts.fetchFn || null,
    });

  const agyComms =
    opts.agyComms ||
    createAgyComms({
      clusterAgentUrl,
      defaultModel: defaultAgyModel,
      store,
      waymarkClient,
      fetchFn: opts.fetchFn || null,
      disablePollers: Boolean(opts.disablePollers || opts.disableMqtt),
      isQuietWorkflow: () =>
        Boolean(workflowEngine && (workflowEngine.getActiveWorkflowId() === "call" || workflowEngine.getActiveWorkflowId() === "copilot")),
    });

  let agyBridge = null;
  let pollyPushInFlight = false;
  let lastPollyPushAt = 0;

  captureStore = createCaptureStore({
    dataDir: opts.dataDir || null,
    basePath,
  });

  shutterConfig = createShutterConfig({
    dataDir: opts.dataDir || null,
  });

  function extractAiSummary(visionOut) {
    if (!visionOut || typeof visionOut !== "object") return "";
    const obs = visionOut.observation && typeof visionOut.observation === "object" ? visionOut.observation : null;
    const raw =
      (obs && (obs.summary || obs.description || obs.text)) ||
      visionOut.summary ||
      visionOut.description ||
      visionOut.text ||
      "";
    return String(raw || "").trim();
  }

  async function triggerAgyForCapture(cap, jpegBuf, { promptOverride = "", labelOverride = "", force = false } = {}) {
    if (!cap || !jpegBuf || !shutterConfig) return { ok: false, skipped: true, reason: "missing_capture" };
    const cfg = shutterConfig.get();
    if (!force && (!cfg.enabled || !cfg.autoStartAgy)) {
      return { ok: false, skipped: true, reason: "disabled" };
    }
    const isNodeTestRunner = Boolean(process.env.NODE_TEST_CONTEXT || process.execArgv.includes("--test"));
    if (isNodeTestRunner && !opts.fetchFn && !opts.clusterAgentUrl) {
      return { ok: false, skipped: true, reason: "test_unmocked_agy_guard" };
    }
    const doFetch = opts.fetchFn || global.fetch;
    if (typeof doFetch !== "function") {
      return { ok: false, error: "fetch unavailable" };
    }
    const cleanAgentUrl = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
    const prompt = promptOverride ? shutterConfig.buildPrompt(cap, promptOverride) : shutterConfig.buildPrompt(cap);
    const label = String(labelOverride || cfg.label || "Shutter").trim() || "Shutter";
    const headers = { "Content-Type": "application/json" };
    const tok = appKit.resolveClusterToken();
    if (tok) headers["X-Cluster-Token"] = tok;

    try {
      const res = await doFetch(`${cleanAgentUrl}/api/agy/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          prompt,
          images: [{ name: `${cap.id}.jpg`, type: "image/jpeg", data: jpegBuf.toString("base64") }],
          sessionId: null,
          useDefaultSession: cfg.sessionPolicy === "default",
          workspace: cfg.workspace || "android-server-cluster-setup",
          mode: cfg.mode || "auto",
          source: "even-caster:shutter",
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res || !res.ok || data.ok === false) {
        const errMsg = (data && (data.error || data.message)) || `AGY HTTP ${res ? res.status : 0}`;
        captureStore.updateMeta(cap.id, { agyError: String(errMsg) });
        broadcastCustomSse("capture_agy_error", { captureId: cap.id, error: errMsg });
        broadcastState("capture_agy_error", store.getSnapshot());
        return { ok: false, error: errMsg };
      }
      const patch = {
        agySessionId: String(data.sessionId || ""),
        agyRunId: String(data.runId || ""),
        agyPromptLabel: label,
        agyStartedAt: new Date().toISOString(),
        agyError: "",
      };
      const updated = captureStore.updateMeta(cap.id, patch) || cap;
      if (bus && typeof bus.publish === "function") {
        try {
          bus.publish("camera.capture.agy_started", { captureId: cap.id, ...patch });
        } catch {}
      }
      store.pushToast({
        title: "AGY Session Started",
        body: label.slice(0, 80),
        ttlMs: 5000,
      });
      broadcastCustomSse("capture_agy_started", { captureId: cap.id, ...patch });
      broadcastState("capture_agy_started", store.getSnapshot());
      return { ok: true, capture: updated, agy: data };
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      captureStore.updateMeta(cap.id, { agyError: errMsg });
      broadcastCustomSse("capture_agy_error", { captureId: cap.id, error: errMsg });
      return { ok: false, error: errMsg };
    }
  }

  function finalizeSavedCapture(
    jpegBuf,
    { trigger = "api", sourceType = "sjcam-camera", sourceLabel = "sjcam-c300", note = "", runAgy = null } = {}
  ) {
    const cap = captureStore.saveCapture(jpegBuf, { trigger, sourceType, sourceLabel, note });
    if (bus && typeof bus.publish === "function") {
      try {
        bus.publish("camera.capture.saved", { ...cap });
      } catch {}
    }
    store.pushToast({
      title: /^ble-shutter/i.test(String(trigger || "")) ? "Shutter Captured" : "SJCAM Captured",
      body: /^ble-shutter/i.test(String(trigger || ""))
        ? "AB Shutter3 photo saved for AI & G2"
        : trigger === "c300-button"
          ? "Camera button photo saved for AI & G2"
          : "Photo saved for AI & G2",
      ttlMs: 5000,
    });
    broadcastState("capture_saved", store.getSnapshot());

    if (pocketCallBridge && typeof pocketCallBridge.proxyVision === "function") {
      pocketCallBridge
        .proxyVision("frame", {
          imageBase64: jpegBuf.toString("base64"),
          mimeType: "image/jpeg",
          sourceType,
          sourceLabel,
          cacheOnly: true,
        })
        .catch(() => {});
    }

    const isShutterTrigger = /^(ble-shutter|c300-button|echo-button|shutter)/i.test(String(trigger || ""));
    if (runAgy === true || (runAgy !== false && isShutterTrigger)) {
      triggerAgyForCapture(cap, jpegBuf).catch(() => {});
      const cfg = shutterConfig.get();
      if (cfg.castToG2 && videoCaster && typeof videoCaster.startStream === "function") {
        const cleanBase = String(basePath || "/even-caster").replace(/\/+$/, "");
        const imgUrl = `http://127.0.0.1:${port || 4100}${cleanBase}/api/captures/${encodeURIComponent(cap.id)}.jpg`;
        videoCaster
          .startStream({
            url: imgUrl,
            title: cfg.label || "Shutter Capture",
            subtitle: cap.capturedAt ? cap.capturedAt.slice(11, 19) : "Snapshot",
            streamType: "snapshot",
            intervalMs: 4000,
          })
          .catch(() => {});
      }
    }

    if (pocketCallBridge && typeof pocketCallBridge.proxyVision === "function") {
      pocketCallBridge
        .proxyVision("describe", {
          imageBase64: jpegBuf.toString("base64"),
          mimeType: "image/jpeg",
          sourceType,
          sourceLabel,
        })
        .then((desc) => {
          const aiSummary = extractAiSummary(desc);
          if (aiSummary) {
            captureStore.updateMeta(cap.id, { aiSummary });
            broadcastState("capture_analyzed", store.getSnapshot());
          }
        })
        .catch(() => {});
    }
    return cap;
  }

  rtmpIngest = createRtmpIngest({
    dataDir: opts.dataDir || null,
    disableRtmpIngest: Boolean(
      opts.disableRtmpIngest !== undefined ? opts.disableRtmpIngest : opts.disablePollers || opts.disableMqtt
    ),
    port: opts.rtmpPort,
    ffmpegBin: opts.ffmpegBin || null,
    onChange: (reason) => broadcastState(reason, store.getSnapshot()),
    onFrame: (jpegBuf) => {
      if (!rtmpIngest || !pocketCallBridge || pollyPushInFlight) return;
      const st = rtmpIngest.getStatus();
      if (!st.pushToPolly) return;
      const now = Date.now();
      if (now - lastPollyPushAt < st.pollyIntervalMs) return;
      pollyPushInFlight = true;
      lastPollyPushAt = now;
      pocketCallBridge
        .proxyVision("frame", {
          imageBase64: jpegBuf.toString("base64"),
          mimeType: "image/jpeg",
          sourceType: "sjcam-camera",
          sourceLabel: "sjcam-c300",
          cacheOnly: true,
        })
        .catch(() => {})
        .finally(() => {
          pollyPushInFlight = false;
        });
    },
    logger: (msg) => console.log(msg),
  });

  videoCaster = createVideoCaster({
    store,
    frigateUrl: opts.frigateUrl || null,
    homeHubUrl,
    droneCasterUrl: opts.droneCasterUrl,
    rtmpIngest,
    selfBaseUrl: `http://127.0.0.1:${port || 4100}${basePath}`,
    dataDir: opts.dataDir || null,
    fetchFn: opts.fetchFn || null,
    encodeFrameFn: opts.encodeVideoFrame || null,
    onChange: (reason) => broadcastState(reason, store.getSnapshot()),
    onStopRestore: () => {
      if (workflowEngine) workflowEngine.renderActiveWorkflow();
    },
    logger: (msg) => console.log(msg),
  });

  const actionRunner = createActionRunner({
    store,
    telemetry,
    waymarkClient,
    palaceDistiller,
    agyComms,
    videoCaster,
    homeHubUrl,
    soundCasterUrl,
    mediaCasterUrl,
    paperCasterUrl,
    pocketCallUrl,
    fetchFn: opts.fetchFn || null,
    onPromptAgy: (prompt) => (agyBridge ? agyBridge.askPrompt(prompt, { source: "glasses-menu" }) : null),
  });

  pocketCallBridge =
    opts.pocketCallBridge ||
    createPocketCallBridge({
      store,
      pocketCallUrl,
      fetchFn: opts.fetchFn || null,
      disablePollers: Boolean(
        opts.disableCallBridge !== undefined ? opts.disableCallBridge : opts.disablePollers || opts.disableMqtt
      ),
      shouldRenderToHud: () =>
        !(videoCaster && videoCaster.getPublicState().streaming) &&
        (!workflowEngine || workflowEngine.getActiveWorkflowId() === "call"),
      onCallChange: (reason, callState) => {
        if (callState && typeof callState.listeningPaused === "boolean") {
          const nextPaused = Boolean(callState.listeningPaused);
          if (nextPaused !== lastSyncedCallPaused) {
            lastSyncedCallPaused = nextPaused;
            if (videoCaster && typeof videoCaster.setPaused === "function" && videoCaster.getPublicState().streaming) {
              const curVidPaused = Boolean(videoCaster.getPublicState().paused);
              if (curVidPaused !== nextPaused) {
                videoCaster.setPaused(nextPaused);
              }
            }
          }
        }
        broadcastState(reason, store.getSnapshot());
      },
      onCustomEvent: (evName, payload) => {
        if (evName === "open_menu") {
          store.pushScene(actionRunner.buildQuickMenuScene());
          return;
        }
        if (evName === "workflow_switch" && payload && payload.workflowId && workflowEngine) {
          try {
            workflowEngine.activateWorkflow(payload.workflowId);
          } catch {}
          return;
        }
        if (evName === "display_card" && workflowEngine) {
          workflowEngine.displayCard(payload || {});
          return;
        }
        if (evName === "create_workflow" && workflowEngine) {
          try {
            workflowEngine.registerWorkflow(payload || {});
          } catch {}
          return;
        }
        broadcastCustomSse(evName, payload);
      },
    });
  actionRunner.setPocketCallBridge(pocketCallBridge);
  if (typeof store.setBusyCheck === "function") {
    store.setBusyCheck(() => {
      const c = pocketCallBridge ? pocketCallBridge.getPublicState() : null;
      if (!c) return false;
      return Boolean(c.streamingText) || c.state === "transcribing" || c.state === "thinking" || c.state === "speaking";
    });
  }

  const localAi =
    opts.localAi !== undefined
      ? opts.localAi
      : process.env.LOCAL_AI_URL
        ? appKit.createLocalAiClient({ ollamaUrl: process.env.LOCAL_AI_URL })
        : null;

  agyBridge = createAgyHudBridge({
    store,
    actionRunner,
    videoCaster,
    shutterConfig,
    clusterAgentUrl,
    whisperUrl: opts.whisperUrl !== undefined ? opts.whisperUrl : process.env.WHISPER_URL,
    defaultModel: defaultAgyModel,
    localPort: port || 4100,
    basePath,
    dataDir: opts.dataDir || null,
    fetchFn: opts.fetchFn || null,
  });

  workflowEngine =
    opts.workflowEngine ||
    createWorkflowEngine({
      store,
      pocketCallBridge,
      agyBridge,
      videoCaster,
      clusterAgentUrl,
      kgUrl: opts.kgUrl || process.env.KG_URL || `${clusterAgentUrl.replace(/\/+$/, "")}/knowledge-graph`,
      defaultModel: opts.workflowModel || process.env.HUD_INGEST_MODEL || "gemini-helium-low",
      localAi,
      dataDir: opts.dataDir || null,
      fetchFn: opts.fetchFn || null,
      llmFn: opts.workflowLlmFn || null,
      transcribeFn: opts.workflowTranscribeFn || null,
      kgQueryFn: opts.workflowKgQueryFn || null,
      dedupeWindowMs: opts.dedupeWindowMs,
      minPopupGapMs: opts.minPopupGapMs,
      onWorkflowChange: (reason, wfState) => {
        broadcastState(reason, store.getSnapshot());
        if (reason === "workflow_tip" && wfState && wfState.tip) {
          broadcastCustomSse("workflow_tip", wfState.tip);
        }
      },
    });

  // Always boot cleanly into the active voice workflow (never stale list menus or persisted camera feeds)
  const bootScene = store.getSnapshot().activeScene;
  if (
    bootScene &&
    (bootScene.source === "boot" ||
      bootScene.type === "list" ||
      bootScene.type === "visual" ||
      String(bootScene.source || "").startsWith("video:") ||
      bootScene.channel === "video" ||
      bootScene.channel === "drone" ||
      bootScene.source === "preset:home-menu" ||
      bootScene.source === "preset:quick-menu")
  ) {
    workflowEngine.renderActiveWorkflow();
  }

  const evenAi =
    opts.evenAi ||
    createEvenAiGateway({
      clusterAgentUrl,
      defaultModel: defaultEvenAiModel,
      store,
      videoCaster,
      shutterConfig,
      fetchFn: opts.fetchFn || null,
      keepaliveIntervalMs: opts.evenAiKeepaliveMs,
      softTimeoutMs: opts.evenAiSoftTimeoutMs,
      responseTimeoutMs: opts.evenAiTimeoutMs,
      backgroundTimeoutMs: opts.evenAiBackgroundTimeoutMs,
      sessionTtlMs: opts.evenAiSessionTtlMs,
    });

  const disableMqtt = Boolean(opts.disableMqtt || process.env.DISABLE_MQTT === "1");
  const bus = disableMqtt
    ? null
    : opts.bus ||
      eventBus.createBusClient({
        app: "even-caster",
        instanceId: nodeId,
        nodeId,
        version: PKG_VERSION,
        url: `http://127.0.0.1:${port}${basePath}/`,
        capabilities: ["even-caster", "even-g2-hud", "agy-hud", "mental-palace"],
        primaryHost: process.env.MQTT_HOST || undefined,
        fallbackHost: process.env.MQTT_FALLBACK_HOST || undefined,
        port: parseInt(process.env.MQTT_PORT || "1883", 10) || 1883,
        clusterAgentUrl,
        clusterToken: process.env.CLUSTER_TOKEN || "",
        autoDiscover: opts.autoDiscover !== false,
      });

  const hudDispatcher = createHudDispatcher({ store, actionRunner, videoCaster });
  if (bus) {
    hudDispatcher.attachBus(bus, { skipOnCommand: true });
  }
  if (bus && typeof agyComms.attachBus === "function") {
    agyComms.attachBus(bus);
  }

  const cmdProvider = commandBus.createCommandProvider({
    bus,
    app: "even-caster",
    instanceId: nodeId,
    version: PKG_VERSION,
    httpBaseUrl: `http://127.0.0.1:${port}${basePath}`,
    log: (msg) => console.log(msg),
    actions: [
      {
        id: "hud.dashboard",
        domain: "hud",
        scope: "even-caster",
        action: "dashboard",
        title: "Show dashboard on Even G2 HUD",
        description: "Push a dashboard or scene view onto the Even Realities G2 glasses HUD",
        safetyLevel: "safe",
        privacyMin: "private",
        aliases: ["hud dashboard", "glasses dashboard"],
        paramsSchema: { type: "object", properties: { channel: { type: "string" }, title: { type: "string" } } },
        handler: async (params) => {
          const res = await hudDispatcher.handlePush({ ...params, kind: "dashboard" }, { transport: "command_bus" });
          return { ...res, summary: "Updated Even G2 dashboard HUD" };
        },
      },
      {
        id: "hud.card",
        domain: "hud",
        scope: "even-caster",
        action: "card",
        title: "Show card on Even G2 HUD",
        description: "Push a structured text card onto the Even Realities G2 glasses HUD",
        safetyLevel: "safe",
        privacyMin: "private",
        aliases: ["hud card", "glasses card"],
        paramsSchema: {
          type: "object",
          properties: { title: { type: "string" }, lines: { type: "array" }, body: { type: "string" } },
        },
        handler: async (params) => {
          const res = await hudDispatcher.handlePush({ ...params, kind: "card" }, { transport: "command_bus" });
          return { ...res, summary: `Displayed HUD card${params.title ? `: ${params.title}` : ""}` };
        },
      },
      {
        id: "hud.toast",
        domain: "hud",
        scope: "even-caster",
        action: "toast",
        title: "Show toast on Even G2 HUD",
        description: "Display a transient toast alert on the Even Realities G2 glasses HUD",
        safetyLevel: "safe",
        privacyMin: "private",
        aliases: ["hud toast", "glasses toast"],
        paramsSchema: {
          type: "object",
          properties: { title: { type: "string" }, body: { type: "string" }, priority: { type: "string" } },
        },
        handler: async (params) => {
          const res = await hudDispatcher.handlePush({ ...params, kind: "toast" }, { transport: "command_bus" });
          return { ...res, summary: `Displayed HUD toast${params.title ? `: ${params.title}` : ""}` };
        },
      },
      {
        id: "hud.clear",
        domain: "hud",
        scope: "even-caster",
        action: "clear",
        title: "Clear Even G2 HUD",
        description: "Clear active HUD cards/toasts on the Even Realities G2 glasses",
        safetyLevel: "safe",
        privacyMin: "private",
        aliases: ["clear hud", "clear glasses"],
        paramsSchema: { type: "object", properties: {} },
        handler: async (params) => {
          const res = await hudDispatcher.handlePush({ ...params, kind: "clear" }, { transport: "command_bus" });
          return { ...res, summary: "Cleared Even G2 HUD" };
        },
      },
      {
        id: "hud.video_stream",
        domain: "hud",
        scope: "even-caster",
        action: "video_stream",
        title: "Stream video camera or URL to Even G2",
        description: "Start, stop, snap, or list live video streams (Frigate cameras, Drone FPV, or custom MJPEG/JPEG URLs) on Even G2",
        safetyLevel: "safe",
        privacyMin: "private",
        aliases: ["stream camera to glasses", "show camera on g2", "cast video to g2", "stop g2 video"],
        paramsSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["start", "stop", "snap", "list", "fullscreen", "shrink"] },
            sourceId: { type: "string" },
            url: { type: "string" },
            title: { type: "string" },
            fullscreen: { type: "boolean" },
          },
        },
        handler: async (params) => {
          const act = String((params && params.action) || "start").toLowerCase();
          if (act === "list") {
            const sources = await videoCaster.listSources({ refresh: true });
            return { ok: true, sources, summary: `${sources.length} video source(s) available` };
          }
          if (act === "stop") {
            const out = videoCaster.stopStream(params || {});
            return { ...out, summary: "Stopped Even G2 video stream" };
          }
          if (act === "fullscreen") {
            const out = await videoCaster.setFullscreen(true);
            return { ...out, summary: "Expanded Even G2 camera to full screen" };
          }
          if (act === "shrink") {
            const out = await videoCaster.setFullscreen(false);
            return { ...out, summary: "Shrunk Even G2 camera back down" };
          }
          if (act === "snap") {
            const out = await videoCaster.snapStream(params || {});
            return { ...out, summary: `Snapped frame to Even G2 (${out.title || "stream"})` };
          }
          const out = await videoCaster.startStream(params || {});
          return { ...out, summary: `Streaming ${(out.video && out.video.title) || "video"} to Even G2` };
        },
      },
    ],
  });

  const handleStatic = appKit.createStaticHandler({
    publicDir: PUBLIC_DIR,
    appDir: __dirname,
    basePath,
    cacheControl: "no-cache",
  });

  const handleEvenHubStatic = appKit.createStaticHandler({
    publicDir: EVENHUB_DIST_DIR,
    appDir: __dirname,
    basePath: `${basePath}/evenhub`,
    cacheControl: "no-store",
  });

  const ssePingInterval = setInterval(() => {
    for (const client of Array.from(sseClients.keys())) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(": ping\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, 20000);
  if (typeof ssePingInterval.unref === "function") ssePingInterval.unref();

  async function extractVoiceBuffer(req, urlObj) {
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    let pcmBuf = null;
    let sampleRate = parseInt(urlObj.searchParams.get("rate") || req.headers["x-sample-rate"] || "16000", 10) || 16000;
    let forceAgy = urlObj.searchParams.get("forceAgy") === "1";
    let transcript = "";
    let bodyMode = "";
    let bodySessionId = null;

    if (ct.includes("application/json")) {
      const body = await appKit.readJsonBody(req, 24 * 1024 * 1024);
      if (body.sampleRate) sampleRate = parseInt(body.sampleRate, 10) || sampleRate;
      if (body.forceAgy) forceAgy = true;
      if (body.audioBase64) pcmBuf = Buffer.from(String(body.audioBase64), "base64");
      if (typeof body.transcript === "string") transcript = body.transcript.trim();
      if (typeof body.mode === "string") bodyMode = body.mode.trim().toLowerCase();
      if (body.sessionId) bodySessionId = String(body.sessionId).trim();
    } else {
      pcmBuf = await readRawBuffer(req, 24 * 1024 * 1024);
    }
    return { pcmBuf, sampleRate, forceAgy, transcript, bodyMode, bodySessionId };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://127.0.0.1:${port || 4100}`);
      const rawPath = urlObj.pathname;

      if (basePath && (rawPath === "/" || rawPath === basePath)) {
        res.writeHead(302, { Location: `${basePath}/` });
        return res.end();
      }

      const p = appKit.stripBasePath(rawPath, basePath);
      const method = String(req.method || "GET").toUpperCase();

      if (p === "/api/health" && method === "GET") {
        const snap = store.getSnapshot();
        return appKit.sendJson(
          res,
          200,
          {
            ok: true,
            app: "even-caster",
            version: PKG_VERSION,
            port: server.address() ? server.address().port : port,
            basePath,
            nodeId,
            deviceConnected: Boolean(snap.deviceStatus && snap.deviceStatus.connected),
            profile: snap.profile,
            idleTimeoutSec: snap.idleTimeoutSec,
            idleFaded: Boolean(snap.idleFaded),
            scribeActive: Boolean(snap.scribe && snap.scribe.active),
            scribeMicSource: snap.scribe ? snap.scribe.micSource : "glasses",
            waymarkAvailable: waymarkClient.isAvailable(),
            defaultModel: defaultAgyModel,
          },
          { req }
        );
      }

      if (p === "/api/state" && method === "GET") {
        const snap = store.getSnapshot();
        return appKit.sendJson(res, 200, { ok: true, ...buildPublicState(snap) }, { req });
      }

      if (p === "/api/pairing" && method === "GET") {
        const pairing = telemetry.resolvePairingInfo(req);
        return appKit.sendJson(res, 200, pairing, { req });
      }

      if (p === "/api/hud/stream" && method === "GET") {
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
        sseClients.set(res, { fastVideo: urlObj.searchParams.get("fastVideo") === "1" });
        // Glasses app (re)opened or reconnected: never greet the wearer with a faded, blank HUD.
        if (urlObj.searchParams.get("wake") === "1" && typeof store.wakeFromIdle === "function") {
          store.wakeFromIdle("stream_connect");
          // Never leave a dead frozen camera scene on glasses connect when stream is inactive
          const cur = store.getSnapshot().activeScene;
          if (
            cur &&
            (cur.channel === "video" || cur.channel === "drone" || String(cur.source || "").startsWith("video:")) &&
            !videoCaster.getPublicState().streaming
          ) {
            workflowEngine.renderActiveWorkflow();
          }
          // A previous long-press exit leaves a blank scene + ended call; reopening must restore the live HUD.
          const curAfterVideo = store.getSnapshot().activeScene;
          if (!curAfterVideo || curAfterVideo.type === "blank") {
            await Promise.race([
              pocketCallBridge.startCall().catch(() => null),
              new Promise((r) => setTimeout(r, 2500)),
            ]);
            const after = store.getSnapshot().activeScene;
            if (!after || after.type === "blank") {
              try { await actionRunner.loadPreset("home-menu"); } catch {}
            }
          }
        }
        const snap = store.getSnapshot();
        res.write(`event: state\ndata: ${JSON.stringify({ reason: "init", state: buildPublicState(snap) })}\n\n`);
        req.on("close", () => {
          sseClients.delete(res);
        });
        return;
      }

      if (p === "/api/hud/push" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const out = await hudDispatcher.handlePush(body || {}, { transport: "http" });
        return appKit.sendJson(res, out.statusCode || 200, out, { req });
      }

      if (p === "/api/hud/channels" && method === "GET") {
        return appKit.sendJson(res, 200, { ok: true, channels: store.listChannels() }, { req });
      }

      const openChannelMatch = p.match(/^\/api\/hud\/channels\/([^/]+)\/open$/);
      if (openChannelMatch && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const chId = decodeURIComponent(openChannelMatch[1]);
        const opened = store.openChannel(chId, { wake: !body || body.wake !== false });
        if (!opened) {
          return appKit.sendJson(res, 404, { ok: false, error: `Unknown HUD channel '${chId}'` }, { req });
        }
        return appKit.sendJson(
          res,
          200,
          { ok: true, channel: opened.channel.id, scene: opened.scene, compiled: compileCurrentSnapshot() },
          { req }
        );
      }

      if (p === "/api/hud/scene" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const scene = store.pushScene(body || {});
        console.log(`[even-caster] scene=${scene.type} title=${JSON.stringify(scene.title)} source=${scene.source}`);
        const compiled = compileCurrentSnapshot();
        if (bus && typeof bus.emitEvent === "function") {
          bus.emitEvent("hud", "scene_updated", { data: { id: scene.id, type: scene.type, title: scene.title } });
        }
        return appKit.sendJson(res, 200, { ok: true, scene, compiled }, { req });
      }

      if (p === "/api/hud/toast" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const result = store.pushToast(body || {});
        return appKit.sendJson(res, 200, { ok: true, ...result }, { req });
      }

      if (p === "/api/hud/clear" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        if (videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const result = store.clearScene({ force: Boolean(body && body.force !== false), source: "api" });
        return appKit.sendJson(res, 200, { ok: true, ...result }, { req });
      }

      if (p === "/api/hud/back" && method === "POST") {
        const cur = store.getSnapshot().activeScene;
        const isVidScene = Boolean(cur && (cur.channel === "video" || String(cur.source || "").startsWith("video:")));
        if (videoCaster.getPublicState().streaming || isVidScene) {
          videoCaster.stopStream({ restoreScene: true });
          return appKit.sendJson(res, 200, { ok: true, stoppedVideo: true, scene: store.getSnapshot().activeScene }, { req });
        }
        const result = store.goBack();
        return appKit.sendJson(res, 200, { ok: true, ...result }, { req });
      }

      if (p === "/api/hud/restore" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const restored = store.restoreById(body && body.id);
        if (!restored) {
          return appKit.sendJson(res, 404, { ok: false, error: "Scene not found in history" }, { req });
        }
        return appKit.sendJson(res, 200, { ok: true, scene: restored }, { req });
      }

      if (p === "/api/hud/pin" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const scene = store.setPinned(body && body.pinned !== undefined ? body.pinned : body && body.pin);
        return appKit.sendJson(res, 200, { ok: true, scene }, { req });
      }

      if (p === "/api/hud/profile" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const profile = store.setProfile(body && body.profile);
        return appKit.sendJson(res, 200, { ok: true, profile }, { req });
      }

      if (p === "/api/hud/screen" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const snapBefore = store.getSnapshot();
        const targetOff =
          body && body.toggle === true
            ? !snapBefore.screenOff
            : body && (body.off !== undefined || body.screenOff !== undefined)
              ? Boolean(body.off !== undefined ? body.off : body.screenOff)
              : !snapBefore.screenOff;
        const curScene = snapBefore.activeScene;
        const isVidScene = Boolean(
          curScene && (curScene.channel === "video" || String(curScene.source || "").startsWith("video:"))
        );
        if (targetOff && (videoCaster.getPublicState().streaming || isVidScene)) {
          videoCaster.stopStream({ restoreScene: true });
        }
        const result = store.setScreenOff(targetOff, "api");
        return appKit.sendJson(res, 200, { ok: true, ...result, compiled: compileCurrentSnapshot() }, { req });
      }

      if (p === "/api/hud/idle" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        if (body && body.wake === true && typeof store.wakeFromIdle === "function") {
          store.wakeFromIdle("api");
        }
        if (body && (body.seconds !== undefined || body.idleTimeoutSec !== undefined) && typeof store.setIdleTimeout === "function") {
          const val = body.seconds !== undefined ? body.seconds : body.idleTimeoutSec;
          store.setIdleTimeout(val, "api");
        }
        const snap = store.getSnapshot();
        return appKit.sendJson(
          res,
          200,
          {
            ok: true,
            idleTimeoutSec: snap.idleTimeoutSec,
            idleFaded: Boolean(snap.idleFaded),
            idleFadeLevel: snap.idleFadeLevel || 0,
            compiled: compileCurrentSnapshot(snap),
          },
          { req }
        );
      }

      if (p === "/api/hud/display-mode" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const displayMode = store.setDisplayMode(body && body.mode);
        return appKit.sendJson(res, 200, { ok: true, displayMode, compiled: compileCurrentSnapshot() }, { req });
      }

      if (p === "/api/hud/preset" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const targetPreset = String((body && body.preset) || "").trim().toLowerCase();
        if (targetPreset !== "home-menu" && targetPreset !== "quick-menu" && videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const out = await actionRunner.loadPreset(body && body.preset);
        return appKit.sendJson(res, 200, { ok: true, ...out }, { req });
      }

      if (p === "/api/hud/input" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        console.log(`[even-caster] input kind=${body && body.kind}`);
        const out = await actionRunner.handleInput(body || {});
        if (out && out.exitApp === true && !(body && body.fromGlasses)) {
          broadcastCustomSse("app_exit", { reason: "hud_input_long_press", callId: out.callId || null });
        }
        const snap = store.getSnapshot();
        return appKit.sendJson(res, 200, { ok: true, ...out, ...buildPublicState(snap) }, { req });
      }

      if (p === "/api/hud/touch" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const touchInputEnabled = store.setTouchInputEnabled(Boolean(body && body.enabled));
        return appKit.sendJson(
          res,
          200,
          { ok: true, touchInputEnabled, compiled: compileCurrentSnapshot() },
          { req }
        );
      }

      // ---- G2 Floating Display & Voice Workflow Platform ----
      if (p === "/api/display" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        if (body && body.clear && videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const out = workflowEngine.displayCard(body || {});
        return appKit.sendJson(res, 200, { ...out, compiled: compileCurrentSnapshot() }, { req });
      }

      if (p === "/api/voice/audio" && method === "POST") {
        const { pcmBuf, sampleRate } = await extractVoiceBuffer(req, urlObj);
        const out = await workflowEngine.handleVoiceAudio(pcmBuf, { sampleRate });
        return appKit.sendJson(res, (out && out.status) || (out && out.statusCode) || (out && out.ok ? 200 : 422), out, { req });
      }

      if (p === "/api/voice/text" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await workflowEngine.handleVoiceText(body && body.text);
        return appKit.sendJson(res, (out && out.status) || (out && out.statusCode) || (out && out.ok ? 200 : 422), out, { req });
      }

      if (p === "/api/workflows" && method === "GET") {
        return appKit.sendJson(res, 200, { ok: true, ...workflowEngine.getPublicState() }, { req });
      }

      if (p === "/api/workflows" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = workflowEngine.registerWorkflow(body || {});
        return appKit.sendJson(res, 201, out, { req });
      }

      if (p === "/api/workflows/activate" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        if (videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const out = workflowEngine.activateWorkflow(body && (body.id || body.workflowId));
        return appKit.sendJson(res, 200, { ...out, compiled: compileCurrentSnapshot() }, { req });
      }

      const wfDelMatch = p.match(/^\/api\/workflows\/([^/]+)$/);
      if (wfDelMatch && method === "DELETE") {
        const out = workflowEngine.deleteWorkflow(decodeURIComponent(wfDelMatch[1]));
        return appKit.sendJson(res, 200, out, { req });
      }

      // ---- Unified Pocket Call Bridge & Vision Proxy ----
      if (p === "/api/call/state" && method === "GET") {
        const forceRefresh = urlObj.searchParams.get("refresh") === "1";
        if (forceRefresh) await pocketCallBridge.hydrate().catch(() => {});
        return appKit.sendJson(res, 200, { ok: true, call: pocketCallBridge.getPublicState() }, { req });
      }

      if (p === "/api/call/start" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await pocketCallBridge.startCall({ title: (body && body.title) || "" });
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/call/end" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const reason = (body && body.reason) || "api";
        if (videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const out = await pocketCallBridge.endCall({ reason });
        store.clearScene({ force: true, source: "call_ended" });
        if (body && body.exitApp === true) {
          broadcastCustomSse("app_exit", { reason, callId: out.callId || null });
        }
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/call/turn/audio" && method === "POST") {
        const { pcmBuf, sampleRate } = await extractVoiceBuffer(req, urlObj);
        const out = await pocketCallBridge.sendAudioTurn(pcmBuf, { sampleRate });
        return appKit.sendJson(res, out.status || (out.ok ? 200 : 422), out, { req });
      }

      if (p === "/api/call/turn/text" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await pocketCallBridge.sendTextTurn({ text: body && body.text });
        return appKit.sendJson(res, out.status || (out.ok ? 200 : 422), out, { req });
      }

      if (p === "/api/call/listening" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await pocketCallBridge.setListeningPaused({
          paused: body && body.paused !== undefined ? Boolean(body.paused) : undefined,
          trigger: (body && body.trigger) || "ui",
          playChime: Boolean(body && body.playChime),
        });
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/call/audio" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const cur = pocketCallBridge.getPublicState().audioEnabled;
        const next = body && body.enabled !== undefined ? Boolean(body.enabled) : !cur;
        const out = pocketCallBridge.setAudioEnabled(next);
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/call/tts" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await pocketCallBridge.synthesizeTtsWav({ text: body && body.text });
        if (!out.ok || !out.buffer) {
          return appKit.sendJson(res, out.status || 502, { ok: false, error: out.error || "TTS failed" }, { req });
        }
        res.writeHead(200, {
          "Content-Type": out.contentType || "audio/wav",
          "Content-Length": String(out.buffer.length),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(out.buffer);
      }

      if (p === "/api/call/view" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const view = (body && body.view) || "transcript";
        if (view !== "menu" && videoCaster.getPublicState().streaming) {
          videoCaster.stopStream({ restoreScene: false });
        }
        const scene = view === "menu" ? store.pushScene(actionRunner.buildQuickMenuScene()) : pocketCallBridge.setView(view, { force: true });
        return appKit.sendJson(res, 200, { ok: true, scene, call: pocketCallBridge.getPublicState() }, { req });
      }

      const callWlMatch = p.match(/^\/api\/call\/workload\/([^/]+)\/(approve|dismiss)$/);
      if (callWlMatch && method === "POST") {
        const out = await pocketCallBridge.handleWorkloadDecision(decodeURIComponent(callWlMatch[1]), callWlMatch[2]);
        return appKit.sendJson(res, out.ok ? 200 : out.status || 502, out, { req });
      }

      if ((p === "/api/vision/frame" || p === "/api/vision/camera" || p === "/api/vision/describe") && method === "POST") {
        const ep = p.slice("/api/vision/".length);
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        if (ep === "frame" && (ct.startsWith("image/") || ct.startsWith("video/h264"))) {
          const rawBuf = await readRawBuffer(req, 10 * 1024 * 1024);
          const isStream = urlObj.searchParams.get("stream") === "1";
          const saveCapture =
            urlObj.searchParams.get("save") === "1" || String(req.headers["x-save-capture"] || "") === "1";
          const trigger = String(urlObj.searchParams.get("trigger") || req.headers["x-trigger"] || "api").trim() || "api";
          const sourceType =
            String(urlObj.searchParams.get("sourceType") || req.headers["x-source-type"] || "sjcam-camera").trim() ||
            "sjcam-camera";
          const sourceLabel =
            String(urlObj.searchParams.get("sourceLabel") || req.headers["x-source-label"] || "sjcam-c300").trim() ||
            "sjcam-c300";

          if (ct.startsWith("video/h264") && isStream && !saveCapture && rtmpIngest && typeof rtmpIngest.pushH264Chunk === "function") {
            const stRes = rtmpIngest.pushH264Chunk(rawBuf, { source: "echo-bridge" });
            if (!stRes.ok) {
              return appKit.sendJson(res, 400, stRes, { req });
            }
            return appKit.sendJson(
              res,
              200,
              {
                ok: true,
                streamed: true,
                bytes: rawBuf.length,
                frameCount: stRes.frameCount || 0,
                fps: stRes.fps || 0,
              },
              { req }
            );
          }

          let jpegBuf = rawBuf;
          if (ct.startsWith("video/h264")) {
            if (rawBuf.length < 32) {
              return appKit.sendJson(res, 400, { ok: false, error: "Invalid H.264 frame" }, { req });
            }
            try {
              jpegBuf = await decodeH264ToJpeg(rawBuf);
            } catch (err) {
              return appKit.sendJson(
                res,
                400,
                { ok: false, error: err && err.message ? err.message : "H.264 decode failed" },
                { req },
              );
            }
          }
          if (jpegBuf.length < 100 || jpegBuf[0] !== 0xff || jpegBuf[1] !== 0xd8) {
            return appKit.sendJson(res, 400, { ok: false, error: "Invalid JPEG" }, { req });
          }
          const cacheOnly = urlObj.searchParams.get("analyze") !== "1";
          if (
            rtmpIngest &&
            typeof rtmpIngest.pushExternalFrame === "function" &&
            (sourceType === "sjcam-camera" || sourceLabel.toLowerCase().includes("sjcam"))
          ) {
            rtmpIngest.pushExternalFrame(jpegBuf, { source: "echo-bridge", forwardToPolly: !saveCapture });
          }

          const runAgyParam = urlObj.searchParams.get("runAgy");
          const runAgy = runAgyParam === "1" ? true : runAgyParam === "0" ? false : null;

          let savedCap = null;
          if (saveCapture && captureStore) {
            savedCap = finalizeSavedCapture(jpegBuf, { trigger, sourceType, sourceLabel, runAgy });
          }

          const out = await pocketCallBridge.proxyVision("frame", {
            imageBase64: jpegBuf.toString("base64"),
            mimeType: "image/jpeg",
            sourceType,
            sourceLabel,
            cacheOnly,
          });
          if (savedCap) {
            return appKit.sendJson(
              res,
              200,
              {
                ok: true,
                saved: true,
                captureId: savedCap.id,
                bytes: jpegBuf.length,
                url: savedCap.url,
                filePath: savedCap.filePath,
              },
              { req }
            );
          }
          if (cacheOnly) {
            const compact = {
              ok: Boolean(out.ok),
              bytes: jpegBuf.length,
              sourceType,
              sourceLabel,
              frameCount: out.frameCount || 0,
            };
            if (!out.ok) compact.error = out.error || "Vision ingest failed";
            return appKit.sendJson(res, out.ok ? 200 : out.status || 502, compact, { req });
          }
          return appKit.sendJson(res, out.ok ? 200 : out.status || 502, out, { req });
        }
        const body = await appKit.readJsonBody(req, 10 * 1024 * 1024).catch(() => ({}));
        if (ep === "frame" && (body.cacheOnly || urlObj.searchParams.get("cacheOnly") === "1")) {
          const out = await pocketCallBridge.proxyVision("frame", { ...(body || {}), cacheOnly: true });
          const compact = {
            ok: Boolean(out.ok),
            bytes: out.bytes || 0,
            sourceType: out.sourceType || body.sourceType || "sjcam-camera",
            sourceLabel: out.sourceLabel || body.sourceLabel || "sjcam-c300",
            frameCount: out.frameCount || 0,
          };
          if (!out.ok) compact.error = out.error || "Vision ingest failed";
          return appKit.sendJson(res, out.ok ? 200 : out.status || 502, compact, { req });
        }
        const out = await pocketCallBridge.proxyVision(ep, body || {});
        return appKit.sendJson(res, out.ok ? 200 : out.status || 502, out, { req });
      }

      if (p === "/api/rtmp/status" && method === "GET") {
        return appKit.sendJson(res, 200, { ok: true, rtmp: rtmpIngest.getStatus() }, { req });
      }

      if (p === "/api/rtmp/config" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const rtmp = rtmpIngest.updateConfig(body || {});
        return appKit.sendJson(res, 200, { ok: true, rtmp }, { req });
      }

      if (p === "/api/rtmp/frame.jpg" && method === "GET") {
        const buf = rtmpIngest.getLatestFrame();
        if (!buf) {
          return appKit.sendJson(res, 503, { ok: false, error: "No live RTMP frame yet" }, { req });
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(buf);
      }

      if (p === "/api/rtmp/stream.mjpg" && method === "GET") {
        return rtmpIngest.attachMjpegClient(req, res);
      }

      // ---- AB Shutter3 Prompt Wrapper Config & Voice Updates ----
      if (p === "/api/shutter/config" && method === "GET") {
        return appKit.sendJson(res, 200, { ok: true, shutter: shutterConfig.get() }, { req });
      }

      if (p === "/api/shutter/config" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const shutter = shutterConfig.update(body || {});
        store.pushToast({ title: "Shutter Updated", body: shutter.label || "Prompt saved", ttlMs: 3500 });
        broadcastCustomSse("shutter_config_updated", { shutter });
        broadcastState("shutter_config_updated", store.getSnapshot());
        return appKit.sendJson(res, 200, { ok: true, shutter }, { req });
      }

      if (p === "/api/shutter/voice" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const text = body && body.text ? String(body.text) : "";
        const resCmd = resolveShutterVoiceCommand(shutterConfig, text);
        if (!resCmd) {
          return appKit.sendJson(
            res,
            200,
            { ok: true, matched: false, shutter: shutterConfig.get() },
            { req }
          );
        }
        if (resCmd.action !== "shutter_inspect") {
          store.pushToast({
            title: "Shutter Updated",
            body: (resCmd.shutter && resCmd.shutter.label) || resCmd.reply.slice(0, 80),
            ttlMs: 3500,
          });
          broadcastCustomSse("shutter_config_updated", { shutter: resCmd.shutter });
          broadcastState("shutter_config_updated", store.getSnapshot());
        }
        return appKit.sendJson(res, 200, { ok: true, ...resCmd }, { req });
      }

      // ---- Persistent Camera Captures (Button / Snapshots -> AI, G2 & Event Bus) ----
      if (p === "/api/captures" && method === "GET") {
        const limit = Number(urlObj.searchParams.get("limit") || 40) || 40;
        return appKit.sendJson(res, 200, { ok: true, captures: captureStore.list(limit) }, { req });
      }

      if (p === "/api/captures/latest.jpg" && method === "GET") {
        const latest = captureStore.getLatest();
        const buf = latest ? captureStore.getImageBuffer(latest.id) : null;
        if (!buf) {
          return appKit.sendJson(res, 404, { ok: false, error: "No saved captures yet" }, { req });
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(buf);
      }

      const capJpgMatch = p.match(/^\/api\/captures\/(cap_[a-zA-Z0-9_-]+)\.jpg$/);
      if (capJpgMatch && method === "GET") {
        const buf = captureStore.getImageBuffer(capJpgMatch[1]);
        if (!buf) {
          return appKit.sendJson(res, 404, { ok: false, error: "Capture not found" }, { req });
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": String(buf.length),
          "Cache-Control": "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(buf);
      }

      if (p === "/api/captures/snap" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const buf = rtmpIngest.getLatestFrame();
        if (!buf) {
          return appKit.sendJson(res, 503, { ok: false, error: "No live camera frame available to capture" }, { req });
        }
        const capture = finalizeSavedCapture(buf, {
          trigger: (body && body.trigger) || "ui-button",
          sourceType: (body && body.sourceType) || "sjcam-camera",
          sourceLabel: (body && body.sourceLabel) || "sjcam-c300",
          note: (body && body.note) || "",
          runAgy: body && typeof body.runAgy === "boolean" ? body.runAgy : null,
        });
        pocketCallBridge
          .proxyVision("frame", {
            imageBase64: buf.toString("base64"),
            mimeType: "image/jpeg",
            sourceType: capture.sourceType,
            sourceLabel: capture.sourceLabel,
            cacheOnly: true,
          })
          .catch(() => {});
        return appKit.sendJson(res, 200, { ok: true, capture }, { req });
      }

      const capCastMatch = p.match(/^\/api\/captures\/(cap_[a-zA-Z0-9_-]+)\/cast-g2$/);
      if (capCastMatch && method === "POST") {
        const cap = captureStore.get(capCastMatch[1]);
        if (!cap) {
          return appKit.sendJson(res, 404, { ok: false, error: "Capture not found" }, { req });
        }
        const boundPort = (server.address() && server.address().port) || port || 4100;
        const cleanBase = String(basePath || "/even-caster").replace(/\/+$/, "");
        const imgUrl = `http://127.0.0.1:${boundPort}${cleanBase}/api/captures/${encodeURIComponent(cap.id)}.jpg`;
        const video = await videoCaster.startStream({
          url: imgUrl,
          title: cap.trigger === "c300-button" ? "C300 Capture" : "Saved Capture",
          subtitle: cap.capturedAt ? cap.capturedAt.slice(11, 19) : "Snapshot",
          streamType: "snapshot",
          intervalMs: 4000,
        });
        return appKit.sendJson(res, 200, { ok: true, capture: cap, video: video.video || video }, { req });
      }

      const capAnalyzeMatch = p.match(/^\/api\/captures\/(cap_[a-zA-Z0-9_-]+)\/analyze$/);
      if (capAnalyzeMatch && method === "POST") {
        const cap = captureStore.get(capAnalyzeMatch[1]);
        const buf = cap ? captureStore.getImageBuffer(cap.id) : null;
        if (!cap || !buf) {
          return appKit.sendJson(res, 404, { ok: false, error: "Capture not found" }, { req });
        }
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const vision = await pocketCallBridge.proxyVision("describe", {
          imageBase64: buf.toString("base64"),
          mimeType: "image/jpeg",
          sourceType: cap.sourceType,
          sourceLabel: cap.sourceLabel,
          prompt: body && body.prompt ? body.prompt : undefined,
        });
        const aiSummary = extractAiSummary(vision);
        const updated = aiSummary ? captureStore.updateMeta(cap.id, { aiSummary }) : cap;
        if (aiSummary) broadcastState("capture_analyzed", store.getSnapshot());
        return appKit.sendJson(res, 200, { ok: true, capture: updated, vision }, { req });
      }

      const capAgyMatch = p.match(/^\/api\/captures\/(cap_[a-zA-Z0-9_-]+)\/run-agy$/);
      if (capAgyMatch && method === "POST") {
        const cap = captureStore.get(capAgyMatch[1]);
        const buf = cap ? captureStore.getImageBuffer(cap.id) : null;
        if (!cap || !buf) {
          return appKit.sendJson(res, 404, { ok: false, error: "Capture not found" }, { req });
        }
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await triggerAgyForCapture(cap, buf, {
          promptOverride: body && body.promptWrapper ? String(body.promptWrapper) : "",
          labelOverride: body && body.label ? String(body.label) : "",
          force: true,
        });
        return appKit.sendJson(res, out.ok ? 200 : 502, out, { req });
      }

      const capDelMatch = p.match(/^\/api\/captures\/(cap_[a-zA-Z0-9_-]+)$/);
      if (capDelMatch && method === "DELETE") {
        const removed = captureStore.remove(capDelMatch[1]);
        if (!removed) {
          return appKit.sendJson(res, 404, { ok: false, error: "Capture not found" }, { req });
        }
        broadcastState("capture_deleted", store.getSnapshot());
        return appKit.sendJson(res, 200, { ok: true, id: capDelMatch[1] }, { req });
      }

      // ---- Generic Live Video Stream Caster (Frigate, MJPEG/JPEG URLs, Drone FPV) ----
      if (p === "/api/video/sources" && method === "GET") {
        const refresh = urlObj.searchParams.get("refresh") === "1";
        const sources = await videoCaster.listSources({ refresh });
        return appKit.sendJson(res, 200, { ok: true, sources, video: videoCaster.getPublicState() }, { req });
      }

      if (p === "/api/video/sources" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const source = videoCaster.registerSource(body || {});
        return appKit.sendJson(res, 201, { ok: true, source }, { req });
      }

      const videoDelMatch = p.match(/^\/api\/video\/sources\/([^/]+)$/);
      if (videoDelMatch && method === "DELETE") {
        const out = videoCaster.deleteSource(decodeURIComponent(videoDelMatch[1]));
        return appKit.sendJson(res, out.removed ? 200 : 404, out, { req });
      }

      if (p === "/api/video/status" && method === "GET") {
        return appKit.sendJson(res, 200, { ok: true, video: videoCaster.getPublicState() }, { req });
      }

      if (p === "/api/video/start" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await videoCaster.startStream(body || {});
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/stop" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = videoCaster.stopStream(body || {});
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/fullscreen" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const next = body && body.toggle ? "toggle" : body && body.fullscreen !== undefined ? Boolean(body.fullscreen) : "toggle";
        const out = await videoCaster.setFullscreen(next);
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/pause" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const next = body && body.toggle ? "toggle" : body && body.paused !== undefined ? Boolean(body.paused) : "toggle";
        const out = videoCaster.setPaused(next);
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/snap" && method === "POST") {
        const body = await appKit.readJsonBody(req).catch(() => ({}));
        const out = await videoCaster.snapStream(body || {});
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/frame" && method === "POST") {
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        let out;
        if (ct.startsWith("image/")) {
          const rawBuf = await readRawBuffer(req, 10 * 1024 * 1024);
          out = await videoCaster.pushFrame({
            imageBuffer: rawBuf,
            sourceId: urlObj.searchParams.get("sourceId") || "push",
            title: urlObj.searchParams.get("title") || "LIVE STREAM",
            rotate: urlObj.searchParams.get("rotate") || "0",
            reticle: urlObj.searchParams.get("reticle") === "1",
          });
        } else {
          const body = await appKit.readJsonBody(req, 12 * 1024 * 1024);
          out = await videoCaster.pushFrame(body || {});
        }
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/video/preview.jpg" && method === "GET") {
        const buf = videoCaster.getLatestPreviewJpeg();
        if (!buf) {
          return appKit.sendJson(res, 404, { ok: false, error: "No video frame captured yet" }, { req });
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": String(buf.length),
          "Cache-Control": "no-store",
        });
        return res.end(buf);
      }

      if (p === "/api/hud/device" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const deviceStatus = store.updateDeviceStatus(body || {});
        return appKit.sendJson(res, 200, { ok: true, deviceStatus }, { req });
      }

      if (p === "/api/hud/ask" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        console.log(`[even-caster] ask prompt=${JSON.stringify((body && body.prompt) || "")}`);
        const out = await agyBridge.askPrompt(body && body.prompt, {
          forceAgy: Boolean(body && body.forceAgy),
          model: body && body.model ? body.model : null,
          source: (body && body.source) || "studio",
        });
        return appKit.sendJson(res, out.fastPath ? 200 : 202, out, { req });
      }

      if (p === "/api/hud/voice" && method === "POST") {
        const { pcmBuf, sampleRate, forceAgy } = await extractVoiceBuffer(req, urlObj);
        console.log(`[even-caster] voice bytes=${pcmBuf ? pcmBuf.length : 0} rate=${sampleRate}`);
        const out = await agyBridge.transcribeVoicePcm(pcmBuf, { sampleRate, forceAgy });
        return appKit.sendJson(res, out.statusCode || (out.ok ? (out.fastPath ? 200 : 202) : 422), out, { req });
      }

      // ---- Mental Palace (Waymark-backed) ----
      if (p === "/api/palace" && method === "GET") {
        const [sheets, memories] = await Promise.all([
          waymarkClient.listWaymarkSheets().catch(() => []),
          waymarkClient.listMemories({ limit: 40 }).catch(() => []),
        ]);
        const cached = waymarkClient.getCachedSnapshot();
        return appKit.sendJson(
          res,
          200,
          {
            ok: true,
            sheetId: cached.sheetId,
            sheetUrl: cached.sheetUrl,
            oauthAvailable: cached.oauthAvailable,
            scribe: store.getSnapshot().scribe,
            sheets,
            memories,
          },
          { req }
        );
      }

      if (p === "/api/palace/graph" && method === "GET") {
        const [sheets, memories] = await Promise.all([
          waymarkClient.listWaymarkSheets().catch(() => []),
          waymarkClient.listMemories({ limit: 80 }).catch(() => []),
        ]);
        const daysSet = new Set();
        const topicsMap = new Map();
        for (const m of memories) {
          const day = String(m.updated || "").slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(day)) daysSet.add(day);
          for (const t of m.tags || []) {
            const cleanTag = String(t || "").trim();
            if (!cleanTag || cleanTag.startsWith("waymark:") || /^\d{4}-\d{2}-\d{2}$/.test(cleanTag)) continue;
            const slug = slugify(cleanTag);
            if (slug && !topicsMap.has(slug)) {
              topicsMap.set(slug, { slug, label: cleanTag });
            }
          }
        }
        return appKit.sendJson(
          res,
          200,
          {
            ok: true,
            palaceSheetId: waymarkClient.getCachedSnapshot().sheetId,
            sheets,
            memories,
            days: Array.from(daysSet).sort().reverse(),
            topics: Array.from(topicsMap.values()),
          },
          { req }
        );
      }

      if (p === "/api/palace/memory" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        if (!body || (!body.title && !body.content)) {
          return appKit.sendJson(res, 400, { ok: false, error: "title or content is required" }, { req });
        }
        const memory = await waymarkClient.appendMemory(body);
        store.logActivity("palace", `Saved memory: ${memory.title}`);
        return appKit.sendJson(res, 200, { ok: true, memory }, { req });
      }

      if (p === "/api/palace/recap" && method === "POST") {
        const out = await actionRunner.loadPreset("recap");
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p === "/api/waymark/sheets" && method === "GET") {
        const force = urlObj.searchParams.get("refresh") === "1";
        const sheets = await waymarkClient.listWaymarkSheets({ force });
        return appKit.sendJson(res, 200, { ok: true, sheets }, { req });
      }

      const wmSheetMatch = p.match(/^\/api\/waymark\/sheets\/([^/]+)$/);
      if (wmSheetMatch && method === "GET") {
        const preview = await waymarkClient.readSheetPreview(decodeURIComponent(wmSheetMatch[1]));
        return appKit.sendJson(res, 200, { ok: true, ...preview }, { req });
      }

      // ---- Scribe Mode (Rolling G2 Mic Default) ----
      if (p === "/api/scribe/toggle" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const cur = store.getSnapshot().scribe;
        const nextActive = body && body.active !== undefined ? Boolean(body.active) : !cur.active;
        const nextMic = body && body.micSource ? (body.micSource === "phone" ? "phone" : "glasses") : cur.micSource;
        const scribe = store.setScribe({ active: nextActive, micSource: nextMic });
        if (store.getSnapshot().activeScene.source === "preset:home-menu") {
          store.pushScene(actionRunner.buildHomeMenuScene(), { pushHistory: false });
        }
        return appKit.sendJson(res, 200, { ok: true, scribe }, { req });
      }

      if (p === "/api/scribe/chunk" && method === "POST") {
        const { pcmBuf, sampleRate } = await extractVoiceBuffer(req, urlObj);
        const stt = await agyBridge.transcribePcmOnly(pcmBuf, sampleRate);
        if (!stt.ok) {
          return appKit.sendJson(res, stt.statusCode || 422, stt, { req });
        }
        const [sheets, memories] = await Promise.all([
          waymarkClient.listWaymarkSheets().catch(() => []),
          waymarkClient.listMemories({ limit: 30 }).catch(() => []),
        ]);
        const distilled = await palaceDistiller.distillTranscriptWithLocalAi({
          transcript: stt.transcript,
          source: "scribe:g2",
          existingSheets: sheets,
          existingMemories: memories,
          localAi,
        });
        let savedMemory = null;
        if (distilled.keep && distilled.entry) {
          savedMemory = await waymarkClient.appendMemory(distilled.entry);
          const curScribe = store.getSnapshot().scribe;
          store.setScribe({
            chunksProcessed: curScribe.chunksProcessed + 1,
            memoriesCaptured: curScribe.memoriesCaptured + 1,
            lastHeard: stt.transcript,
            lastRecall: distilled.recall || curScribe.lastRecall,
          });
          store.pushToast({
            title: `Saved · ${savedMemory.category}`,
            body: savedMemory.title,
            ttlMs: 4500,
            source: "scribe",
          });
        } else {
          const curScribe = store.getSnapshot().scribe;
          store.setScribe({
            chunksProcessed: curScribe.chunksProcessed + 1,
            lastHeard: stt.transcript,
            lastRecall: distilled.recall || curScribe.lastRecall,
          });
        }
        if (distilled.recall && distilled.recall.lines) {
          store.pushToast({
            title: distilled.recall.title,
            body: distilled.recall.lines[0] || "",
            ttlMs: 5500,
            source: "palace:recall",
          });
        }
        return appKit.sendJson(
          res,
          200,
          {
            ok: true,
            transcript: stt.transcript,
            kept: distilled.keep,
            reason: distilled.reason || null,
            memory: savedMemory,
            recall: distilled.recall || null,
          },
          { req }
        );
      }

      // ---- Streaming Voice Chunks (for unlimited rambling) ----
      if (p === "/api/voice/chunk" && method === "POST") {
        const { pcmBuf, sampleRate } = await extractVoiceBuffer(req, urlObj);
        const stt = await agyBridge.transcribePcmOnly(pcmBuf, sampleRate);
        if (!stt.ok) {
          if (stt.statusCode === 422) {
            return appKit.sendJson(res, 200, { ok: true, transcript: "", silent: true }, { req });
          }
          return appKit.sendJson(res, stt.statusCode || 502, stt, { req });
        }
        return appKit.sendJson(res, 200, { ok: true, transcript: stt.transcript, whisperMs: stt.whisperMs || null }, { req });
      }

      // ---- Deliberate Voice Capture (with Confirm/Cancel on AGY tasks) ----
      if (p === "/api/voice/capture" && method === "POST") {
        const voiceData = await extractVoiceBuffer(req, urlObj);
        const mode = String(urlObj.searchParams.get("mode") || voiceData.bodyMode || "highlight").trim().toLowerCase();
        const sessionId = urlObj.searchParams.get("sessionId") || voiceData.bodySessionId || null;

        let transcript = voiceData.transcript || "";
        if (!transcript) {
          const stt = await agyBridge.transcribePcmOnly(voiceData.pcmBuf, voiceData.sampleRate);
          if (!stt.ok) {
            store.pushToast({ title: "Mic", body: stt.error, ttlMs: 3000 });
            return appKit.sendJson(res, stt.statusCode || 422, stt, { req });
          }
          transcript = stt.transcript;
        }

        if (mode === "highlight") {
          const sheets = await waymarkClient.listWaymarkSheets().catch(() => []);
          const distilled = await palaceDistiller.distillTranscriptWithLocalAi({
            transcript,
            source: "voice:highlight",
            existingSheets: sheets,
            localAi,
          });
          const entry = distilled.entry || {
            title: transcript.slice(0, 52),
            category: "Highlight",
            content: transcript,
            tags: [],
            source: "voice:highlight",
          };
          const saved = await waymarkClient.appendMemory(entry);
          store.pushToast({ title: "Saved to Waymark", body: saved.title, ttlMs: 4000 });
          return appKit.sendJson(res, 200, { ok: true, mode, transcript, memory: saved }, { req });
        }

        if (mode === "recall") {
          const [sheets, memories] = await Promise.all([
            waymarkClient.listWaymarkSheets().catch(() => []),
            waymarkClient.listMemories({ limit: 40 }).catch(() => []),
          ]);
          const recall = palaceDistiller.findContextualRecall({ text: transcript, sheets, memories });
          const scene = store.pushScene(
            recall
              ? { type: "card", title: recall.title, lines: recall.lines, footer: "Mental Palace Recall", source: "palace:recall" }
              : { type: "card", title: "No Palace Match", lines: [`Query: "${transcript}"`, "No linked sheet or memory found."], source: "palace:recall" }
          );
          return appKit.sendJson(res, 200, { ok: true, mode, transcript, recall, scene }, { req });
        }

        // agy_new / agy_reply -> show explicit Send / Cancel confirmation list so accidental chatter never runs AGY
        store.setPendingVoiceConfirm({
          id: `vc_${Date.now().toString(36)}`,
          mode,
          sessionId,
          transcript,
          expiresAt: Date.now() + 120000,
        });
        const scene = store.pushScene({
          type: "list",
          title: mode === "agy_reply" ? "Confirm AGY Reply" : "Confirm AGY Task",
          items: [
            {
              id: "vc_send",
              label: `Send: ${transcript.slice(0, 26)}`,
              value: "Neon",
              action: { type: "comms_dispatch_confirm", confirmSend: true },
            },
            {
              id: "vc_cancel",
              label: "Cancel",
              value: "Back",
              action: { type: "comms_dispatch_confirm", confirmSend: false },
            },
          ],
          footer: `"${transcript.slice(0, 34)}"`,
          source: "comms:confirm",
        });
        return appKit.sendJson(res, 200, { ok: true, mode, transcript, confirmRequired: true, scene }, { req });
      }

      // ---- AGY Comms (Live Pocket Cloud Sessions) ----
      if (p === "/api/comms/sessions" && method === "GET") {
        const sessions = await agyComms.listLiveSessions({ limit: 12 });
        return appKit.sendJson(res, 200, { ok: true, sessions }, { req });
      }

      const sessDetailMatch = p.match(/^\/api\/comms\/sessions\/([^/]+)$/);
      if (sessDetailMatch && method === "GET") {
        const detail = await agyComms.getSessionDetail(decodeURIComponent(sessDetailMatch[1]));
        return appKit.sendJson(res, 200, { ok: true, session: detail }, { req });
      }

      if (p === "/api/comms/open" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const sid = body && body.sessionId ? String(body.sessionId).trim() : "";
        if (!sid) {
          return appKit.sendJson(res, 400, { ok: false, error: "sessionId is required" }, { req });
        }
        const card = await agyComms.buildSessionCardScene(sid);
        const scene = store.pushScene(card);
        return appKit.sendJson(res, 200, { ok: true, scene }, { req });
      }

      if (p === "/api/comms/dispatch" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const out = await agyComms.dispatchToSession({
          sessionId: body && body.sessionId ? body.sessionId : null,
          prompt: body && body.prompt,
          model: body && body.model ? body.model : null,
        });
        return appKit.sendJson(res, 202, out, { req });
      }

      // ---- Native Even AI Custom Agent (OpenAI-compatible) ----
      const isEvenAiModelsGet =
        p === "/api/v1" ||
        p === "/api/v1/" ||
        p === "/api/v1/models" ||
        p === "/api/models" ||
        p === "/api/v1/v1/models" ||
        p === "/api/v1/chat/completions" ||
        p === "/api/chat/completions";
      const isEvenAiChatPost =
        p === "/api/v1" ||
        p === "/api/v1/" ||
        p === "/api/v1/chat/completions" ||
        p === "/api/chat/completions" ||
        p === "/api/v1/v1/chat/completions";

      if (isEvenAiModelsGet && (method === "GET" || method === "HEAD")) {
        console.log(`[even-ai] ${method} ${p}`);
        if (method === "HEAD") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          return res.end();
        }
        const modelsPayload = await evenAi.listModels();
        return appKit.sendJson(res, 200, modelsPayload, { req });
      }

      if (isEvenAiChatPost && method === "POST") {
        const body = await appKit.readJsonBody(req);
        console.log(
          `[even-ai] ${method} ${p} stream=${Boolean(body && body.stream)} model=${String((body && body.model) || "")}`
        );
        return await evenAi.handleChatCompletions(req, res, body);
      }

      if (p === "/api/cmd/execute" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        return cmdProvider.handleHttpExecute(req, res, body);
      }

      if (p === "/api/even-ai/status" && method === "GET") {
        return appKit.sendJson(res, 200, await evenAi.getDetailedStatus(), { req });
      }

      if (p === "/api/even-ai/config" && method === "GET") {
        return appKit.sendJson(res, 200, await evenAi.getConfigPayload(), { req });
      }

      if (p === "/api/even-ai/config" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        return appKit.sendJson(res, 200, await evenAi.applyConfigUpdate(body || {}), { req });
      }

      if (p === "/api/even-ai/reset" && method === "POST") {
        const body = await appKit.readJsonBody(req);
        const out = evenAi.resetSession(body && body.bucket);
        if (body && body.clearDefault === true) {
          try {
            await evenAi.applyConfigUpdate({ defaultSessionId: null });
          } catch {}
        }
        return appKit.sendJson(res, 200, out, { req });
      }

      if (p.startsWith("/api/")) {
        console.log(`[even-caster] 404 ${method} ${p}`);
        return appKit.sendJson(res, 404, { ok: false, error: `Unknown endpoint ${p}` }, { req });
      }

      if (p === "/evenhub") {
        res.writeHead(302, { Location: `${basePath}/evenhub/` });
        return res.end();
      }
      if (p === "/evenhub/" || p.startsWith("/evenhub/")) {
        return handleEvenHubStatic(rawPath, req, res);
      }

      return handleStatic(rawPath, req, res);
    } catch (err) {
      const code = err && err.statusCode ? err.statusCode : 500;
      return appKit.sendJson(res, code, { ok: false, error: err && err.message ? err.message : "Internal server error" }, { req });
    }
  });

  async function start() {
    if (bus && typeof bus.start === "function") {
      try {
        await bus.start();
      } catch {}
    }
    cmdProvider.start();
    agyComms.startPolling();
    pocketCallBridge.start();
    if (rtmpIngest) rtmpIngest.start();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "0.0.0.0", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address();
    return {
      host: "0.0.0.0",
      port: addr ? addr.port : port,
      basePath,
    };
  }

  async function stop() {
    clearInterval(ssePingInterval);
    if (rtmpIngest) rtmpIngest.stop();
    if (videoCaster) videoCaster.stop();
    agyComms.stopPolling();
    pocketCallBridge.stop();
    for (const client of Array.from(sseClients.keys())) {
      try { client.end(); } catch {}
    }
    sseClients.clear();
    store.dispose();
    cmdProvider.stop();
    if (bus && typeof bus.stop === "function") {
      try {
        await bus.stop();
      } catch {}
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    store,
    waymarkClient,
    agyComms,
    evenAi,
    hudDispatcher,
    pocketCallBridge,
    workflowEngine,
    videoCaster,
    rtmpIngest,
    start,
    stop,
  };
}

if (require.main === module) {
  const app = createEvenCasterApp();
  app.start().then((info) => {
    console.log(`[even-caster] listening on http://0.0.0.0:${info.port}${info.basePath}/`);
  });
}

module.exports = {
  createEvenCasterApp,
};
