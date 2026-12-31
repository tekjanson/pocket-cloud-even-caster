(function () {
  "use strict";

  const SDK = window.EvenHubSdk || {};
  const AudioInputSource = SDK.AudioInputSource || { Glasses: "glasses", Phone: "phone" };
  const OsEventTypeList = SDK.OsEventTypeList || {
    CLICK_EVENT: 0,
    SCROLL_TOP_EVENT: 1,
    SCROLL_BOTTOM_EVENT: 2,
    DOUBLE_CLICK_EVENT: 3,
    FOREGROUND_ENTER_EVENT: 4,
    FOREGROUND_EXIT_EVENT: 5,
    ABNORMAL_EXIT_EVENT: 6,
    SYSTEM_EXIT_EVENT: 7,
    LONG_PRESS_EVENT: 9,
    LONG_PRESS_RELEASE_EVENT: 10,
  };
  const EventSourceType = SDK.EventSourceType || {
    TOUCH_EVENT_FORM_DUMMY_NULL: 0,
    TOUCH_EVENT_FROM_GLASSES_R: 1,
    TOUCH_EVENT_FROM_RING: 2,
    TOUCH_EVENT_FROM_GLASSES_L: 3,
  };
  const waitForEvenAppBridge = SDK.waitForEvenAppBridge;

  const STORAGE_URL_KEY = "pc_cluster_url";
  const STORAGE_TOKEN_KEY = "pc_device_token";
  const CALL_MAX_UTTERANCE_BYTES = 16000 * 2 * 45;
  const CALL_PRE_ROLL_MAX = 12;

  const els = {
    connSubtitle: document.getElementById("conn-subtitle"),
    g2Pill: document.getElementById("g2-pill"),
    streamPill: document.getElementById("stream-pill"),
    pairCard: document.getElementById("pair-card"),
    pairForm: document.getElementById("pair-form"),
    clusterUrl: document.getElementById("cluster-url"),
    remotePassphrase: document.getElementById("remote-passphrase"),
    remoteTotp: document.getElementById("remote-totp"),
    pairSubmit: document.getElementById("pair-submit"),
    pairError: document.getElementById("pair-error"),
    hudCard: document.getElementById("hud-card"),
    workflowPills: document.getElementById("workflow-pills"),
    callStatePill: document.getElementById("call-state-pill"),
    pauseToggleBtn: document.getElementById("pause-toggle-btn"),
    cameraToggleBtn: document.getElementById("camera-toggle-btn"),
    audioToggleBtn: document.getElementById("audio-toggle-btn"),
    micToggleBtn: document.getElementById("mic-toggle-btn"),
    screenToggleBtn: document.getElementById("screen-toggle-btn"),
    idleTimeoutSelect: document.getElementById("idle-timeout-select"),
    settingsBtn: document.getElementById("settings-btn"),
    wgBox: document.getElementById("wg-box"),
    wgPauseDot: document.getElementById("wg-pause-dot"),
    wgVisual: document.getElementById("wg-visual"),
    wgHeader: document.getElementById("wg-header"),
    wgPage: document.getElementById("wg-page"),
    wgBody: document.getElementById("wg-body"),
    wgFooter: document.getElementById("wg-footer"),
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
    streamsToggleBtn: document.getElementById("streams-toggle-btn"),
    streamsBox: document.getElementById("streams-box"),
    ehVideoChips: document.getElementById("eh-video-chips"),
    ehVideoSource: document.getElementById("eh-video-source"),
    ehVideoUrl: document.getElementById("eh-video-url"),
    ehVideoStatus: document.getElementById("eh-video-status"),
    ehVideoStartBtn: document.getElementById("eh-video-start-btn"),
    ehVideoFullscreenBtn: document.getElementById("eh-video-fullscreen-btn"),
    ehVideoSnapBtn: document.getElementById("eh-video-snap-btn"),
    ehVideoStopBtn: document.getElementById("eh-video-stop-btn"),
    ehVideoRefreshBtn: document.getElementById("eh-video-refresh-btn"),
    liveStreamBanner: document.getElementById("live-stream-banner"),
    liveStreamBannerText: document.getElementById("live-stream-banner-text"),
    liveStreamFullscreenBtn: document.getElementById("live-stream-fullscreen-btn"),
    liveStreamExitBtn: document.getElementById("live-stream-exit-btn"),
    clearLensesBtn: document.getElementById("clear-lenses-btn"),
    transcriptList: document.getElementById("transcript-list"),
    askCallForm: document.getElementById("ask-call-form"),
    askCallInput: document.getElementById("ask-call-input"),
    askCallSubmit: document.getElementById("ask-call-submit"),
    logsPausedPill: document.getElementById("logs-paused-pill"),
    workersList: document.getElementById("workers-list"),
    logsList: document.getElementById("logs-list"),
    statusMsg: document.getElementById("status-msg"),
    disconnectBtn: document.getElementById("disconnect-btn"),
  };

  function reportUiError(msg) {
    const text = String(msg || "Unknown error");
    if (els.pairError) els.pairError.textContent = text;
    if (els.statusMsg) els.statusMsg.textContent = text;
  }

  window.addEventListener("error", (ev) => {
    reportUiError(`JS error: ${ev && ev.message ? ev.message : "unknown"}`);
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev && ev.reason;
    reportUiError(`Async error: ${r && r.message ? r.message : String(r || "unknown")}`);
  });

  let bridge = null;
  let clusterUrl = "";
  let deviceToken = "";
  let streamAbort = null;
  let reconnectTimer = null;
  let latestState = null;

  let g2Started = false;
  let lastLayoutKey = "";
  let lastPushedPayloadJson = "";
  let lastImageKey = "";
  let lastTileKeys = {};
  let pushInFlight = false;
  let pendingCompiled = null;
  let pendingVideoFrame = null;
  let cachedPauseDotCompiled = null;
  let cachedCameraCompiled = null;
  let optimisticPause = null; // { paused: boolean, until: number }
  let lastVideoStatusDomAt = 0;
  let exitingApp = false;
  let appExited = false;
  let lastExitAt = 0;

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

  function makeFallbackPauseDotCompiled() {
    return {
      sceneType: "card",
      isBlank: true,
      pauseIndicator: true,
      screenOff: false,
      sdkContainer: {
        containerTotalNum: 1,
        textObject: [
          {
            xPosition: 16,
            yPosition: 12,
            width: 544,
            height: 264,
            containerID: 1,
            containerName: "hud-pause-dot",
            content: "",
            textColor: 1,
            isEventCapture: 1,
          },
        ],
      },
      imageUpdates: [],
    };
  }

  function getPauseDotCompiled() {
    return cachedPauseDotCompiled || makeFallbackPauseDotCompiled();
  }

  // Hands-free G2 mic VAD loop
  let callMicRunning = false;
  let callMicSource = "glasses";
  let callPreRoll = [];
  let callUtteranceChunks = [];
  let callUtteranceBytes = 0;
  let callSpeaking = false;
  let callOnsetCount = 0;
  let callSpeechStartAt = 0;
  let callLastSpeechAt = 0;
  let callNoiseFloor = 90;
  let callNoiseCount = 0;
  let callVadTimer = null;
  let callSendingTurn = false;

  // Phone Audio output toggle (DEFAULT OFF)
  let audioEnabled = false;
  let audioPlayer = null;
  let lastSpokenTurnId = null;
  let initializedTurns = false;

  // Phone Camera state
  let cameraOpen = false;
  let cameraStream = null;
  let cameraFacing = "environment";
  let cameraTimer = null;
  let visionInFlight = false;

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

  function normalizeClusterUrl(raw) {
    let u = String(raw || "").trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    try {
      return new URL(u).origin;
    } catch {
      return u.replace(/\/+$/, "");
    }
  }

  async function readSetting(key) {
    if (bridge && typeof bridge.getLocalStorage === "function") {
      try {
        const val = await bridge.getLocalStorage(key);
        if (val) return String(val);
      } catch {}
    }
    try {
      return window.localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }

  async function writeSetting(key, val) {
    if (bridge && typeof bridge.setLocalStorage === "function") {
      try {
        await bridge.setLocalStorage(key, String(val || ""));
      } catch {}
    }
    try {
      if (val) window.localStorage.setItem(key, String(val));
      else window.localStorage.removeItem(key);
    } catch {}
  }

  async function apiGet(endpoint) {
    if (!clusterUrl || !deviceToken) throw new Error("Not paired");
    const res = await fetch(`${clusterUrl}/even-caster/api/${endpoint}`, {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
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

  let cachedVideoSources = [];

  function renderVideoChips() {
    if (!els.ehVideoChips) return;
    const video = latestState && latestState.video ? latestState.video : null;
    const activeSourceId = video && video.streaming ? String(video.sourceId || "") : "";
    if (!cachedVideoSources.length) {
      els.ehVideoChips.replaceChildren();
      return;
    }
    const buttons = cachedVideoSources.slice(0, 12).map((s) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isLive = Boolean(activeSourceId && activeSourceId === s.id);
      const shortLabel = String(s.label || s.id).replace(/^Frigate\s*·\s*/i, "");
      const offlineSuffix = !isLive && s.online === false ? " (off)" : "";
      btn.className = isLive ? "pc-btn pc-btn-accent" : "pc-btn pc-btn-ghost";
      btn.textContent = isLive ? `LIVE · ${shortLabel} (Stop)` : `${shortLabel}${offlineSuffix}`;
      btn.addEventListener("click", async () => {
        try {
          if (isLive) {
            const res = await apiPost("video/stop", {});
            renderVideoState(res && res.video, null);
            if (els.statusMsg) els.statusMsg.textContent = "Exited camera mode.";
          } else {
            if (els.ehVideoSource) els.ehVideoSource.value = s.id;
            const res = await apiPost("video/start", { sourceId: s.id });
            if (res && res.video) renderVideoState(res.video, latestState && latestState.activeScene);
            if (els.statusMsg) els.statusMsg.textContent = `Streaming ${shortLabel} to G2.`;
          }
        } catch (err) {
          if (els.statusMsg) els.statusMsg.textContent = err.message;
        }
      });
      return btn;
    });
    els.ehVideoChips.replaceChildren(...buttons);
  }

  function renderVideoState(video, activeScene = null) {
    const active = Boolean(video && video.streaming);
    const isPaused = Boolean(active && video.paused);
    const isFull = Boolean(active && video.fullscreen);
    const sceneRef = activeScene || (latestState && latestState.activeScene);
    const showBanner = isVideoActiveState(video, sceneRef);
    const label = (video && (video.title || video.sourceId)) || (sceneRef && sceneRef.title) || "Live Camera";
    if (els.ehVideoStatus) {
      if (!active) {
        els.ehVideoStatus.textContent = "Idle";
        els.ehVideoStatus.classList.remove("ok");
      } else if (isPaused) {
        els.ehVideoStatus.textContent = `PAUSED · ${label}`;
        els.ehVideoStatus.classList.remove("ok");
      } else {
        els.ehVideoStatus.textContent = `${isFull ? "FULL" : "LIVE"} · ${label} (${Number(video.frameCount || 0)})`;
        els.ehVideoStatus.classList.add("ok");
      }
    }
    if (els.streamsToggleBtn) {
      els.streamsToggleBtn.textContent = showBanner ? "Live Cams · ON" : "Live Cams";
      els.streamsToggleBtn.classList.toggle("pc-btn-accent", showBanner);
      els.streamsToggleBtn.classList.toggle("pc-btn-ghost", !showBanner);
    }
    if (els.liveStreamBanner) {
      els.liveStreamBanner.classList.toggle("pc-hidden", !showBanner);
      if (showBanner && els.liveStreamBannerText) {
        els.liveStreamBannerText.textContent = isPaused
          ? `PAUSED: ${label} · Tap temple to return · Double-tap to exit`
          : `${isFull ? "LIVE · FULL" : "LIVE"}: ${label} · Tap temple to pause · Double-tap to exit`;
      }
    }
    if (els.liveStreamFullscreenBtn) {
      els.liveStreamFullscreenBtn.textContent = isFull ? "Shrink" : "Full Screen";
      els.liveStreamFullscreenBtn.classList.toggle("pc-btn-accent", isFull);
      els.liveStreamFullscreenBtn.classList.toggle("pc-btn-ghost", !isFull);
    }
    if (els.ehVideoFullscreenBtn) {
      els.ehVideoFullscreenBtn.textContent = isFull ? "Shrink" : "Full Screen";
      els.ehVideoFullscreenBtn.classList.toggle("pc-btn-accent", isFull);
      els.ehVideoFullscreenBtn.classList.toggle("pc-btn-ghost", !isFull);
    }
    renderVideoChips();
  }

  async function refreshVideoSources(forceRefresh = false) {
    if (!els.ehVideoSource || !clusterUrl || !deviceToken) return;
    try {
      const data = await apiGet(`video/sources${forceRefresh ? "?refresh=1" : ""}`);
      const prev = els.ehVideoSource.value;
      const sources = Array.isArray(data.sources) ? data.sources : [];
      cachedVideoSources = sources;
      els.ehVideoSource.innerHTML = "";
      if (!sources.length) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "No discovered streams";
        els.ehVideoSource.appendChild(opt);
      } else {
        for (const s of sources) {
          const opt = document.createElement("option");
          opt.value = s.id;
          opt.textContent = `${s.label} (${s.kind || s.streamType || "stream"})`;
          els.ehVideoSource.appendChild(opt);
        }
        if (prev && sources.some((s) => s.id === prev)) {
          els.ehVideoSource.value = prev;
        }
      }
      renderVideoChips();
      if (data.video) renderVideoState(data.video);
    } catch {}
  }

  function buildEhVideoPayload() {
    const customUrl = els.ehVideoUrl ? els.ehVideoUrl.value.trim() : "";
    const sourceId = els.ehVideoSource ? els.ehVideoSource.value : "";
    if (customUrl) return { url: customUrl, title: "Custom Stream" };
    if (sourceId) return { sourceId };
    return {};
  }

  async function apiPost(endpoint, payload) {
    if (!clusterUrl || !deviceToken) throw new Error("Not paired");
    const res = await fetch(`${clusterUrl}/even-caster/api/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deviceToken}`,
      },
      body: JSON.stringify(payload || {}),
    });
    if (res.status === 401) {
      handleUnauthorized();
      throw new Error("Token expired — sign in again");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function playReplyAudio(text) {
    if (!audioEnabled || !text || !clusterUrl || !deviceToken) return;
    try {
      const res = await fetch(`${clusterUrl}/even-caster/api/call/tts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${deviceToken}`,
        },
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

  function renderWorkflowPills(wfState) {
    if (!els.workflowPills || !wfState || !Array.isArray(wfState.workflows)) return;
    const shown = wfState.workflows.filter(
      (wf) => wf.id === "call" || wf.id === "copilot" || !wf.builtin || wf.id === wfState.activeId
    );
    const buttons = shown.map((wf) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const active = wf.id === wfState.activeId;
      btn.className = active ? "pc-btn pc-btn-accent" : "pc-btn pc-btn-ghost";
      btn.textContent = wf.name;
      btn.addEventListener("click", () => {
        apiPost("workflows/activate", { id: wf.id }).catch((err) => {
          els.statusMsg.textContent = err.message;
        });
      });
      return btn;
    });
    els.workflowPills.replaceChildren(...buttons);
    if (els.connSubtitle && wfState.activeName) {
      els.connSubtitle.textContent = `${wfState.activeName} · Hands-free G2`;
    }
  }

  function renderMirror(state) {
    if (!state || !state.compiled) return;
    const c = state.compiled;
    const fadeLevel = Number(c.idleFadeLevel || 0) || 0;
    const isPausedDot = Boolean(c.pauseIndicator && !c.screenOff);
    const isFadedOnly = Boolean(c.idleFaded && !c.screenOff && !isPausedDot);
    const hasLeftVisual = Boolean(!isPausedDot && !c.screenOff && !isFadedOnly && c.visual && c.visual.dataUrl);
    const isFullscreenVisual = Boolean(hasLeftVisual && c.visual && c.visual.placement === "fullscreen");
    const minimalHead = Boolean(hasLeftVisual && !c.header && c.totalPages <= 1);

    if (els.wgBox) {
      els.wgBox.classList.toggle("is-paused-dot", isPausedDot);
      els.wgBox.classList.toggle("has-visual", hasLeftVisual);
      els.wgBox.classList.toggle("is-fullscreen-visual", isFullscreenVisual);
      els.wgBox.classList.toggle("is-minimal-head", minimalHead);
      els.wgBox.classList.toggle("is-idle-dim-1", Boolean(!c.screenOff && !isPausedDot && fadeLevel === 1));
      els.wgBox.classList.toggle("is-idle-dim-2", Boolean(!c.screenOff && !isPausedDot && fadeLevel === 2));
      els.wgBox.classList.toggle("is-idle-faded", isFadedOnly);
    }

    if (els.wgPauseDot) {
      if (isPausedDot && c.visual && c.visual.dataUrl) {
        els.wgPauseDot.src = c.visual.dataUrl;
        els.wgPauseDot.classList.remove("pc-hidden");
      } else {
        els.wgPauseDot.classList.add("pc-hidden");
        els.wgPauseDot.removeAttribute("src");
      }
    }

    if (els.wgVisual) {
      if (hasLeftVisual) {
        els.wgVisual.src = c.visual.dataUrl;
        els.wgVisual.alt = c.visual.label || "";
        els.wgVisual.classList.remove("pc-hidden");
      } else {
        els.wgVisual.classList.add("pc-hidden");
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
        (c.screenOff ? "Screen Off (Live)" : isFadedOnly ? "Idle · Faded (Call Live)" : hasLeftVisual ? "" : "Pocket Cloud");
      els.wgPage.textContent = c.totalPages > 1 ? `${c.page + 1}/${c.totalPages}` : "";

      const nodes = [];
      if (c.screenOff) {
        const d = document.createElement("div");
        d.className = "pc-wg-line";
        d.textContent = 'Screen Off · Voice stays live. Say "screen on" to wake.';
        nodes.push(d);
      } else if (isFadedOnly) {
        const d = document.createElement("div");
        d.className = "pc-wg-line";
        d.textContent = "Screen faded · Call stays live. Start speaking to wake.";
        nodes.push(d);
      } else if (c.isBlank && (!c.bodyLines || !c.bodyLines.length)) {
        const d = document.createElement("div");
        d.className = "pc-wg-line";
        d.textContent = "Lenses clear.";
        nodes.push(d);
      } else {
        for (const line of c.bodyLines || []) {
          const d = document.createElement("div");
          d.className = "pc-wg-line";
          d.textContent = line;
          nodes.push(d);
        }
      }
      els.wgBody.replaceChildren(...nodes);
      els.wgFooter.textContent = c.footer || "";
    }

    if (els.screenToggleBtn) {
      const off = Boolean(state.screenOff || c.screenOff);
      els.screenToggleBtn.textContent = off ? "Screen On" : "Screen Off";
      els.screenToggleBtn.classList.toggle("pc-btn-accent", off);
      els.screenToggleBtn.classList.toggle("pc-btn-ghost", !off);
    }

    if (els.idleTimeoutSelect && state.idleTimeoutSec !== undefined) {
      const valStr = String(state.idleTimeoutSec);
      const hasOpt = Array.from(els.idleTimeoutSelect.options).some((o) => o.value === valStr);
      if (!hasOpt) {
        const opt = document.createElement("option");
        opt.value = valStr;
        opt.textContent = `Fade: ${valStr}s`;
        els.idleTimeoutSelect.appendChild(opt);
      }
      els.idleTimeoutSelect.value = valStr;
    }

    if (state.workflows) renderWorkflowPills(state.workflows);
    renderVideoState(state.video, state.activeScene);
    if (state.call) renderFeedAndLogs(state.call, state.workflows);
  }

  function renderFeedAndLogs(call, wfState) {
    const paused = Boolean(call && call.listeningPaused);
    const cState = String((call && call.state) || "idle").toUpperCase();
    const activeWf = wfState && wfState.activeId ? wfState.activeId : "call";
    audioEnabled = Boolean(call && call.audioEnabled);

    if (els.callStatePill) {
      if (paused) {
        els.callStatePill.textContent = "PAUSED";
      } else if (activeWf !== "call" && wfState && wfState.activeName) {
        els.callStatePill.textContent = wfState.activeName.toUpperCase();
      } else {
        els.callStatePill.textContent = cState === "IDLE" ? "LIVE" : cState;
      }
      els.callStatePill.classList.toggle("ok", !paused);
      els.callStatePill.classList.toggle("warn", paused);
    }
    if (els.pauseToggleBtn) {
      els.pauseToggleBtn.textContent = paused ? "Resume" : "Pause";
      els.pauseToggleBtn.classList.toggle("pc-btn-accent", paused);
      els.pauseToggleBtn.classList.toggle("pc-btn-ghost", !paused);
    }
    if (els.audioToggleBtn) {
      els.audioToggleBtn.textContent = audioEnabled ? "Audio: ON" : "Audio: OFF";
      els.audioToggleBtn.setAttribute("aria-pressed", audioEnabled ? "true" : "false");
      els.audioToggleBtn.classList.toggle("pc-btn-accent", audioEnabled);
      els.audioToggleBtn.classList.toggle("pc-btn-ghost", !audioEnabled);
    }
    if (els.logsPausedPill) {
      els.logsPausedPill.textContent = paused ? 'PAUSED · Tap left temple or say "Polly, listen"' : `Listening: ${cState}`;
      els.logsPausedPill.classList.toggle("warn", paused);
      els.logsPausedPill.classList.toggle("ok", !paused);
    }

    // Feed: Transcript turns + Co-Pilot tips when in ambient mode
    if (els.transcriptList) {
      const turns = call && Array.isArray(call.turns) ? call.turns.slice(-20) : [];
      const nodes = [];
      if (activeWf === "copilot" && wfState && Array.isArray(wfState.recentTips) && wfState.recentTips.length) {
        for (const tip of wfState.recentTips.slice(0, 8)) {
          const div = document.createElement("div");
          div.className = "pc-turn assistant";
          const who = document.createElement("div");
          who.className = "pc-turn-who";
          const labels = Array.isArray(tip.kgLabels) && tip.kgLabels.length ? ` · ${tip.kgLabels.slice(0, 2).join(", ")}` : "";
          who.textContent = `${tip.sourceTag || "KG Co-Pilot"}${labels}`;
          const body = document.createElement("div");
          body.textContent = tip.tip || "";
          div.append(who, body);
          nodes.push(div);
        }
      } else {
        for (const t of turns) {
          const div = document.createElement("div");
          div.className = `pc-turn ${t.role === "assistant" ? "assistant" : "user"}`;
          const who = document.createElement("div");
          who.className = "pc-turn-who";
          who.textContent = t.role === "assistant" ? "Polly" : t.speakerName || "You";
          const body = document.createElement("div");
          body.textContent = t.text || "";
          div.append(who, body);
          nodes.push(div);
        }
        if (call && call.streamingText) {
          const div = document.createElement("div");
          div.className = "pc-turn assistant";
          const who = document.createElement("div");
          who.className = "pc-turn-who";
          who.textContent = "Polly (live)";
          const body = document.createElement("div");
          body.textContent = call.streamingText;
          div.append(who, body);
          nodes.push(div);
        }
      }
      if (!nodes.length) {
        const empty = document.createElement("p");
        empty.className = "pc-muted";
        empty.textContent =
          activeWf === "copilot"
            ? 'Co-Pilot is listening quietly — lenses stay clear unless a helpful tip pops up. Say "call mode" to talk to Polly.'
            : "Start talking into your G2 glasses — Polly replies float straight on your lenses.";
        nodes.push(empty);
      }
      els.transcriptList.replaceChildren(...nodes);
      els.transcriptList.scrollTop = els.transcriptList.scrollHeight;

      const latestAssistant = [...turns].reverse().find((t) => t && t.role === "assistant" && t.id);
      if (!initializedTurns) {
        initializedTurns = true;
        if (latestAssistant) lastSpokenTurnId = latestAssistant.id;
      } else if (latestAssistant && latestAssistant.id !== lastSpokenTurnId) {
        lastSpokenTurnId = latestAssistant.id;
        if (audioEnabled) playReplyAudio(latestAssistant.text);
      }
    }

    // Workers list
    if (els.workersList) {
      const wls = call && Array.isArray(call.workloads) ? call.workloads.slice(0, 8) : [];
      const items = wls.map((w) => {
        const li = document.createElement("li");
        const title = document.createElement("div");
        title.textContent = `[${w.status}] ${w.title}`;
        li.appendChild(title);
        if (w.status === "pending_approval") {
          const row = document.createElement("div");
          row.className = "pc-worker-actions";
          const appBtn = document.createElement("button");
          appBtn.type = "button";
          appBtn.className = "pc-btn pc-btn-accent";
          appBtn.textContent = "Approve";
          appBtn.addEventListener("click", () => apiPost(`call/workload/${encodeURIComponent(w.id)}/approve`, {}).catch(() => {}));
          const disBtn = document.createElement("button");
          disBtn.type = "button";
          disBtn.className = "pc-btn pc-btn-ghost";
          disBtn.textContent = "Dismiss";
          disBtn.addEventListener("click", () => apiPost(`call/workload/${encodeURIComponent(w.id)}/dismiss`, {}).catch(() => {}));
          row.append(appBtn, disBtn);
          li.appendChild(row);
        }
        return li;
      });
      if (!items.length) {
        const li = document.createElement("li");
        li.textContent = "No background workers.";
        items.push(li);
      }
      els.workersList.replaceChildren(...items);
    }

    // Recent Logs list
    if (els.logsList) {
      const logs = call && Array.isArray(call.activityLogs) ? call.activityLogs.slice(-15).reverse() : [];
      const items = logs.map((entry) => {
        const li = document.createElement("li");
        const tm = entry.ts ? new Date(entry.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
        li.textContent = `${tm ? `${tm} · ` : ""}[${entry.kind || "info"}] ${entry.summary || ""}`;
        return li;
      });
      if (!items.length) {
        const li = document.createElement("li");
        li.textContent = "No recent call logs yet.";
        items.push(li);
      }
      els.logsList.replaceChildren(...items);
    }

    if (els.visionSummary && call && call.vision && Array.isArray(call.vision.observations) && call.vision.observations.length) {
      const latest = call.vision.observations[0];
      if (latest && latest.summary) {
        els.visionSummary.textContent = `Saw: ${latest.summary}`;
      }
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

  // ---- G2 push failure handling (SDK calls report failure via return codes, not exceptions) ----
  let pushFailureCount = 0;
  let pushRetryTimer = null;
  let lastPushErrorReportAt = 0;
  let wakeOnNextConnect = true;

  function isSdkFailure(res) {
    if (res === false) return true;
    if (typeof res === "number") return res !== 0;
    if (typeof res === "string") return res !== "success" && res !== "0";
    return false;
  }

  function reportPushFailure(stage, detail) {
    pushFailureCount += 1;
    const msg = `push_${stage}_failed:${String(detail)}`;
    if (els.statusMsg) els.statusMsg.textContent = `G2 display error (${stage}) — retrying…`;
    const now = Date.now();
    if (clusterUrl && deviceToken && now - lastPushErrorReportAt > 15000) {
      lastPushErrorReportAt = now;
      apiPost("hud/device", { mode: "glasses", lastEvent: msg.slice(0, 160) }).catch(() => {});
    }
  }

  function scheduleGlassesRetry(compiled) {
    if (pushRetryTimer || exitingApp || appExited) return;
    const delay = Math.min(8000, 800 * Math.max(1, pushFailureCount));
    pushRetryTimer = setTimeout(() => {
      pushRetryTimer = null;
      if (!pendingCompiled) pushToGlasses(latestState && latestState.compiled && latestState.compiled.sdkContainer ? latestState.compiled : compiled);
    }, delay);
  }

  function pushVideoFrameToGlasses(frame) {
    if (!bridge || !frame || !g2Started || exitingApp || appExited) return;
    if (optimisticPause && Date.now() < optimisticPause.until && optimisticPause.paused) return;
    pendingVideoFrame = frame;
    if (pushInFlight) return;
    drainGlassesQueue();
  }

  async function pushToGlasses(compiled) {
    if (!bridge || !compiled || !compiled.sdkContainer || exitingApp || appExited) return;
    // High-priority state/layout updates always preempt any queued video frames.
    pendingCompiled = compiled;
    pendingVideoFrame = null;
    if (pushInFlight) return;
    await drainGlassesQueue();
  }

  async function drainGlassesQueue() {
    if (pushInFlight) return;
    pushInFlight = true;
    try {
      while (pendingCompiled || pendingVideoFrame) {
        if (pendingCompiled) {
          const current = pendingCompiled;
          pendingCompiled = null;
          const payloadJson = JSON.stringify(current.sdkContainer);
          const imageUpdates = Array.isArray(current.imageUpdates) && current.imageUpdates.length
            ? current.imageUpdates
            : current.imageUpdate && current.imageUpdate.imageData
              ? [current.imageUpdate]
              : [];
          const imgKey = imageUpdates
            .map((u) => u.key || String((u.imageData && u.imageData.length) || 0))
            .join("|");
          if (g2Started && payloadJson === lastPushedPayloadJson && imgKey === lastImageKey) {
            continue;
          }
          const layoutKey = buildContainerLayoutKey(current);
          try {
            let pushOk = true;
            if (!g2Started) {
              let res = await bridge.createStartUpPageContainer(current.sdkContainer);
              if (isSdkFailure(res)) {
                // Page may already exist from a previous foreground session: rebuild instead.
                res = await bridge.rebuildPageContainer(current.sdkContainer);
                if (isSdkFailure(res)) {
                  pushOk = false;
                  reportPushFailure("startup", res);
                }
              }
              if (pushOk) {
                g2Started = true;
                lastLayoutKey = layoutKey;
                lastPushedPayloadJson = payloadJson;
                lastImageKey = "";
                lastTileKeys = {};
              }
            } else if (layoutKey !== lastLayoutKey || current.sceneType === "list") {
              const res = await bridge.rebuildPageContainer(current.sdkContainer);
              if (isSdkFailure(res)) {
                pushOk = false;
                reportPushFailure("rebuild", res);
              } else {
                lastLayoutKey = layoutKey;
                lastPushedPayloadJson = payloadJson;
                lastImageKey = "";
                lastTileKeys = {};
              }
            } else if (payloadJson !== lastPushedPayloadJson) {
              for (const tc of current.sdkContainer.textObject || []) {
                if (pendingCompiled) break;
                const res = await bridge.textContainerUpgrade({
                  containerID: tc.containerID,
                  containerName: tc.containerName,
                  content: tc.content,
                  textColor: tc.textColor,
                });
                if (isSdkFailure(res)) {
                  pushOk = false;
                  reportPushFailure("upgrade", res);
                  break;
                }
              }
              if (pushOk) lastPushedPayloadJson = payloadJson;
            }
            if (!pushOk) {
              // Never leave the glasses blank: force a full rebuild and retry shortly.
              lastLayoutKey = "";
              lastPushedPayloadJson = "";
              lastTileKeys = {};
              scheduleGlassesRetry(current);
              continue;
            }
            pushFailureCount = 0;
            if (imageUpdates.length && imgKey !== lastImageKey && typeof bridge.updateImageRawData === "function") {
              let allImgOk = true;
              let preempted = false;
              for (const upd of imageUpdates) {
                if (pendingCompiled) {
                  preempted = true;
                  break;
                }
                if (!upd || !upd.imageData) continue;
                if (upd.key && lastTileKeys[upd.containerID] === upd.key) continue;
                const imgRes = await bridge.updateImageRawData({
                  containerID: upd.containerID,
                  containerName: upd.containerName,
                  imageData: upd.imageData,
                });
                if (isSdkFailure(imgRes)) {
                  allImgOk = false;
                  reportPushFailure("image", imgRes);
                  break;
                }
                if (upd.key) lastTileKeys[upd.containerID] = upd.key;
              }
              if (!preempted) {
                if (allImgOk) {
                  lastImageKey = imgKey;
                } else {
                  lastImageKey = "";
                  lastTileKeys = {};
                  scheduleGlassesRetry(current);
                }
              }
            } else if (!imageUpdates.length) {
              lastImageKey = "";
              lastTileKeys = {};
            }
          } catch (err) {
            lastLayoutKey = "";
            lastPushedPayloadJson = "";
            lastTileKeys = {};
            reportPushFailure("exception", err && err.message ? err.message : String(err));
            scheduleGlassesRetry(current);
          }
          continue;
        }

        if (pendingVideoFrame) {
          const frame = pendingVideoFrame;
          pendingVideoFrame = null;
          if (!g2Started || exitingApp || appExited || frame.pauseIndicator || frame.screenOff) continue;
          if (optimisticPause && Date.now() < optimisticPause.until && optimisticPause.paused) continue;
          const tiles = Array.isArray(frame.tiles) ? frame.tiles : [];
          if (!tiles.length || typeof bridge.updateImageRawData !== "function") continue;
          try {
            let allOk = true;
            let preempted = false;
            for (const t of tiles) {
              if (pendingCompiled || pendingVideoFrame) {
                preempted = true;
                break;
              }
              if (!t || t.changed === false || !t.b64) continue;
              if (t.key && lastTileKeys[t.containerID] === t.key) continue;
              const bytes = b64ToByteArray(t.b64);
              if (!bytes || !bytes.length) continue;
              const imgRes = await bridge.updateImageRawData({
                containerID: t.containerID,
                containerName: t.containerName,
                imageData: bytes,
              });
              if (isSdkFailure(imgRes)) {
                allOk = false;
                reportPushFailure("video_image", imgRes);
                break;
              }
              if (t.key) lastTileKeys[t.containerID] = t.key;
            }
            if (!preempted && allOk) {
              lastImageKey = tiles.map((t) => t.key || "").join("|");
            } else if (!allOk) {
              lastTileKeys = {};
              lastImageKey = "";
            }
          } catch (err) {
            lastTileKeys = {};
            lastImageKey = "";
            reportPushFailure("video_exception", err && err.message ? err.message : String(err));
          }
        }
      }
    } finally {
      pushInFlight = false;
    }
  }

  async function openAudioMic(preferredSource) {
    if (!bridge || typeof bridge.audioControl !== "function") return false;
    const primary = preferredSource === "phone" ? AudioInputSource.Phone : AudioInputSource.Glasses;
    const fallback = preferredSource === "phone" ? AudioInputSource.Glasses : AudioInputSource.Phone;
    try {
      if (await bridge.audioControl(true, primary)) return true;
    } catch {}
    try {
      if (await bridge.audioControl(true, fallback)) return true;
    } catch {}
    return false;
  }

  // ---- Hands-Free Voice VAD Loop (Routes through Workflow Engine) ----
  function resetCallVadState() {
    callUtteranceChunks = [];
    callUtteranceBytes = 0;
    callSpeaking = false;
    callOnsetCount = 0;
    callSpeechStartAt = 0;
    callLastSpeechAt = 0;
  }

  async function flushCallUtterance() {
    if (!callUtteranceChunks.length || callUtteranceBytes < 3200 || !clusterUrl || !deviceToken) {
      resetCallVadState();
      return;
    }
    const merged = new Uint8Array(callUtteranceBytes);
    let off = 0;
    for (const c of callUtteranceChunks) {
      merged.set(c, off);
      off += c.length;
    }
    resetCallVadState();
    callSendingTurn = true;
    els.statusMsg.textContent = "Listening / processing voice…";
    try {
      const res = await fetch(`${clusterUrl}/even-caster/api/voice/audio?rate=16000`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Sample-Rate": "16000",
          Authorization: `Bearer ${deviceToken}`,
        },
        body: merged,
      });
      const data = await res.json().catch(() => ({}));
      if (data && data.dropped && data.reason === "listening_paused") {
        els.statusMsg.textContent = 'Paused · Tap left temple or say "Polly, listen" to resume.';
      } else if (data && data.silent) {
        els.statusMsg.textContent = "Co-Pilot listening silently…";
      } else if (data && data.tip) {
        els.statusMsg.textContent = `Tip: "${String(data.tip).slice(0, 48)}"`;
      } else if (data && data.text) {
        els.statusMsg.textContent = `Polly: "${String(data.text).slice(0, 48)}"`;
      } else if (data && data.error) {
        els.statusMsg.textContent = data.error;
      }
    } catch (err) {
      els.statusMsg.textContent = `Voice error: ${err && err.message ? err.message : "network"}`;
    } finally {
      callSendingTurn = false;
    }
  }

  async function startCallMicLoop() {
    if (callMicRunning || !bridge || !clusterUrl || !deviceToken) return;
    const ok = await openAudioMic(callMicSource);
    if (!ok) {
      els.statusMsg.textContent = "G2 mic unavailable — type in the box below";
      return;
    }
    callMicRunning = true;
    callPreRoll = [];
    resetCallVadState();
    callNoiseFloor = 90;
    callNoiseCount = 0;

    if (callVadTimer) clearInterval(callVadTimer);
    callVadTimer = setInterval(() => {
      if (!callMicRunning || !callSpeaking) return;
      const now = Date.now();
      const elapsed = now - callSpeechStartAt;
      const hangoverMs = elapsed >= 1800 ? 780 : 460;
      if (now - callLastSpeechAt >= hangoverMs || callUtteranceBytes >= CALL_MAX_UTTERANCE_BYTES) {
        flushCallUtterance();
      }
    }, 80);
    els.statusMsg.textContent = `Hands-free ${callMicSource === "phone" ? "Phone" : "G2"} mic listening…`;
  }

  async function stopCallMicLoop() {
    callMicRunning = false;
    if (callVadTimer) {
      clearInterval(callVadTimer);
      callVadTimer = null;
    }
    resetCallVadState();
    callPreRoll = [];
    if (bridge && typeof bridge.audioControl === "function") {
      await bridge.audioControl(false).catch(() => {});
    }
  }

  // ---- Phone Camera Capture (Live WebRTC + Native EvenHub Fallback) ----
  async function sendVisionImageBase64(b64, { describe = false, sourceLabel = "evenhub-camera" } = {}) {
    if (!b64 || visionInFlight) return;
    visionInFlight = true;
    try {
      const res = await apiPost("vision/frame", {
        imageBase64: b64,
        sourceType: "camera",
        sourceLabel,
      });
      if (res && res.observation && res.observation.summary) {
        els.visionSummary.textContent = `Saw: ${res.observation.summary}`;
      }
      if (describe) {
        const desc = await apiPost("vision/describe", { imageBase64: b64, sourceLabel });
        if (desc && desc.observation && desc.observation.summary) {
          els.visionSummary.textContent = `Gemini: ${desc.observation.summary}`;
        }
      }
    } catch (err) {
      els.visionSummary.textContent = `Vision error: ${err && err.message ? err.message : "failed"}`;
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
      await sendVisionImageBase64(b64, { describe, sourceLabel: `evenhub-${cameraFacing}` });
    }
  }

  async function nativeSnapPhoto(fromAlbum = false) {
    const fn = fromAlbum
      ? bridge && typeof bridge.pickImageFromAlbum === "function" ? () => bridge.pickImageFromAlbum() : null
      : bridge && typeof bridge.captureImageFromCamera === "function" ? () => bridge.captureImageFromCamera() : null;
    if (!fn) {
      els.visionSummary.textContent = "Native EvenHub camera unavailable — try Scan Now.";
      return;
    }
    try {
      els.visionSummary.textContent = fromAlbum ? "Opening photo library…" : "Opening camera…";
      const asset = await fn();
      if (!asset || !asset.base64) {
        els.visionSummary.textContent = "No image captured.";
        return;
      }
      if (els.cameraSnapPreview) {
        els.cameraSnapPreview.src = `data:${asset.mimeType || "image/jpeg"};base64,${asset.base64}`;
        els.cameraSnapPreview.classList.remove("pc-hidden");
      }
      els.cameraBox.classList.remove("pc-hidden");
      cameraOpen = true;
      els.visionSummary.textContent = "Analyzing photo for Polly…";
      await sendVisionImageBase64(asset.base64, { describe: true, sourceLabel: fromAlbum ? "evenhub-album" : "evenhub-snap" });
    } catch (err) {
      els.visionSummary.textContent = `Camera failed: ${err && err.message ? err.message : "blocked"}`;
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
      els.cameraVideo.classList.add("pc-hidden");
    }
    if (els.cameraSnapPreview) els.cameraSnapPreview.classList.add("pc-hidden");
    if (els.cameraBox) els.cameraBox.classList.add("pc-hidden");
    if (els.cameraToggleBtn) els.cameraToggleBtn.textContent = "Camera";
    if (clusterUrl && deviceToken) {
      apiPost("vision/camera", { active: false, sourceLabel: "evenhub" }).catch(() => {});
    }
  }

  async function startCamera() {
    if (els.cameraBox) els.cameraBox.classList.remove("pc-hidden");
    cameraOpen = true;
    if (els.cameraToggleBtn) els.cameraToggleBtn.textContent = "Camera: On";

    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function") {
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: cameraFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (els.cameraVideo) {
          els.cameraVideo.srcObject = cameraStream;
          els.cameraVideo.classList.remove("pc-hidden");
          await els.cameraVideo.play().catch(() => {});
        }
        if (els.cameraSnapPreview) els.cameraSnapPreview.classList.add("pc-hidden");
        apiPost("vision/camera", { active: true, sourceLabel: `evenhub-${cameraFacing}` }).catch(() => {});
        els.visionSummary.textContent = "Camera live — Polly can see what you're showing.";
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

    if (bridge && typeof bridge.captureImageFromCamera === "function") {
      await nativeSnapPhoto(false);
    } else {
      els.visionSummary.textContent = "Live camera blocked in WebView. Tap Snap Photo or Pick Photo.";
    }
  }

  function applyVideoFrame(frame) {
    if (!frame || exitingApp || appExited) return;
    if (optimisticPause && Date.now() < optimisticPause.until && optimisticPause.paused) return;
    if (latestState && frame.video) {
      latestState.video = { ...(latestState.video || {}), ...frame.video };
    }
    if (cachedCameraCompiled && Array.isArray(frame.tiles) && frame.tiles.length && Array.isArray(cachedCameraCompiled.imageUpdates)) {
      for (const t of frame.tiles) {
        if (!t || t.changed === false || !t.b64) continue;
        const target = cachedCameraCompiled.imageUpdates.find((u) => u && u.containerID === t.containerID);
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
      els.wgVisual.classList.remove("ec-hidden", "pc-hidden");
    }
    const now = Date.now();
    if (els.ehVideoStatus && frame.video && now - lastVideoStatusDomAt >= 500) {
      lastVideoStatusDomAt = now;
      const label = frame.video.title || frame.video.sourceId || "Live Camera";
      if (frame.video.paused) {
        els.ehVideoStatus.textContent = `PAUSED · ${label}`;
        els.ehVideoStatus.classList.remove("ok");
      } else {
        const tag = frame.video.fullscreen ? "FULL" : "LIVE";
        const fpsTxt = frame.video.fps ? ` · ${frame.video.fps} FPS` : "";
        els.ehVideoStatus.textContent = `${tag} · ${label} (${Number(frame.video.frameCount || 0)})${fpsTxt}`;
        els.ehVideoStatus.classList.add("ok");
      }
    }
    pushVideoFrameToGlasses(frame);
  }

  function applyState(state) {
    latestState = state;
    if (state && state.compiled) {
      if (state.compiled.pauseIndicator) {
        cachedPauseDotCompiled = state.compiled;
      } else if (state.compiled.sceneType === "visual" && !state.compiled.screenOff) {
        cachedCameraCompiled = state.compiled;
      }
    }
    let skipGlassesPush = false;
    if (optimisticPause) {
      const serverPaused = Boolean(
        (state && state.video && state.video.streaming && state.video.paused) ||
          (state && state.call && state.call.listeningPaused)
      );
      if (Date.now() >= optimisticPause.until || serverPaused === optimisticPause.paused) {
        optimisticPause = null;
      } else {
        skipGlassesPush = true;
      }
    }
    els.pairCard.classList.add("pc-hidden");
    els.hudCard.classList.remove("pc-hidden");
    renderMirror(state);
    if (!exitingApp && !appExited) {
      if (!skipGlassesPush && state && state.compiled) {
        pushToGlasses(state.compiled);
      }
      if (!callMicRunning && bridge) {
        startCallMicLoop();
      }
    }
  }

  function stopStream() {
    if (streamAbort) {
      try { streamAbort.abort(); } catch {}
      streamAbort = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function showPairingView(errorText) {
    stopStream();
    stopCallMicLoop();
    stopCamera();
    els.hudCard.classList.add("pc-hidden");
    els.pairCard.classList.remove("pc-hidden");
    if (clusterUrl) els.clusterUrl.value = clusterUrl;
    els.streamPill.textContent = "Not Paired";
    els.streamPill.classList.remove("ok");
    if (errorText) els.pairError.textContent = errorText;
  }

  async function handleUnauthorized() {
    deviceToken = "";
    await writeSetting(STORAGE_TOKEN_KEY, "");
    showPairingView("Device token expired or revoked — sign in again.");
  }

  function scheduleReconnect(delayMs) {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      startHudStream();
    }, delayMs || 2500);
  }

  async function startHudStream() {
    stopStream();
    if (!clusterUrl || !deviceToken) {
      showPairingView();
      return;
    }
    els.pairCard.classList.add("pc-hidden");
    els.hudCard.classList.remove("pc-hidden");
    els.streamPill.textContent = "Connecting…";
    els.streamPill.classList.remove("ok");
    streamAbort = new AbortController();

    try {
      const qsParts = [];
      if (wakeOnNextConnect) qsParts.push("wake=1");
      qsParts.push("fastVideo=1");
      wakeOnNextConnect = false;
      const res = await fetch(`${clusterUrl}/even-caster/api/hud/stream?${qsParts.join("&")}`, {
        method: "GET",
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${deviceToken}` },
        signal: streamAbort.signal,
      });
      if (res.status === 401) { handleUnauthorized(); return; }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

      els.streamPill.textContent = "Live";
      els.streamPill.classList.add("ok");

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
          let evName = "state";
          let dataStr = "";
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            const parsed = JSON.parse(dataStr);
            if (evName === "video_frame") {
              applyVideoFrame(parsed);
              continue;
            }
            if (evName === "camera_requested") {
              if (!cameraOpen) startCamera().catch(() => {});
              continue;
            }
            if (evName === "app_exit") {
              endCallAndExitApp((parsed && parsed.reason) || "remote_exit");
              continue;
            }
            if (parsed && parsed.state) applyState(parsed.state);
          } catch {}
        }
      }
      els.streamPill.textContent = "Reconnecting…";
      els.streamPill.classList.remove("ok");
      scheduleReconnect(2000);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      els.streamPill.textContent = "Retrying…";
      els.streamPill.classList.remove("ok");
      scheduleReconnect(4000);
    }
  }

  function extractEventType(ev) {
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

  function extractEventSource(ev) {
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

  function normalizeEventSource(raw) {
    if (raw === EventSourceType.TOUCH_EVENT_FROM_GLASSES_R || raw === 1) return "glasses_r";
    if (raw === EventSourceType.TOUCH_EVENT_FROM_GLASSES_L || raw === 3) return "glasses_l";
    if (raw === EventSourceType.TOUCH_EVENT_FROM_RING || raw === 2) return "ring";
    if (raw === EventSourceType.TOUCH_EVENT_FORM_DUMMY_NULL || raw === 0 || raw === null || raw === undefined) return "";
    const s = String(raw).trim().toLowerCase();
    if (!s || s === "0" || s === "touch_event_form_dummy_null") return "";
    if (s === "1" || s === "touch_event_from_glasses_r" || s === "glasses_r" || s === "right") return "glasses_r";
    if (s === "3" || s === "touch_event_from_glasses_l" || s === "glasses_l" || s === "left") return "glasses_l";
    if (s === "2" || s === "touch_event_from_ring" || s === "ring") return "ring";
    return s;
  }

  function isRightTempleLongPress(ev) {
    const et = extractEventType(ev);
    const isLongPress =
      et === OsEventTypeList.LONG_PRESS_EVENT ||
      et === 9 ||
      String(et || "").toUpperCase() === "LONG_PRESS_EVENT";
    if (!isLongPress) return false;
    const src = normalizeEventSource(extractEventSource(ev));
    if (src === "glasses_l" || src === "ring") return false;
    return true;
  }

  function isTempleTapEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (ev.audioEvent || ev.menuItemClickEvent) return false;
    if (ev.sysEvent && (ev.sysEvent.imuData || ev.sysEvent.systemExitReasonCode !== undefined)) return false;
    const src = normalizeEventSource(extractEventSource(ev));
    if (src === "ring") return false;
    const et = extractEventType(ev);
    if (et === null || et === undefined) {
      return Boolean(ev.sysEvent || ev.textEvent || ev.listEvent);
    }
    const etStr = String(et).trim().toUpperCase();
    return et === OsEventTypeList.CLICK_EVENT || et === 0 || etStr === "0" || etStr === "CLICK_EVENT";
  }

  function isLeftTempleTap(ev) {
    return isTempleTapEvent(ev) && normalizeEventSource(extractEventSource(ev)) === "glasses_l";
  }

  let lastTempleTapAt = 0;

  async function togglePollyPauseFromTemple(eventSource = "glasses_l", { videoActive = false } = {}) {
    const now = Date.now();
    if (now - lastTempleTapAt < 260) return;
    if (!clusterUrl || !deviceToken) return;
    const src = eventSource || "glasses_l";
    lastTempleTapAt = now;
    resetCallVadState();
    callPreRoll = [];

    const currentlyPaused = optimisticPause && now < optimisticPause.until
      ? optimisticPause.paused
      : videoActive
        ? Boolean(
            latestState &&
              latestState.video &&
              latestState.video.streaming
              ? latestState.video.paused
              : latestState && latestState.call && latestState.call.listeningPaused
          )
        : Boolean(latestState && latestState.call && latestState.call.listeningPaused);
    const nextPaused = !currentlyPaused;

    // Optimistic zero-latency lens toggle before hitting the network.
    optimisticPause = { paused: nextPaused, until: now + 2500 };
    pendingVideoFrame = null;
    if (videoActive) {
      if (nextPaused) {
        pushToGlasses(getPauseDotCompiled());
      } else if (cachedCameraCompiled) {
        pushToGlasses(cachedCameraCompiled);
      }
      if (els.statusMsg) {
        els.statusMsg.textContent = nextPaused
          ? "Paused · Tap temple to bring camera feed back."
          : "Camera feed restored · Listening…";
      }
    } else {
      if (nextPaused) {
        pushToGlasses(getPauseDotCompiled());
      }
      if (els.statusMsg) {
        els.statusMsg.textContent = nextPaused
          ? 'Paused · Tap left temple or say "Polly, listen" to resume.'
          : "Polly resumed · Listening…";
      }
    }

    try {
      const res = await apiPost("hud/input", {
        kind: "tap",
        eventSource: src,
        paused: nextPaused,
        fromGlasses: true,
      });
      const paused = Boolean((res && res.paused) || (res && res.call && res.call.listeningPaused));
      if (optimisticPause && paused === optimisticPause.paused) {
        optimisticPause = null;
      }
      const inCam = Boolean(videoActive || (res && res.videoActive));
      if (els.statusMsg) {
        if (inCam) {
          els.statusMsg.textContent = paused
            ? "Paused · Tap temple to bring camera feed back."
            : "Camera feed restored · Listening…";
        } else {
          els.statusMsg.textContent = paused
            ? 'Paused · Tap left temple or say "Polly, listen" to resume.'
            : "Polly resumed · Listening…";
        }
      }
    } catch (err) {
      optimisticPause = null;
      if (els.statusMsg) {
        els.statusMsg.textContent = `Pause toggle failed: ${err && err.message ? err.message : "error"}`;
      }
    }
  }

  let lastDoubleTapAt = 0;
  function isDoubleTapEvent(ev) {
    const et = extractEventType(ev);
    if (et === null || et === undefined) return false;
    const etStr = String(et).trim().toUpperCase();
    return (
      et === OsEventTypeList.DOUBLE_CLICK_EVENT ||
      et === 3 ||
      etStr === "3" ||
      etStr === "DOUBLE_CLICK_EVENT"
    );
  }

  function isForegroundEnterEvent(ev) {
    const et = extractEventType(ev);
    return (
      et === OsEventTypeList.FOREGROUND_ENTER_EVENT ||
      et === 4 ||
      String(et || "").toUpperCase() === "FOREGROUND_ENTER_EVENT"
    );
  }

  async function endCallAndExitApp(reason = "glasses_right_long_press") {
    if (exitingApp || Date.now() - lastExitAt < 1500) return;
    exitingApp = true;
    lastExitAt = Date.now();
    if (els.statusMsg) els.statusMsg.textContent = "Ending call & closing G2 app…";
    if (audioPlayer) {
      try { audioPlayer.pause(); } catch {}
    }
    try { await stopCallMicLoop(); } catch {}
    try { await stopCamera(); } catch {}
    stopStream();

    if (clusterUrl && deviceToken) {
      await Promise.race([
        apiPost("hud/input", { kind: "long_press", eventSource: "glasses_r", fromGlasses: true }).catch(() =>
          apiPost("call/end", { reason }).catch(() => {})
        ),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }

    if (bridge && typeof bridge.shutDownPageContainer === "function") {
      await bridge.shutDownPageContainer(0).catch(() => {});
    }
    g2Started = false;
    lastLayoutKey = "";
    lastPushedPayloadJson = "";
    lastImageKey = "";
    pendingCompiled = null;
    appExited = true;
    exitingApp = false;
    if (els.statusMsg) els.statusMsg.textContent = "Call ended · Closed on G2.";
  }

  async function initBridge() {
    if (typeof waitForEvenAppBridge !== "function") {
      els.g2Pill.textContent = "SDK Missing";
      return;
    }
    try {
      bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Bridge timeout")), 3000)),
      ]);
      const info = await bridge.getDeviceInfo().catch(() => null);
      els.g2Pill.textContent = info ? "G2: Connected" : "G2: Ready";
      if (info) els.g2Pill.classList.add("ok");

      bridge.onDeviceStatusChanged((st) => {
        const connected = st && typeof st.isConnected === "function" ? st.isConnected() : true;
        const bat = st && st.batteryLevel != null ? ` ${st.batteryLevel}%` : "";
        els.g2Pill.textContent = connected ? `G2:${bat || " Connected"}` : "G2: Disconnected";
        els.g2Pill.classList.toggle("ok", Boolean(connected));
        if (clusterUrl && deviceToken) {
          apiPost("hud/device", {
            mode: "glasses",
            connected,
            sn: (st && st.sn) || "",
            batteryLevel: st && st.batteryLevel != null ? st.batteryLevel : null,
            isWearing: Boolean(st && st.isWearing),
            isCharging: Boolean(st && st.isCharging),
            isInCase: Boolean(st && st.isInCase),
          }).catch(() => {});
        }
      });

      // Voice-first G2 bridge: capture PCM16 mic frames continuously; temple tap toggles pause (and camera when active); right-temple long press ends call & closes app.
      bridge.onEvenHubEvent((ev) => {
        if (!ev) return;
        if (isRightTempleLongPress(ev)) {
          endCallAndExitApp("glasses_right_long_press");
          return;
        }
        if (isForegroundEnterEvent(ev)) {
          if (appExited) {
            appExited = false;
            wakeOnNextConnect = true;
            g2Started = false;
            lastLayoutKey = "";
            lastPushedPayloadJson = "";
            lastImageKey = "";
            if (clusterUrl && deviceToken) {
              startHudStream();
            }
          }
          return;
        }
        if (exitingApp || appExited) return;
        const videoActive = Boolean(latestState && isVideoActiveState(latestState.video, latestState.activeScene));
        if (isDoubleTapEvent(ev)) {
          if (videoActive && clusterUrl && deviceToken && Date.now() - lastDoubleTapAt > 400) {
            lastDoubleTapAt = Date.now();
            const evSrc = normalizeEventSource(extractEventSource(ev)) || "glasses_r";
            apiPost("hud/input", { kind: "double_tap", eventSource: evSrc, fromGlasses: true })
              .then(() => refreshVideoSources())
              .catch(() => {});
          }
          return;
        }
        if (isLeftTempleTap(ev)) {
          togglePollyPauseFromTemple("glasses_l", { videoActive });
          return;
        }
        if (videoActive && isTempleTapEvent(ev)) {
          const evSrc = normalizeEventSource(extractEventSource(ev)) || "glasses_r";
          togglePollyPauseFromTemple(evSrc, { videoActive: true });
          return;
        }
        if (!ev.audioEvent || !ev.audioEvent.audioPcm) return;
        if (Date.now() - lastTempleTapAt < 320) return;
        const chunk = toUint8Array(ev.audioEvent.audioPcm);
        if (!chunk || !chunk.length || !callMicRunning || callSendingTurn) return;
        const rms = computeChunkRms(chunk);
        const thresh = Math.max(115, callNoiseFloor * 2.05);
        if (!callSpeaking) {
          callNoiseCount = Math.min(40, callNoiseCount + 1);
          callNoiseFloor = callNoiseFloor + (rms - callNoiseFloor) / callNoiseCount;
          callPreRoll.push(chunk);
          if (callPreRoll.length > CALL_PRE_ROLL_MAX) callPreRoll.shift();

          if (rms >= thresh) {
            callOnsetCount += 1;
            if (callOnsetCount >= 2) {
              callSpeaking = true;
              callOnsetCount = 0;
              callSpeechStartAt = Date.now();
              callLastSpeechAt = callSpeechStartAt;
              callUtteranceChunks = callPreRoll.slice();
              callUtteranceBytes = callUtteranceChunks.reduce((acc, c) => acc + c.length, 0);
              callPreRoll = [];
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
            callOnsetCount = 0;
          }
        } else {
          if (rms >= thresh * 0.85) {
            callLastSpeechAt = Date.now();
          }
          if (callUtteranceBytes + chunk.length <= CALL_MAX_UTTERANCE_BYTES) {
            callUtteranceChunks.push(chunk);
            callUtteranceBytes += chunk.length;
          }
        }
      });
    } catch {
      els.g2Pill.textContent = "Browser Preview";
    }
  }

  async function handleConnect(e) {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    els.pairError.textContent = "";
    const url = normalizeClusterUrl(els.clusterUrl.value);
    const passphrase = String(els.remotePassphrase.value || "");
    const totp = String(els.remoteTotp.value || "").replace(/\s+/g, "");
    if (!url) { els.pairError.textContent = "Enter your cluster HTTPS URL"; return; }
    if (passphrase.length < 16) { els.pairError.textContent = "Passphrase must be at least 16 characters"; return; }
    if (totp && !/^\d{6}$/.test(totp)) { els.pairError.textContent = "Authenticator code must be 6 digits"; return; }

    els.pairSubmit.disabled = true;
    els.pairSubmit.textContent = "Connecting…";
    try {
      const res = await fetch(`${url}/_remote/api/device-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, totp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || `Sign-in failed (HTTP ${res.status})`);
      clusterUrl = url;
      deviceToken = data.token;
      els.remotePassphrase.value = "";
      els.remoteTotp.value = "";
      await writeSetting(STORAGE_URL_KEY, clusterUrl);
      await writeSetting(STORAGE_TOKEN_KEY, deviceToken);
      startHudStream();
    } catch (err) {
      els.pairError.textContent = err && err.message ? err.message : String(err);
    } finally {
      els.pairSubmit.disabled = false;
      els.pairSubmit.textContent = "Connect & Save";
    }
  }

  function wireUi() {
    els.pairForm.addEventListener("submit", handleConnect);
    els.pairSubmit.addEventListener("click", handleConnect);

    for (const tab of document.querySelectorAll(".pc-tab")) {
      tab.addEventListener("click", () => {
        const target = tab.dataset.tab;
        for (const t of document.querySelectorAll(".pc-tab")) t.classList.toggle("active", t === tab);
        for (const p of document.querySelectorAll(".pc-panel")) p.classList.toggle("pc-hidden", p.id !== `panel-${target}`);
      });
    }

    if (els.pauseToggleBtn) {
      els.pauseToggleBtn.addEventListener("click", () => {
        apiPost("call/listening", { trigger: "evenhub_ui" }).catch((err) => {
          els.statusMsg.textContent = err.message;
        });
      });
    }

    if (els.cameraToggleBtn) {
      els.cameraToggleBtn.addEventListener("click", () => {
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
    if (els.streamsToggleBtn && els.streamsBox) {
      els.streamsToggleBtn.addEventListener("click", () => {
        const hidden = els.streamsBox.classList.toggle("pc-hidden");
        if (!hidden) refreshVideoSources(true);
      });
    }
    if (els.ehVideoRefreshBtn) {
      els.ehVideoRefreshBtn.addEventListener("click", () => refreshVideoSources(true));
    }
    if (els.ehVideoStartBtn) {
      els.ehVideoStartBtn.addEventListener("click", async () => {
        try {
          const payload = buildEhVideoPayload();
          if (!payload.url && !payload.sourceId) {
            els.statusMsg.textContent = "Select a stream or enter URL.";
            return;
          }
          const res = await apiPost("video/start", payload);
          if (res && res.video) renderVideoState(res.video);
          els.statusMsg.textContent = "Streaming video to G2.";
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }
    if (els.ehVideoFullscreenBtn) {
      els.ehVideoFullscreenBtn.addEventListener("click", async () => {
        try {
          const isStreaming = Boolean(latestState && latestState.video && latestState.video.streaming);
          if (!isStreaming) {
            const payload = buildEhVideoPayload();
            if (!payload.url && !payload.sourceId) {
              els.statusMsg.textContent = "Select a stream or enter URL.";
              return;
            }
            const res = await apiPost("video/start", { ...payload, fullscreen: true });
            if (res && res.video) renderVideoState(res.video, latestState && latestState.activeScene);
            els.statusMsg.textContent = "Streaming full screen to G2.";
          } else {
            const res = await apiPost("video/fullscreen", { toggle: true });
            if (res && res.video) renderVideoState(res.video, latestState && latestState.activeScene);
            els.statusMsg.textContent = res && res.fullscreen ? "Expanded camera to full screen." : "Shrunk camera back down.";
          }
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }
    if (els.liveStreamFullscreenBtn) {
      els.liveStreamFullscreenBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/fullscreen", { toggle: true });
          if (res && res.video) renderVideoState(res.video, latestState && latestState.activeScene);
          els.statusMsg.textContent = res && res.fullscreen ? "Expanded camera to full screen." : "Shrunk camera back down.";
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }
    if (els.ehVideoSnapBtn) {
      els.ehVideoSnapBtn.addEventListener("click", async () => {
        try {
          const payload = buildEhVideoPayload();
          if (!payload.url && !payload.sourceId) {
            els.statusMsg.textContent = "Select a stream or enter URL.";
            return;
          }
          const res = await apiPost("video/snap", payload);
          if (res && res.video) renderVideoState(res.video);
          els.statusMsg.textContent = "Snapshot pushed to G2.";
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }
    if (els.ehVideoStopBtn) {
      els.ehVideoStopBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/stop", {});
          if (res && res.video) renderVideoState(res.video, latestState && latestState.activeScene);
          els.statusMsg.textContent = "Video stream stopped.";
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }
    if (els.liveStreamExitBtn) {
      els.liveStreamExitBtn.addEventListener("click", async () => {
        try {
          const res = await apiPost("video/stop", {});
          renderVideoState(res && res.video, null);
          els.statusMsg.textContent = "Exited camera mode.";
        } catch (err) {
          els.statusMsg.textContent = err.message;
        }
      });
    }

    if (els.audioToggleBtn) {
      els.audioToggleBtn.addEventListener("click", async () => {
        const next = !audioEnabled;
        if (next) {
          try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
              const c = new Ctx();
              if (c.state === "suspended") await c.resume().catch(() => {});
              c.close().catch(() => {});
            }
          } catch {}
        }
        apiPost("call/audio", { enabled: next }).catch((err) => {
          els.statusMsg.textContent = err.message;
        });
      });
    }

    if (els.micToggleBtn) {
      els.micToggleBtn.addEventListener("click", async () => {
        callMicSource = callMicSource === "glasses" ? "phone" : "glasses";
        els.micToggleBtn.textContent = callMicSource === "phone" ? "Mic: Phone" : "Mic: G2";
        if (callMicRunning) {
          await stopCallMicLoop();
          await startCallMicLoop();
        }
      });
    }

    if (els.clearLensesBtn) {
      els.clearLensesBtn.addEventListener("click", () => {
        if (latestState && isVideoActiveState(latestState.video, latestState.activeScene)) {
          apiPost("video/stop", {}).catch(() => {});
        }
        apiPost("display", { clear: true, source: "evenhub_ui" }).catch(() => {});
      });
    }

    const sendVoiceText = async (e) => {
      if (e && e.preventDefault) e.preventDefault();
      const txt = String(els.askCallInput.value || "").trim();
      if (!txt) return;
      els.askCallInput.value = "";
      els.statusMsg.textContent = "Sending…";
      await apiPost("voice/text", { text: txt }).catch((err) => {
        els.statusMsg.textContent = err.message;
      });
    };
    els.askCallForm.addEventListener("submit", sendVoiceText);
    els.askCallSubmit.addEventListener("click", sendVoiceText);

    if (els.screenToggleBtn) {
      els.screenToggleBtn.addEventListener("click", () => {
        apiPost("hud/screen", { toggle: true }).catch((err) => {
          els.statusMsg.textContent = err.message;
        });
      });
    }
    if (els.idleTimeoutSelect) {
      els.idleTimeoutSelect.addEventListener("change", () => {
        const seconds = Number(els.idleTimeoutSelect.value);
        apiPost("hud/idle", { seconds }).catch((err) => {
          els.statusMsg.textContent = err.message;
        });
      });
    }
    els.settingsBtn.addEventListener("click", () => showPairingView(""));
    els.disconnectBtn.addEventListener("click", async () => {
      await stopCallMicLoop();
      await stopCamera();
      stopStream();
      deviceToken = "";
      await writeSetting(STORAGE_TOKEN_KEY, "");
      showPairingView("Disconnected.");
    });
  }

  async function boot() {
    wireUi();
    await initBridge();
    clusterUrl = await readSetting(STORAGE_URL_KEY);
    deviceToken = await readSetting(STORAGE_TOKEN_KEY);
    if (clusterUrl && deviceToken) {
      startHudStream();
      refreshVideoSources();
    } else {
      showPairingView();
    }
  }

  boot();
})();
