"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const readline = require("readline");
const { loadShared } = require("./shared-loader");

const appKit = loadShared("app-kit");
const ENCODER_SCRIPT = path.join(__dirname, "g2-frame-encoder.py");

const DEFAULT_CAMERA_ALIASES = {
  pixel_8_pro: ["pixel 8", "pixel 8 pro", "wife", "partner", "phone"],
};

function createTimeoutSignal(ms, parentSignal = null) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    const tSig = AbortSignal.timeout(ms);
    if (parentSignal && typeof AbortSignal.any === "function") {
      return { signal: AbortSignal.any([parentSignal, tSig]), cleanup: () => {} };
    }
    if (!parentSignal) {
      return { signal: tSig, cleanup: () => {} };
    }
  }
  const ac = new AbortController();
  const timer = setTimeout(() => {
    try { ac.abort(new Error(`Timeout after ${ms}ms`)); } catch { ac.abort(); }
  }, ms);
  if (typeof timer.unref === "function") timer.unref();
  const onParentAbort = () => {
    try { ac.abort(parentSignal.reason); } catch { ac.abort(); }
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else if (typeof parentSignal.addEventListener === "function") {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  return {
    signal: ac.signal,
    cleanup() {
      clearTimeout(timer);
      if (parentSignal && typeof parentSignal.removeEventListener === "function") {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

function nodeHttpFetch(rawUrl, opts = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(String(rawUrl));
    } catch (err) {
      reject(err);
      return;
    }
    const mod = parsed.protocol === "https:" ? https : http;
    const reqOpts = {
      method: opts.method || "GET",
      headers: opts.headers || {},
    };
    const signal = opts.signal || null;
    let settled = false;
    let req = null;
    let resRef = null;

    const onAbort = () => {
      const err = (signal && signal.reason instanceof Error) ? signal.reason : new Error("The operation was aborted");
      if (req) req.destroy(err);
      if (resRef) resRef.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      if (typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const detachAbort = () => {
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
    };

    req = mod.request(parsed, reqOpts, (res) => {
      resRef = res;
      const status = Number(res.statusCode || 0);
      const ok = status >= 200 && status < 300;
      const headersObj = res.headers || {};
      const headers = {
        get(name) {
          const val = headersObj[String(name || "").toLowerCase()];
          return Array.isArray(val) ? val.join(", ") : val !== undefined ? String(val) : null;
        },
      };

      const readAll = () =>
        new Promise((resBuf, rejBuf) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on("end", () => {
            detachAbort();
            resBuf(Buffer.concat(chunks));
          });
          res.on("error", (err) => {
            detachAbort();
            rejBuf(err);
          });
        });

      const body = {
        getReader() {
          const queue = [];
          let ended = false;
          let streamErr = null;
          let waiter = null;

          const flush = () => {
            if (!waiter) return;
            if (queue.length) {
              const w = waiter;
              waiter = null;
              w.resolve({ value: queue.shift(), done: false });
            } else if (streamErr) {
              const w = waiter;
              waiter = null;
              const err = streamErr;
              streamErr = null;
              w.reject(err);
            } else if (ended) {
              const w = waiter;
              waiter = null;
              w.resolve({ value: undefined, done: true });
            }
          };

          res.on("data", (chunk) => {
            queue.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            flush();
          });
          res.on("end", () => {
            ended = true;
            detachAbort();
            flush();
          });
          res.on("error", (err) => {
            streamErr = err;
            detachAbort();
            flush();
          });

          return {
            read() {
              return new Promise((resRead, rejRead) => {
                waiter = { resolve: resRead, reject: rejRead };
                flush();
              });
            },
            cancel() {
              detachAbort();
              res.destroy();
              return Promise.resolve();
            },
          };
        },
      };

      if (!settled) {
        settled = true;
        resolve({
          ok,
          status,
          headers,
          body,
          async arrayBuffer() {
            const buf = await readAll();
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          },
          async text() {
            return (await readAll()).toString("utf8");
          },
          async json() {
            return JSON.parse((await readAll()).toString("utf8"));
          },
        });
      }
    });

    req.on("error", (err) => {
      detachAbort();
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    if (opts.body !== undefined && opts.body !== null) {
      req.write(opts.body);
    }
    req.end();
  });
}

function validateStreamUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) {
    throw Object.assign(new Error("Missing stream URL"), { statusCode: 400 });
  }
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw Object.assign(new Error("Invalid stream URL"), { statusCode: 400 });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw Object.assign(new Error("Only http and https video stream URLs are allowed"), { statusCode: 400 });
  }
  return parsed.toString();
}

function slugifyId(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "custom-stream";
}

const VIDEO_NON_CAMERA_RE =
  /\b(?:weather|forecast|time|date|news|status|home|lights?|lamps?|switches?|logs?|workers?|tasks?|jobs?|transcript|menu|brief|spec|calendar|email|emails|messages?|checklist|notes?|recap|sessions?|chat|screen|display|audio|music|song|tv|movie|volume|battery|phone\s+camera|palace|waymark|sheets?|score|stocks?|traffic|timer|alarm|dashboard|e-?paper)\b/i;

const VIDEO_DEV_GUARD_RE =
  /^(?:.*?\b)?(?:add|build|implement|create|design|write|update|fix|test|explain|describe|how\s+does|what\s+is|can\s+you\s+(?:add|build|implement|create|wire|connect))\b/i;

function parseVideoVoiceCandidate(rawText, { streaming = false } = {}) {
  const original = String(rawText || "").trim();
  if (!original) return null;
  let cleaned = original
    .replace(/^(?:(?:hey|ok|hi)\s+(?:even(?:\s+ai)?|polly|poly)|even(?:\s+ai)?|polly|poly)[,:\s-]+/i, "")
    .trim();
  const urlMatch = cleaned.match(/https?:\/\/\S+/i);
  const url = urlMatch ? urlMatch[0].replace(/[.,!?)]+$/, "") : "";
  if (!url) {
    cleaned = cleaned.replace(/[?!.]+$/, "").trim();
  }
  if (!cleaned || cleaned.split(/\s+/).length > 20) return null;
  if (VIDEO_DEV_GUARD_RE.test(cleaned)) return null;

  if (
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?stop\s+showing(?:\s+me)?\s+.+\b(?:cameras?|cams?|streams?|feeds?|video)\b/i.test(
      cleaned
    ) ||
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:stop|close|end|disable|disconnect|turn\s+off|shut\s+off|hide|dismiss|clear|kill)\s+(?:the\s+|my\s+)?(?:live\s+)?(?!phone\s+camera\b)(?:[a-z0-9'’_-]+\s+){0,4}(?:cameras?|cams?|streams?|feeds?|video|casting|streaming)(?:\s+(?:on|to|from)\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud))?$/i.test(
      cleaned
    ) ||
    /^(?:stop|end|quit)\s+(?:streaming|casting)(?:\s+(?:video|camera|to\s+(?:my\s+)?(?:even\s*g2|g2|glasses|lenses|hud)))?$/i.test(
      cleaned
    ) ||
    /^(?:exit|leave|get\s+out\s+of|quit|dismiss)\s+(?:the\s+|my\s+)?(?:video|cameras?|cams?|streams?|feeds?)(?:\s+(?:mode|view|stream|feed))?$/i.test(
      cleaned
    ) ||
    /^(?:done\s+with|no\s+more)\s+(?:the\s+|my\s+)?(?:video|cameras?|cams?|streams?|feeds?)(?:\s+mode)?$/i.test(cleaned) ||
    /^(?:go\s+)?back\s+to\s+(?:polly|call|chat|transcript|normal)$/i.test(cleaned) ||
    (streaming && /^(?:go\s+back|back|exit|close|stop|cancel)$/i.test(cleaned))
  ) {
    return { kind: "stop", query: "", url: "", strict: false };
  }

  // Shrink / exit full screen camera view
  const shrinkPhraseWithNoun =
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:shrink(?:\s+it|\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video|view|picture))?(?:\s+back)?(?:\s+down)?|exit\s+(?:full\s*screen|zoom)|leave\s+full\s*screen|minimize\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video)|make\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video)\s+smaller|normal\s+(?:camera|cam|feed|stream|video)\s+size|back\s+to\s+normal\s+size|unzoom(?:\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video))?)(?:\s+(?:on|to|in)\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud))?$/i.test(
      cleaned
    );
  const shrinkShortWhileStreaming =
    streaming &&
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:shrink(?:\s+it)?(?:\s+back)?(?:\s+down)?|exit\s+full\s*screen|leave\s+full\s*screen|minimize(?:\s+it)?|make\s+it\s+smaller|smaller|normal\s+size|back\s+to\s+normal(?:\s+size)?|unzoom|small\s+(?:view|mode|screen))$/i.test(
      cleaned
    );
  if (shrinkPhraseWithNoun && (streaming || /\b(?:camera|cam|feed|stream|video|full\s*screen|shrink|unzoom|normal\s+size)\b/i.test(cleaned))) {
    return { kind: "shrink", query: "", url: "", strict: false };
  }
  if (shrinkShortWhileStreaming) {
    return { kind: "shrink", query: "", url: "", strict: false };
  }

  // Expand camera view to full screen (2x2 tiled 400x200 on G2)
  const fullPhraseWithNoun =
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:(?:make|put|go|switch|open|view|show)\s+(?:it|this|(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video|view|picture))?\s*(?:to\s+|in\s+|into\s+)?full\s*screen|full\s*screen\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video|view)|(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video)\s+full\s*screen|(?:expand|maximize|enlarge|zoom\s+in\s+on)\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video|view)|make\s+(?:the\s+|my\s+)?(?:cameras?|cams?|streams?|feeds?|video)\s+bigger)(?:\s+(?:on|to|in)\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud))?$/i.test(
      cleaned
    );
  const fullShortWhileStreaming =
    streaming &&
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:full\s*screen|go\s+full\s*screen|make\s+it\s+full\s*screen|put\s+it\s+full\s*screen|expand(?:\s+it)?|maximize(?:\s+it)?|make\s+it\s+bigger|bigger|zoom\s+in|enlarge(?:\s+it)?)$/i.test(
      cleaned
    );
  if (fullPhraseWithNoun && (streaming || /\b(?:camera|cam|feed|stream|video|view|picture)\b/i.test(cleaned))) {
    return { kind: "fullscreen", query: "", url: "", strict: false };
  }
  if (fullShortWhileStreaming) {
    return { kind: "fullscreen", query: "", url: "", strict: false };
  }

  if (
    /^(?:list|show|get|what(?:'s|\s+are)?|which)\s+(?:all\s+|the\s+|my\s+)?(?:available\s+|live\s+)?(?:video\s+|camera\s+)?(?:cameras|streams|feeds)(?:\s+(?:do\s+we\s+have|are\s+available|can\s+(?:i|you)\s+stream|on\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud)))?$/i.test(
      cleaned
    )
  ) {
    return { kind: "list", query: "", url: "", strict: false };
  }

  const wantsFullscreen = /\bfull\s*screen\b/i.test(cleaned);
  const cleanedForStart = wantsFullscreen
    ? cleaned.replace(/\b(?:in\s+|into\s+|on\s+)?full\s*screen\b/gi, " ").replace(/\s+/g, " ").trim()
    : cleaned;

  if (
    url &&
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:let\s+me\s+see|show(?:\s+me)?|bring\s+up|put\s+up|launch|stream|cast|patch(?:\s+in)?|open|watch|pull\s+up|view|put)\b/i.test(
      cleanedForStart
    )
  ) {
    return { kind: "start", query: "", url, strict: false, fullscreen: wantsFullscreen };
  }

  const hasExplicitCameraNoun = /\b(?:cam|camera|cameras|feed|feeds|video\s+stream|frigate|wyze|foyer|bulb|front\s+door|back\s+door|fpv|drone|sjcam|c300|rtmp|body\s*cam|action\s*cam|wearable|pixel)\b/i.test(cleanedForStart);
  const isPatchIn = /^(?:(?:can|could|would)\s+you\s+|please\s+)?patch\s+in\b/i.test(cleanedForStart);
  const startsExplicitVerb =
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:patch(?:\s+in)?|launch|stream|cast|beam|let\s+me\s+see|show(?:\s+me)?|bring\s+up|put\s+up|pull\s+up|check(?:\s+on)?|open|start|switch\s+to|watch|view|display|put)\b/i.test(
      cleanedForStart
    );
  const physicalDoorUnlock =
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?open\s+(?:the\s+|my\s+)?(?:front|back|garage)\s+door$/i.test(cleanedForStart);
  if (startsExplicitVerb && (hasExplicitCameraNoun || isPatchIn) && !VIDEO_NON_CAMERA_RE.test(cleanedForStart) && !physicalDoorUnlock) {
    const query = cleanedForStart
      .replace(/^(?:(?:can|could|would)\s+you\s+|please\s+)?/i, "")
      .replace(
        /^(?:patch(?:\s+in)?|launch|stream|cast|beam|let\s+me\s+see|show(?:\s+me)?|bring\s+up|put\s+up|pull\s+up|check(?:\s+on)?|open|start|switch\s+to|watch|view|display|put)\s+/i,
        ""
      )
      .replace(/\b(?:on|onto|to|in|into|for)\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud|eyes)\b/gi, " ")
      .replace(/['’]s\b/gi, "")
      .replace(/\b(?:the|my|live|video|camera|cam|stream|feed|please|now)\b/gi, " ")
      .replace(/[?!.,]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return { kind: "start", query, url: "", strict: false, fullscreen: wantsFullscreen };
  }

  const nounOnlyCam = cleanedForStart.match(/^(?:the\s+|my\s+)?([a-z0-9'’ _-]{2,28})\s+(?:cam|camera|feed|stream)$/i);
  if (nounOnlyCam && nounOnlyCam[1] && !/^phone\b/i.test(nounOnlyCam[1].trim()) && !VIDEO_NON_CAMERA_RE.test(cleanedForStart)) {
    const cleanTarget = nounOnlyCam[1].replace(/['’]s\b/gi, "").replace(/\s+/g, " ").trim();
    if (cleanTarget) {
      return { kind: "start", query: cleanTarget, url: "", strict: true, fullscreen: wantsFullscreen };
    }
  }

  const viewMatch = cleanedForStart.match(
    /^(?:(?:can|could|would)\s+you\s+|please\s+)?(?:let\s+me\s+see|show(?:\s+me)?|bring\s+up|put\s+up|pull\s+up|check(?:\s+on)?|watch|view|look\s+at|switch\s+to|launch|stream|cast|beam|open)\s+(.+)$/i
  );
  if (viewMatch && viewMatch[1] && !VIDEO_NON_CAMERA_RE.test(cleanedForStart)) {
    const target = viewMatch[1]
      .replace(/\b(?:on|onto|to|in|into|for)\s+(?:my\s+|the\s+)?(?:even\s*g2|g2|glasses|lenses|hud|eyes)\b/gi, " ")
      .replace(/^(?:the|my)\s+/i, "")
      .replace(/['’]s\b/gi, "")
      .replace(/\b(?:please|now)\b/gi, " ")
      .replace(/[?!.,]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const wc = target ? target.split(/\s+/).length : 0;
    if (wc >= 1 && wc <= 5 && !VIDEO_NON_CAMERA_RE.test(target)) {
      return { kind: "start", query: target, url: "", strict: true, fullscreen: wantsFullscreen };
    }
  }

  return null;
}

function matchVideoSource(sources = [], query = "", { strict = false } = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const rawQuery = String(query || "").trim();
  if (/^https?:\/\//i.test(rawQuery)) {
    return { id: "custom-url", label: "Custom Stream", url: rawQuery, online: true };
  }
  if (!list.length) return null;
  const q = rawQuery
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, " ")
    .trim();
  if (!q) {
    if (strict) return null;
    return (
      list.find((s) => s && s.online !== false && s.kind === "frigate") ||
      list.find((s) => s && s.online !== false) ||
      list[0]
    );
  }
  const tokens = q
    .split(/[\s:_-]+/)
    .filter((t) => t.length >= 2 && !/^(?:the|my|me|live|cam|camera|stream|feed|video)$/.test(t));
  if (!tokens.length) {
    return strict
      ? null
      : list.find((s) => s && s.online !== false && s.kind === "frigate") || list.find((s) => s && s.online !== false) || list[0];
  }
  let best = null;
  let bestScore = 0;
  for (const s of list) {
    if (!s || !s.id) continue;
    const idLow = String(s.id).toLowerCase();
    if (idLow === q) return s;

    const aliasText = Array.isArray(s.aliases) ? s.aliases.join(" ") : "";
    const hay = `${s.id} ${s.label || ""} ${s.camera || ""} ${s.kind || ""} ${s.subtitle || ""} ${aliasText}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const srcTokens = new Set(hay.split(/\s+/).filter(Boolean));
    let exactTok = 0;
    let partialTok = 0;
    for (const tok of tokens) {
      if (srcTokens.has(tok)) {
        exactTok += 1;
      } else if (tok.length >= 3 && Array.from(srcTokens).some((st) => st.startsWith(tok) || (st.length >= 3 && hay.includes(tok)))) {
        partialTok += 1;
      }
    }
    const matchedCount = exactTok + partialTok;
    if (strict && matchedCount < tokens.length) continue;
    if (matchedCount === 0) continue;

    let score = exactTok * 45 + partialTok * 15;
    if (matchedCount === tokens.length) score += 100;
    if (hay.includes(q.replace(/[_-]+/g, " "))) score += 150;
    if (s.online !== false) score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

async function resolveVideoVoiceCommand(videoCaster, rawText) {
  if (!videoCaster) return null;
  const pub = typeof videoCaster.getPublicState === "function" ? videoCaster.getPublicState() : null;
  const cand = parseVideoVoiceCandidate(rawText, { streaming: Boolean(pub && pub.streaming) });
  if (!cand) return null;

  if (cand.kind === "stop") {
    videoCaster.stopStream();
    return { ok: true, kind: "stop", reply: "Stopped the G2 video stream." };
  }

  if (cand.kind === "fullscreen") {
    if (!pub || !pub.streaming) {
      return { ok: false, kind: "fullscreen", reply: "No camera stream is active right now." };
    }
    if (typeof videoCaster.setFullscreen === "function") {
      await videoCaster.setFullscreen(true);
    }
    return { ok: true, kind: "fullscreen", fullscreen: true, reply: "Expanded camera to full screen. Say 'shrink back down' to return." };
  }

  if (cand.kind === "shrink") {
    if (!pub || !pub.streaming) {
      return { ok: false, kind: "shrink", reply: "No camera stream is active right now." };
    }
    if (typeof videoCaster.setFullscreen === "function") {
      await videoCaster.setFullscreen(false);
    }
    return { ok: true, kind: "shrink", fullscreen: false, reply: "Shrunk camera back down to normal size." };
  }

  if (cand.kind === "list") {
    const sources = await videoCaster.listSources({ refresh: true }).catch(() => []);
    if (!sources.length) {
      return { ok: true, kind: "list", sources: [], reply: "No camera streams are discovered right now." };
    }
    const labels = sources.slice(0, 6).map((s) => `${s.label}${s.online === false ? " (offline)" : ""}`).join(", ");
    return { ok: true, kind: "list", sources, reply: `Available cameras: ${labels}. Say 'show me <name>' to cast.` };
  }

  if (cand.url) {
    await videoCaster.startStream({ url: cand.url, fullscreen: Boolean(cand.fullscreen) });
    return {
      ok: true,
      kind: "start",
      fullscreen: Boolean(cand.fullscreen),
      source: { id: "custom-url", label: "Custom Stream", url: cand.url },
      reply: cand.fullscreen
        ? "Showing custom camera feed full screen. Say 'shrink back down' or 'stop camera' anytime."
        : "Showing custom camera feed on your glasses. Say 'full screen' to expand, or double-tap / say 'stop camera' to exit.",
    };
  }

  let sources = await videoCaster.listSources({ refresh: false }).catch(() => []);
  if (!sources.length) {
    sources = await videoCaster.listSources({ refresh: true }).catch(() => []);
  }
  const matched = matchVideoSource(sources, cand.query, { strict: cand.strict });
  if (!matched) {
    if (cand.strict || !sources.length) return null;
    const labels = sources.slice(0, 4).map((s) => s.label || s.id).join(", ");
    return { ok: false, kind: "start", sources, reply: `Couldn't match that camera. Available: ${labels}.` };
  }

  await videoCaster.startStream({ sourceId: matched.id, fullscreen: Boolean(cand.fullscreen) });
  return {
    ok: true,
    kind: "start",
    fullscreen: Boolean(cand.fullscreen),
    source: matched,
    reply: cand.fullscreen
      ? `Showing ${matched.label} full screen. Say 'shrink back down' or 'stop camera' anytime.`
      : `Showing ${matched.label} on your glasses. Say 'full screen' to expand, or double-tap / say 'stop camera' to exit.`,
  };
}

const STREAM_PROMPT_REF_RE =
  /\b(see|seeing|look|looking|watch|watching|show|showing|camera|cam|stream|feed|photo|picture|image|frame|screen|glasses|hud|doing|awake|asleep|sleeping|moving|there|here|front of|identify|read|color|room|frigate|door|outside|porch|driveway|drone|fpv|what(?:'s| is)\s+(?:this|that|here|there|on|in|happening)|who(?:'s| is)\s+(?:this|that|here|there))\b/i;

function shouldAttachStreamToPrompt(userText, videoState = null) {
  const txt = String(userText || "").trim();
  if (!txt) return false;
  if (STREAM_PROMPT_REF_RE.test(txt)) return true;
  if (videoState && (videoState.sourceId || videoState.title)) {
    const rawNames = `${videoState.sourceId || ""} ${videoState.title || ""}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const subjectTokens = rawNames
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !/^(?:frigate|stream|cam|camera|video|feed|live|the|my|no|sound|nvr|drone|fpv|custom|url)$/.test(t));
    if (subjectTokens.length) {
      const userTokens = new Set(
        txt
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
      );
      if (subjectTokens.some((tok) => userTokens.has(tok))) return true;
    }
  }
  return false;
}

function buildVideoRouterAttachment(videoCaster, userText = "") {
  if (!videoCaster) return null;
  const v = typeof videoCaster.getPublicState === "function" ? videoCaster.getPublicState() : null;
  if (!v || !v.streaming) return null;
  if (userText && !shouldAttachStreamToPrompt(userText, v)) return null;
  const buf = typeof videoCaster.getLatestPreviewJpeg === "function" ? videoCaster.getLatestPreviewJpeg() : null;
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }
  const safeLabel =
    String(v.sourceId || "g2-stream")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "g2-stream";
  const imageName = `${safeLabel}.jpg`;
  return {
    images: [{ name: imageName, type: "image/jpeg", data: buf.toString("base64") }],
    extraNote: `Live G2 Video Stream (attached image: ${imageName}): ${v.title || safeLabel} (${v.kind || "stream"}, ${v.fps || 0} FPS, source=${v.sourceId || safeLabel}). You MAY call read_file ONLY on the attached local camera image file(s) listed in this prompt to see what is on camera.`,
    publicState: v,
  };
}

function createG2EncoderWorker() {
  let proc = null;
  let rl = null;
  let pending = null;
  let chain = Promise.resolve();

  function cleanup() {
    if (rl) {
      try { rl.close(); } catch {}
      rl = null;
    }
    if (proc) {
      try { proc.kill(); } catch {}
      proc = null;
    }
    if (pending) {
      const rej = pending.reject;
      pending = null;
      rej(new Error("Even G2 frame encoder closed"));
    }
  }

  function ensureStarted() {
    if (proc && !proc.killed) return;
    proc = spawn("python3", [ENCODER_SCRIPT, "--loop"], { stdio: ["pipe", "pipe", "pipe"] });
    rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      if (!pending) return;
      const cur = pending;
      pending = null;
      const trimmed = line.trim();
      if (trimmed.startsWith("ERR:")) {
        cur.reject(new Error(trimmed.slice(4)));
      } else if (cur.expectJson) {
        try {
          const parsed = JSON.parse(trimmed);
          const tiles = Array.isArray(parsed.tiles)
            ? parsed.tiles.map((b) => Array.from(Buffer.from(b, "base64")))
            : [];
          const previewDataUrl = parsed.preview ? `data:image/png;base64,${parsed.preview}` : "";
          const changed = Array.isArray(parsed.changed) ? parsed.changed.map(Boolean) : null;
          cur.resolve({ tiles, previewDataUrl, changed });
        } catch (err) {
          cur.reject(new Error(`Invalid tiled encoder response: ${err.message}`));
        }
      } else {
        cur.resolve(Array.from(Buffer.from(trimmed, "base64")));
      }
    });
    proc.on("exit", cleanup);
    proc.on("error", cleanup);
  }

  function encode(imageBuf, opts = {}) {
    const task = chain.then(
      () =>
        new Promise((resolve, reject) => {
          ensureStarted();
          pending = { resolve, reject, expectJson: false };
          const line = JSON.stringify({
            b64: Buffer.from(imageBuf).toString("base64"),
            width: Number(opts.width || 200),
            height: Number(opts.height || 100),
            rotate: String(opts.rotate !== undefined ? opts.rotate : "0"),
            reticle: Boolean(opts.reticle),
            dither: String(opts.dither || "none"),
            contrast: Number(opts.contrast || 1.35),
          });
          proc.stdin.write(line + "\n");
        })
    );
    chain = task.catch(() => {});
    return task;
  }

  function encodeTiles(imageBuf, opts = {}) {
    const task = chain.then(
      () =>
        new Promise((resolve, reject) => {
          ensureStarted();
          pending = { resolve, reject, expectJson: true };
          const line = JSON.stringify({
            b64: Buffer.from(imageBuf).toString("base64"),
            tiles: {
              cols: Number((opts.tiles && opts.tiles.cols) || 2),
              rows: Number((opts.tiles && opts.tiles.rows) || 2),
            },
            width: Number(opts.width || 200),
            height: Number(opts.height || 100),
            rotate: String(opts.rotate !== undefined ? opts.rotate : "0"),
            reticle: Boolean(opts.reticle),
            dither: String(opts.dither || "none"),
            contrast: Number(opts.contrast || 1.35),
            streamKey: opts.streamKey || undefined,
            diffThreshold: Number(opts.diffThreshold || 0) || 0,
            forceAll: Boolean(opts.forceAll),
            includePreview: opts.includePreview !== false,
          });
          proc.stdin.write(line + "\n");
        })
    );
    chain = task.catch(() => {});
    return task;
  }

  return { encode, encodeTiles, warmup: ensureStarted, stop: cleanup };
}

function createVideoCaster({
  store,
  frigateUrl = null,
  frigateFallbackUrl = null,
  homeHubUrl = process.env.HOME_HUB_URL || "http://127.0.0.1:3100/home-hub",
  droneCasterUrl = undefined,
  rtmpIngest = null,
  selfBaseUrl = "http://127.0.0.1:4100/even-caster",
  dataDir = null,
  fetchFn = null,
  encodeFrameFn = null,
  onChange = () => {},
  onStopRestore = null,
  logger = null,
} = {}) {
  const doFetch = fetchFn || global.fetch || nodeHttpFetch;
  const siteCfg = typeof appKit.getSiteConfig === "function" ? appKit.getSiteConfig() || {} : {};
  const siteEndpoints = (siteCfg && siteCfg.endpoints) || {};
  const resolvedFrigateUrl = String(
    frigateUrl || process.env.FRIGATE_URL || siteEndpoints.frigateUrl || "http://127.0.0.1:5000"
  )
    .trim()
    .replace(/\/+$/, "");
  const resolvedFrigateFallbackUrl = String(
    frigateFallbackUrl || process.env.FRIGATE_FALLBACK_URL || siteEndpoints.frigateFallbackUrl || ""
  )
    .trim()
    .replace(/\/+$/, "");
  const resolvedHomeHubUrl = String(homeHubUrl || "http://127.0.0.1:3100/home-hub")
    .trim()
    .replace(/\/+$/, "");
  const resolvedDroneUrl = String(
    droneCasterUrl !== undefined
      ? droneCasterUrl || ""
      : process.env.DRONE_CASTER_URL || siteEndpoints.droneCasterUrl || "http://127.0.0.1:4600/drone-caster"
  )
    .trim()
    .replace(/\/+$/, "");

  const encoderWorker = encodeFrameFn ? null : createG2EncoderWorker();
  const encodePng = encodeFrameFn || ((buf, opts) => encoderWorker.encode(buf, opts));
  const encodeTiles = encoderWorker
    ? (buf, opts) => encoderWorker.encodeTiles(buf, opts)
    : async (buf, opts) => {
        const one = await encodeFrameFn(buf, opts);
        return {
          tiles: [one, one, one, one],
          previewDataUrl: Array.isArray(one) && one.length >= 8 ? `data:image/png;base64,${Buffer.from(one).toString("base64")}` : "",
        };
      };

  const customSourcesFile = dataDir ? path.join(dataDir, "video-sources.json") : null;
  let customSources = [];
  if (customSourcesFile) {
    try {
      if (fs.existsSync(customSourcesFile)) {
        const parsed = JSON.parse(fs.readFileSync(customSourcesFile, "utf8"));
        if (Array.isArray(parsed)) customSources = parsed;
      }
    } catch {}
  }

  function saveCustomSources() {
    if (!customSourcesFile) return;
    try {
      fs.mkdirSync(path.dirname(customSourcesFile), { recursive: true });
      fs.writeFileSync(customSourcesFile, JSON.stringify(customSources, null, 2));
    } catch {}
  }

  let cachedDiscovered = [];
  let lastDiscoveryAt = 0;

  let active = {
    streaming: false,
    sourceId: "",
    kind: "",
    title: "",
    subtitle: "",
    url: "",
    fallbackUrl: "",
    streamType: "snapshot",
    rotate: "0",
    reticle: false,
    fullscreen: false,
    dither: "none",
    paused: false,
    width: 200,
    height: 100,
    intervalMs: 650,
    lines: null,
    footer: "Tap: pause · Double-tap: exit",
    frameCount: 0,
    fps: 0,
    fpsTimestamps: [],
    lastFrameAt: 0,
    lastFrameBytes: 0,
    lastPngBytes: 0,
    lastError: "",
    consecutiveErrors: 0,
  };

  let latestPreviewBuf = null;
  let streamSeq = 0;
  let streamFrameCount = 0;
  let streamAbort = null;
  let pollTimer = null;
  let streamGeneration = 0;
  let frameBusy = false;
  let prevTileKeys = [];
  let forceAllTiles = true;
  let lastLayoutFullscreen = null;
  let lastLayoutSourceId = "";

  const isNodeTestRunner = Boolean(process.env.NODE_TEST_CONTEXT || process.execArgv.includes("--test"));
  if (encoderWorker && !isNodeTestRunner && typeof encoderWorker.warmup === "function") {
    try { encoderWorker.warmup(); } catch {}
  }

  function log(msg) {
    if (typeof logger === "function") logger(msg);
  }

  function formatCamLabel(cam) {
    return String(cam || "")
      .split(/[_-]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  async function discoverFrigateSources() {
    if (typeof doFetch !== "function") return [];
    const cams = new Map();
    const frigateCandidates = [resolvedFrigateUrl];
    if (resolvedFrigateFallbackUrl && resolvedFrigateFallbackUrl !== resolvedFrigateUrl) {
      frigateCandidates.push(resolvedFrigateFallbackUrl);
    }
    let activeFrigateBase = resolvedFrigateUrl;
    for (const candidateBase of frigateCandidates) {
      if (!candidateBase) continue;
      const to = createTimeoutSignal(1600);
      try {
        const res = await doFetch(`${candidateBase}/api/stats`, { signal: to.signal });
        if (res && res.ok) {
          const data = await res.json().catch(() => ({}));
          for (const [cam, camObj] of Object.entries((data && data.cameras) || {})) {
            const hasFps = camObj && typeof camObj === "object" && camObj.camera_fps !== undefined && Number.isFinite(Number(camObj.camera_fps));
            cams.set(cam, { online: hasFps ? Number(camObj.camera_fps) > 0 : true });
          }
          if (cams.size) {
            activeFrigateBase = candidateBase;
            break;
          }
        }
      } catch {} finally {
        to.cleanup();
      }
    }
    if (!cams.size && resolvedHomeHubUrl) {
      const to = createTimeoutSignal(1600);
      try {
        const res = await doFetch(`${resolvedHomeHubUrl}/api/overview`, { signal: to.signal });
        if (res && res.ok) {
          const data = await res.json().catch(() => ({}));
          const fr = data && data.frigate ? data.frigate : {};
          for (const c of Array.isArray(fr.cameras) ? fr.cameras : []) {
            const name = typeof c === "string" ? c : c && (c.name || c.id);
            if (name) cams.set(name, { online: true });
          }
        }
      } catch {} finally {
        to.cleanup();
      }
    }
    const configuredAliases = (siteCfg && siteCfg.frigateCameraAliases) || {};
    const list = [];
    for (const [cam, info] of cams.entries()) {
      const aliasSet = new Set([
        ...(Array.isArray(DEFAULT_CAMERA_ALIASES[cam]) ? DEFAULT_CAMERA_ALIASES[cam] : []),
        ...(Array.isArray(configuredAliases[cam]) ? configuredAliases[cam] : []),
      ]);
      const aliases = Array.from(aliasSet).map((a) => String(a || "").trim()).filter(Boolean);
      const entry = {
        id: `frigate:${cam}`,
        kind: "frigate",
        streamType: "snapshot",
        label: `Frigate · ${formatCamLabel(cam)}`,
        subtitle: "Frigate NVR",
        camera: cam,
        url: `${activeFrigateBase}/api/${encodeURIComponent(cam)}/latest.jpg?h=240`,
        mjpegUrl: `${activeFrigateBase}/api/${encodeURIComponent(cam)}?fps=5&h=200`,
        fallbackUrl: `${resolvedHomeHubUrl}/api/frigate/camera/${encodeURIComponent(cam)}/latest.jpg?h=240`,
        rotate: "0",
        reticle: false,
        intervalMs: 200,
        online: Boolean(info.online),
      };
      if (aliases.length) entry.aliases = aliases;
      list.push(entry);
    }
    return list;
  }

  async function discoverDroneSource() {
    if (typeof doFetch !== "function" || !resolvedDroneUrl) return null;
    const to = createTimeoutSignal(1000);
    try {
      const res = await doFetch(`${resolvedDroneUrl}/api/status`, { signal: to.signal });
      if (!res || !res.ok) return null;
      const st = await res.json().catch(() => ({}));
      if (!st || st.ok === false) return null;
      const vid = st.video || {};
      const sens = st.sensors || {};
      const scout = st.scout || {};
      const flight = st.flight || {};
      return {
        id: "drone:fpv",
        kind: "drone",
        streamType: "snapshot",
        label: `Drone FPV${sens.ssid || scout.ssid ? ` (${sens.ssid || scout.ssid})` : ""}`,
        subtitle: "Live Drone",
        url: `${resolvedDroneUrl}/api/video/frame.jpg?upright=1`,
        rotate: "0",
        reticle: true,
        intervalMs: 220,
        online: Boolean(vid.streaming || vid.hasFrame || (scout.ok && scout.wifiMode === "drone")),
        meta: {
          fps: vid.fps || 0,
          batteryLevel: sens.batteryLevel ?? null,
          rssi: sens.rssi ?? scout.rssi ?? null,
          armed: Boolean(flight.armed),
          ssid: sens.ssid || scout.ssid || "",
        },
      };
    } catch {
      return null;
    } finally {
      to.cleanup();
    }
  }

  function discoverRtmpSource() {
    if (!rtmpIngest || typeof rtmpIngest.getStatus !== "function") return null;
    const st = rtmpIngest.getStatus();
    if (!st || (!st.enabled && !st.live)) return null;
    const cleanBase = String(selfBaseUrl || "http://127.0.0.1:4100/even-caster").replace(/\/+$/, "");
    return {
      id: "rtmp:live",
      kind: "rtmp",
      camera: "sjcam c300 action wearable bodycam rtmp",
      streamType: "snapshot",
      label: "SJCAM C300 (RTMP Live)",
      subtitle: "Live RTMP",
      url: `${cleanBase}/api/rtmp/frame.jpg`,
      rotate: "0",
      reticle: false,
      intervalMs: 180,
      online: Boolean(st.live),
      meta: {
        fps: st.fps || 0,
        frameCount: st.frameCount || 0,
        port: st.port || 1935,
      },
    };
  }

  function sortSources(list) {
    const rank = (s) => {
      if (!s) return 9;
      if (s.kind === "frigate" && s.online !== false) return 0;
      if (s.online !== false) return 1;
      if (s.kind === "frigate") return 2;
      return 3;
    };
    return list.slice().sort((a, b) => rank(a) - rank(b));
  }

  async function listSources({ refresh = false } = {}) {
    const rtmpSrc = discoverRtmpSource();
    const now = Date.now();
    if (!refresh && cachedDiscovered.length && now - lastDiscoveryAt < 15000) {
      return sortSources([...(rtmpSrc ? [rtmpSrc] : []), ...cachedDiscovered, ...customSources]);
    }
    const [frigateList, droneSrc] = await Promise.all([
      discoverFrigateSources().catch(() => []),
      discoverDroneSource().catch(() => null),
    ]);
    const discovered = [...frigateList];
    if (droneSrc) discovered.push(droneSrc);
    cachedDiscovered = discovered;
    lastDiscoveryAt = Date.now();
    return sortSources([...(rtmpSrc ? [rtmpSrc] : []), ...discovered, ...customSources]);
  }

  function registerSource(body = {}) {
    const cleanUrl = validateStreamUrl(body.url);
    const label = String(body.label || body.title || cleanUrl).trim().slice(0, 64);
    const id = body.id ? slugifyId(body.id) : `custom:${slugifyId(label)}`;
    const streamType = ["snapshot", "mjpeg", "auto"].includes(String(body.streamType || "").toLowerCase())
      ? String(body.streamType).toLowerCase()
      : "auto";
    const entry = {
      id,
      kind: "custom",
      streamType,
      label,
      subtitle: String(body.subtitle || "Live Stream").trim().slice(0, 32),
      url: cleanUrl,
      rotate: String(body.rotate !== undefined ? body.rotate : "0"),
      reticle: Boolean(body.reticle),
      intervalMs: Math.max(120, Math.min(10000, Number(body.intervalMs) || 250)),
      online: true,
    };
    const idx = customSources.findIndex((s) => s.id === id);
    if (idx >= 0) customSources[idx] = entry;
    else customSources.push(entry);
    saveCustomSources();
    onChange("video_sources_changed");
    return entry;
  }

  function deleteSource(id) {
    const cleanId = String(id || "").trim();
    const before = customSources.length;
    customSources = customSources.filter((s) => s.id !== cleanId);
    if (customSources.length === before) return { ok: false, removed: false };
    saveCustomSources();
    onChange("video_sources_changed");
    return { ok: true, removed: true, id: cleanId };
  }

  function updateFps(now) {
    active.fpsTimestamps.push(now);
    const cutoff = now - 5000;
    while (active.fpsTimestamps.length && active.fpsTimestamps[0] < cutoff) {
      active.fpsTimestamps.shift();
    }
    active.fps = Number((active.fpsTimestamps.length / 5).toFixed(1));
  }

  function getPublicState() {
    return {
      streaming: active.streaming,
      sourceId: active.sourceId,
      kind: active.kind,
      title: active.title,
      subtitle: active.subtitle,
      url: active.url,
      streamType: active.streamType,
      rotate: active.rotate,
      reticle: active.reticle,
      fullscreen: Boolean(active.fullscreen),
      paused: Boolean(active.paused),
      intervalMs: active.intervalMs,
      frameCount: active.frameCount,
      fps: active.fps,
      lastFrameAgeMs: active.lastFrameAt ? Date.now() - active.lastFrameAt : null,
      lastFrameBytes: active.lastFrameBytes,
      lastPngBytes: active.lastPngBytes,
      lastError: active.lastError,
      hasPreview: Boolean(latestPreviewBuf),
    };
  }

  function wakeScreenIfNeeded() {
    const snap = store.getSnapshot();
    if (snap.screenOff || snap.idleFaded || (snap.idleFadeLevel || 0) > 0) {
      store.setScreenOff(false, { source: "video-caster" });
    }
  }

  function pushVideoStatusCard(spec = {}, lines = [], { wake = true } = {}) {
    if (!store || typeof store.pushScene !== "function") return null;
    if (wake) wakeScreenIfNeeded();
    const srcId = String(spec.sourceId || active.sourceId || "stream");
    const title = String(spec.title || active.title || "LIVE VIDEO").slice(0, 28);
    const subtitle = String(spec.subtitle || active.subtitle || "G2 Stream").slice(0, 28);
    const footer = String(spec.footer || active.footer || "Tap: pause · Double-tap: exit").slice(0, 40);
    return store.pushScene(
      {
        type: "card",
        title,
        subtitle,
        lines: Array.isArray(lines) && lines.length ? lines : ["Connecting to camera…"],
        footer,
        channel: String(spec.channel || "video"),
        source: `video:${srcId}`,
        replace: true,
        pinned: true,
      },
      { pushHistory: false }
    );
  }

  async function renderBufferToHud(rawBuf, spec = {}, expectedGen = null) {
    if (expectedGen !== null && (expectedGen !== streamGeneration || !active.streaming || active.paused)) {
      return { ok: false, stale: true };
    }
    const preEncodedPng = Array.isArray(spec.pngData) && spec.pngData.length >= 8 ? spec.pngData : null;
    if (!preEncodedPng && (!Buffer.isBuffer(rawBuf) || rawBuf.length < 32)) {
      throw new Error("Empty or invalid image frame");
    }
    const width = Math.max(64, Math.min(280, Number(spec.width) || 200));
    const height = Math.max(64, Math.min(180, Number(spec.height) || 100));
    const rotate = String(spec.rotate !== undefined ? spec.rotate : active.rotate || "0");
    const reticle = spec.reticle !== undefined ? Boolean(spec.reticle) : Boolean(active.reticle);
    const dither = String(spec.dither || active.dither || "none");
    const useFullscreen = spec.fullscreen !== undefined ? Boolean(spec.fullscreen) : Boolean(active.fullscreen);

    let pngBytes = preEncodedPng;
    let tiledResult = null;
    const srcKeyForDiff = String(spec.sourceId || active.sourceId || "stream");
    if (useFullscreen && !preEncodedPng) {
      tiledResult = await encodeTiles(rawBuf, {
        tiles: { cols: 2, rows: 2 },
        width: 200,
        height: 100,
        rotate,
        reticle,
        dither,
        streamKey: srcKeyForDiff,
        diffThreshold: forceAllTiles ? 0 : 0.012,
        forceAll: forceAllTiles,
      });
      if (expectedGen !== null && (expectedGen !== streamGeneration || !active.streaming || active.paused)) {
        return { ok: false, stale: true };
      }
      if (!tiledResult || !Array.isArray(tiledResult.tiles) || tiledResult.tiles.length < 4) {
        throw new Error("Failed to encode G2 fullscreen tiles");
      }
      pngBytes = tiledResult.tiles[0];
    } else if (!preEncodedPng) {
      pngBytes = await encodePng(rawBuf, { width, height, rotate, reticle, dither });
    }
    if (expectedGen !== null && (expectedGen !== streamGeneration || !active.streaming || active.paused)) {
      return { ok: false, stale: true };
    }
    if (!Array.isArray(pngBytes) || pngBytes.length < 8) {
      throw new Error("Failed to encode G2 PNG");
    }

    const now = Date.now();
    streamSeq += 1;
    streamFrameCount += 1;
    if (Buffer.isBuffer(rawBuf) && rawBuf.length >= 32) {
      latestPreviewBuf = rawBuf;
    }
    active.frameCount += 1;
    active.lastFrameAt = now;
    active.lastFrameBytes = Buffer.isBuffer(rawBuf) ? rawBuf.length : pngBytes.length;
    active.lastPngBytes = tiledResult
      ? tiledResult.tiles.reduce((acc, t) => acc + t.length, 0)
      : pngBytes.length;
    active.lastError = "";
    active.consecutiveErrors = 0;
    updateFps(now);

    if (spec.wake === true || streamFrameCount <= 1 || !store.getSnapshot().screenOff) {
      wakeScreenIfNeeded();
    }

    const srcId = String(spec.sourceId || active.sourceId || "stream");
    const title = String(spec.title || active.title || "LIVE STREAM").slice(0, 28);
    const subtitle = String(spec.subtitle || active.subtitle || "G2 Stream").slice(0, 28);
    const footer = useFullscreen ? "" : String(spec.footer || active.footer || "Tap: pause · Double-tap: exit").slice(0, 40);
    const customLines = Array.isArray(spec.lines) && spec.lines.length
      ? spec.lines
      : Array.isArray(active.lines) && active.lines.length
        ? active.lines
        : [
            subtitle,
            `Tap temple: pause / return`,
            `Say "full screen" to expand`,
            `Say "stop camera" to exit`,
          ];
    const safeSrcKey = srcId.replace(/[^a-zA-Z0-9_-]/g, "-");
    const imageKey = String(spec.imageKey || `video-${safeSrcKey}-${streamSeq}`);

    const curSnap = typeof store.getSnapshot === "function" ? store.getSnapshot() : null;
    const prevScene = curSnap && curSnap.activeScene ? curSnap.activeScene : null;
    const sameVisualLayout = Boolean(
      streamFrameCount > 1 &&
        prevScene &&
        prevScene.type === "visual" &&
        lastLayoutFullscreen === Boolean(useFullscreen && tiledResult) &&
        lastLayoutSourceId === srcId &&
        !forceAllTiles
    );
    const pushOpts = sameVisualLayout
      ? { pushHistory: false, ephemeral: true, reason: "video_frame" }
      : { pushHistory: false, ephemeral: false };

    let scene;
    if (useFullscreen && tiledResult) {
      const changedArr = Array.isArray(tiledResult.changed) ? tiledResult.changed : null;
      const imageTiles = tiledResult.tiles.slice(0, 4).map((tileBytes, idx) => {
        const isUnchanged = Boolean(
          !forceAllTiles &&
            changedArr &&
            changedArr[idx] === false &&
            prevTileKeys[idx]
        );
        const key = isUnchanged ? prevTileKeys[idx] : `${imageKey}-t${idx}`;
        prevTileKeys[idx] = key;
        return {
          containerID: 3 + idx,
          containerName: `hud-image-${idx}`,
          xPosition: 88 + (idx % 2) * 200,
          yPosition: 44 + Math.floor(idx / 2) * 100,
          width: 200,
          height: 100,
          key,
          changed: !isUnchanged,
          imageData: tileBytes,
        };
      });
      forceAllTiles = false;
      lastLayoutFullscreen = true;
      lastLayoutSourceId = srcId;
      scene = store.pushScene(
        {
          type: "visual",
          title: title.slice(0, 32),
          subtitle: "",
          imageData: tiledResult.tiles[0],
          imageTiles,
          fullscreen: true,
          previewDataUrl: tiledResult.previewDataUrl || "",
          imageWidth: 400,
          imageHeight: 200,
          imageKey,
          lines: [],
          footer: "",
          channel: String(spec.channel || "video"),
          source: `video:${srcId}`,
          replace: true,
          pinned: spec.pinned !== false,
          minimal: false,
        },
        pushOpts
      );
    } else {
      prevTileKeys = [];
      forceAllTiles = false;
      lastLayoutFullscreen = false;
      lastLayoutSourceId = srcId;
      const previewDataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString("base64")}`;
      scene = store.pushScene(
        {
          type: "visual",
          title,
          subtitle,
          imageData: pngBytes,
          imageTiles: null,
          fullscreen: false,
          previewDataUrl,
          imageWidth: width,
          imageHeight: height,
          imageKey,
          lines: customLines,
          footer,
          channel: String(spec.channel || "video"),
          source: `video:${srcId}`,
          replace: true,
          pinned: spec.pinned !== false,
          minimal: false,
        },
        pushOpts
      );
    }

    return {
      ok: true,
      seq: streamSeq,
      imageKey,
      fullscreen: Boolean(useFullscreen && tiledResult),
      frameBytes: Buffer.isBuffer(rawBuf) ? rawBuf.length : pngBytes.length,
      pngBytes: active.lastPngBytes,
      fps: active.fps,
      scene,
    };
  }

  async function resolveStreamSpec(body = {}) {
    let sources = await listSources({ refresh: false });
    let found = body.sourceId ? sources.find((s) => s.id === String(body.sourceId)) : null;
    if (body.sourceId && !found && !body.url) {
      sources = await listSources({ refresh: true });
      found = sources.find((s) => s.id === String(body.sourceId)) || null;
    }
    if (body.sourceId && !found && !body.url) {
      throw Object.assign(new Error(`Unknown video source: ${body.sourceId}`), { statusCode: 404 });
    }
    const rawUrl = body.url || (found && found.url) || "";
    const cleanUrl = validateStreamUrl(rawUrl);
    const cleanFallback = found && found.fallbackUrl ? found.fallbackUrl : body.fallbackUrl || "";
    const mjpegUrl = body.mjpegUrl || (found && found.mjpegUrl) || "";
    const streamType = ["snapshot", "mjpeg", "auto"].includes(String(body.streamType || "").toLowerCase())
      ? String(body.streamType).toLowerCase()
      : (found && found.streamType) || "auto";

    return {
      sourceId: String((found && found.id) || body.sourceId || slugifyId(body.title || cleanUrl)),
      kind: String((found && found.kind) || body.kind || "custom"),
      title: String(body.title || (found && found.label) || "LIVE VIDEO").slice(0, 28),
      subtitle: String(body.subtitle || (found && found.subtitle) || "G2 Stream").slice(0, 28),
      url: cleanUrl,
      mjpegUrl,
      fallbackUrl: cleanFallback,
      streamType,
      rotate: String(body.rotate !== undefined ? body.rotate : (found && found.rotate) || "0"),
      reticle: body.reticle !== undefined ? Boolean(body.reticle) : Boolean(found && found.reticle),
      dither: String(body.dither || "none"),
      width: Math.max(64, Math.min(280, Number(body.width) || 200)),
      height: Math.max(64, Math.min(180, Number(body.height) || 100)),
      intervalMs: Math.max(120, Math.min(10000, Number(body.intervalMs || (found && found.intervalMs) || 250))),
      lines: Array.isArray(body.lines) ? body.lines : null,
      footer: String(body.footer || "Tap: pause · Double-tap: exit"),
    };
  }

  async function fetchSnapshotBytes(url, fallbackUrl = "", signal = null) {
    if (typeof doFetch !== "function") throw new Error("fetch unavailable");
    const tryFetch = async (u) => {
      const to = createTimeoutSignal(3500, signal);
      try {
        const res = await doFetch(u, { signal: to.signal });
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 0} from ${u}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 32) throw new Error("Empty snapshot body");
        return buf;
      } finally {
        to.cleanup();
      }
    };
    try {
      return await tryFetch(url);
    } catch (err) {
      if (fallbackUrl && !signal?.aborted) {
        return await tryFetch(fallbackUrl);
      }
      throw err;
    }
  }

  async function consumeMjpegResponse(res, gen, spec) {
    if (!res || !res.body) throw new Error("Missing MJPEG response stream");
    const reader = res.body.getReader();
    let carry = Buffer.alloc(0);
    let lastPushedAt = 0;
    let prevMjpegBuf = null;

    while (active.streaming && !active.paused && gen === streamGeneration) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || !value.length) continue;
      carry = carry.length ? Buffer.concat([carry, Buffer.from(value)]) : Buffer.from(value);
      if (carry.length > 2 * 1024 * 1024) {
        carry = carry.subarray(carry.length - 512 * 1024);
      }

      // Extract the newest complete SOI (FF D8) .. EOI (FF D9) JPEG frame
      let newestJpeg = null;
      while (true) {
        const soi = carry.indexOf(Buffer.from([0xff, 0xd8]));
        if (soi < 0) {
          carry = carry.subarray(Math.max(0, carry.length - 1));
          break;
        }
        const eoi = carry.indexOf(Buffer.from([0xff, 0xd9]), soi + 2);
        if (eoi < 0) {
          if (soi > 0) carry = carry.subarray(soi);
          break;
        }
        newestJpeg = Buffer.from(carry.subarray(soi, eoi + 2));
        carry = carry.subarray(eoi + 2);
      }

      const paceMs = Math.max(150, active.fullscreen ? Math.max(200, spec.intervalMs) : spec.intervalMs);
      if (newestJpeg && Date.now() - lastPushedAt >= paceMs) {
        if (prevMjpegBuf && newestJpeg.length === prevMjpegBuf.length && newestJpeg.equals(prevMjpegBuf)) {
          continue;
        }
        prevMjpegBuf = newestJpeg;
        lastPushedAt = Date.now();
        await renderBufferToHud(newestJpeg, spec, gen).catch((e) => {
          active.lastError = e.message;
        });
      }
    }
  }

  async function runMjpegWithSnapshotFallback(gen, spec) {
    if (!spec.mjpegUrl || !active.streaming || active.paused || gen !== streamGeneration) {
      schedulePoll(gen, spec.intervalMs, spec);
      return;
    }
    const connectTo = createTimeoutSignal(2000, streamAbort ? streamAbort.signal : null);
    try {
      const res = await doFetch(spec.mjpegUrl, { signal: connectTo.signal });
      connectTo.cleanup();
      const ct = String(res && res.headers && typeof res.headers.get === "function" ? res.headers.get("content-type") || "" : "").toLowerCase();
      if (!res || !res.ok || !ct.includes("multipart/x-mixed-replace")) {
        try { if (res && res.body && typeof res.body.cancel === "function") res.body.cancel(); } catch {}
        if (active.streaming && !active.paused && gen === streamGeneration) {
          schedulePoll(gen, spec.intervalMs, spec);
        }
        return;
      }
      await consumeMjpegResponse(res, gen, spec);
    } catch {
      connectTo.cleanup();
    }
    if (active.streaming && !active.paused && gen === streamGeneration) {
      schedulePoll(gen, spec.intervalMs, spec);
    }
  }

  async function fetchFrameForSpec(spec, signal = null) {
    if (spec && spec.kind === "rtmp" && rtmpIngest && typeof rtmpIngest.getLatestFrame === "function") {
      const buf = rtmpIngest.getLatestFrame();
      if (buf && Buffer.isBuffer(buf) && buf.length >= 100) {
        return buf;
      }
      throw new Error("Waiting for SJCAM RTMP stream");
    }
    return fetchSnapshotBytes(spec.url, spec.fallbackUrl, signal);
  }

  function clearActiveTimers() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (streamAbort) {
      try { streamAbort.abort(); } catch {}
      streamAbort = null;
    }
  }

  function schedulePoll(gen, delayMs, spec) {
    if (!active.streaming || gen !== streamGeneration) return;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (!active.streaming || gen !== streamGeneration) return;
      if (frameBusy) {
        schedulePoll(gen, 150, spec);
        return;
      }
      frameBusy = true;
      const tickStart = Date.now();
      let ok = false;
      try {
        const buf = await fetchFrameForSpec(spec, streamAbort ? streamAbort.signal : null);
        if (active.streaming && !active.paused && gen === streamGeneration) {
          await renderBufferToHud(buf, spec, gen);
          ok = true;
        }
      } catch (err) {
        if (active.streaming && !active.paused && gen === streamGeneration) {
          active.lastError = err && err.message ? err.message : String(err);
          active.consecutiveErrors += 1;
          if (active.consecutiveErrors === 3) {
            pushVideoStatusCard(
              spec,
              [
                "Camera unavailable — retrying…",
                String(active.lastError || "No frame").slice(0, 28),
                'Say "stop camera" or',
                "double-tap temple to exit",
              ],
              { wake: false }
            );
          }
        }
      } finally {
        frameBusy = false;
      }
      if (active.streaming && !active.paused && gen === streamGeneration) {
        const paceMs = active.fullscreen ? Math.max(220, spec.intervalMs) : spec.intervalMs;
        const elapsed = Date.now() - tickStart;
        const nextDelay = ok ? Math.max(20, paceMs - elapsed) : Math.min(3000, Math.max(800, paceMs));
        schedulePoll(gen, nextDelay, spec);
      }
    }, delayMs);
    if (typeof pollTimer.unref === "function") pollTimer.unref();
  }

  async function runAutoOrMjpegLoop(gen, spec) {
    while (active.streaming && gen === streamGeneration) {
      try {
        const res = await doFetch(spec.url, { signal: streamAbort ? streamAbort.signal : undefined });
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 0}`);
        const ct = String(res.headers && typeof res.headers.get === "function" ? res.headers.get("content-type") || "" : "").toLowerCase();
        const isMjpeg = spec.streamType === "mjpeg" || ct.includes("multipart/x-mixed-replace");
        if (isMjpeg) {
          active.streamType = "mjpeg";
          await consumeMjpegResponse(res, gen, spec);
          if (!active.streaming || gen !== streamGeneration) return;
          await new Promise((r) => setTimeout(r, 400));
        } else {
          active.streamType = "snapshot";
          const firstBuf = Buffer.from(await res.arrayBuffer());
          if (firstBuf.length >= 32 && active.streaming && gen === streamGeneration) {
            await renderBufferToHud(firstBuf, spec, gen).catch((e) => { active.lastError = e.message; });
          }
          schedulePoll(gen, spec.intervalMs, spec);
          return;
        }
      } catch (err) {
        if (!active.streaming || gen !== streamGeneration) return;
        active.lastError = err && err.message ? err.message : String(err);
        active.consecutiveErrors += 1;
        if (active.consecutiveErrors === 1 || active.consecutiveErrors === 3) {
          pushVideoStatusCard(
            spec,
            [
              "Camera unavailable — retrying…",
              String(active.lastError || "No frame").slice(0, 28),
              'Say "stop camera" or',
              "double-tap temple to exit",
            ],
            { wake: false }
          );
        }
        if (spec.streamType === "snapshot") {
          schedulePoll(gen, 1000, spec);
          return;
        }
        await new Promise((r) => setTimeout(r, 900));
      }
    }
  }

  async function startStream(body = {}) {
    streamGeneration += 1;
    const gen = streamGeneration;
    clearActiveTimers();
    const spec = await resolveStreamSpec(body);
    if (gen !== streamGeneration) {
      return { ok: true, cancelled: true, video: getPublicState() };
    }

    streamAbort = new AbortController();
    streamFrameCount = 0;
    prevTileKeys = [];
    forceAllTiles = true;
    lastLayoutFullscreen = null;
    lastLayoutSourceId = "";
    active = {
      ...active,
      streaming: true,
      sourceId: spec.sourceId,
      kind: spec.kind,
      title: spec.title,
      subtitle: spec.subtitle,
      url: spec.url,
      mjpegUrl: spec.mjpegUrl || "",
      fallbackUrl: spec.fallbackUrl,
      streamType: spec.streamType,
      rotate: spec.rotate,
      reticle: spec.reticle,
      fullscreen: Boolean(body.fullscreen),
      dither: spec.dither,
      paused: false,
      width: spec.width,
      height: spec.height,
      intervalMs: spec.intervalMs,
      lines: spec.lines,
      footer: spec.footer,
      lastError: "",
      consecutiveErrors: 0,
    };

    log(`[even-caster] video stream start source=${spec.sourceId} type=${spec.streamType} url=${spec.url}`);
    pushVideoStatusCard(
      spec,
      ["Connecting to camera…", 'Say "stop camera" or', "double-tap temple to exit"],
      { wake: true }
    );
    onChange("video_start");

    if (spec.streamType === "snapshot") {
      try {
        const buf = await fetchFrameForSpec(spec, streamAbort.signal);
        if (gen === streamGeneration && active.streaming) {
          await renderBufferToHud(buf, spec, gen);
        }
      } catch (err) {
        active.lastError = err && err.message ? err.message : String(err);
        active.consecutiveErrors += 1;
        if (gen === streamGeneration && active.streaming) {
          pushVideoStatusCard(
            spec,
            [
              "Camera unavailable — retrying…",
              String(active.lastError || "No frame").slice(0, 28),
              'Say "stop camera" or',
              "double-tap temple to exit",
            ],
            { wake: false }
          );
        }
      }
      if (gen === streamGeneration && active.streaming) {
        if (spec.mjpegUrl) {
          runMjpegWithSnapshotFallback(gen, spec).catch(() => {});
        } else {
          schedulePoll(gen, spec.intervalMs, spec);
        }
      }
    } else {
      runAutoOrMjpegLoop(gen, spec).catch((err) => {
        if (gen === streamGeneration) active.lastError = err && err.message ? err.message : String(err);
      });
    }

    return { ok: true, video: getPublicState() };
  }

  function stopStream({ sourceId = "", clearScene = false, restoreScene = true } = {}) {
    if (sourceId && active.streaming && active.sourceId && active.sourceId !== String(sourceId)) {
      return { ok: true, stopped: false, video: getPublicState() };
    }
    streamGeneration += 1;
    clearActiveTimers();
    const wasStreaming = active.streaming;
    active.streaming = false;
    active.paused = false;
    active.fps = 0;
    active.fpsTimestamps = [];
    const cur = typeof store.getSnapshot === "function" ? store.getSnapshot().activeScene : null;
    const isVideoScene = Boolean(
      cur && (String(cur.source || "").startsWith("video:") || cur.channel === "video")
    );
    if (clearScene && typeof store.clearScene === "function") {
      store.clearScene({ force: true, source: "video_stop" });
    } else if (restoreScene && isVideoScene && typeof onStopRestore === "function") {
      try { onStopRestore(); } catch {}
    }
    onChange("video_stop");
    return { ok: true, stopped: wasStreaming, video: getPublicState() };
  }

  async function snapStream(body = {}) {
    const spec = await resolveStreamSpec(body);
    const buf = await fetchFrameForSpec(spec, null);
    const rendered = await renderBufferToHud(buf, {
      ...spec,
      fullscreen: body.fullscreen !== undefined ? Boolean(body.fullscreen) : Boolean(active.fullscreen),
      channel: "video",
      sourceId: spec.sourceId,
      wake: body.wake !== false,
    });
    onChange("video_snap");
    return { ...rendered, sourceId: spec.sourceId, title: spec.title, video: getPublicState() };
  }

  function setPaused(next = "toggle") {
    const resolved = next === "toggle" ? !active.paused : Boolean(next);
    if (!active.streaming) {
      active.paused = false;
      return { ok: true, paused: false, streaming: false, video: getPublicState() };
    }
    if (active.paused === resolved) {
      return { ok: true, paused: active.paused, streaming: true, video: getPublicState() };
    }
    active.paused = resolved;
    streamGeneration += 1;
    clearActiveTimers();
    if (resolved) {
      active.fps = 0;
      active.fpsTimestamps = [];
      onChange("video_pause");
      return { ok: true, paused: true, streaming: true, video: getPublicState() };
    }
    const gen = streamGeneration;
    streamAbort = new AbortController();
    prevTileKeys = [];
    forceAllTiles = true;
    const spec = {
      sourceId: active.sourceId,
      kind: active.kind,
      title: active.title,
      subtitle: active.subtitle,
      url: active.url,
      mjpegUrl: active.mjpegUrl || "",
      fallbackUrl: active.fallbackUrl,
      streamType: active.streamType,
      rotate: active.rotate,
      reticle: active.reticle,
      dither: active.dither,
      width: active.width,
      height: active.height,
      intervalMs: active.intervalMs,
      lines: active.lines,
      footer: active.footer,
    };
    wakeScreenIfNeeded();
    onChange("video_resume");
    if (spec.streamType === "snapshot") {
      if (spec.mjpegUrl) {
        fetchFrameForSpec(spec, streamAbort.signal)
          .then((buf) => {
            if (active.streaming && !active.paused && gen === streamGeneration) {
              return renderBufferToHud(buf, spec, gen);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (active.streaming && !active.paused && gen === streamGeneration) {
              runMjpegWithSnapshotFallback(gen, spec).catch(() => {});
            }
          });
      } else {
        schedulePoll(gen, 0, spec);
      }
    } else {
      runAutoOrMjpegLoop(gen, spec).catch((err) => {
        if (gen === streamGeneration) active.lastError = err && err.message ? err.message : String(err);
      });
    }
    return { ok: true, paused: false, streaming: true, video: getPublicState() };
  }

  async function setFullscreen(next = "toggle") {
    const resolved = next === "toggle" ? !active.fullscreen : Boolean(next);
    active.fullscreen = resolved;
    prevTileKeys = [];
    forceAllTiles = true;
    if (active.streaming && active.paused) {
      setPaused(false);
    }
    if (latestPreviewBuf && active.streaming) {
      await renderBufferToHud(
        latestPreviewBuf,
        {
          sourceId: active.sourceId,
          kind: active.kind,
          title: active.title,
          subtitle: active.subtitle,
          rotate: active.rotate,
          reticle: active.reticle,
          dither: active.dither,
          width: active.width,
          height: active.height,
          lines: active.lines,
          footer: active.footer,
          fullscreen: resolved,
          wake: true,
        },
        streamGeneration
      ).catch((err) => {
        active.lastError = err && err.message ? err.message : String(err);
      });
    }
    onChange("video_fullscreen");
    return { ok: true, fullscreen: active.fullscreen, video: getPublicState() };
  }

  async function pushFrame(body = {}) {
    const hasPng = Array.isArray(body.pngData) && body.pngData.length >= 8;
    let rawBuf = null;
    if (Buffer.isBuffer(body.imageBuffer)) {
      rawBuf = body.imageBuffer;
    } else if (body.imageBase64) {
      const clean = String(body.imageBase64).replace(/^data:[^;]+;base64,/i, "");
      rawBuf = Buffer.from(clean, "base64");
    } else if (body.url) {
      const url = validateStreamUrl(body.url);
      rawBuf = await fetchSnapshotBytes(url, body.fallbackUrl || "", null);
    }
    if (!hasPng && (!rawBuf || rawBuf.length < 32)) {
      throw Object.assign(new Error("Missing valid imageBase64, imageBuffer, pngData, or url"), { statusCode: 400 });
    }
    if (body.sourceId) active.sourceId = String(body.sourceId);
    if (body.title) active.title = String(body.title).slice(0, 28);
    if (body.subtitle) active.subtitle = String(body.subtitle).slice(0, 28);
    if (body.kind) active.kind = String(body.kind);
    const out = await renderBufferToHud(rawBuf, { ...body, wake: body.wake !== false });
    return { ...out, video: getPublicState() };
  }

  function stop() {
    streamGeneration += 1;
    clearActiveTimers();
    active.streaming = false;
    if (encoderWorker) encoderWorker.stop();
  }

  return {
    listSources,
    registerSource,
    deleteSource,
    startStream,
    stopStream,
    snapStream,
    setFullscreen,
    setPaused,
    pushFrame,
    getPublicState,
    getLatestPreviewJpeg: () => latestPreviewBuf,
    stop,
  };
}

module.exports = {
  createVideoCaster,
  validateStreamUrl,
  parseVideoVoiceCandidate,
  matchVideoSource,
  resolveVideoVoiceCommand,
  shouldAttachStreamToPrompt,
  buildVideoRouterAttachment,
  nodeHttpFetch,
};
