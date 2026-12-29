"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadShared } = require("./shared-loader");

const appKit = loadShared("app-kit");
const contextRouterSdk = loadShared("context-router");
const { resolveVideoVoiceCommand } = require("./video-caster");
const { resolveShutterVoiceCommand } = require("./shutter-config");

function matchFastIntent(rawText) {
  const clean = String(rawText || "")
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "");
  if (!clean) return null;

  if (/^(?:clear|blank|hide|close hud|clear hud|dismiss)$/.test(clean)) {
    return { kind: "clear" };
  }
  if (/^(?:back|go back|previous screen|undo)$/.test(clean)) {
    return { kind: "back" };
  }
  if (/^(?:pin|pin this|keep this|lock screen)$/.test(clean)) {
    return { kind: "pin", pinned: true };
  }
  if (/^(?:unpin|unpin this)$/.test(clean)) {
    return { kind: "pin", pinned: false };
  }
  if (/^(?:next|next page|next step|scroll down)$/.test(clean)) {
    return { kind: "scroll_down" };
  }
  if (/^(?:prev|previous|previous page|previous step|scroll up)$/.test(clean)) {
    return { kind: "scroll_up" };
  }
  if (/^(?:work mode|switch to work|profile work)$/.test(clean)) {
    return { kind: "profile", profile: "work" };
  }
  if (/^(?:personal mode|switch to personal|profile personal)$/.test(clean)) {
    return { kind: "profile", profile: "personal" };
  }
  if (/^(?:home mode|switch to home|profile home)$/.test(clean)) {
    return { kind: "profile", profile: "home" };
  }
  if (/^(?:status|cluster status|show status)$/.test(clean)) {
    return { kind: "preset", preset: "status" };
  }
  if (/^(?:home controls|show home|living room controls)$/.test(clean)) {
    return { kind: "preset", preset: "home" };
  }
  if (/^(?:new chat|reset chat|clear history|fresh chat)$/.test(clean)) {
    return { kind: "reset_chat" };
  }
  if (/^(?:screen off|turn off screen|display off|sleep|sleep screen)$/.test(clean)) {
    return { kind: "screen_off" };
  }
  if (/^(?:screen on|turn on screen|display on|wake|wake up|show screen)$/.test(clean)) {
    return { kind: "screen_on" };
  }
  if (/^(?:compact mode|minimal mode|smaller hud)$/.test(clean)) {
    return { kind: "display_mode", mode: "compact" };
  }
  if (/^(?:full mode|full screen|expand hud)$/.test(clean)) {
    return { kind: "display_mode", mode: "full" };
  }
  return null;
}

function pcm16ToWavBuffer(pcmBuf, sampleRate = 16000) {
  const buf = Buffer.isBuffer(pcmBuf) ? pcmBuf : Buffer.from(pcmBuf || "");
  if (buf.length >= 12 && buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WAVE") {
    return buf;
  }
  const sr = Math.max(8000, parseInt(sampleRate, 10) || 16000);
  const byteRate = sr * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + buf.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sr, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(buf.length, 40);
  return Buffer.concat([header, buf]);
}

function computePcm16Stats(audioBuf, sampleRate = 16000) {
  const buf = Buffer.isBuffer(audioBuf) ? audioBuf : Buffer.from(audioBuf || "");
  const isWav =
    buf.length >= 44 &&
    buf.slice(0, 4).toString("ascii") === "RIFF" &&
    buf.slice(8, 12).toString("ascii") === "WAVE";
  const pcm = isWav ? buf.slice(44) : buf;
  const samples = Math.floor(pcm.length / 2);
  if (samples <= 0) return { samples: 0, durationSec: 0, rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const s = pcm.readInt16LE(i);
    const abs = s < 0 ? -s : s;
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }
  return {
    samples,
    durationSec: Number((samples / Math.max(8000, sampleRate)).toFixed(2)),
    rms: Number(Math.sqrt(sumSq / samples).toFixed(1)),
    peak,
  };
}

function formatToolDetail(toolName) {
  const t = String(toolName || "").toLowerCase();
  if (!t) return "Thinking…";
  if (t.includes("search_web") || t.includes("web")) return "Looking it up…";
  if (t.includes("cluster_hud")) return "Updating display…";
  if (t.includes("cluster_home")) return "Updating lights…";
  if (t.includes("waymark")) return "Checking notes…";
  if (t.includes("cluster_media") || t.includes("cluster_sound")) return "Checking media…";
  if (t.includes("cluster_graph")) return "Checking memory…";
  if (t.includes("cluster_status")) return "Checking cluster…";
  return "Checking…";
}

