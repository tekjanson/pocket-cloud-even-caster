"use strict";

const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const MAX_CARRY_BYTES = 4 * 1024 * 1024;

function resolveFfmpegBin(explicitBin = null) {
  const candidates = [
    explicitBin,
    process.env.FFMPEG_BIN,
    path.join(os.homedir(), ".local", "bin", "ffmpeg"),
    "/usr/bin/ffmpeg",
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

function detectLanIp() {
  try {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [name, list] of Object.entries(nets)) {
      if (!Array.isArray(list)) continue;
      if (/^(?:lo|tailscale|tun|tap|docker|br-|veth)/i.test(name)) continue;
      for (const iface of list) {
        if (!iface || iface.family !== "IPv4" || iface.internal) continue;
        candidates.push(iface.address);
      }
    }
    return (
      candidates.find((ip) => ip.startsWith("192.168.")) ||
      candidates.find((ip) => ip.startsWith("10.")) ||
      candidates[0] ||
      "127.0.0.1"
    );
  } catch {
    return "127.0.0.1";
  }
}

function sanitizeKey(raw) {
  return String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
}

function sanitizeApp(raw) {
  return (
    String(raw || "live")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 32) || "live"
  );
}

function createRtmpIngest({
  dataDir = null,
  disableRtmpIngest = false,
  port: explicitPort = undefined,
  ffmpegBin: explicitFfmpeg = null,
  onChange = () => {},
  onFrame = () => {},
  logger = null,
} = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const configPath = path.join(rootDir, "rtmp-ingest.json");
  const resolvedFfmpeg = resolveFfmpegBin(explicitFfmpeg);
  const log = typeof logger === "function" ? logger : (m) => console.log(m);

  let config = {
    enabled: !disableRtmpIngest,
    port:
      explicitPort !== undefined
        ? Math.max(1024, Math.min(65535, Number(explicitPort) || 1935))
        : Math.max(1024, Math.min(65535, parseInt(process.env.RTMP_INGEST_PORT || "1935", 10) || 1935)),
    app: "live",
    streamKey: `sjcam_${crypto.randomBytes(6).toString("hex")}`,
    fps: 10,
    pushToPolly: true,
    pollyIntervalMs: 2000,
    publicHost: "",
  };

  try {
    if (fs.existsSync(configPath)) {
      const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (saved && typeof saved === "object") {
        if (saved.enabled !== undefined && !disableRtmpIngest) config.enabled = Boolean(saved.enabled);
        if (saved.port !== undefined && explicitPort === undefined) {
          const p = Number(saved.port);
          if (Number.isInteger(p) && p >= 1024 && p <= 65535) config.port = p;
        }
        if (saved.app) config.app = sanitizeApp(saved.app);
        if (saved.streamKey) {
          const clean = sanitizeKey(saved.streamKey);
          if (clean) config.streamKey = clean;
        }
        if (saved.fps !== undefined) {
          config.fps = Math.max(1, Math.min(15, Math.round(Number(saved.fps) || 10)));
        }
        if (saved.pushToPolly !== undefined) config.pushToPolly = Boolean(saved.pushToPolly);
        if (saved.pollyIntervalMs !== undefined) {
          config.pollyIntervalMs = Math.max(500, Math.min(15000, Math.round(Number(saved.pollyIntervalMs) || 2000)));
        }
        if (saved.publicHost !== undefined) {
          config.publicHost = String(saved.publicHost || "").trim().slice(0, 128);
        }
      }
    }
  } catch {}

  function saveConfig() {
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    } catch {}
  }
  if (!disableRtmpIngest) {
    saveConfig();
  }

  let running = false;
  let child = null;
  let spawnAt = 0;
  let respawnTimer = null;
  let idleTimer = null;
  let listening = false;
  let live = false;
  let activeSource = "";
  let latestFrameBuf = null;
  let lastFrameAt = 0;
  let lastFrameBytes = 0;
  let frameCount = 0;
  let fpsTimestamps = [];
  let fps = 0;
  let lastError = "";
  let rejectedCount = 0;
  const mjpegClients = new Set();

  let h264Proc = null;
  let h264Carry = Buffer.alloc(0);
  let h264IdleTimer = null;
  let h264ChunkCount = 0;
  let h264Source = "echo-bridge";

  function extractMjpegFrames(carryBuf, chunk, onValidFrame) {
    let carry = carryBuf.length ? Buffer.concat([carryBuf, chunk]) : chunk;
    if (carry.length > MAX_CARRY_BYTES) {
      carry = carry.subarray(carry.length - 512 * 1024);
    }
    while (true) {
      const soiIdx = carry.indexOf(SOI);
      if (soiIdx < 0) {
        carry = carry.subarray(Math.max(0, carry.length - 1));
        break;
      }
      const eoiIdx = carry.indexOf(EOI, soiIdx + 2);
      if (eoiIdx < 0) {
        if (soiIdx > 0) carry = carry.subarray(soiIdx);
        break;
      }
      const frameBuf = Buffer.from(carry.subarray(soiIdx, eoiIdx + 2));
      carry = carry.subarray(eoiIdx + 2);
      if (frameBuf.length < 100) continue;
      if (onValidFrame(frameBuf) === false) break;
    }
    return carry;
  }

  function recordLiveFrame(frameBuf, sourceName, { emitOnFrame = true } = {}) {
    if (!Buffer.isBuffer(frameBuf) || frameBuf.length < 100 || frameBuf[0] !== 0xff || frameBuf[1] !== 0xd8) {
      return false;
    }
    const now = Date.now();
    const wasLive = live;
    latestFrameBuf = Buffer.from(frameBuf);
    lastFrameAt = now;
    lastFrameBytes = latestFrameBuf.length;
    frameCount += 1;
    fpsTimestamps.push(now);
    recomputeFps(now);
    live = true;
    activeSource = String(sourceName || "rtmp").trim() || "rtmp";
    lastError = "";

    broadcastMjpegFrame(latestFrameBuf);
    if (emitOnFrame) {
      try {
        onFrame(latestFrameBuf, {
          frameCount,
          bytes: latestFrameBuf.length,
          fps,
          capturedAt: new Date(now).toISOString(),
        });
      } catch {}
    }
    if (!wasLive) {
      try { onChange("rtmp_live"); } catch {}
    }
    return true;
  }

  function recomputeFps(now = Date.now()) {
    const cutoff = now - 5000;
    while (fpsTimestamps.length && fpsTimestamps[0] < cutoff) {
      fpsTimestamps.shift();
    }
    fps = Number((fpsTimestamps.length / 5).toFixed(1));
    return fps;
  }

  function broadcastMjpegFrame(buf) {
    if (!mjpegClients.size || !buf || !buf.length) return;
    const hdr = Buffer.from(
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`,
      "ascii"
    );
    const tail = Buffer.from("\r\n", "ascii");
    for (const res of Array.from(mjpegClients)) {
      if (res.writableEnded || res.destroyed) {
        mjpegClients.delete(res);
        continue;
      }
      if (res.writableLength > 512 * 1024) {
        continue; // skip frame for slow consumer rather than buffering unboundedly
      }
      try {
        res.write(hdr);
        res.write(buf);
        res.write(tail);
      } catch {
        mjpegClients.delete(res);
        try { res.end(); } catch {}
      }
    }
  }

  function killChild() {
    if (respawnTimer) {
      clearTimeout(respawnTimer);
      respawnTimer = null;
    }
    if (child) {
      const c = child;
      child = null;
      listening = false;
      try { c.kill("SIGKILL"); } catch {}
    }
  }

  function scheduleRespawn(delayMs) {
    if (!running || !config.enabled || disableRtmpIngest || !resolvedFfmpeg) return;
    if (respawnTimer) clearTimeout(respawnTimer);
    respawnTimer = setTimeout(() => {
      respawnTimer = null;
      if (running && config.enabled && !disableRtmpIngest) {
        spawnListener();
      }
    }, delayMs);
    if (typeof respawnTimer.unref === "function") respawnTimer.unref();
  }

  function spawnListener() {
    if (!running || !config.enabled || disableRtmpIngest || !resolvedFfmpeg) return;
    killChild();

    const inputUrl = `rtmp://0.0.0.0:${config.port}/${config.app}/${config.streamKey}`;
    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-listen",
      "1",
      "-timeout",
      "-1",
      "-fflags",
      "nobuffer",
      "-flags",
      "low_delay",
      "-analyzeduration",
      "500000",
      "-probesize",
      "200000",
      "-i",
      inputUrl,
      "-an",
      "-vf",
      `fps=${config.fps},scale=960:-2:flags=fast_bilinear`,
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "4",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "pipe:1",
    ];

    spawnAt = Date.now();
    let rejectedCurrent = false;
    let carry = Buffer.alloc(0);
    let errBuf = "";

    const proc = spawn(resolvedFfmpeg, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    listening = true;

    proc.stdout.on("data", (chunk) => {
      if (proc !== child || rejectedCurrent) return;
      carry = extractMjpegFrames(carry, chunk, (frameBuf) => {
        if (rejectedCurrent) return false;
        recordLiveFrame(frameBuf, "rtmp", { emitOnFrame: true });
        return true;
      });
    });

    proc.stderr.on("data", (chunk) => {
      if (proc !== child) return;
      errBuf += chunk.toString("utf8");
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() || "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/Unexpected stream/i.test(line)) {
          rejectedCurrent = true;
          rejectedCount += 1;
          carry = Buffer.alloc(0);
          lastError = "Rejected invalid RTMP stream key";
          log(`[even-caster] [rtmp] ${line} — killing unauthorized publisher`);
          try { proc.kill("SIGKILL"); } catch {}
          return;
        }
        if (/Address already in use|Error opening input|Failed to/i.test(line)) {
          lastError = line.slice(0, 180);
        }
      }
    });

    proc.on("error", (err) => {
      if (proc !== child) return;
      listening = false;
      lastError = err && err.message ? err.message : "ffmpeg spawn failed";
      child = null;
      scheduleRespawn(2500);
    });

    proc.on("close", () => {
      if (proc !== child) return;
      child = null;
      listening = false;
      const wasLive = live;
      live = false;
      const lifeMs = Date.now() - spawnAt;
      if (wasLive) {
        try { onChange("rtmp_closed"); } catch {}
      }
      scheduleRespawn(rejectedCurrent ? 150 : lifeMs < 800 ? 2500 : 350);
    });
  }

  function start() {
    if (running) return getStatus();
    running = true;
    if (!idleTimer) {
      idleTimer = setInterval(() => {
        if (live && lastFrameAt && Date.now() - lastFrameAt > 10000) {
          live = false;
          activeSource = "";
          fpsTimestamps = [];
          fps = 0;
          try { onChange("rtmp_idle"); } catch {}
        }
      }, 1000);
      if (typeof idleTimer.unref === "function") idleTimer.unref();
    }
    if (config.enabled && !disableRtmpIngest && resolvedFfmpeg) {
      spawnListener();
    }
    return getStatus();
  }

  function stopH264Decoder() {
    if (h264IdleTimer) {
      clearTimeout(h264IdleTimer);
      h264IdleTimer = null;
    }
    h264Carry = Buffer.alloc(0);
    if (h264Proc) {
      const p = h264Proc;
      h264Proc = null;
      try { p.stdin.end(); } catch {}
      try { p.kill("SIGKILL"); } catch {}
    }
  }

  function ensureH264Decoder() {
    if (h264Proc && !h264Proc.killed && h264Proc.stdin && !h264Proc.stdin.destroyed) {
      return h264Proc;
    }
    if (!resolvedFfmpeg) return null;
    stopH264Decoder();
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-avioflags",
      "direct",
      "-fflags",
      "+nobuffer+flush_packets+discardcorrupt",
      "-flags",
      "low_delay",
      "-probesize",
      "32",
      "-analyzeduration",
      "0",
      "-fpsprobesize",
      "0",
      "-threads",
      "1",
      "-f",
      "h264",
      "-i",
      "pipe:0",
      "-fps_mode",
      "passthrough",
      "-vf",
      "scale=960:-2:flags=fast_bilinear",
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "5",
      "-flush_packets",
      "1",
      "-f",
      "mpjpeg",
      "pipe:1",
    ];
    const proc = spawn(resolvedFfmpeg, args, { stdio: ["pipe", "pipe", "pipe"] });
    h264Proc = proc;
    h264Carry = Buffer.alloc(0);

    proc.stdout.on("data", (chunk) => {
      if (proc !== h264Proc) return;
      h264Carry = extractMjpegFrames(h264Carry, chunk, (frameBuf) => {
        recordLiveFrame(frameBuf, h264Source, { emitOnFrame: true });
        return true;
      });
    });
    proc.stdin.on("error", () => {});
    proc.stderr.on("data", () => {});
    const onExit = () => {
      if (proc === h264Proc) {
        h264Proc = null;
        h264Carry = Buffer.alloc(0);
      }
    };
    proc.on("error", onExit);
    proc.on("close", onExit);
    return proc;
  }

  function pushH264Chunk(h264Buf, { source = "echo-bridge" } = {}) {
    if (!Buffer.isBuffer(h264Buf) || h264Buf.length < 16) {
      return { ok: false, error: "Invalid H.264 chunk" };
    }
    if (!resolvedFfmpeg) {
      return { ok: false, error: "ffmpeg unavailable" };
    }
    h264Source = String(source || "echo-bridge").trim() || "echo-bridge";
    const proc = ensureH264Decoder();
    if (!proc || !proc.stdin || proc.stdin.destroyed) {
      return { ok: false, error: "H.264 decoder unavailable" };
    }
    if (proc.stdin.writableLength <= 2 * 1024 * 1024) {
      try {
        proc.stdin.write(h264Buf);
        proc.stdin.write(Buffer.from([0x00, 0x00, 0x00, 0x01, 0x09, 0xf0]));
      } catch {
        stopH264Decoder();
        return { ok: false, error: "H.264 decoder write failed" };
      }
    }
    h264ChunkCount += 1;
    if (h264IdleTimer) clearTimeout(h264IdleTimer);
    h264IdleTimer = setTimeout(() => {
      h264IdleTimer = null;
      stopH264Decoder();
    }, 30000);
    if (typeof h264IdleTimer.unref === "function") h264IdleTimer.unref();
    return {
      ok: true,
      chunks: h264ChunkCount,
      frameCount,
      fps: live ? recomputeFps() : 0,
    };
  }

  function stop() {
    running = false;
    live = false;
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    killChild();
    stopH264Decoder();
    for (const res of Array.from(mjpegClients)) {
      try { res.end(); } catch {}
    }
    mjpegClients.clear();
  }

  function getLatestFrame() {
    return latestFrameBuf;
  }

  function pushExternalFrame(frameBuf, { source = "echo-bridge", forwardToPolly = true } = {}) {
    return recordLiveFrame(frameBuf, source || "echo-bridge", { emitOnFrame: forwardToPolly !== false });
  }

  function getStatus() {
    const lanIp = detectLanIp();
    const serverPath = `/${config.app}`;
    const lanServerUrl = `rtmp://${lanIp}:${config.port}${serverPath}`;
    const lanUrl = `${lanServerUrl}/${config.streamKey}`;
    const pubHost = config.publicHost;
    const publicUrl = pubHost ? `rtmp://${pubHost}:${config.port}${serverPath}/${config.streamKey}` : "";
    return {
      available: Boolean(resolvedFfmpeg),
      enabled: Boolean(config.enabled && !disableRtmpIngest),
      listening: Boolean(listening),
      live: Boolean(live),
      activeSource: live ? activeSource : "",
      port: config.port,
      app: config.app,
      streamKey: config.streamKey,
      fps: live ? recomputeFps() : 0,
      targetFps: config.fps,
      frameCount,
      lastFrameAt: lastFrameAt ? new Date(lastFrameAt).toISOString() : null,
      lastFrameAgeMs: lastFrameAt ? Math.max(0, Date.now() - lastFrameAt) : null,
      lastFrameBytes,
      pushToPolly: config.pushToPolly,
      pollyIntervalMs: config.pollyIntervalMs,
      lanIp,
      lanServerUrl,
      lanUrl,
      publicHost: pubHost,
      publicUrl,
      mjpegClients: mjpegClients.size,
      rejectedCount,
      lastError,
    };
  }

  function updateConfig(patch = {}) {
    if (!patch || typeof patch !== "object") return getStatus();
    let restartNeeded = false;
    if (patch.enabled !== undefined && !disableRtmpIngest) {
      const next = Boolean(patch.enabled);
      if (next !== config.enabled) {
        config.enabled = next;
        restartNeeded = true;
      }
    }
    if (patch.port !== undefined) {
      const p = Number(patch.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) {
        throw Object.assign(new Error("Invalid RTMP port (1024-65535)"), { statusCode: 400 });
      }
      if (p !== config.port) {
        config.port = p;
        restartNeeded = true;
      }
    }
    if (patch.app !== undefined) {
      const nextApp = sanitizeApp(patch.app);
      if (nextApp !== config.app) {
        config.app = nextApp;
        restartNeeded = true;
      }
    }
    if (patch.rotateKey) {
      config.streamKey = `sjcam_${crypto.randomBytes(6).toString("hex")}`;
      restartNeeded = true;
    } else if (patch.streamKey !== undefined) {
      const nextKey = sanitizeKey(patch.streamKey);
      if (!nextKey || nextKey.length < 4) {
        throw Object.assign(new Error("Stream key must be >= 4 alphanumeric characters"), { statusCode: 400 });
      }
      if (nextKey !== config.streamKey) {
        config.streamKey = nextKey;
        restartNeeded = true;
      }
    }
    if (patch.fps !== undefined) {
      const nextFps = Math.max(1, Math.min(15, Math.round(Number(patch.fps) || 10)));
      if (nextFps !== config.fps) {
        config.fps = nextFps;
        restartNeeded = true;
      }
    }
    if (patch.pushToPolly !== undefined) {
      config.pushToPolly = Boolean(patch.pushToPolly);
    }
    if (patch.pollyIntervalMs !== undefined) {
      config.pollyIntervalMs = Math.max(500, Math.min(15000, Math.round(Number(patch.pollyIntervalMs) || 2000)));
    }
    if (patch.publicHost !== undefined) {
      config.publicHost = String(patch.publicHost || "")
        .trim()
        .replace(/^rtmps?:\/\//i, "")
        .replace(/\/.*$/, "")
        .slice(0, 128);
    }

    saveConfig();
    if (restartNeeded && running) {
      killChild();
      if (config.enabled && !disableRtmpIngest && resolvedFfmpeg) {
        spawnListener();
      }
    }
    try { onChange("rtmp_config"); } catch {}
    return getStatus();
  }

  function attachMjpegClient(req, res) {
    res.writeHead(200, {
      "Content-Type": "multipart/x-mixed-replace; boundary=frame",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    mjpegClients.add(res);
    if (latestFrameBuf && latestFrameBuf.length >= 100) {
      try {
        res.write(
          `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${latestFrameBuf.length}\r\n\r\n`
        );
        res.write(latestFrameBuf);
        res.write("\r\n");
      } catch {
        mjpegClients.delete(res);
        try { res.end(); } catch {}
        return;
      }
    }
    const cleanup = () => {
      mjpegClients.delete(res);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  return {
    start,
    stop,
    getStatus,
    getLatestFrame,
    pushExternalFrame,
    pushH264Chunk,
    updateConfig,
    attachMjpegClient,
  };
}

function decodeH264ToJpeg(h264Buf, opts = {}) {
  return new Promise((resolve, reject) => {
    if (!Buffer.isBuffer(h264Buf) || h264Buf.length < 32) {
      return reject(new Error("Invalid H.264 buffer"));
    }
    const bin = resolveFfmpegBin(opts.ffmpegBin);
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 8000);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "h264",
      "-i",
      "pipe:0",
      "-frames:v",
      "1",
      "-vf",
      "scale=960:-2:flags=fast_bilinear",
      "-pix_fmt",
      "yuvj420p",
      "-q:v",
      "4",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "pipe:1",
    ];
    const { spawn: spawnChild } = require("child_process");
    const proc = spawnChild(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(buf);
    };
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {}
      finish(new Error("ffmpeg H.264 decode timed out"));
    }, timeoutMs);

    proc.stdout.on("data", (c) => outChunks.push(c));
    proc.stderr.on("data", (c) => errChunks.push(c));
    proc.stdin.on("error", () => {});
    proc.on("error", (err) => finish(err));
    proc.on("close", (code) => {
      const out = Buffer.concat(outChunks);
      if (code === 0 && out.length >= 100 && out[0] === 0xff && out[1] === 0xd8) {
        return finish(null, out);
      }
      const errText = Buffer.concat(errChunks).toString("utf8").trim();
      finish(new Error(errText || `ffmpeg H.264 decode failed (code=${code}, bytes=${out.length})`));
    });
    proc.stdin.end(h264Buf);
  });
}

module.exports = {
  createRtmpIngest,
  decodeH264ToJpeg,
  resolveFfmpegBin,
  detectLanIp,
};
