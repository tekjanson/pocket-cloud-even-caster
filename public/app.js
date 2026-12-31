/* Even Caster — Dual-mode Browser Studio & Even Realities G2 WebView Runtime */
(function () {
  "use strict";

  const UI = window.PocketUI || {};
  const el = UI.el || ((tag, props, children) => {
    const node = document.createElement(tag);
    if (props && props.textContent) node.textContent = String(props.textContent);
    if (Array.isArray(children)) {
      for (const c of children) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  });
  const copyText = UI.copyTextToClipboard || (() => Promise.resolve(false));
  const toastUi = UI.showToast || (() => {});

  const els = {
    ssePill: document.getElementById("sse-pill"),
    scribePill: document.getElementById("scribe-pill"),
    devicePill: document.getElementById("device-pill"),
    profileSelect: document.getElementById("profile-select"),
    connectG2Btn: document.getElementById("connect-g2-btn"),
    scribeMicSelect: document.getElementById("scribe-mic-select"),
    scribeToggleBtn: document.getElementById("scribe-toggle-btn"),
    recapBtn: document.getElementById("recap-btn"),
    memoryForm: document.getElementById("memory-form"),
    memoryTitle: document.getElementById("memory-title"),
    memoryCategory: document.getElementById("memory-category"),
    memoryContent: document.getElementById("memory-content"),
    palaceSheetLink: document.getElementById("palace-sheet-link"),
    palaceMemoriesList: document.getElementById("palace-memories-list"),
    commsSessionsList: document.getElementById("comms-sessions-list"),
    waymarkSheetsList: document.getElementById("waymark-sheets-list"),
    sceneBadge: document.getElementById("hud-scene-badge"),
    agyBadge: document.getElementById("hud-agy-badge"),
    viewport: document.getElementById("hud-viewport"),
    wgPauseDot: document.getElementById("wg-pause-dot"),
    wgVisual: document.getElementById("wg-visual"),
    wgHeader: document.getElementById("wg-header"),
    wgPage: document.getElementById("wg-page"),
    wgBody: document.getElementById("wg-body"),
    wgFooter: document.getElementById("wg-footer"),
    simUp: document.getElementById("sim-up"),
    simDown: document.getElementById("sim-down"),
    simTap: document.getElementById("sim-tap"),
    simDblTap: document.getElementById("sim-dbltap"),
    simBack: document.getElementById("sim-back"),
    simPin: document.getElementById("sim-pin"),
    simScreen: document.getElementById("sim-screen"),
    idleTimeoutSelect: document.getElementById("idle-timeout-select"),
    simClear: document.getElementById("sim-clear"),
    callStatusPill: document.getElementById("call-status-pill"),
    callPauseBtn: document.getElementById("call-pause-btn"),
    callCameraBtn: document.getElementById("call-camera-btn"),
    callAudioBtn: document.getElementById("call-audio-btn"),
    callMicBtn: document.getElementById("call-mic-btn"),
    workflowPills: document.getElementById("workflow-pills"),
    cameraBox: document.getElementById("camera-box"),
    cameraVideo: document.getElementById("camera-video"),
    cameraCanvas: document.getElementById("camera-canvas"),
    cameraSnapPreview: document.getElementById("camera-snap-preview"),
    visionSummary: document.getElementById("vision-summary"),
    cameraScanBtn: document.getElementById("camera-scan-btn"),
    cameraDescribeBtn: document.getElementById("camera-describe-btn"),
    cameraFlipBtn: document.getElementById("camera-flip-btn"),
    cameraNativeBtn: document.getElementById("camera-native-btn"),
    cameraAlbumBtn: document.getElementById("camera-album-btn"),
    cameraCloseBtn: document.getElementById("camera-close-btn"),
    callViewTranscript: document.getElementById("call-view-transcript"),
    callViewLogs: document.getElementById("call-view-logs"),
    callViewWorkers: document.getElementById("call-view-workers"),
    callClearBtn: document.getElementById("call-clear-btn"),
    callTextForm: document.getElementById("call-text-form"),
    callTextInput: document.getElementById("call-text-input"),
    callTranscriptList: document.getElementById("call-transcript-list"),
    callLogsList: document.getElementById("call-logs-list"),
    displayFloatForm: document.getElementById("display-float-form"),
    displayTitle: document.getElementById("display-title"),
    displayText: document.getElementById("display-text"),
    displayTtl: document.getElementById("display-ttl"),
    workflowCreateForm: document.getElementById("workflow-create-form"),
    wfName: document.getElementById("wf-name"),
    wfMode: document.getElementById("wf-mode"),
    wfPrompt: document.getElementById("wf-prompt"),
    workflowList: document.getElementById("workflow-list"),
    askForm: document.getElementById("ask-form"),
    askInput: document.getElementById("ask-input"),
    toastForm: document.getElementById("toast-form"),
    toastTitle: document.getElementById("toast-title"),
    toastBody: document.getElementById("toast-body"),
    toastPriority: document.getElementById("toast-priority"),
    pairModePublic: document.getElementById("pair-mode-public"),
    pairModeLan: document.getElementById("pair-mode-lan"),
    pairQrBox: document.getElementById("pair-qr-box"),
    pairUrlInput: document.getElementById("pair-url-input"),
    pairAuthNote: document.getElementById("pair-auth-note"),
    copyPairUrl: document.getElementById("copy-pair-url"),
    evenAiBaseUrl: document.getElementById("even-ai-base-url"),
    evenAiModelId: document.getElementById("even-ai-model-id"),
    evenAiTokenCli: document.getElementById("even-ai-token-cli"),
    copyEvenAiUrl: document.getElementById("copy-even-ai-url"),
    copyEvenAiModel: document.getElementById("copy-even-ai-model"),
    copyEvenAiCli: document.getElementById("copy-even-ai-cli"),
    evenAiResetBtn: document.getElementById("even-ai-reset-btn"),
    evenAiTestForm: document.getElementById("even-ai-test-form"),
    evenAiTestInput: document.getElementById("even-ai-test-input"),
    evenAiTestSubmit: document.getElementById("even-ai-test-submit"),
    evenAiTestReply: document.getElementById("even-ai-test-reply"),
    evenAiRecentList: document.getElementById("even-ai-recent-list"),
    evenAiSessionMode: document.getElementById("even-ai-session-mode"),
    evenAiSessionSelect: document.getElementById("even-ai-session-select"),
    evenAiRefreshSessions: document.getElementById("even-ai-refresh-sessions"),
    evenAiRoutingNote: document.getElementById("even-ai-routing-note"),
    historyList: document.getElementById("history-list"),
    activityList: document.getElementById("activity-list"),
    liveStreamBanner: document.getElementById("live-stream-banner"),
    liveStreamBannerText: document.getElementById("live-stream-banner-text"),
    liveStreamFullscreenBtn: document.getElementById("live-stream-fullscreen-btn"),
    liveStreamExitBtn: document.getElementById("live-stream-exit-btn"),
    videoStreamPill: document.getElementById("video-stream-pill"),
    videoChips: document.getElementById("video-chips"),
    videoSourceSelect: document.getElementById("video-source-select"),
    videoRefreshBtn: document.getElementById("video-refresh-btn"),
    videoCustomUrl: document.getElementById("video-custom-url"),
    videoRotateSelect: document.getElementById("video-rotate-select"),
    videoReticleCheck: document.getElementById("video-reticle-check"),
    videoStartBtn: document.getElementById("video-start-btn"),
    videoFullscreenBtn: document.getElementById("video-fullscreen-btn"),
    videoSnapBtn: document.getElementById("video-snap-btn"),
    videoStopBtn: document.getElementById("video-stop-btn"),
    rtmpStatusPill: document.getElementById("rtmp-status-pill"),
    rtmpLanUrl: document.getElementById("rtmp-lan-url"),
    rtmpCopyLanBtn: document.getElementById("rtmp-copy-lan-btn"),
    rtmpKeyInput: document.getElementById("rtmp-key-input"),
    rtmpCopyKeyBtn: document.getElementById("rtmp-copy-key-btn"),
    rtmpRotateBtn: document.getElementById("rtmp-rotate-btn"),
    rtmpPollyCheck: document.getElementById("rtmp-polly-check"),
    rtmpSaveCapBtn: document.getElementById("rtmp-save-cap-btn"),
    rtmpCastG2Btn: document.getElementById("rtmp-cast-g2-btn"),
    rtmpPortLabel: document.getElementById("rtmp-port-label"),
    rtmpLanIpLabel: document.getElementById("rtmp-lan-ip-label"),
    rtmpPreviewWrap: document.getElementById("rtmp-preview-wrap"),
    rtmpPreviewImg: document.getElementById("rtmp-preview-img"),
    capturesCountPill: document.getElementById("captures-count-pill"),
    capturesGrid: document.getElementById("captures-grid"),
    shutterStatusPill: document.getElementById("shutter-status-pill"),
    shutterLabelInput: document.getElementById("shutter-label-input"),
    shutterPromptInput: document.getElementById("shutter-prompt-input"),
    shutterAutoAgyCheck: document.getElementById("shutter-auto-agy-check"),
    shutterSessionSelect: document.getElementById("shutter-session-select"),
    shutterSaveBtn: document.getElementById("shutter-save-btn"),
    shutterPresetsRow: document.getElementById("shutter-presets-row"),
  };

  let latestState = null;
  let pairingData = null;
  let pairingMode = "public";
  let sseSource = null;
  let evenAiConfig = { sessionMode: "default", pinnedSessionId: null, pinnedSessionTitle: null };

  // Even Hub G2 bridge & hands-free voice state
  let g2Bridge = null;
  let g2SdkMod = null;
  let g2Started = false;
  let lastLayoutKey = "";
  let lastPushedPayloadJson = "";
  let g2LastImageKey = "";
  let g2LastTileKeys = {};
  let g2PushInFlight = false;
  let g2PendingCompiled = null;
  let g2PendingVideoFrame = null;
  let g2CachedPauseDotCompiled = null;
  let g2CachedCameraCompiled = null;
  let g2OptimisticPause = null;
  let lastVideoStatusDomAt = 0;
  let g2ExitingApp = false;

  function b64ToByteArray(b64) {
    if (!b64 || typeof b64 !== "string") return null;
    try {
      const bin = window.atob(b64);
      const out = new Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }

  function isSdkFailure(res) {
    if (res === false) return true;
    if (typeof res === "number") return res !== 0;
    if (typeof res === "string") return res !== "success" && res !== "0";
    return false;
  }
  let g2AppExited = false;
  let g2LastExitAt = 0;
  let g2MicRunning = false;
  let g2MicSource = "glasses";
  let g2PreRoll = [];
  let g2UtteranceChunks = [];
  let g2UtteranceBytes = 0;
  let g2Speaking = false;
  let g2OnsetCount = 0;
  let g2SpeechStartAt = 0;
  let g2LastSpeechAt = 0;
  let g2NoiseFloor = 90;
  let g2NoiseCount = 0;
  let g2VadTimer = null;
  let g2SendingTurn = false;
  const CALL_MAX_UTTERANCE_BYTES = 16000 * 2 * 45;
  const CALL_PRE_ROLL_MAX = 12;

  // Phone audio output (DEFAULT OFF)
  let audioPlayer = null;
  let lastSpokenTurnId = null;
  let initializedTurns = false;

  // Phone Camera state
  let cameraOpen = false;
  let cameraStream = null;
  let cameraFacing = "environment";
  let cameraTimer = null;
  let visionInFlight = false;

  async function apiPost(endpoint, payload) {
    const res = await fetch(`./api/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function renderWaveguide(state) {
    if (!state || !state.compiled) return;
    const c = state.compiled;
    const fadeLevel = Number(c.idleFadeLevel || 0) || 0;
    const isPausedDot = Boolean(c.pauseIndicator && !c.screenOff);
    const isFadedOnly = Boolean(c.idleFaded && !c.screenOff && !isPausedDot);
    const hasLeftVisual = Boolean(!isPausedDot && !c.screenOff && !isFadedOnly && c.visual && c.visual.dataUrl);
    const isFullscreenVisual = Boolean(hasLeftVisual && c.visual && c.visual.placement === "fullscreen");
    const minimalHead = Boolean(hasLeftVisual && !c.header && c.totalPages <= 1);
    const baseBadge = isPausedDot ? "paused · dot" : c.pinned ? `${c.sceneType} · pinned` : c.sceneType;
    const fadeSuffix = isFadedOnly ? " · faded" : fadeLevel > 0 && !c.screenOff && !isPausedDot ? " · dimming" : "";

    els.sceneBadge.textContent = `${baseBadge}${fadeSuffix}`;
    if (c.agyState && c.agyState !== "idle") {
      els.agyBadge.classList.remove("ec-chip-hidden");
      els.agyBadge.textContent = c.agyState === "listening" ? "Listening…" : "AGY thinking…";
    } else {
      els.agyBadge.classList.add("ec-chip-hidden");
    }

    els.viewport.classList.toggle("is-blank", Boolean(c.isBlank));
    els.viewport.classList.toggle("is-paused-dot", isPausedDot);
    els.viewport.classList.toggle("has-visual", hasLeftVisual);
    els.viewport.classList.toggle("is-fullscreen-visual", isFullscreenVisual);
    els.viewport.classList.toggle("is-minimal-head", minimalHead);
    els.viewport.classList.toggle("is-idle-dim-1", Boolean(!c.screenOff && !isPausedDot && fadeLevel === 1));
    els.viewport.classList.toggle("is-idle-dim-2", Boolean(!c.screenOff && !isPausedDot && fadeLevel === 2));
    els.viewport.classList.toggle("is-idle-faded", isFadedOnly);

    if (els.wgPauseDot) {
      if (isPausedDot && c.visual && c.visual.dataUrl) {
        els.wgPauseDot.src = c.visual.dataUrl;
        els.wgPauseDot.classList.remove("ec-hidden");
      } else {
        els.wgPauseDot.classList.add("ec-hidden");
        els.wgPauseDot.removeAttribute("src");
      }
    }

    if (els.wgVisual) {
      if (hasLeftVisual) {
        els.wgVisual.src = c.visual.dataUrl;
        els.wgVisual.alt = c.visual.label || "";
        els.wgVisual.classList.remove("ec-hidden");
      } else {
        els.wgVisual.classList.add("ec-hidden");
        els.wgVisual.removeAttribute("src");
      }
    }

    if (isPausedDot) {
      els.wgHeader.textContent = "";
      els.wgPage.textContent = "";
      els.wgBody.replaceChildren();
      els.wgFooter.textContent = "";
    } else {
      els.wgHeader.textContent =
        c.header ||
        (c.screenOff
          ? "Screen Off (App Live)"
          : isFadedOnly
            ? "Idle · Faded Out (Call Live)"
            : hasLeftVisual
              ? ""
              : c.isBlank
                ? "Idle (Blank Lenses)"
                : "Pocket Cloud");
      els.wgPage.textContent = c.totalPages > 1 ? `${c.page + 1}/${c.totalPages}` : "";

      const bodyNodes = [];
      if (c.screenOff) {
        bodyNodes.push(el("div", { className: "ec-wg-line", textContent: 'Screen Off · Voice stays live ("screen on" to wake)' }));
      } else if (isFadedOnly) {
        bodyNodes.push(
          el("div", { className: "ec-wg-line", textContent: "Screen faded after inactivity · Call stays live — speak to wake." })
        );
      } else if (c.isBlank) {
        bodyNodes.push(el("div", { className: "ec-wg-line", textContent: "Lenses clear — hands-free voice active." }));
      } else {
        const lines = Array.isArray(c.bodyLines) ? c.bodyLines : [];
        for (let i = 0; i < lines.length; i += 1) {
          const isSel = c.sceneType === "list" && lines[i].startsWith("> ");
          bodyNodes.push(
            el("div", {
              className: isSel ? "ec-wg-line is-selected" : "ec-wg-line",
              textContent: lines[i],
            })
          );
        }
      }
      els.wgBody.replaceChildren(...bodyNodes);
      els.wgFooter.textContent = c.footer || "";
    }

    if (els.simScreen) {
      const off = Boolean(state.screenOff || c.screenOff);
      els.simScreen.textContent = off ? "Screen On" : "Screen Off";
      els.simScreen.classList.toggle("ec-btn-accent", off);
      els.simScreen.classList.toggle("ec-btn-ghost", !off);
    }

    if (els.idleTimeoutSelect && state.idleTimeoutSec !== undefined) {
      const valStr = String(state.idleTimeoutSec);
      const hasOpt = Array.from(els.idleTimeoutSelect.options).some((o) => o.value === valStr);
      if (!hasOpt) {
        els.idleTimeoutSelect.appendChild(el("option", { value: valStr, textContent: `Fade: ${valStr}s` }));
      }
      els.idleTimeoutSelect.value = valStr;
    }

    if (els.profileSelect && state.profile) {
      els.profileSelect.value = state.profile;
    }

    if (state.scribe && els.scribePill) {
      const sc = state.scribe;
      const micLabel = sc.micSource === "phone" ? "Phone Mic" : "G2 Mic";
      els.scribePill.textContent = sc.active ? `Scribe LIVE · ${micLabel}` : `Scribe Off · ${micLabel}`;
      els.scribePill.classList.toggle("ok", Boolean(sc.active));
      if (els.scribeMicSelect) {
        els.scribeMicSelect.value = sc.micSource === "phone" ? "phone" : "glasses";
      }
      if (els.scribeToggleBtn) {
        els.scribeToggleBtn.textContent = sc.active ? "Stop Scribe" : "Start Scribe";
        els.scribeToggleBtn.classList.toggle("ec-btn-accent", Boolean(sc.active));
        els.scribeToggleBtn.classList.toggle("ec-btn-ghost", !sc.active);
      }
    }

    if (state.deviceStatus) {
      const ds = state.deviceStatus;
      if (ds.connected) {
        const bat = ds.batteryLevel != null ? ` · ${ds.batteryLevel}%` : "";
        els.devicePill.textContent = `G2 Connected${bat}`;
        els.devicePill.classList.add("ok");
      } else {
        els.devicePill.textContent = ds.mode === "glasses" ? "Even WebView Ready" : "Simulator Mode";
        els.devicePill.classList.remove("ok");
      }
    }
  }

  function renderHistoryAndActivity(state) {
    if (!state) return;
    const histItems = (state.history || []).slice(0, 12).map((scn) => {
      const btn = el("button", {
        type: "button",
        className: "ec-history-btn",
        textContent: `[${scn.type}] ${scn.title || "(blank)"}`,
        on: {
          click: () => {
            apiPost("hud/restore", { id: scn.id }).catch((err) => toastUi(err.message, "error"));
          },
        },
      });
      return el("li", {}, [btn]);
    });
    if (!histItems.length) {
      histItems.push(el("li", { textContent: "No prior scenes yet." }));
    }
    els.historyList.replaceChildren(...histItems);

    const actItems = (state.activityLog || []).slice(0, 15).map((entry) => {
      const time = entry.ts ? new Date(entry.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
      return el("li", { textContent: `${time} [${entry.kind}] ${entry.message}` });
    });
    if (!actItems.length) {
      actItems.push(el("li", { textContent: "Waiting for events…" }));
    }
    els.activityList.replaceChildren(...actItems);
  }

  function renderPairing() {
    if (!pairingData) return;
    const usePublic = pairingMode === "public" && Boolean(pairingData.publicUrl);
    const url = usePublic ? pairingData.publicUrl : pairingData.lanUrl;
    const svgText = usePublic ? pairingData.qrSvgPrimary : pairingData.qrSvgLan;

    els.pairUrlInput.value = url || "";
    els.pairAuthNote.textContent = usePublic
      ? pairingData.remoteAuthNote || "Protected by Remote Gateway"
      : "Local LAN access (pocket-cloud.local)";

    if (els.evenAiBaseUrl) {
      els.evenAiBaseUrl.value = usePublic
        ? pairingData.evenAiPublicBaseUrl || pairingData.evenAiLanBaseUrl || ""
        : pairingData.evenAiLanBaseUrl || "";
    }
    if (els.evenAiModelId && pairingData.evenAiModel) {
      els.evenAiModelId.value = pairingData.evenAiModel;
    }

    els.pairModePublic.classList.toggle("ec-btn-accent", usePublic);
    els.pairModePublic.classList.toggle("ec-btn-ghost", !usePublic);
    els.pairModeLan.classList.toggle("ec-btn-accent", !usePublic);
    els.pairModeLan.classList.toggle("ec-btn-ghost", usePublic);

    if (svgText) {
      try {
        const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
        if (doc && doc.documentElement && doc.documentElement.nodeName.toLowerCase() === "svg") {
          els.pairQrBox.replaceChildren(document.importNode(doc.documentElement, true));
        }
      } catch {}
    }
  }

  function toUint8Array(raw) {
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (Array.isArray(raw)) return new Uint8Array(raw);
    if (typeof raw === "string") {
      try {
        const bin = window.atob(raw);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
        return out;
      } catch {
        return null;
      }
    }
    if (raw.buffer instanceof ArrayBuffer) {
      return new Uint8Array(raw.buffer, raw.byteOffset || 0, raw.byteLength || raw.length || 0);
    }
    return null;
  }

  function computeChunkRms(bytes) {
    if (!bytes || bytes.length < 2) return 0;
    let sumSq = 0;
    const samples = Math.floor(bytes.length / 2);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      let s = bytes[i] | (bytes[i + 1] << 8);
      if (s & 0x8000) s -= 0x10000;
      sumSq += s * s;
    }
    return samples ? Math.sqrt(sumSq / samples) : 0;
  }

  function resetG2VadState() {
    g2UtteranceChunks = [];
    g2UtteranceBytes = 0;
    g2Speaking = false;
    g2OnsetCount = 0;
    g2SpeechStartAt = 0;
    g2LastSpeechAt = 0;
  }

  async function flushG2VoiceBuffer() {
    if (!g2UtteranceChunks.length || g2UtteranceBytes < 3200) {
      resetG2VadState();
      return;
    }
    const merged = new Uint8Array(g2UtteranceBytes);
    let offset = 0;
    for (const chunk of g2UtteranceChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    resetG2VadState();
    g2SendingTurn = true;
    try {
      await fetch("./api/voice/audio?rate=16000", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Sample-Rate": "16000" },
        body: merged,
      });
    } catch {
      // Non-fatal voice turn error
    } finally {
      g2SendingTurn = false;
    }
  }

  async function openG2Mic(preferredSource) {
    if (!g2Bridge || typeof g2Bridge.audioControl !== "function") return false;
    const AudioSrc = (g2SdkMod && g2SdkMod.AudioInputSource) || { Glasses: "glasses", Phone: "phone" };
    const primary = preferredSource === "phone" ? AudioSrc.Phone : AudioSrc.Glasses;
    const fallback = preferredSource === "phone" ? AudioSrc.Glasses : AudioSrc.Phone;
    try {
      if (await g2Bridge.audioControl(true, primary)) return true;
    } catch {}
    try {
      if (await g2Bridge.audioControl(true, fallback)) return true;
    } catch {}
    return false;
  }

  async function startG2MicLoop() {
    if (g2MicRunning || !g2Bridge) return;
    const ok = await openG2Mic(g2MicSource);
    if (!ok) return;
    g2MicRunning = true;
    g2PreRoll = [];
    resetG2VadState();
    g2NoiseFloor = 90;
    g2NoiseCount = 0;
    if (g2VadTimer) clearInterval(g2VadTimer);
    g2VadTimer = setInterval(() => {
      if (!g2MicRunning || !g2Speaking) return;
      const now = Date.now();
      const elapsed = now - g2SpeechStartAt;
      const hangoverMs = elapsed >= 1800 ? 780 : 460;
      if (now - g2LastSpeechAt >= hangoverMs || g2UtteranceBytes >= CALL_MAX_UTTERANCE_BYTES) {
        flushG2VoiceBuffer();
      }
    }, 80);
  }

  async function stopG2MicLoop() {
    g2MicRunning = false;
    if (g2VadTimer) {
      clearInterval(g2VadTimer);
      g2VadTimer = null;
    }
    resetG2VadState();
    g2PreRoll = [];
    if (g2Bridge && typeof g2Bridge.audioControl === "function") {
      await g2Bridge.audioControl(false).catch(() => {});
    }
  }

  async function playReplyAudio(text) {
    const audioOn = Boolean(latestState && latestState.call && latestState.call.audioEnabled);
    if (!audioOn || !text) return;
    try {
      const res = await fetch("./api/call/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (audioPlayer) {
        try { audioPlayer.pause(); } catch {}
      }
      audioPlayer = new Audio(url);
      audioPlayer.onended = () => URL.revokeObjectURL(url);
      await audioPlayer.play().catch(() => {});
    } catch {}
  }

  async function sendVisionImageBase64(b64, { describe = false, sourceLabel = "web-camera" } = {}) {
    if (!b64 || visionInFlight) return;
    visionInFlight = true;
    try {
      const res = await apiPost("vision/frame", {
        imageBase64: b64,
        sourceType: "camera",
        sourceLabel,
      });
      if (res && res.observation && res.observation.summary && els.visionSummary) {
        els.visionSummary.textContent = `Saw: ${res.observation.summary}`;
      }
      if (describe) {
        const desc = await apiPost("vision/describe", { imageBase64: b64, sourceLabel });
        if (desc && desc.observation && desc.observation.summary && els.visionSummary) {
          els.visionSummary.textContent = `Gemini: ${desc.observation.summary}`;
        }
      }
    } catch (err) {
      if (els.visionSummary) {
        els.visionSummary.textContent = `Vision error: ${err && err.message ? err.message : "failed"}`;
      }
    } finally {
      visionInFlight = false;
    }
  }

  async function captureVideoFrame(describe = false) {
    const video = els.cameraVideo;
    const canvas = els.cameraCanvas;
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) return;
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    const b64 = dataUrl.split(",")[1] || "";
    if (b64) {
      await sendVisionImageBase64(b64, { describe, sourceLabel: `even-web-${cameraFacing}` });
    }
  }

  async function nativeSnapPhoto(fromAlbum = false) {
    const fn = fromAlbum
      ? g2Bridge && typeof g2Bridge.pickImageFromAlbum === "function" ? () => g2Bridge.pickImageFromAlbum() : null
      : g2Bridge && typeof g2Bridge.captureImageFromCamera === "function" ? () => g2Bridge.captureImageFromCamera() : null;
    if (!fn) {
      if (els.visionSummary) els.visionSummary.textContent = "Native EvenHub camera unavailable — try Scan Now.";
      return;
    }
    try {
      if (els.visionSummary) els.visionSummary.textContent = fromAlbum ? "Opening photo library…" : "Opening camera…";
      const asset = await fn();
      if (!asset || !asset.base64) {
        if (els.visionSummary) els.visionSummary.textContent = "No image captured.";
        return;
      }
      if (els.cameraSnapPreview) {
        els.cameraSnapPreview.src = `data:${asset.mimeType || "image/jpeg"};base64,${asset.base64}`;
        els.cameraSnapPreview.classList.remove("ec-hidden");
      }
      if (els.cameraBox) els.cameraBox.classList.remove("ec-hidden");
      cameraOpen = true;
      if (els.visionSummary) els.visionSummary.textContent = "Analyzing photo for Polly…";
      await sendVisionImageBase64(asset.base64, { describe: true, sourceLabel: fromAlbum ? "even-album" : "even-snap" });
    } catch (err) {
      if (els.visionSummary) els.visionSummary.textContent = `Camera failed: ${err && err.message ? err.message : "blocked"}`;
    }
  }

  async function stopCamera() {
    cameraOpen = false;
    if (cameraTimer) {
      clearInterval(cameraTimer);
      cameraTimer = null;
    }
    if (cameraStream) {
      try {
        for (const t of cameraStream.getTracks()) t.stop();
      } catch {}
      cameraStream = null;
    }
    if (els.cameraVideo) {
      els.cameraVideo.srcObject = null;
      els.cameraVideo.classList.add("ec-hidden");
    }
    if (els.cameraSnapPreview) els.cameraSnapPreview.classList.add("ec-hidden");
    if (els.cameraBox) els.cameraBox.classList.add("ec-hidden");
    if (els.callCameraBtn) els.callCameraBtn.textContent = "Camera";
    apiPost("vision/camera", { active: false, sourceLabel: "even-web" }).catch(() => {});
  }

  async function startCamera() {
    if (els.cameraBox) els.cameraBox.classList.remove("ec-hidden");
    cameraOpen = true;
    if (els.callCameraBtn) els.callCameraBtn.textContent = "Camera: On";

    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function") {
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: cameraFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (els.cameraVideo) {
          els.cameraVideo.srcObject = cameraStream;
          els.cameraVideo.classList.remove("ec-hidden");
          await els.cameraVideo.play().catch(() => {});
        }
        if (els.cameraSnapPreview) els.cameraSnapPreview.classList.add("ec-hidden");
        apiPost("vision/camera", { active: true, sourceLabel: `even-web-${cameraFacing}` }).catch(() => {});
        if (els.visionSummary) els.visionSummary.textContent = "Camera live — Polly can see what you show.";
        if (cameraTimer) clearInterval(cameraTimer);
        cameraTimer = setInterval(() => {
          if (cameraOpen && cameraStream && !document.hidden) {
            captureVideoFrame(false).catch(() => {});
          }
        }, 3000);
        setTimeout(() => {
          if (cameraOpen && cameraStream) captureVideoFrame(false).catch(() => {});
        }, 350);
        return;
      } catch {}
    }

    if (g2Bridge && typeof g2Bridge.captureImageFromCamera === "function") {
      await nativeSnapPhoto(false);
    } else if (els.visionSummary) {
      els.visionSummary.textContent = "Live camera blocked here. Tap Snap Photo or Pick Photo.";
    }
  }

  function buildContainerLayoutKey(compiled) {
    const sc = compiled.sdkContainer || {};
    const txtSig = (sc.textObject || [])
      .map((t) => `${t.containerID}:${t.xPosition}:${t.yPosition}:${t.width}:${t.height}`)
      .join(",");
    const imgSig = (sc.imageObject || [])
      .map((im) => `${im.containerID}:${im.xPosition}:${im.yPosition}:${im.width}:${im.height}`)
      .join(",");
    return [
      compiled.sceneType,
      compiled.isBlank ? 1 : 0,
      compiled.pauseIndicator ? 1 : 0,
      compiled.screenOff ? 1 : 0,
      (sc.listObject || []).length,
      txtSig,
      imgSig,
    ].join("|");
  }

  function pushVideoFrameToGlasses(frame) {
    if (!g2Bridge || !frame || !g2Started || g2ExitingApp || g2AppExited) return;
    if (g2OptimisticPause && Date.now() < g2OptimisticPause.until && g2OptimisticPause.paused) return;
    g2PendingVideoFrame = frame;
    if (g2PushInFlight) return;
    drainG2Queue();
  }

  async function pushToGlassesHardware(compiled) {
    if (!g2Bridge || !compiled || !compiled.sdkContainer || g2ExitingApp || g2AppExited) return;
    g2PendingCompiled = compiled;
    g2PendingVideoFrame = null;
    if (g2PushInFlight) return;
    await drainG2Queue();
  }

  async function drainG2Queue() {
    if (g2PushInFlight) return;
    g2PushInFlight = true;
    try {
      while (g2PendingCompiled || g2PendingVideoFrame) {
        if (g2PendingCompiled) {
          const current = g2PendingCompiled;
          g2PendingCompiled = null;
          const payloadJson = JSON.stringify(current.sdkContainer);
          const imageUpdates = Array.isArray(current.imageUpdates) && current.imageUpdates.length
            ? current.imageUpdates
            : current.imageUpdate && current.imageUpdate.imageData
              ? [current.imageUpdate]
              : [];
          const imgKey = imageUpdates
            .map((u) => u.key || String((u.imageData && u.imageData.length) || 0))
            .join("|");
          if (g2Started && payloadJson === lastPushedPayloadJson && imgKey === g2LastImageKey) {
            continue;
          }
          const layoutKey = buildContainerLayoutKey(current);
          try {
            if (!g2Started) {
              const res = await g2Bridge.createStartUpPageContainer(current.sdkContainer);
              if (isSdkFailure(res)) {
                await g2Bridge.rebuildPageContainer(current.sdkContainer);
              }
              g2Started = true;
              lastLayoutKey = layoutKey;
              lastPushedPayloadJson = payloadJson;
              g2LastImageKey = "";
              g2LastTileKeys = {};
            } else if (layoutKey !== lastLayoutKey || current.sceneType === "list") {
              await g2Bridge.rebuildPageContainer(current.sdkContainer);
              lastLayoutKey = layoutKey;
              lastPushedPayloadJson = payloadJson;
              g2LastImageKey = "";
              g2LastTileKeys = {};
            } else if (payloadJson !== lastPushedPayloadJson) {
              const txtContainers = current.sdkContainer.textObject || [];
              for (const tc of txtContainers) {
                if (g2PendingCompiled) break;
                await g2Bridge.textContainerUpgrade({
                  containerID: tc.containerID,
                  containerName: tc.containerName,
                  content: tc.content,
                  textColor: tc.textColor,
                });
              }
              lastPushedPayloadJson = payloadJson;
            }
            if (imageUpdates.length && imgKey !== g2LastImageKey && typeof g2Bridge.updateImageRawData === "function") {
              let preempted = false;
              let allOk = true;
              for (const upd of imageUpdates) {
                if (g2PendingCompiled) {
                  preempted = true;
                  break;
                }
                if (!upd || !upd.imageData) continue;
                if (upd.key && g2LastTileKeys[upd.containerID] === upd.key) continue;
                const imgRes = await g2Bridge.updateImageRawData({
                  containerID: upd.containerID,
                  containerName: upd.containerName,
                  imageData: upd.imageData,
                });
                if (isSdkFailure(imgRes)) {
                  allOk = false;
                  break;
                }
                if (upd.key) g2LastTileKeys[upd.containerID] = upd.key;
              }
              if (!preempted) {
                g2LastImageKey = allOk ? imgKey : "";
                if (!allOk) g2LastTileKeys = {};
              }
            } else if (!imageUpdates.length) {
              g2LastImageKey = "";
              g2LastTileKeys = {};
            }
          } catch (err) {
            g2LastTileKeys = {};
            g2LastImageKey = "";
            console.warn("[even-caster] G2 render warning:", err && err.message ? err.message : err);
          }
          continue;
        }

        if (g2PendingVideoFrame) {
          const frame = g2PendingVideoFrame;
          g2PendingVideoFrame = null;
          if (!g2Started || g2ExitingApp || g2AppExited || frame.pauseIndicator || frame.screenOff) continue;
          if (g2OptimisticPause && Date.now() < g2OptimisticPause.until && g2OptimisticPause.paused) continue;
          const tiles = Array.isArray(frame.tiles) ? frame.tiles : [];
          if (!tiles.length || typeof g2Bridge.updateImageRawData !== "function") continue;
          try {
            let preempted = false;
            let allOk = true;
            for (const t of tiles) {
              if (g2PendingCompiled || g2PendingVideoFrame) {
                preempted = true;
                break;
              }
              if (!t || t.changed === false || !t.b64) continue;
              if (t.key && g2LastTileKeys[t.containerID] === t.key) continue;
              const bytes = b64ToByteArray(t.b64);
              if (!bytes || !bytes.length) continue;
              const imgRes = await g2Bridge.updateImageRawData({
                containerID: t.containerID,
                containerName: t.containerName,
                imageData: bytes,
              });
              if (isSdkFailure(imgRes)) {
                allOk = false;
                break;
              }
              if (t.key) g2LastTileKeys[t.containerID] = t.key;
            }
            if (!preempted && allOk) {
              g2LastImageKey = tiles.map((t) => t.key || "").join("|");
            } else if (!allOk) {
              g2LastTileKeys = {};
              g2LastImageKey = "";
            }
          } catch {
            g2LastTileKeys = {};
            g2LastImageKey = "";
          }
        }
      }
    } finally {
      g2PushInFlight = false;
    }
  }

  function extractG2EventType(ev) {
    if (!ev || typeof ev !== "object") return null;
    const candidates = [
      ev.sysEvent && ev.sysEvent.eventType,
      ev.textEvent && ev.textEvent.eventType,
      ev.listEvent && ev.listEvent.eventType,
      ev.jsonData && ev.jsonData.eventType,
      ev.jsonData && ev.jsonData.event_type,
      ev.jsonData && ev.jsonData.Event_Type,
    ];
    for (const c of candidates) {
      if (c !== undefined && c !== null) return c;
    }
    return null;
  }

  function extractG2EventSource(ev) {
    if (!ev || typeof ev !== "object") return null;
    const candidates = [
      ev.sysEvent && ev.sysEvent.eventSource,
      ev.textEvent && ev.textEvent.eventSource,
      ev.listEvent && ev.listEvent.eventSource,
      ev.jsonData && ev.jsonData.eventSource,
      ev.jsonData && ev.jsonData.event_source,
      ev.jsonData && ev.jsonData.Event_Source,
    ];
    for (const c of candidates) {
      if (c !== undefined && c !== null) return c;
    }
    return null;
  }

  function normalizeG2EventSource(raw) {
    const EventSrc = (g2SdkMod && g2SdkMod.EventSourceType) || {};
    if (raw === EventSrc.TOUCH_EVENT_FROM_GLASSES_R || raw === 1) return "glasses_r";
    if (raw === EventSrc.TOUCH_EVENT_FROM_GLASSES_L || raw === 3) return "glasses_l";
    if (raw === EventSrc.TOUCH_EVENT_FROM_RING || raw === 2) return "ring";
    if (raw === EventSrc.TOUCH_EVENT_FORM_DUMMY_NULL || raw === 0 || raw === null || raw === undefined) return "";
    const s = String(raw).trim().toLowerCase();
    if (!s || s === "0" || s === "touch_event_form_dummy_null") return "";
    if (s === "1" || s === "touch_event_from_glasses_r" || s === "glasses_r" || s === "right") return "glasses_r";
    if (s === "3" || s === "touch_event_from_glasses_l" || s === "glasses_l" || s === "left") return "glasses_l";
    if (s === "2" || s === "touch_event_from_ring" || s === "ring") return "ring";
    return s;
  }

  function isRightTempleLongPress(ev) {
    const OsEv = (g2SdkMod && g2SdkMod.OsEventTypeList) || {};
    const et = extractG2EventType(ev);
    const isLongPress =
      et === OsEv.LONG_PRESS_EVENT ||
      et === 9 ||
      String(et || "").toUpperCase() === "LONG_PRESS_EVENT";
    if (!isLongPress) return false;
    const src = normalizeG2EventSource(extractG2EventSource(ev));
    if (src === "glasses_l" || src === "ring") return false;
    return true;
  }

  function isVideoActiveState(video, activeScene) {
    if (video && video.streaming) return true;
    return Boolean(
      activeScene &&
        activeScene.type !== "list" &&
        activeScene.source !== "video:list" &&
        (activeScene.channel === "video" || String(activeScene.source || "").startsWith("video:"))
    );
  }

  function isTempleTapEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (ev.audioEvent || ev.menuItemClickEvent) return false;
    if (ev.sysEvent && (ev.sysEvent.imuData || ev.sysEvent.systemExitReasonCode !== undefined)) return false;
    const src = normalizeG2EventSource(extractG2EventSource(ev));
    if (src === "ring") return false;
    const OsEv = (g2SdkMod && g2SdkMod.OsEventTypeList) || {};
    const et = extractG2EventType(ev);
    if (et === null || et === undefined) {
      return Boolean(ev.sysEvent || ev.textEvent || ev.listEvent);
    }
    const etStr = String(et).trim().toUpperCase();
    return et === OsEv.CLICK_EVENT || et === 0 || etStr === "0" || etStr === "CLICK_EVENT";
  }

  function isLeftTempleTap(ev) {
    return isTempleTapEvent(ev) && normalizeG2EventSource(extractG2EventSource(ev)) === "glasses_l";
  }

  let g2LastTempleTapAt = 0;
  let g2LastDoubleTapAt = 0;

  function isDoubleTapEvent(ev) {
    const OsEv = (g2SdkMod && g2SdkMod.OsEventTypeList) || {};
    const et = extractG2EventType(ev);
    if (et === null || et === undefined) return false;
    const etStr = String(et).trim().toUpperCase();
    return (
      et === OsEv.DOUBLE_CLICK_EVENT ||
      et === 3 ||
      etStr === "3" ||
      etStr === "DOUBLE_CLICK_EVENT"
    );
  }

  async function toggleG2PauseFromTemple(eventSource = "glasses_l", { videoActive = false } = {}) {
    const now = Date.now();
    if (now - g2LastTempleTapAt < 260) return;
    const src = eventSource || "glasses_l";
    g2LastTempleTapAt = now;
    resetG2VadState();
    g2PreRoll = [];

    const currentlyPaused = g2OptimisticPause && now < g2OptimisticPause.until
      ? g2OptimisticPause.paused
      : videoActive
        ? Boolean(
            latestState && latestState.video && latestState.video.streaming
              ? latestState.video.paused
              : latestState && latestState.call && latestState.call.listeningPaused
          )
        : Boolean(latestState && latestState.call && latestState.call.listeningPaused);
    const nextPaused = !currentlyPaused;

    g2OptimisticPause = { paused: nextPaused, until: now + 2500 };
    g2PendingVideoFrame = null;
    if (g2Bridge) {
      if (nextPaused && g2CachedPauseDotCompiled) {
        pushToGlassesHardware(g2CachedPauseDotCompiled);
      } else if (!nextPaused && videoActive && g2CachedCameraCompiled) {
        pushToGlassesHardware(g2CachedCameraCompiled);
      }
    }
    try {
      const res = await apiPost("hud/input", { kind: "tap", eventSource: src, paused: nextPaused, fromGlasses: true });
      const paused = Boolean((res && res.paused) || (res && res.call && res.call.listeningPaused));
      if (g2OptimisticPause && paused === g2OptimisticPause.paused) {
        g2OptimisticPause = null;
      }
      const inCam = Boolean(videoActive || (res && res.videoActive));
      if (inCam) {
        toastUi(paused ? "Paused · Tap temple to return to camera" : "Camera feed restored · Listening");
      } else {
        toastUi(paused ? "Polly paused (left temple)" : "Polly resumed (left temple)");
      }
    } catch (err) {
      g2OptimisticPause = null;
      toastUi(`Pause toggle failed: ${err && err.message ? err.message : "error"}`, "error");
    }
  }

  function isForegroundEnterEvent(ev) {
    const OsEv = (g2SdkMod && g2SdkMod.OsEventTypeList) || {};
    const et = extractG2EventType(ev);
    return (
      et === OsEv.FOREGROUND_ENTER_EVENT ||
      et === 4 ||
      String(et || "").toUpperCase() === "FOREGROUND_ENTER_EVENT"
    );
  }

  async function endCallAndExitGlasses(reason = "glasses_right_long_press") {
    if (g2ExitingApp || Date.now() - g2LastExitAt < 1500) return;
    g2ExitingApp = true;
    g2LastExitAt = Date.now();
    if (audioPlayer) {
      try { audioPlayer.pause(); } catch {}
    }
    try { await stopG2MicLoop(); } catch {}
    try { await stopCamera(); } catch {}

    await Promise.race([
      apiPost("hud/input", { kind: "long_press", eventSource: "glasses_r", fromGlasses: true }).catch(() =>
        apiPost("call/end", { reason }).catch(() => {})
      ),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);

    if (g2Bridge && typeof g2Bridge.shutDownPageContainer === "function") {
      await g2Bridge.shutDownPageContainer(0).catch(() => {});
    }
    g2Started = false;
    lastLayoutKey = "";
    lastPushedPayloadJson = "";
    g2LastImageKey = "";
    g2PendingCompiled = null;
    g2AppExited = true;
    g2ExitingApp = false;
    toastUi("Call ended & closed on G2");
  }

  async function initEvenG2Bridge(explicit = false) {
    const inEvenWebView = typeof window !== "undefined" && Boolean(window.flutter_inappwebview);
    const wantsGlasses = inEvenWebView || explicit || new URLSearchParams(window.location.search).get("glasses") === "1";
    if (wantsGlasses) {
      document.body.classList.add("glasses-mode");
    }
    if (!inEvenWebView && !explicit) return;

    try {
      g2SdkMod = await import("./vendor/even-hub-sdk.mjs");
      const bridge = await g2SdkMod.waitForEvenAppBridge();
      g2Bridge = bridge;

      const devInfo = await bridge.getDeviceInfo().catch(() => null);
      await apiPost("hud/device", {
        mode: "glasses",
        connected: Boolean(devInfo),
        sn: (devInfo && devInfo.sn) || "",
      }).catch(() => {});

      bridge.onDeviceStatusChanged((st) => {
        apiPost("hud/device", {
          mode: "glasses",
          connected: st && typeof st.isConnected === "function" ? st.isConnected() : true,
          sn: (st && st.sn) || "",
          batteryLevel: st && st.batteryLevel != null ? st.batteryLevel : null,
          isWearing: Boolean(st && st.isWearing),
          isCharging: Boolean(st && st.isCharging),
          isInCase: Boolean(st && st.isInCase),
        }).catch(() => {});
      });

      const OsEvent = g2SdkMod.OsEventTypeList || {};
      const eventTypeOf = (env) => {
        if (!env || typeof env !== "object") return null;
        return env.eventType === undefined || env.eventType === null ? 0 : env.eventType;
      };

      bridge.onEvenHubEvent(async (ev) => {
        if (!ev) return;

        // Right-temple long press always ends active call and closes the EvenHub app (even in voice-only mode)
        if (isRightTempleLongPress(ev)) {
          await endCallAndExitGlasses("glasses_right_long_press");
          return;
        }

        if (isForegroundEnterEvent(ev)) {
          if (g2AppExited) {
            g2AppExited = false;
            g2Started = false;
            lastLayoutKey = "";
            lastPushedPayloadJson = "";
            g2LastImageKey = "";
            if (latestState && latestState.compiled) {
              await pushToGlassesHardware(latestState.compiled);
            }
            await startG2MicLoop();
          }
          return;
        }

        if (g2ExitingApp || g2AppExited) return;

        const videoActive = Boolean(latestState && isVideoActiveState(latestState.video, latestState.activeScene));
        if (isDoubleTapEvent(ev)) {
          if (videoActive && Date.now() - g2LastDoubleTapAt > 400) {
            g2LastDoubleTapAt = Date.now();
            const evSrc = normalizeG2EventSource(extractG2EventSource(ev)) || "glasses_r";
            await apiPost("hud/input", { kind: "double_tap", eventSource: evSrc, fromGlasses: true }).catch(() => {});
            return;
          }
        }

        if (isLeftTempleTap(ev)) {
          await toggleG2PauseFromTemple("glasses_l", { videoActive });
          return;
        }
        if (videoActive && isTempleTapEvent(ev)) {
          const evSrc = normalizeG2EventSource(extractG2EventSource(ev)) || "glasses_r";
          await toggleG2PauseFromTemple(evSrc, { videoActive: true });
          return;
        }

        // Always process hands-free G2 microphone PCM16 frames via VAD
        if (ev.audioEvent && ev.audioEvent.audioPcm) {
          if (Date.now() - g2LastTempleTapAt < 320) return;
          const chunk = toUint8Array(ev.audioEvent.audioPcm);
          if (!chunk || !chunk.length || !g2MicRunning || g2SendingTurn) return;
          const rms = computeChunkRms(chunk);
          const thresh = Math.max(115, g2NoiseFloor * 2.05);
          if (!g2Speaking) {
            g2NoiseCount = Math.min(40, g2NoiseCount + 1);
            g2NoiseFloor = g2NoiseFloor + (rms - g2NoiseFloor) / g2NoiseCount;
            g2PreRoll.push(chunk);
            if (g2PreRoll.length > CALL_PRE_ROLL_MAX) g2PreRoll.shift();

            if (rms >= thresh) {
              g2OnsetCount += 1;
              if (g2OnsetCount >= 2) {
                g2Speaking = true;
                g2OnsetCount = 0;
                g2SpeechStartAt = Date.now();
                g2LastSpeechAt = g2SpeechStartAt;
                g2UtteranceChunks = g2PreRoll.slice();
                g2UtteranceBytes = g2UtteranceChunks.reduce((acc, c) => acc + c.length, 0);
                g2PreRoll = [];
                if (
                  latestState &&
                  latestState.compiled &&
                  latestState.compiled.idleFaded &&
                  !latestState.screenOff &&
                  !(latestState.call && latestState.call.listeningPaused)
                ) {
                  apiPost("hud/idle", { wake: true }).catch(() => {});
                }
              }
            } else {
              g2OnsetCount = 0;
            }
          } else {
            if (rms >= thresh * 0.85) {
              g2LastSpeechAt = Date.now();
            }
            if (g2UtteranceBytes + chunk.length <= CALL_MAX_UTTERANCE_BYTES) {
              g2UtteranceChunks.push(chunk);
              g2UtteranceBytes += chunk.length;
            }
          }
          return;
        }

        // Ignore glasses touch/swipe/menu events unless explicitly enabled
        if (!latestState || !latestState.touchInputEnabled) {
          return;
        }

        const listType = eventTypeOf(ev.listEvent);
        const textType = eventTypeOf(ev.textEvent);
        const sysType = eventTypeOf(ev.sysEvent);
        const activeType = sysType !== null ? sysType : textType !== null ? textType : listType;
        const normSource = normalizeG2EventSource(extractG2EventSource(ev)) || undefined;

        if (ev.menuItemClickEvent) {
          await apiPost("hud/input", { kind: "menu_click", itemId: ev.menuItemClickEvent.itemID, eventSource: normSource, fromGlasses: true }).catch(() => {});
          return;
        }

        if (activeType === OsEvent.DOUBLE_CLICK_EVENT || activeType === 3) {
          await apiPost("hud/input", { kind: "double_tap", eventSource: normSource, fromGlasses: true }).catch(() => {});
        } else if (activeType === OsEvent.SCROLL_TOP_EVENT || activeType === 1) {
          await apiPost("hud/input", { kind: "scroll_up", eventSource: normSource, fromGlasses: true }).catch(() => {});
        } else if (activeType === OsEvent.SCROLL_BOTTOM_EVENT || activeType === 2) {
          await apiPost("hud/input", { kind: "scroll_down", eventSource: normSource, fromGlasses: true }).catch(() => {});
        } else if (activeType === OsEvent.CLICK_EVENT || activeType === 0) {
          if (ev.listEvent) {
            await apiPost("hud/input", {
              kind: "list_select",
              index: ev.listEvent.currentSelectItemIndex,
              pageLocal: true,
              eventSource: normSource,
              fromGlasses: true,
            }).catch(() => {});
          } else {
            await apiPost("hud/input", { kind: "tap", eventSource: normSource, fromGlasses: true }).catch(() => {});
          }
        }
      });

      if (latestState && latestState.compiled) {
        await pushToGlassesHardware(latestState.compiled);
      }
      await startG2MicLoop();
      toastUi("Even G2 hands-free voice connected");
    } catch (err) {
      if (explicit) {
        toastUi(`Even bridge unavailable outside Even App (${err.message})`, "error");
      }
    }
  }

  async function refreshEvenAiStatus() {
    if (!els.evenAiRecentList) return;
    try {
      const st = await fetch("./api/even-ai/status").then((r) => r.json());
      if (!st || !st.ok) return;
      const items = (st.recent || []).slice(0, 8).map((ex) => {
        const time = ex.ts ? new Date(ex.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
        const tag = ex.fastPath ? "FAST" : ex.model || "AGY";
        return el("li", {
          textContent: `${time} [${tag} · ${ex.latencyMs}ms] "${ex.prompt}" -> ${ex.reply}`,
        });
      });
      if (!items.length) {
        items.push(el("li", { textContent: "No Even AI Custom Agent requests yet." }));
      }
      els.evenAiRecentList.replaceChildren(...items);
    } catch {}
  }

  async function refreshEvenAiConfig() {
    if (!els.evenAiSessionMode || !els.evenAiSessionSelect) return;
    try {
      const data = await fetch("./api/even-ai/config").then((r) => r.json());
      if (!data || !data.ok) return;
      const cfg = data.config || { sessionMode: "default", pinnedSessionId: null, pinnedSessionTitle: null };
      evenAiConfig = cfg;
      const mode = cfg.sessionMode || "default";
      els.evenAiSessionMode.value = mode;

      const sessions = Array.isArray(data.sessions) ? data.sessions : [];
      const opts = [el("option", { value: "", textContent: "(Auto-create / none pinned)" })];
      for (const s of sessions) {
        const star = s.isDefault ? "★ " : "";
        const ws = s.workspaceName ? ` [${s.workspaceName}]` : "";
        opts.push(el("option", { value: s.id, textContent: `${star}${s.title}${ws}` }));
      }
      els.evenAiSessionSelect.replaceChildren(...opts);

      if (mode === "rolling") {
        els.evenAiSessionSelect.value = "";
        els.evenAiSessionSelect.disabled = true;
      } else if (mode === "pinned") {
        els.evenAiSessionSelect.disabled = false;
        els.evenAiSessionSelect.value = cfg.pinnedSessionId || "";
      } else {
        els.evenAiSessionSelect.disabled = false;
        els.evenAiSessionSelect.value = data.agyDefaultSessionId || "";
      }

      if (els.evenAiRoutingNote) {
        const targetLabel = data.effectiveSessionTitle || data.effectiveSessionId || "auto-create on next message";
        const modeDesc =
          mode === "default"
            ? `Shared default -> ${targetLabel}`
            : mode === "pinned"
              ? `Dedicated Even AI -> ${targetLabel}`
              : `Rolling 15m chat -> ${targetLabel}`;
        els.evenAiRoutingNote.textContent = `${modeDesc} · Voice: say "list sessions", "switch to <name>", or "which session".`;
      }
    } catch {}
  }

  async function setEvenAiTargetSession(sessionId, sessionTitle) {
    const mode = (evenAiConfig && evenAiConfig.sessionMode) || (els.evenAiSessionMode && els.evenAiSessionMode.value) || "default";
    const payload =
      mode === "default"
        ? { sessionMode: "default", defaultSessionId: sessionId || null }
        : { sessionMode: "pinned", pinnedSessionId: sessionId || null, pinnedSessionTitle: sessionTitle || null };
    const updated = await apiPost("even-ai/config", payload);
    toastUi(
      mode === "default"
        ? "Default AGY session updated (Even AI & Whisper Flow)"
        : "Even AI pinned session updated",
      "ok"
    );
    await Promise.all([refreshEvenAiConfig(), refreshPalaceAndComms()]);
    return updated;
  }

  let lastPalaceRefresh = 0;

  async function refreshPalaceAndComms() {
    lastPalaceRefresh = Date.now();
    try {
      const [palace, comms] = await Promise.all([
        fetch("./api/palace").then((r) => r.json()).catch(() => null),
        fetch("./api/comms/sessions").then((r) => r.json()).catch(() => null),
      ]);

      if (palace && palace.ok && els.palaceMemoriesList) {
        if (els.palaceSheetLink) {
          if (palace.sheetUrl) {
            els.palaceSheetLink.href = palace.sheetUrl;
            els.palaceSheetLink.classList.remove("ec-chip-hidden");
          } else {
            els.palaceSheetLink.classList.add("ec-chip-hidden");
          }
        }
        const memItems = (palace.memories || []).slice(0, 15).map((m) => {
          const btn = el("button", {
            type: "button",
            className: "ec-history-btn",
            textContent: `[${m.category || "Memory"}] ${m.title || "(untitled)"}`,
            on: {
              click: () => {
                apiPost("hud/scene", {
                  type: "card",
                  title: m.title || "Memory",
                  lines: [
                    m.category ? `Category: ${m.category}` : null,
                    m.content || "",
                    Array.isArray(m.tags) && m.tags.length ? `Tags: ${m.tags.join(", ")}` : null,
                  ].filter(Boolean),
                  footer: "Waymark Mental Palace",
                  source: "studio:palace",
                }).catch((err) => toastUi(err.message, "error"));
              },
            },
          });
          return el("li", {}, [btn]);
        });
        if (!memItems.length) {
          memItems.push(el("li", { textContent: "No Mental Palace memories yet." }));
        }
        els.palaceMemoriesList.replaceChildren(...memItems);

        if (els.waymarkSheetsList) {
          const sheetItems = (palace.sheets || []).slice(0, 15).map((sh) => {
            const prefix = sh.isMentalPalace ? "[Palace] " : "[Sheet] ";
            const btn = el("button", {
              type: "button",
              className: "ec-history-btn",
              textContent: `${prefix}${sh.name}`,
              on: {
                click: async () => {
                  try {
                    const prev = await fetch(`./api/waymark/sheets/${encodeURIComponent(sh.id)}`).then((r) => r.json());
                    const rows = Array.isArray(prev.rows) ? prev.rows : [];
                    const lines = rows.slice(0, 8).map((r) => r.slice(0, 3).filter(Boolean).join(" · ")).filter(Boolean);
                    await apiPost("hud/scene", {
                      type: "card",
                      title: prev.title || sh.name,
                      lines: lines.length ? lines : ["(empty sheet)"],
                      footer: "Waymark Preview",
                      source: "studio:waymark",
                    });
                  } catch (err) {
                    toastUi(err.message, "error");
                  }
                },
              },
            });
            return el("li", {}, [btn]);
          });
          if (!sheetItems.length) {
            sheetItems.push(el("li", { textContent: "No Waymark sheets found." }));
          }
          els.waymarkSheetsList.replaceChildren(...sheetItems);
        }
      }

      if (comms && comms.ok && els.commsSessionsList) {
        const currentMode = (evenAiConfig && evenAiConfig.sessionMode) || "default";
        const currentPinned = evenAiConfig && evenAiConfig.pinnedSessionId;
        const sessItems = (comms.sessions || []).slice(0, 12).map((s) => {
          const badge = s.running ? "RUN" : s.needsInput ? "INPUT" : (s.status || "IDLE");
          const star = s.isDefault ? "★ " : "";
          const isTarget =
            currentMode === "default"
              ? Boolean(s.isDefault)
              : currentMode === "pinned" && Boolean(currentPinned && currentPinned === s.id);
          const btn = el("button", {
            type: "button",
            className: "ec-history-btn",
            textContent: `${star}[${badge}] ${s.title || s.id}`,
            on: {
              click: async () => {
                try {
                  const detail = await fetch(`./api/comms/sessions/${encodeURIComponent(s.id)}`).then((r) => r.json());
                  const lines = (detail.lines && detail.lines.length) ? detail.lines : [detail.summary || s.summary || "No output yet."];
                  await apiPost("hud/scene", {
                    type: "card",
                    title: s.title || "AGY Session",
                    lines,
                    footer: `Session: ${s.id}`,
                    source: "studio:comms",
                  });
                } catch (err) {
                  toastUi(err.message, "error");
                }
              },
            },
          });
          const pinBtn = el("button", {
            type: "button",
            className: isTarget ? "ec-btn ec-btn-accent ec-btn-sm" : "ec-btn ec-btn-ghost ec-btn-sm",
            textContent: isTarget ? (currentMode === "default" ? "★ Default" : "Active") : "Talk Here",
            on: {
              click: async (ev) => {
                ev.stopPropagation();
                try {
                  await setEvenAiTargetSession(s.id, s.title || s.id);
                } catch (err) {
                  toastUi(err.message, "error");
                }
              },
            },
          });
          return el("li", { className: "ec-session-row" }, [btn, pinBtn]);
        });
        if (!sessItems.length) {
          sessItems.push(el("li", { textContent: "No active AGY sessions." }));
        }
        els.commsSessionsList.replaceChildren(...sessItems);
      }
    } catch {}
  }

  function renderWorkflowsUi(wfState) {
    if (!wfState || !Array.isArray(wfState.workflows)) return;
    if (els.workflowPills) {
      const shown = wfState.workflows.filter(
        (wf) => wf.id === "call" || wf.id === "copilot" || !wf.builtin || wf.id === wfState.activeId
      );
      const pills = shown.map((wf) =>
        el("button", {
          type: "button",
          className: wf.id === wfState.activeId ? "ec-btn pc-btn-accent ec-btn-accent" : "ec-btn ec-btn-ghost",
          textContent: wf.name,
          on: {
            click: () => apiPost("workflows/activate", { id: wf.id }).catch((e) => toastUi(e.message, "error")),
          },
        })
      );
      els.workflowPills.replaceChildren(...pills);
    }
    if (els.workflowList) {
      const rows = wfState.workflows.map((wf) => {
        const isActive = wf.id === wfState.activeId;
        const btn = el("button", {
          type: "button",
          className: isActive ? "ec-btn ec-btn-accent ec-btn-sm" : "ec-btn ec-btn-ghost ec-btn-sm",
          textContent: isActive ? `Active: ${wf.name}` : `Use ${wf.name}`,
          on: {
            click: () => apiPost("workflows/activate", { id: wf.id }).catch((e) => toastUi(e.message, "error")),
          },
        });
        const label = el("span", {
          textContent: ` [${wf.mode}] ${wf.description || wf.systemPrompt || ""}`.slice(0, 120),
        });
        const children = [btn, label];
        if (!wf.builtin) {
          children.push(
            el("button", {
              type: "button",
              className: "ec-btn ec-btn-danger ec-btn-sm",
              textContent: "Delete",
              on: {
                click: async () => {
                  try {
                    const res = await fetch(`./api/workflows/${encodeURIComponent(wf.id)}`, { method: "DELETE" });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    toastUi(`Deleted ${wf.name}`, "ok");
                  } catch (e) {
                    toastUi(e.message, "error");
                  }
                },
              },
            })
          );
        }
        return el("li", { className: "ec-session-row" }, children);
      });
      els.workflowList.replaceChildren(...rows);
    }
  }

  function renderCallCard(nextState) {
    const call = nextState && nextState.call ? nextState.call : null;
    const wfState = nextState && nextState.workflows ? nextState.workflows : null;
    if (wfState) renderWorkflowsUi(wfState);
    if (!call) return;
    const paused = Boolean(call.listeningPaused);
    const audioOn = Boolean(call.audioEnabled);
    const activeWf = wfState && wfState.activeId ? wfState.activeId : "call";
    if (els.callStatusPill) {
      els.callStatusPill.textContent = paused
        ? "PAUSED"
        : activeWf !== "call" && wfState && wfState.activeName
          ? wfState.activeName.toUpperCase()
          : String(call.state || "live").toUpperCase();
      els.callStatusPill.classList.toggle("ok", !paused);
    }
    if (els.callPauseBtn) {
      els.callPauseBtn.textContent = paused ? "Resume" : "Pause";
    }
    if (els.callAudioBtn) {
      els.callAudioBtn.textContent = audioOn ? "Audio: ON" : "Audio: OFF";
      els.callAudioBtn.setAttribute("aria-pressed", audioOn ? "true" : "false");
    }
    if (els.callTranscriptList) {
      const turns = Array.isArray(call.turns) ? call.turns.slice(-8) : [];
      const items = [];
      if (activeWf === "copilot" && wfState && Array.isArray(wfState.recentTips) && wfState.recentTips.length) {
        for (const tip of wfState.recentTips.slice(0, 8)) {
          const labels = Array.isArray(tip.kgLabels) && tip.kgLabels.length ? ` (${tip.kgLabels.slice(0, 2).join(", ")})` : "";
          items.push(el("li", { textContent: `[${tip.sourceTag || "KG Co-Pilot"}${labels}] ${tip.tip || ""}` }));
        }
      } else {
        for (const t of turns) {
          items.push(
            el("li", {
              textContent: `${t.role === "assistant" ? "Polly" : t.speakerName || "You"}: ${t.text || ""}`,
            })
          );
        }
        if (call.streamingText) {
          items.push(el("li", { textContent: `Polly (live): ${call.streamingText}` }));
        }
      }
      if (!items.length) {
        items.push(
          el("li", {
            textContent:
              activeWf === "copilot"
                ? "Co-Pilot listening silently for helpful tips."
                : "No call turns yet.",
          })
        );
      }
      els.callTranscriptList.replaceChildren(...items);

      const latestAssistant = [...turns].reverse().find((t) => t && t.role === "assistant" && t.id);
      if (!initializedTurns) {
        initializedTurns = true;
        if (latestAssistant) lastSpokenTurnId = latestAssistant.id;
      } else if (latestAssistant && latestAssistant.id !== lastSpokenTurnId) {
        lastSpokenTurnId = latestAssistant.id;
        if (audioOn) playReplyAudio(latestAssistant.text);
      }
    }
    if (els.callLogsList) {
      const logs = Array.isArray(call.activityLogs) ? call.activityLogs.slice(-8).reverse() : [];
      const items = logs.map((e) =>
        el("li", { textContent: `[${e.kind || "info"}] ${e.summary || ""}` })
      );
      if (!items.length) items.push(el("li", { textContent: "No recent call logs." }));
      els.callLogsList.replaceChildren(...items);
    }
    if (els.visionSummary && call.vision && Array.isArray(call.vision.observations) && call.vision.observations.length) {
      const latest = call.vision.observations[0];
      if (latest && latest.summary) {
        els.visionSummary.textContent = `Saw: ${latest.summary}`;
      }
    }
  }

  let cachedVideoSources = [];

  function renderVideoChips() {
    if (!els.videoChips) return;
    const video = latestState && latestState.video ? latestState.video : null;
    const activeSourceId = video && video.streaming ? String(video.sourceId || "") : "";
    if (!cachedVideoSources.length) {
      els.videoChips.replaceChildren();
      return;
    }
    const buttons = cachedVideoSources.slice(0, 12).map((s) => {
      const isLive = Boolean(activeSourceId && activeSourceId === s.id);
      const shortLabel = String(s.label || s.id).replace(/^Frigate\s*·\s*/i, "");
      const offlineSuffix = !isLive && s.online === false ? " (off)" : "";
      const btn = el("button", {
        type: "button",
        className: isLive ? "ec-btn ec-btn-accent" : "ec-btn ec-btn-ghost",
        textContent: isLive ? `LIVE · ${shortLabel} (Stop)` : `${shortLabel}${offlineSuffix}`,
        on: {
          click: async () => {
            try {
              if (isLive) {
                const res = await apiPost("video/stop", {});
                if (res && res.video) renderVideoState(res.video);
                toastUi("Exited camera mode", "ok");
              } else {
                if (els.videoSourceSelect) els.videoSourceSelect.value = s.id;
                const res = await apiPost("video/start", { sourceId: s.id });
                if (res && res.video) renderVideoState(res.video);
                toastUi(`Streaming ${shortLabel} to G2`, "ok");
              }
            } catch (err) {
              toastUi(err.message, "error");
            }
          },
        },
      });
      return btn;
    });
    els.videoChips.replaceChildren(...buttons);
  }

  function renderVideoState(video) {
    const active = Boolean(video && video.streaming);
    const isPaused = Boolean(active && video.paused);
    const isFull = Boolean(active && video.fullscreen);
    const label = (video && (video.title || video.sourceId)) || "Live stream";
    if (els.videoStreamPill) {
      if (!active) {
        els.videoStreamPill.textContent = "Idle";
        els.videoStreamPill.classList.remove("is-live");
      } else if (isPaused) {
        els.videoStreamPill.textContent = `PAUSED · ${label}`;
        els.videoStreamPill.classList.remove("is-live");
      } else {
        const frames = Number(video.frameCount || 0);
        els.videoStreamPill.textContent = `${isFull ? "FULL" : "LIVE"} · ${label} (${frames}f)`;
        els.videoStreamPill.classList.add("is-live");
      }
    }
    if (els.liveStreamBanner) {
      els.liveStreamBanner.classList.toggle("ec-hidden", !active);
      if (active && els.liveStreamBannerText) {
        els.liveStreamBannerText.textContent = isPaused
          ? `PAUSED: ${label} · Tap temple to return · Double-tap to exit`
          : `${isFull ? "LIVE · FULL" : "LIVE"}: ${label} · Tap temple to pause · Double-tap to exit`;
      }
    }
    if (els.liveStreamFullscreenBtn) {
      els.liveStreamFullscreenBtn.textContent = isFull ? "Shrink" : "Full Screen";
      els.liveStreamFullscreenBtn.classList.toggle("ec-btn-accent", isFull);
      els.liveStreamFullscreenBtn.classList.toggle("ec-btn-ghost", !isFull);
    }
    if (els.videoFullscreenBtn) {
      els.videoFullscreenBtn.textContent = isFull ? "Shrink" : "Full Screen";
      els.videoFullscreenBtn.classList.toggle("ec-btn-accent", isFull);
      els.videoFullscreenBtn.classList.toggle("ec-btn-ghost", !isFull);
    }
    renderVideoChips();
  }

  async function refreshVideoSources(forceRefresh = false) {
    if (!els.videoSourceSelect && !els.videoChips) return;
    try {
      const data = await fetch(`./api/video/sources${forceRefresh ? "?refresh=1" : ""}`).then((r) => r.json());
      if (!data || !data.ok) return;
      const sources = Array.isArray(data.sources) ? data.sources : [];
      cachedVideoSources = sources;
      if (els.videoSourceSelect) {
        const prev = els.videoSourceSelect.value;
        els.videoSourceSelect.innerHTML = "";
        if (!sources.length) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "No discovered cameras — enter URL below";
          els.videoSourceSelect.appendChild(opt);
        } else {
          for (const s of sources) {
            const opt = document.createElement("option");
            opt.value = s.id;
            opt.textContent = `${s.label} (${s.kind || s.streamType || "stream"})`;
            els.videoSourceSelect.appendChild(opt);
          }
          if (prev && sources.some((s) => s.id === prev)) {
            els.videoSourceSelect.value = prev;
          }
        }
      }
      renderVideoChips();
      if (data.video) renderVideoState(data.video);
    } catch {}
  }

  function renderRtmpState(rtmp) {
    if (!els.rtmpStatusPill) return;
    if (!rtmp || !rtmp.available) {
      els.rtmpStatusPill.textContent = "FFmpeg unavailable";
      els.rtmpStatusPill.classList.remove("is-live");
      return;
    }
    if (els.rtmpLanUrl) els.rtmpLanUrl.value = rtmp.lanUrl || "";
    if (els.rtmpKeyInput) els.rtmpKeyInput.value = rtmp.streamKey || "";
    if (els.rtmpPollyCheck) els.rtmpPollyCheck.checked = Boolean(rtmp.pushToPolly);
    if (els.rtmpPortLabel) els.rtmpPortLabel.textContent = String(rtmp.port || 1935);
    if (els.rtmpLanIpLabel) els.rtmpLanIpLabel.textContent = String(rtmp.lanIp || "this host");

    if (rtmp.live) {
      els.rtmpStatusPill.textContent = `LIVE · ${rtmp.fps || 0} FPS (${rtmp.frameCount || 0}f)`;
      els.rtmpStatusPill.classList.add("is-live");
      if (els.rtmpPreviewWrap) els.rtmpPreviewWrap.classList.remove("ec-hidden");
      if (els.rtmpPreviewImg && !els.rtmpPreviewImg.getAttribute("src")) {
        els.rtmpPreviewImg.setAttribute("src", `./api/rtmp/stream.mjpg?t=${Date.now()}`);
      }
    } else {
      els.rtmpStatusPill.textContent = rtmp.listening ? `Listening :${rtmp.port || 1935}` : "Idle";
      els.rtmpStatusPill.classList.remove("is-live");
      if (els.rtmpPreviewWrap) els.rtmpPreviewWrap.classList.add("ec-hidden");
      if (els.rtmpPreviewImg && els.rtmpPreviewImg.getAttribute("src")) {
        els.rtmpPreviewImg.removeAttribute("src");
      }
    }
  }

  async function refreshRtmpStatus() {
    if (!els.rtmpStatusPill) return;
    try {
      const data = await fetch("./api/rtmp/status").then((r) => r.json());
      if (data && data.ok && data.rtmp) renderRtmpState(data.rtmp);
    } catch {}
  }

  function formatCaptureTrigger(trigger) {
    if (trigger === "ble-shutter" || trigger === "ble-shutter-ios" || trigger === "ble-shutter-android") return "AB Shutter3";
    if (trigger === "c300-button") return "C300 Button";
    if (trigger === "echo-button") return "Echo Button";
    if (trigger === "ui-button") return "Snapshot";
    return trigger || "Capture";
  }

  let latestShutterConfig = null;

  function renderShutterConfig(shutter) {
    if (!shutter || !els.shutterStatusPill) return;
    latestShutterConfig = shutter;
    const active = Boolean(shutter.enabled && shutter.autoStartAgy);
    els.shutterStatusPill.textContent = active ? `AGY · ${shutter.label || "Active"}` : "Save Only";
    els.shutterStatusPill.classList.toggle("is-live", active);

    const focusedEl = document.activeElement;
    if (els.shutterLabelInput && focusedEl !== els.shutterLabelInput) {
      els.shutterLabelInput.value = shutter.label || "";
    }
    if (els.shutterPromptInput && focusedEl !== els.shutterPromptInput) {
      els.shutterPromptInput.value = shutter.promptWrapper || "";
    }
    if (els.shutterAutoAgyCheck) {
      els.shutterAutoAgyCheck.checked = active;
    }
    if (els.shutterSessionSelect) {
      els.shutterSessionSelect.value = shutter.sessionPolicy === "default" ? "default" : "new";
    }
    for (const btn of document.querySelectorAll(".ec-shutter-preset-btn")) {
      const pid = btn.dataset.shutterPreset;
      btn.classList.toggle("is-active", pid && pid === shutter.presetId);
    }
  }

  async function refreshShutterConfig() {
    if (!els.shutterStatusPill) return;
    try {
      const data = await fetch("./api/shutter/config").then((r) => r.json());
      if (data && data.ok && data.shutter) renderShutterConfig(data.shutter);
    } catch {}
  }

  function renderCaptures(captures) {
    if (!els.capturesGrid) return;
    const list = Array.isArray(captures) ? captures : [];
    if (els.capturesCountPill) {
      els.capturesCountPill.textContent = `${list.length} saved`;
    }
    if (!list.length) {
      els.capturesGrid.replaceChildren(
        el("p", { className: "ec-muted", textContent: "Press the SJCAM C300 button or tap Save Capture to store images for AI, G2, and pipelines." })
      );
      return;
    }
    const cards = list.map((cap) => {
      const imgUrl = `./api/captures/${encodeURIComponent(cap.id)}.jpg`;
      const timeLabel = cap.capturedAt ? cap.capturedAt.slice(11, 19) : "";
      const link = el("a", { href: imgUrl, target: "_blank", rel: "noopener noreferrer" }, [
        el("img", { className: "ec-cap-thumb", src: imgUrl, alt: `Capture ${cap.id}`, loading: "lazy" }),
      ]);
      const meta = el("div", { className: "ec-cap-meta" }, [
        el("span", { className: "ec-cap-badge", textContent: formatCaptureTrigger(cap.trigger) }),
        el("span", { textContent: timeLabel }),
      ]);
      const agyPill = cap.agyPromptLabel || cap.agySessionId
        ? el("span", {
            className: "ec-cap-agy-pill",
            textContent: `AGY: ${cap.agyPromptLabel || "Started"}`,
          })
        : cap.agyError
          ? el("span", {
              className: "ec-cap-agy-pill",
              textContent: `AGY err: ${String(cap.agyError).slice(0, 36)}`,
            })
          : null;
      const summary = el("p", {
        className: "ec-cap-summary",
        textContent: cap.aiSummary || "Tap AI Analyze or Run AGY to process this capture.",
      });
      const castBtn = el("button", {
        type: "button",
        className: "ec-btn ec-btn-primary ec-btn-sm",
        textContent: "Cast G2",
        on: {
          click: async () => {
            try {
              const res = await apiPost(`captures/${encodeURIComponent(cap.id)}/cast-g2`, {});
              if (res && res.video) renderVideoState(res.video);
              toastUi("Cast saved capture to G2", "ok");
            } catch (err) {
              toastUi(err.message, "error");
            }
          },
        },
      });
      const aiBtn = el("button", {
        type: "button",
        className: "ec-btn ec-btn-accent ec-btn-sm",
        textContent: "AI Analyze",
        on: {
          click: async () => {
            try {
              aiBtn.disabled = true;
              const res = await apiPost(`captures/${encodeURIComponent(cap.id)}/analyze`, {});
              if (res && res.capture && res.capture.aiSummary) {
                summary.textContent = res.capture.aiSummary;
              }
              await refreshCaptures();
              toastUi("AI analysis saved", "ok");
            } catch (err) {
              toastUi(err.message, "error");
            } finally {
              aiBtn.disabled = false;
            }
          },
        },
      });
      const copyBtn = el("button", {
        type: "button",
        className: "ec-btn ec-btn-ghost ec-btn-sm",
        textContent: "Copy URL",
        on: {
          click: async () => {
            const ok = await copyText(cap.publicUrl || `${window.location.origin}${cap.url}`);
            toastUi(ok ? "Capture URL copied" : "Copy failed", ok ? "ok" : "error");
          },
        },
      });
      const agyBtn = el("button", {
        type: "button",
        className: "ec-btn ec-btn-ghost ec-btn-sm",
        textContent: "Run AGY",
        on: {
          click: async () => {
            try {
              agyBtn.disabled = true;
              const res = await apiPost(`captures/${encodeURIComponent(cap.id)}/run-agy`, {});
              await refreshCaptures();
              toastUi(res && res.ok ? "AGY session kicked off" : "AGY kickoff failed", res && res.ok ? "ok" : "error");
            } catch (err) {
              toastUi(err.message, "error");
            } finally {
              agyBtn.disabled = false;
            }
          },
        },
      });
      const delBtn = el("button", {
        type: "button",
        className: "ec-btn ec-btn-ghost ec-btn-sm",
        textContent: "Delete",
        on: {
          click: async () => {
            try {
              await fetch(`./api/captures/${encodeURIComponent(cap.id)}`, { method: "DELETE" });
              await refreshCaptures();
              toastUi("Deleted capture", "ok");
            } catch (err) {
              toastUi(err.message, "error");
            }
          },
        },
      });
      const actions = el("div", { className: "ec-cap-actions" }, [castBtn, aiBtn, agyBtn, copyBtn, delBtn]);
      const cardKids = agyPill ? [link, meta, agyPill, summary, actions] : [link, meta, summary, actions];
      return el("div", { className: "ec-cap-card" }, cardKids);
    });
    els.capturesGrid.replaceChildren(...cards);
  }

  async function refreshCaptures() {
    if (!els.capturesGrid) return;
    try {
      const data = await fetch("./api/captures").then((r) => r.json());
      if (data && data.ok && Array.isArray(data.captures)) renderCaptures(data.captures);
    } catch {}
  }

  function buildVideoPayload() {
    const customUrl = els.videoCustomUrl ? els.videoCustomUrl.value.trim() : "";
    const sourceId = els.videoSourceSelect ? els.videoSourceSelect.value : "";
    const rotate = els.videoRotateSelect ? String(els.videoRotateSelect.value || "0") : "0";
    const reticle = Boolean(els.videoReticleCheck && els.videoReticleCheck.checked);
    const payload = { rotate, reticle };
    if (customUrl) {
      payload.url = customUrl;
      payload.title = "Custom Stream";
    } else if (sourceId) {
      payload.sourceId = sourceId;
    }
    return payload;
  }

  function applyVideoFrame(frame) {
    if (!frame || g2ExitingApp || g2AppExited) return;
    if (g2OptimisticPause && Date.now() < g2OptimisticPause.until && g2OptimisticPause.paused) return;
    if (latestState && frame.video) {
      latestState.video = { ...(latestState.video || {}), ...frame.video };
    }
    if (g2CachedCameraCompiled && Array.isArray(frame.tiles) && frame.tiles.length && Array.isArray(g2CachedCameraCompiled.imageUpdates)) {
      for (const t of frame.tiles) {
        if (!t || t.changed === false || !t.b64) continue;
        const target = g2CachedCameraCompiled.imageUpdates.find((u) => u && u.containerID === t.containerID);
        if (target) {
          const decoded = b64ToByteArray(t.b64);
          if (decoded && decoded.length) {
            target.imageData = decoded;
            target.key = t.key;
          }
        }
      }
    }
    if (els.wgVisual && frame.previewDataUrl && !frame.pauseIndicator && !frame.screenOff) {
      els.wgVisual.src = frame.previewDataUrl;
      els.wgVisual.classList.remove("ec-hidden");
    }
    const now = Date.now();
    if (els.videoStreamPill && frame.video && now - lastVideoStatusDomAt >= 500) {
      lastVideoStatusDomAt = now;
      const label = frame.video.title || frame.video.sourceId || "Live stream";
      if (frame.video.paused) {
        els.videoStreamPill.textContent = `PAUSED · ${label}`;
        els.videoStreamPill.classList.remove("is-live");
      } else {
        const tag = frame.video.fullscreen ? "FULL" : "LIVE";
        const fpsTxt = frame.video.fps ? ` · ${frame.video.fps} FPS` : "";
        els.videoStreamPill.textContent = `${tag} · ${label} (${Number(frame.video.frameCount || 0)}f)${fpsTxt}`;
        els.videoStreamPill.classList.add("is-live");
      }
    }
    pushVideoFrameToGlasses(frame);
  }

  function applyState(nextState) {
    latestState = nextState;
    if (nextState && nextState.compiled) {
      if (nextState.compiled.pauseIndicator) {
        g2CachedPauseDotCompiled = nextState.compiled;
      } else if (nextState.compiled.sceneType === "visual" && !nextState.compiled.screenOff) {
        g2CachedCameraCompiled = nextState.compiled;
      }
    }
    let skipGlassesPush = false;
    if (g2OptimisticPause) {
      const serverPaused = Boolean(
        (nextState && nextState.video && nextState.video.streaming && nextState.video.paused) ||
          (nextState && nextState.call && nextState.call.listeningPaused)
      );
      if (Date.now() >= g2OptimisticPause.until || serverPaused === g2OptimisticPause.paused) {
        g2OptimisticPause = null;
      } else {
        skipGlassesPush = true;
      }
    }
    renderWaveguide(nextState);
    renderHistoryAndActivity(nextState);
    renderCallCard(nextState);
    if (nextState && nextState.video) renderVideoState(nextState.video);
    if (nextState && nextState.rtmp) renderRtmpState(nextState.rtmp);
    if (nextState && nextState.shutter) renderShutterConfig(nextState.shutter);
    if (nextState && Array.isArray(nextState.captures)) renderCaptures(nextState.captures);
    if (!skipGlassesPush && g2Bridge && !g2ExitingApp && !g2AppExited && nextState && nextState.compiled) {
      pushToGlassesHardware(nextState.compiled);
    }
    if (Date.now() - lastPalaceRefresh > 12000) {
      refreshPalaceAndComms();
    }
  }

  function connectSse() {
    if (sseSource) {
      try { sseSource.close(); } catch {}
    }
    sseSource = new EventSource("./api/hud/stream?fastVideo=1");
    sseSource.addEventListener("video_frame", (ev) => {
      try {
        applyVideoFrame(JSON.parse(ev.data || "{}"));
      } catch {}
    });
    sseSource.onopen = () => {
      els.ssePill.textContent = "SSE Live";
      els.ssePill.classList.add("ok");
    };
    sseSource.onerror = () => {
      els.ssePill.textContent = "Reconnecting…";
      els.ssePill.classList.remove("ok");
    };
    sseSource.addEventListener("camera_requested", () => {
      if (!cameraOpen) startCamera().catch(() => {});
    });
    sseSource.addEventListener("camera_stopped", () => {
      if (cameraOpen) stopCamera();
    });
    sseSource.addEventListener("app_exit", (ev) => {
      if (!g2Bridge) return;
      let reason = "remote_exit";
      try {
        const parsed = JSON.parse(ev.data || "{}");
        if (parsed && parsed.reason) reason = parsed.reason;
      } catch {}
      endCallAndExitGlasses(reason);
    });
    sseSource.addEventListener("shutter_config_updated", (ev) => {
      try {
        const parsed = JSON.parse(ev.data || "{}");
        if (parsed && parsed.shutter) renderShutterConfig(parsed.shutter);
      } catch {}
    });
    sseSource.addEventListener("capture_agy_started", () => {
      refreshCaptures();
    });
    sseSource.addEventListener("state", (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed && parsed.state) {
          applyState(parsed.state);
          if (parsed.reason === "even_ai_config") {
            refreshEvenAiConfig();
          }
        }
      } catch {}
    });
  }

  function wireDomEvents() {
    els.simUp.addEventListener("click", () => apiPost("hud/input", { kind: "scroll_up" }).catch((e) => toastUi(e.message, "error")));
    els.simDown.addEventListener("click", () => apiPost("hud/input", { kind: "scroll_down" }).catch((e) => toastUi(e.message, "error")));
    els.simTap.addEventListener("click", () => apiPost("hud/input", { kind: "tap" }).catch((e) => toastUi(e.message, "error")));
    if (els.simDblTap) {
      els.simDblTap.addEventListener("click", () => apiPost("hud/input", { kind: "double_tap" }).catch((e) => toastUi(e.message, "error")));
    }
    els.simBack.addEventListener("click", () => apiPost("hud/back", {}).catch((e) => toastUi(e.message, "error")));
    if (els.callPauseBtn) {
      els.callPauseBtn.addEventListener("click", () => apiPost("call/listening", { trigger: "studio_ui" }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callAudioBtn) {
      els.callAudioBtn.addEventListener("click", () => apiPost("call/audio", {}).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callCameraBtn) {
      els.callCameraBtn.addEventListener("click", () => {
        if (cameraOpen) stopCamera();
        else startCamera();
      });
    }
    if (els.cameraScanBtn) {
      els.cameraScanBtn.addEventListener("click", () => captureVideoFrame(false).catch(() => {}));
    }
    if (els.cameraDescribeBtn) {
      els.cameraDescribeBtn.addEventListener("click", () => captureVideoFrame(true).catch(() => {}));
    }
    if (els.cameraFlipBtn) {
      els.cameraFlipBtn.addEventListener("click", () => {
        cameraFacing = cameraFacing === "environment" ? "user" : "environment";
        if (cameraOpen) startCamera();
      });
    }
    if (els.cameraNativeBtn) {
      els.cameraNativeBtn.addEventListener("click", () => nativeSnapPhoto(false));
    }
    if (els.cameraAlbumBtn) {
      els.cameraAlbumBtn.addEventListener("click", () => nativeSnapPhoto(true));
    }
    if (els.cameraCloseBtn) {
      els.cameraCloseBtn.addEventListener("click", () => stopCamera());
    }
    if (els.callMicBtn) {
      els.callMicBtn.addEventListener("click", async () => {
        g2MicSource = g2MicSource === "glasses" ? "phone" : "glasses";
        els.callMicBtn.textContent = g2MicSource === "phone" ? "Mic: Phone" : "Mic: G2";
        if (g2MicRunning) {
          await stopG2MicLoop();
          await startG2MicLoop();
        }
      });
    }
    if (els.callViewTranscript) {
      els.callViewTranscript.addEventListener("click", () => apiPost("call/view", { view: "transcript" }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callViewLogs) {
      els.callViewLogs.addEventListener("click", () => apiPost("call/view", { view: "logs" }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callViewWorkers) {
      els.callViewWorkers.addEventListener("click", () => apiPost("call/view", { view: "workers" }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callClearBtn) {
      els.callClearBtn.addEventListener("click", () => apiPost("display", { clear: true, source: "studio" }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.callTextForm && els.callTextInput) {
      els.callTextForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = els.callTextInput.value.trim();
        if (!text) return;
        els.callTextInput.value = "";
        try {
          await apiPost("voice/text", { text });
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.displayFloatForm && els.displayText) {
      els.displayFloatForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = els.displayTitle ? els.displayTitle.value.trim() : "";
        const text = els.displayText.value.trim();
        const ttlSec = els.displayTtl ? Number(els.displayTtl.value || 0) || 0 : 0;
        if (!text) return;
        try {
          await apiPost("display", { title, text, ttlSec, source: "studio:display" });
          els.displayText.value = "";
          toastUi("Floated card to G2", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.workflowCreateForm && els.wfName && els.wfPrompt) {
      els.workflowCreateForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = els.wfName.value.trim();
        const mode = els.wfMode ? els.wfMode.value : "direct";
        const systemPrompt = els.wfPrompt.value.trim();
        if (!name || !systemPrompt) return;
        try {
          await apiPost("workflows", { name, mode, systemPrompt, activate: true });
          els.wfName.value = "";
          els.wfPrompt.value = "";
          toastUi(`Created & activated ${name}`, "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    els.simPin.addEventListener("click", () => apiPost("hud/pin", {}).catch((e) => toastUi(e.message, "error")));
    if (els.simScreen) {
      els.simScreen.addEventListener("click", () => apiPost("hud/screen", { toggle: true }).catch((e) => toastUi(e.message, "error")));
    }
    if (els.idleTimeoutSelect) {
      els.idleTimeoutSelect.addEventListener("change", () => {
        const seconds = Number(els.idleTimeoutSelect.value);
        apiPost("hud/idle", { seconds }).catch((e) => toastUi(e.message, "error"));
      });
    }
    els.simClear.addEventListener("click", () => apiPost("hud/clear", { force: true }).catch((e) => toastUi(e.message, "error")));

    els.profileSelect.addEventListener("change", () => {
      apiPost("hud/profile", { profile: els.profileSelect.value }).catch((e) => toastUi(e.message, "error"));
    });

    els.connectG2Btn.addEventListener("click", () => {
      initEvenG2Bridge(true);
    });

    els.askForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const prompt = els.askInput.value.trim();
      if (!prompt) return;
      els.askInput.value = "";
      try {
        await apiPost("hud/ask", { prompt });
      } catch (err) {
        toastUi(err.message, "error");
      }
    });

    for (const btn of document.querySelectorAll(".ec-preset-btn")) {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset;
        apiPost("hud/preset", { preset }).catch((err) => toastUi(err.message, "error"));
      });
    }

    els.toastForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = els.toastTitle.value.trim() || "Pocket Cloud";
      const body = els.toastBody.value.trim();
      const priority = els.toastPriority.value;
      try {
        const res = await apiPost("hud/toast", { title, body, priority, ttlMs: 5000 });
        if (res.muted) toastUi("Toast muted by Work Focus mode");
        els.toastBody.value = "";
      } catch (err) {
        toastUi(err.message, "error");
      }
    });

    els.pairModePublic.addEventListener("click", () => {
      pairingMode = "public";
      renderPairing();
    });
    els.pairModeLan.addEventListener("click", () => {
      pairingMode = "lan";
      renderPairing();
    });
    els.copyPairUrl.addEventListener("click", async () => {
      const ok = await copyText(els.pairUrlInput.value);
      toastUi(ok ? "Pairing URL copied" : "Copy failed", ok ? "ok" : "error");
    });

    if (els.copyEvenAiUrl && els.evenAiBaseUrl) {
      els.copyEvenAiUrl.addEventListener("click", async () => {
        const ok = await copyText(els.evenAiBaseUrl.value);
        toastUi(ok ? "Even AI Base URL copied" : "Copy failed", ok ? "ok" : "error");
      });
    }
    if (els.copyEvenAiModel && els.evenAiModelId) {
      els.copyEvenAiModel.addEventListener("click", async () => {
        const ok = await copyText(els.evenAiModelId.value);
        toastUi(ok ? "Model ID copied" : "Copy failed", ok ? "ok" : "error");
      });
    }
    if (els.copyEvenAiCli && els.evenAiTokenCli) {
      els.copyEvenAiCli.addEventListener("click", async () => {
        const ok = await copyText(els.evenAiTokenCli.value);
        toastUi(ok ? "Token command copied" : "Copy failed", ok ? "ok" : "error");
      });
    }
    if (els.evenAiResetBtn) {
      els.evenAiResetBtn.addEventListener("click", async () => {
        try {
          await apiPost("even-ai/reset", {});
          toastUi("Even AI chat session reset", "ok");
          refreshEvenAiStatus();
          refreshEvenAiConfig();
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.evenAiSessionMode) {
      els.evenAiSessionMode.addEventListener("change", async () => {
        try {
          await apiPost("even-ai/config", { sessionMode: els.evenAiSessionMode.value });
          toastUi(`Even AI session mode: ${els.evenAiSessionMode.value}`, "ok");
          await Promise.all([refreshEvenAiConfig(), refreshPalaceAndComms()]);
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.evenAiSessionSelect) {
      els.evenAiSessionSelect.addEventListener("change", async () => {
        const val = els.evenAiSessionSelect.value;
        const selectedText =
          els.evenAiSessionSelect.selectedOptions && els.evenAiSessionSelect.selectedOptions[0]
            ? els.evenAiSessionSelect.selectedOptions[0].textContent.replace(/^★\s*/, "")
            : null;
        try {
          await setEvenAiTargetSession(val || null, selectedText);
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.evenAiRefreshSessions) {
      els.evenAiRefreshSessions.addEventListener("click", () => {
        Promise.all([refreshEvenAiConfig(), refreshPalaceAndComms()]).catch(() => {});
      });
    }
    if (els.evenAiTestForm && els.evenAiTestInput && els.evenAiTestReply) {
      els.evenAiTestForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const prompt = els.evenAiTestInput.value.trim();
        if (!prompt) return;
        const model = (els.evenAiModelId && els.evenAiModelId.value) || "pocket-cloud-agy";
        if (els.evenAiTestSubmit) els.evenAiTestSubmit.disabled = true;
        els.evenAiTestReply.textContent = "Asking Pocket Cloud AGY...";
        const t0 = performance.now();
        try {
          const data = await apiPost("v1/chat/completions", {
            model,
            messages: [{ role: "user", content: prompt }],
            stream: false,
          });
          const reply = data && data.choices && data.choices[0] && data.choices[0].message
            ? data.choices[0].message.content
            : "(empty reply)";
          const ms = Math.round(performance.now() - t0);
          els.evenAiTestReply.textContent = `${reply}\n\n[${data.model || model} · ${ms}ms]`;
          els.evenAiTestInput.value = "";
          refreshEvenAiStatus();
          refreshEvenAiConfig();
        } catch (err) {
          els.evenAiTestReply.textContent = `Error: ${err.message}`;
          toastUi(err.message, "error");
        } finally {
          if (els.evenAiTestSubmit) els.evenAiTestSubmit.disabled = false;
        }
      });
    }

    if (els.scribeToggleBtn) {
      els.scribeToggleBtn.addEventListener("click", async () => {
        const curActive = Boolean(latestState && latestState.scribe && latestState.scribe.active);
        const micSource = els.scribeMicSelect ? els.scribeMicSelect.value : "glasses";
        try {
          await apiPost("scribe/toggle", { active: !curActive, micSource });
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }

    if (els.scribeMicSelect) {
      els.scribeMicSelect.addEventListener("change", async () => {
        const curActive = Boolean(latestState && latestState.scribe && latestState.scribe.active);
        try {
          await apiPost("scribe/toggle", { active: curActive, micSource: els.scribeMicSelect.value });
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }

    if (els.recapBtn) {
      els.recapBtn.addEventListener("click", async () => {
        try {
          await apiPost("palace/recap", {});
          refreshPalaceAndComms();
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }

    if (els.memoryForm) {
      els.memoryForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const content = els.memoryContent.value.trim();
        if (!content) return;
        const title = els.memoryTitle.value.trim();
        const category = els.memoryCategory ? els.memoryCategory.value : "Highlight";
        try {
          await apiPost("palace/memory", { title, category, content, source: "studio" });
          els.memoryTitle.value = "";
          els.memoryContent.value = "";
          toastUi("Saved to Mental Palace", "ok");
          refreshPalaceAndComms();
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }

    if (els.videoRefreshBtn) {
      els.videoRefreshBtn.addEventListener("click", () => {
        refreshVideoSources(true);
      });
    }
    if (els.videoStartBtn) {
      els.videoStartBtn.addEventListener("click", async () => {
        try {
          const payload = buildVideoPayload();
          if (!payload.url && !payload.sourceId) {
            toastUi("Select a stream or enter a URL first", "error");
            return;
          }
          const res = await apiPost("video/start", payload);
          if (res && res.video) renderVideoState(res.video);
          toastUi("Video stream casting to G2", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.videoFullscreenBtn) {
      els.videoFullscreenBtn.addEventListener("click", async () => {
        try {
          const isStreaming = Boolean(latestState && latestState.video && latestState.video.streaming);
          if (!isStreaming) {
            const payload = buildVideoPayload();
            if (!payload.url && !payload.sourceId) {
              toastUi("Select a stream or enter a URL first", "error");
              return;
            }
            const res = await apiPost("video/start", { ...payload, fullscreen: true });
            if (res && res.video) renderVideoState(res.video);
            toastUi("Streaming full screen to G2", "ok");
          } else {
            const res = await apiPost("video/fullscreen", { toggle: true });
            if (res && res.video) renderVideoState(res.video);
            toastUi(res && res.fullscreen ? "Expanded camera to full screen" : "Shrunk camera back down", "ok");
          }
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.liveStreamFullscreenBtn) {
      els.liveStreamFullscreenBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/fullscreen", { toggle: true });
          if (res && res.video) renderVideoState(res.video);
          toastUi(res && res.fullscreen ? "Expanded camera to full screen" : "Shrunk camera back down", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.liveStreamExitBtn) {
      els.liveStreamExitBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/stop", {});
          if (res && res.video) renderVideoState(res.video);
          toastUi("Exited camera mode", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.videoSnapBtn) {
      els.videoSnapBtn.addEventListener("click", async () => {
        try {
          const payload = buildVideoPayload();
          if (!payload.url && !payload.sourceId) {
            toastUi("Select a stream or enter a URL first", "error");
            return;
          }
          const res = await apiPost("video/snap", payload);
          if (res && res.video) renderVideoState(res.video);
          toastUi("Snapshot sent to G2", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.videoStopBtn) {
      els.videoStopBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/stop", {});
          if (res && res.video) renderVideoState(res.video);
          toastUi("Video stream stopped", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.rtmpCopyLanBtn) {
      els.rtmpCopyLanBtn.addEventListener("click", async () => {
        const val = els.rtmpLanUrl ? els.rtmpLanUrl.value : "";
        if (!val) return;
        await copyText(val);
        toastUi("Copied RTMP URL", "ok");
      });
    }
    if (els.rtmpCopyKeyBtn) {
      els.rtmpCopyKeyBtn.addEventListener("click", async () => {
        const val = els.rtmpKeyInput ? els.rtmpKeyInput.value : "";
        if (!val) return;
        await copyText(val);
        toastUi("Copied RTMP Stream Key", "ok");
      });
    }
    if (els.rtmpRotateBtn) {
      els.rtmpRotateBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("rtmp/config", { rotateKey: true });
          if (res && res.rtmp) renderRtmpState(res.rtmp);
          toastUi("Rotated RTMP stream key", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.rtmpPollyCheck) {
      els.rtmpPollyCheck.addEventListener("change", async () => {
        try {
          const res = await apiPost("rtmp/config", { pushToPolly: Boolean(els.rtmpPollyCheck.checked) });
          if (res && res.rtmp) renderRtmpState(res.rtmp);
          toastUi(els.rtmpPollyCheck.checked ? "Polly AI vision auto-feed enabled" : "Polly AI vision auto-feed paused", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.rtmpSaveCapBtn) {
      els.rtmpSaveCapBtn.addEventListener("click", async () => {
        try {
          await apiPost("captures/snap", { trigger: "ui-button" });
          await refreshCaptures();
          toastUi("Saved snapshot for AI & G2", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.rtmpCastG2Btn) {
      els.rtmpCastG2Btn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/start", { sourceId: "rtmp:live" });
          if (res && res.video) renderVideoState(res.video);
          toastUi("Casting SJCAM RTMP stream to G2", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    for (const btn of document.querySelectorAll(".ec-shutter-preset-btn")) {
      btn.addEventListener("click", async () => {
        const presetId = btn.dataset.shutterPreset;
        if (!presetId) return;
        try {
          const res = await apiPost("shutter/config", { presetId, enabled: true, autoStartAgy: true, updatedBy: "studio" });
          if (res && res.shutter) renderShutterConfig(res.shutter);
          toastUi(`Shutter preset: ${(res.shutter && res.shutter.label) || presetId}`, "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.shutterSaveBtn) {
      els.shutterSaveBtn.addEventListener("click", async () => {
        try {
          const payload = {
            label: els.shutterLabelInput ? els.shutterLabelInput.value.trim() : "",
            promptWrapper: els.shutterPromptInput ? els.shutterPromptInput.value.trim() : "",
            autoStartAgy: Boolean(els.shutterAutoAgyCheck && els.shutterAutoAgyCheck.checked),
            enabled: true,
            sessionPolicy: els.shutterSessionSelect ? els.shutterSessionSelect.value : "new",
            updatedBy: "studio",
          };
          const res = await apiPost("shutter/config", payload);
          if (res && res.shutter) renderShutterConfig(res.shutter);
          toastUi("Saved shutter AGY wrapper", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
    if (els.shutterAutoAgyCheck) {
      els.shutterAutoAgyCheck.addEventListener("change", async () => {
        try {
          const res = await apiPost("shutter/config", {
            autoStartAgy: Boolean(els.shutterAutoAgyCheck.checked),
            enabled: true,
            updatedBy: "studio",
          });
          if (res && res.shutter) renderShutterConfig(res.shutter);
          toastUi(els.shutterAutoAgyCheck.checked ? "Shutter AGY auto-start on" : "Shutter set to save-only", "ok");
        } catch (err) {
          toastUi(err.message, "error");
        }
      });
    }
  }

  async function boot() {
    wireDomEvents();
    connectSse();
    try {
      const [st, pair] = await Promise.all([
        fetch("./api/state").then((r) => r.json()),
        fetch("./api/pairing").then((r) => r.json()),
      ]);
      if (st && st.ok) applyState(st);
      if (pair && pair.ok) {
        pairingData = pair;
        pairingMode = pair.publicUrl ? "public" : "lan";
        renderPairing();
      }
      refreshPalaceAndComms();
      refreshEvenAiStatus();
      refreshEvenAiConfig();
      refreshVideoSources();
      refreshRtmpStatus();
      refreshShutterConfig();
      refreshCaptures();
    } catch {}
    initEvenG2Bridge(false);
  }

  boot();
})();