function deriveShortTitle(prompt, fallback = "AGY") {
  const clean = String(prompt || "")
    .replace(/^(?:can you |please |could you |hey agy |agy |show me |tell me |what is |what's |give me |make me )/i, "")
    .replace(/[?!.]+$/g, "")
    .trim();
  if (!clean) return fallback;
  return clean.charAt(0).toUpperCase() + clean.slice(1, 28);
}

function createAgyHudBridge({
  store,
  actionRunner,
  videoCaster = null,
  shutterConfig = null,
  clusterAgentUrl = process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
  whisperUrl = process.env.WHISPER_URL !== undefined ? process.env.WHISPER_URL : "http://127.0.0.1:8787/inference",
  defaultModel = process.env.HUD_AGY_MODEL || "gemini-helium-medium",
  localPort = 4100,
  basePath = "/even-caster",
  dataDir = null,
  fetchFn = null,
} = {}) {
  const cleanAgentUrl = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
  const cleanWhisperUrl = String(whisperUrl || "").trim();
  const cleanBasePath = appKit.normalizeBasePath(basePath) || "/even-caster";
  const doFetch = fetchFn || global.fetch;
  const routerClient = contextRouterSdk.createContextRouterClient({
    clusterAgentUrl: cleanAgentUrl,
    surface: "even-hud",
    app: "even-caster",
    fetchFn: doFetch,
    resolveToken: appKit.resolveClusterToken,
  });

  function buildHudPrompt(userPrompt) {
    const snap = store.getSnapshot();
    const s = snap.activeScene || {};
    return [
      `You are updating the user's Even Realities G2 smart glasses HUD (576x288 monochrome green display).`,
      `Context profile: ${snap.profile} | Current scene: ${s.type || "blank"} (${JSON.stringify(s.title || "")})`,
      ``,
      `User Request: ${String(userPrompt || "").trim()}`,
      ``,
      `CRITICAL HUD RULES:`,
      `1. Act fast: if this is a general question (weather, facts, recipe, calculation), answer directly or use search_web — do NOT scan the repo unless asked about code/cluster.`,
      `2. As soon as you have the answer, push it onto the glasses via MCP tool 'cluster_hud' (action: "render") OR POST http://127.0.0.1:${localPort}${cleanBasePath}/api/hud/scene.`,
      `3. Format strictly for smart glasses legibility (<=40 chars per line, 3-6 crisp lines per page, zero markdown bold/backticks):`,
      `4. Write crisp human micro-copy — never use 'Got it', 'Sure', or generic titles like 'Response'; use specific titles and direct lines.`,
      `   - Info/weather/answer -> { type: "card", title: "NYC Weather", lines: ["54F Mostly Sunny", "Feels 51F · Wind 8mph NW", "High 57F · Low 42F", "0% rain next 6h"] }`,
      `   - Checklists/controls -> { type: "list", title: "...", items: [{ id: "i1", label: "...", checked: false, action: { type: "check_toggle" } }] }`,
      `   - Step-by-step -> { type: "stepper", title: "...", steps: [{ title: "...", text: "...", timerSec: 0 }] }`,
      `   - Tables/pinouts -> { type: "table", title: "...", columns: ["Col1", "Col2"], rows: [["a", "b"]] }`,
    ].join("\n");
  }

  async function watchRunStream(runId, prompt, startSceneId, startSceneUpdatedAt, streamBasePath = "/api/agy/stream") {
    if (typeof doFetch !== "function") {
      store.setAgyStatus({ state: "idle", detail: "" });
      return;
    }
    const tok = appKit.resolveClusterToken();
    const headers = { Accept: "text/event-stream" };
    if (tok) headers["X-Cluster-Token"] = tok;

    try {
      const res = await doFetch(`${cleanAgentUrl}${streamBasePath}/${encodeURIComponent(runId)}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(600000),
      });
      if (!res || !res.ok || !res.body) {
        store.setAgyStatus({ state: "idle", detail: "", lastError: `AGY stream HTTP ${res ? res.status : 0}` });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finalPayload = null;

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
          try {
            const ev = JSON.parse(dataStr);
            if (ev && ev.type === "tool" && ev.tool && ev.tool.name) {
              store.setAgyStatus({ state: "thinking", detail: formatToolDetail(ev.tool.name) });
            } else if (ev && (ev.type === "done" || ev.type === "error" || ev.type === "cancelled")) {
              finalPayload = ev;
            }
          } catch {}
        }
      }

      if (finalPayload && finalPayload.sessionId) {
        store.setAgySessionId(finalPayload.sessionId);
      }

      const currentSnap = store.getSnapshot();
      const curScene = currentSnap.activeScene || {};
      const sceneChangedDuringRun =
        curScene.id !== startSceneId || curScene.updatedAt !== startSceneUpdatedAt;

      if (finalPayload && finalPayload.type === "error") {
        const errMsg = finalPayload.error || "AGY run error";
        store.setAgyStatus({ state: "idle", detail: "", lastError: errMsg });
        store.pushToast({
          title: "AGY Error",
          body: errMsg,
          ttlMs: 4500,
        });
        return;
      }

      const replyText =
        finalPayload && finalPayload.message && typeof finalPayload.message.text === "string"
          ? finalPayload.message.text.trim()
          : "";

      if (!sceneChangedDuringRun && replyText) {
        const cleanLines = replyText
          .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, "")
          .replace(/```/g, "")
          .replace(/[*_`#]/g, "")
          .split(/\r?\n/)
          .map((l) => l.replace(/^[-•]\s*/, "").trim())
          .filter(Boolean)
          .slice(0, 12);
        store.pushScene({
          type: "card",
          title: deriveShortTitle(prompt),
          lines: cleanLines.length ? cleanLines : [replyText.slice(0, 200)],
          footer: "",
          source: "agy:fallback-card",
        });
      }
      store.setAgyStatus({ state: "idle", detail: "", lastError: null });
    } catch (err) {
      store.setAgyStatus({ state: "idle", detail: "", lastError: err && err.message ? err.message : String(err) });
    } finally {
      if (store.getSnapshot().agyStatus.state !== "idle") {
        store.setAgyStatus({ state: "idle", detail: "" });
      }
    }
  }

  async function askPrompt(rawPrompt, { forceAgy = false, model = null, source = "studio", transcript = "" } = {}) {
    const prompt = String(rawPrompt || "").trim();
    if (!prompt) {
      throw Object.assign(new Error("Missing prompt"), { statusCode: 400 });
    }

    store.logActivity("prompt", prompt, { source });

    // While a live camera stream is active, let video voice commands ("full screen", "shrink back down", "stop") win before generic HUD fast intents.
    const videoStreamingNow = Boolean(
      videoCaster &&
        typeof videoCaster.getPublicState === "function" &&
        videoCaster.getPublicState().streaming
    );
    if (!forceAgy && videoStreamingNow) {
      const vidFirst = await resolveVideoVoiceCommand(videoCaster, prompt).catch(() => null);
      if (vidFirst && vidFirst.reply) {
        store.setAgyStatus({ state: "idle", detail: "", transcript: transcript || prompt });
        if (vidFirst.kind !== "fullscreen" && vidFirst.kind !== "shrink") {
          store.pushToast({
            title: "G2 Video",
            body: vidFirst.reply.slice(0, 120),
            ttlMs: 3000,
            source: "video-fast",
          });
        }
        return {
          ok: Boolean(vidFirst.ok !== false),
          fastPath: true,
          transcript: prompt,
          summary: vidFirst.reply,
          scene: store.getSnapshot().activeScene,
        };
      }
    }

    if (!forceAgy) {
      const fast = matchFastIntent(prompt);
      if (fast) {
        store.setAgyStatus({ state: "idle", detail: "", transcript: transcript || prompt });
        if (fast.kind === "clear") {
          return { ok: true, fastPath: true, intent: fast, ...store.clearScene({ force: true, source: "voice-fast" }) };
        }
        if (fast.kind === "back") {
          return { ok: true, fastPath: true, intent: fast, ...store.goBack() };
        }
        if (fast.kind === "pin") {
          return { ok: true, fastPath: true, intent: fast, scene: store.setPinned(fast.pinned) };
        }
        if (fast.kind === "scroll_up" || fast.kind === "scroll_down") {
          return { ok: true, fastPath: true, intent: fast, ...(await actionRunner.handleInput({ kind: fast.kind })) };
        }
        if (fast.kind === "profile") {
          const profile = store.setProfile(fast.profile);
          store.pushToast({ title: "Profile", body: `Switched to ${profile} mode`, ttlMs: 2500 });
          return { ok: true, fastPath: true, intent: fast, profile };
        }
        if (fast.kind === "preset") {
          return { ok: true, fastPath: true, intent: fast, ...(await actionRunner.loadPreset(fast.preset)) };
        }
        if (fast.kind === "reset_chat") {
          store.resetAgySession();
          store.pushToast({ title: "AGY Chat", body: "Started a fresh conversation", ttlMs: 2500 });
          return { ok: true, fastPath: true, intent: fast };
        }
        if (fast.kind === "screen_off") {
          return { ok: true, fastPath: true, intent: fast, ...store.setScreenOff(true, "voice-fast") };
        }
        if (fast.kind === "screen_on") {
          return { ok: true, fastPath: true, intent: fast, ...store.setScreenOff(false, "voice-fast") };
        }
        if (fast.kind === "display_mode") {
          const displayMode = store.setDisplayMode(fast.mode);
          store.pushToast({ title: "HUD Size", body: `Display mode: ${displayMode}`, ttlMs: 2500 });
          return { ok: true, fastPath: true, intent: fast, displayMode };
        }
      }
    }

    // Try dynamic camera / video stream voice command before smart-home/AGY
    if (!forceAgy && videoCaster) {
      const vidCmd = await resolveVideoVoiceCommand(videoCaster, prompt).catch(() => null);
      if (vidCmd && vidCmd.reply) {
        store.setAgyStatus({ state: "idle", detail: "", transcript: transcript || prompt });
        store.pushToast({
          title: "G2 Video",
          body: vidCmd.reply.slice(0, 120),
          ttlMs: 3000,
          source: "video-fast",
        });
        return {
          ok: Boolean(vidCmd.ok !== false),
          fastPath: true,
          transcript: prompt,
          summary: vidCmd.reply,
          scene: store.getSnapshot().activeScene,
        };
      }
    }

    // Try AB Shutter3 / camera button AGY prompt wrapper voice command before smart-home/AGY
    if (!forceAgy && shutterConfig) {
      const shutCmd = resolveShutterVoiceCommand(shutterConfig, prompt);
      if (shutCmd && shutCmd.reply) {
        store.setAgyStatus({ state: "idle", detail: "", transcript: transcript || prompt });
        store.pushToast({
          title: "Shutter Prompt",
          body: ((shutCmd.shutter && shutCmd.shutter.label) || shutCmd.reply).slice(0, 120),
          ttlMs: 3500,
          source: "shutter-fast",
        });
        return {
          ok: true,
          fastPath: true,
          transcript: prompt,
          summary: shutCmd.reply,
          shutter: shutCmd.shutter,
          scene: store.getSnapshot().activeScene,
        };
      }
    }

    // Try fast voice light/home command on Pocket Cloud before full AGY unless forced
    if (!forceAgy && typeof doFetch === "function") {
      try {
        const tok = appKit.resolveClusterToken();
        const headers = { "Content-Type": "application/json" };
        if (tok) headers["X-Cluster-Token"] = tok;
        const vr = await doFetch(`${cleanAgentUrl}/api/agy/voice-command`, {
          method: "POST",
          headers,
          body: JSON.stringify({ text: prompt }),
          signal: AbortSignal.timeout(4500),
        });
        if (vr && vr.ok) {
          const vd = await vr.json().catch(() => ({}));
          if (vd && vd.matched && vd.ok) {
            store.setAgyStatus({ state: "idle", detail: "", transcript: transcript || prompt });
            store.pushToast({
              title: "Voice Command",
              body: vd.summary || prompt,
              ttlMs: 3000,
              source: "voice-fast",
            });
            return { ok: true, fastPath: true, transcript: prompt, summary: vd.summary || prompt };
          }
        }
      } catch {}
    }

    const startSnap = store.getSnapshot();
    const startSceneId = startSnap.activeScene ? startSnap.activeScene.id : "";
    const startSceneUpdatedAt = startSnap.activeScene ? startSnap.activeScene.updatedAt : "";
    store.setAgyStatus({
      state: "thinking",
      transcript: transcript || prompt,
      detail: "Asking AGY…",
      lastPrompt: prompt,
      lastError: null,
    });

    try {
      let started = null;
      let streamBasePath = "/api/agy/stream";

      try {
        const routed = await routerClient.route(
          {
            source: {
              surface: "even-hud",
              app: "even-caster",
              surfaceSessionId: "hud",
            },
            routing: {
              sessionPolicy: "follow_active",
              targetAgySessionId: startSnap.agySessionId || null,
              workspace: process.env.POCKET_CLOUD_AGY_WORKSPACE || "android-server-cluster-setup",
              model: model || defaultModel,
              mode: "auto",
              tier: "full_agy",
              allowFastPath: false,
            },
            input: {
              modality: "text",
              text: prompt,
            },
            context: {
              surfaceState: {
                profile: startSnap.profile || "personal",
                activeScene: startSnap.activeScene ? startSnap.activeScene.title || startSnap.activeScene.type : null,
              },
              extraSystemNotes: [
                `Push rich Even G2 scenes via MCP 'cluster_hud' (action: "render") or POST http://127.0.0.1:${localPort}${cleanBasePath}/api/hud/scene using card/list/stepper/table JSON (<=40 chars/line, 3-6 lines, plain text). Answer general questions fast without scanning repo files.`,
              ],
            },
            outputContract: {
              format: "glasses_hud",
              allowMetaBlock: false,
            },
          },
          { timeoutMs: 15000 }
        );
        if (routed && routed.runId) {
          started = routed;
          streamBasePath = "/api/ai/stream";
        }
      } catch {}

      if (!started) {
        const tok = appKit.resolveClusterToken();
        const headers = { "Content-Type": "application/json" };
        if (tok) headers["X-Cluster-Token"] = tok;
        const bodyPayload = {
          prompt: buildHudPrompt(prompt),
          sessionId: startSnap.agySessionId || undefined,
          workspace: process.env.POCKET_CLOUD_AGY_WORKSPACE || "android-server-cluster-setup",
          model: model || defaultModel,
          mode: "auto",
          source: "even-caster",
        };
        const r = await doFetch(`${cleanAgentUrl}/api/agy/chat`, {
          method: "POST",
          headers,
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(15000),
        });
        started = await r.json().catch(() => ({}));
        if (!r.ok || !started.runId) {
          throw Object.assign(new Error(started.error || `AGY chat HTTP ${r.status}`), { statusCode: 502 });
        }
      }
      if (started.sessionId) {
        store.setAgySessionId(started.sessionId);
      }

      store.setAgyStatus({
        state: "thinking",
        transcript: transcript || prompt,
        detail: "Asking AGY…",
        lastRunId: started.runId,
        lastPrompt: prompt,
      });
      watchRunStream(started.runId, prompt, startSceneId, startSceneUpdatedAt, streamBasePath).catch(() => {});

      return {
        ok: true,
        fastPath: false,
        prompt,
        runId: started.runId,
        sessionId: started.sessionId || null,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      store.setAgyStatus({ state: "idle", detail: "", lastError: msg });
      store.pushToast({
        title: "AGY Unavailable",
        body: msg.slice(0, 120),
        ttlMs: 4000,
      });
      throw err;
    }
  }

  async function transcribeDirectWhisper(pcmBuffer, sampleRate = 16000) {
    const wavBuf = pcm16ToWavBuffer(pcmBuffer, sampleRate);
    const audioStats = computePcm16Stats(wavBuf, sampleRate);
    try {
      const dbgDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
      fs.mkdirSync(dbgDir, { recursive: true });
      fs.writeFileSync(path.join(dbgDir, "last-glasses.wav"), wavBuf);
    } catch {}

    if (audioStats.samples < 2400 || audioStats.peak < 150) {
      return { ok: false, statusCode: 422, error: "Audio too quiet / silence", audioStats };
    }

    const boundary = `----EvenCasterWhisper${crypto.randomBytes(6).toString("hex")}`;
    const head = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="audio.wav"\r\n` +
        `Content-Type: audio/wav\r\n\r\n`,
      "utf8"
    );
    const tail = Buffer.from(
      `\r\n--${boundary}\r\n` +
        `Content-Disposition: form-data; name="response_format"\r\n\r\njson\r\n` +
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="temperature"\r\n\r\n0.0\r\n` +
        `--${boundary}--\r\n`,
      "utf8"
    );
    const body = Buffer.concat([head, wavBuf, tail]);
    const t0 = Date.now();
    const res = await doFetch(cleanWhisperUrl, {
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": String(body.length),
      },
      body,
      signal: AbortSignal.timeout(120000),
    });
    let textRaw = "";
    if (typeof res.text === "function") {
      textRaw = await res.text().catch(() => "");
    } else if (typeof res.json === "function") {
      const j = await res.json().catch(() => null);
      textRaw = j ? JSON.stringify(j) : "";
    }
    if (!res.ok) {
      return { ok: false, statusCode: res.status === 404 ? 404 : 502, error: `Whisper HTTP ${res.status}: ${textRaw.slice(0, 140)}`, audioStats };
    }
    let parsed = {};
    try {
      parsed = JSON.parse(textRaw);
    } catch {
      parsed = { text: textRaw };
    }
    const transcript = String(parsed.text || parsed.transcript || "").trim();
    return {
      ok: true,
      transcript,
      whisperMs: Date.now() - t0,
      audioStats,
    };
  }

  async function transcribeViaAgentWhisper(pcmBuffer, sampleRate = 16000) {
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
        signal: AbortSignal.timeout(120000),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, statusCode: res.status, error: data.error || `Whisper HTTP ${res.status}` };
    }
    return {
      ok: true,
      transcript: String(data.transcript || data.text || "").trim(),
      whisperMs: data.whisperMs || null,
      audioStats: data.audioStats || null,
    };
  }

  async function transcribePcmOnly(pcmBuffer, sampleRate = 16000) {
    if (!pcmBuffer || !pcmBuffer.length) {
      throw Object.assign(new Error("Empty audio payload"), { statusCode: 400 });
    }
    if (typeof doFetch !== "function") {
      throw Object.assign(new Error("fetch unavailable"), { statusCode: 500 });
    }
    let sttRes;
    try {
      if (cleanWhisperUrl) {
        sttRes = await transcribeDirectWhisper(pcmBuffer, sampleRate);
        if (!sttRes.ok && sttRes.statusCode === 404 && fetchFn) {
          sttRes = await transcribeViaAgentWhisper(pcmBuffer, sampleRate);
        }
      } else {
        sttRes = await transcribeViaAgentWhisper(pcmBuffer, sampleRate);
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      throw Object.assign(new Error(`Whisper failed: ${msg}`), { statusCode: 502 });
    }
    if (!sttRes || !sttRes.ok) {
      return {
        ok: false,
        statusCode: (sttRes && sttRes.statusCode) || 422,
        error: (sttRes && sttRes.error) || "Whisper error",
      };
    }
    const transcript = String(sttRes.transcript || "").trim();
    if (!transcript || /^\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]$/i.test(transcript)) {
      return { ok: false, statusCode: 422, error: "No speech detected" };
    }
    return {
      ok: true,
      transcript,
      whisperMs: sttRes.whisperMs || null,
      audioStats: sttRes.audioStats || null,
    };
  }

  async function transcribeVoicePcm(pcmBuffer, { sampleRate = 16000, forceAgy = false } = {}) {
    store.setAgyStatus({ state: "listening", detail: "Transcribing…", lastError: null });
    let sttRes;
    try {
      sttRes = await transcribePcmOnly(pcmBuffer, sampleRate);
    } catch (err) {
      store.setAgyStatus({ state: "idle", detail: "", lastError: err.message });
      throw err;
    }
    if (!sttRes.ok) {
      store.setAgyStatus({ state: "idle", detail: "", lastError: sttRes.error });
      store.pushToast({ title: "Mic", body: sttRes.error, ttlMs: 3000 });
      return sttRes;
    }

    const transcript = sttRes.transcript;
    console.log(`[even-caster] whisper transcript=${JSON.stringify(transcript)} whisperMs=${sttRes.whisperMs || 0}`);
    const askRes = await askPrompt(transcript, { forceAgy, source: "glasses-mic", transcript });
    return {
      ...askRes,
      transcript,
      whisperMs: sttRes.whisperMs || null,
    };
  }

  return {
    matchFastIntent,
    askPrompt,
    transcribePcmOnly,
    transcribeVoicePcm,
  };
}

module.exports = {
  matchFastIntent,
  pcm16ToWavBuffer,
  computePcm16Stats,
  createAgyHudBridge,
};
