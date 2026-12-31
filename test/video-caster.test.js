"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { describe, it } = require("node:test");

const { createEvenCasterApp } = require("../server");
const {
  createVideoCaster,
  validateStreamUrl,
  parseVideoVoiceCandidate,
  matchVideoSource,
  nodeHttpFetch,
} = require("../lib/video-caster");

function makeSampleJpeg(color = "20,160,90", width = 160, height = 90) {
  const py = [
    "import io, sys",
    "from PIL import Image, ImageDraw",
    `im = Image.new("RGB", (${width}, ${height}), (${color}))`,
    "d = ImageDraw.Draw(im)",
    `d.rectangle([10, 10, ${width - 10}, ${height - 10}], fill=(240, 240, 240))`,
    "buf = io.BytesIO()",
    'im.save(buf, format="JPEG", quality=85)',
    "sys.stdout.buffer.write(buf.getvalue())",
  ].join("\n");
  const out = spawnSync("python3", ["-c", py], { encoding: null });
  assert.equal(out.status, 0, `python3 PIL failed: ${out.stderr && out.stderr.toString()}`);
  assert.ok(out.stdout && out.stdout.length > 100);
  return out.stdout;
}

describe("even-caster generic live video stream caster", () => {
  it("validates allowed stream URLs and rejects unsafe protocols", () => {
    assert.equal(
      validateStreamUrl("http://127.0.0.1:5000/api/front_door/latest.jpg"),
      "http://127.0.0.1:5000/api/front_door/latest.jpg"
    );
    assert.equal(validateStreamUrl("https://cam.local/stream.mjpg"), "https://cam.local/stream.mjpg");
    for (const bad of ["", "   ", "file:///etc/passwd", "javascript:alert(1)", "not-a-url"]) {
      assert.throws(() => validateStreamUrl(bad), /stream URL/i);
    }
  });

  it("converts JPEGs to 4-level grayscale PNGs with rotation & reticle via g2-frame-encoder.py", () => {
    const encoderScript = path.join(__dirname, "..", "lib", "g2-frame-encoder.py");
    const jpeg = makeSampleJpeg("30,120,210", 240, 120);
    const out = spawnSync("python3", [encoderScript, "--width", "200", "--height", "100", "--rotate", "180", "--reticle"], {
      input: jpeg,
      encoding: null,
    });
    assert.equal(out.status, 0, out.stderr && out.stderr.toString());
    assert.deepEqual(Array.from(out.stdout.subarray(0, 4)), [137, 80, 78, 71]);
  });

  it("discovers Frigate & optional Drone sources, supports custom CRUD, snapshot/MJPEG casting, frames, menu, and command bus", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-video-test-"));
    const jpegA = makeSampleJpeg("15,200,80", 200, 120);
    const jpegB = makeSampleJpeg("220,180,40", 200, 120);
    let frigateHits = 0;
    let droneOnline = true;
    const mjpegClients = new Set();
    let app = null;

    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { front_door: {}, backyard: {} } }));
      }
      if (req.url.startsWith("/api/front_door/latest.jpg") || req.url.startsWith("/api/backyard/latest.jpg")) {
        frigateHits += 1;
        const body = frigateHits % 2 === 1 ? jpegA : jpegB;
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(body.length) });
        return res.end(body);
      }
      res.writeHead(404);
      res.end();
    });

    const mockDrone = http.createServer((req, res) => {
      if (!droneOnline) {
        res.writeHead(503);
        return res.end(JSON.stringify({ ok: false }));
      }
      if (req.url === "/api/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, camera: 0, videoStreaming: true }));
      }
      if (req.url.startsWith("/api/video/frame.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpegA.length) });
        return res.end(jpegA);
      }
      res.writeHead(404);
      res.end();
    });

    const mockMjpeg = http.createServer((req, res) => {
      if (req.url === "/stream.mjpg") {
        res.writeHead(200, {
          "Content-Type": "multipart/x-mixed-replace; boundary=frame",
          "Cache-Control": "no-store",
        });
        mjpegClients.add(res);
        const writeFrame = (buf) => {
          if (res.writableEnded || res.destroyed) return;
          res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
          res.write(buf);
          res.write("\r\n");
        };
        writeFrame(jpegA);
        const timer = setInterval(() => writeFrame(jpegB), 90);
        req.on("close", () => {
          clearInterval(timer);
          mjpegClients.delete(res);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    await new Promise((r) => mockDrone.listen(0, "127.0.0.1", r));
    await new Promise((r) => mockMjpeg.listen(0, "127.0.0.1", r));

    const frigateUrl = `http://127.0.0.1:${mockFrigate.address().port}`;
    const droneUrl = `http://127.0.0.1:${mockDrone.address().port}`;
    const mjpegUrl = `http://127.0.0.1:${mockMjpeg.address().port}/stream.mjpg`;

    try {
      app = createEvenCasterApp({
        port: 0,
        disableMqtt: true,
        disablePollers: true,
        disableCallBridge: true,
        dataDir: tmpDir,
        frigateUrl,
        droneCasterUrl: droneUrl,
      });
      const info = await app.start();
      const base = `http://127.0.0.1:${info.port}/even-caster`;

      const post = (p, body) =>
        fetch(`${base}${p}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body || {}),
        }).then(async (r) => ({ status: r.status, json: await r.json() }));

      const get = (p) =>
        fetch(`${base}${p}`).then(async (r) => ({ status: r.status, headers: r.headers, json: await r.json() }));

      // 1. Source discovery with Frigate + reachable Drone
      const src1 = await get("/api/video/sources?refresh=1");
      assert.equal(src1.status, 200);
      assert.ok(src1.json.sources.some((s) => s.id === "frigate:front_door"));
      assert.ok(src1.json.sources.some((s) => s.id === "frigate:backyard"));
      assert.ok(src1.json.sources.some((s) => s.id === "drone:fpv"));

      // Drone gracefully omitted when unreachable
      droneOnline = false;
      const src2 = await get("/api/video/sources?refresh=1");
      assert.ok(src2.json.sources.some((s) => s.id === "frigate:front_door"));
      assert.ok(!src2.json.sources.some((s) => s.id === "drone:fpv"));

      // 2. Custom source CRUD + negative URL rejection
      const badCreate = await post("/api/video/sources", { label: "Bad", url: "file:///etc/passwd" });
      assert.equal(badCreate.status, 400);
      const badStart = await post("/api/video/start", { url: "javascript:alert(1)" });
      assert.equal(badStart.status, 400);

      const created = await post("/api/video/sources", {
        id: "lab-mjpeg",
        label: "Lab MJPEG",
        url: mjpegUrl,
        streamType: "mjpeg",
      });
      assert.equal(created.status, 201);
      assert.equal(created.json.source.id, "lab-mjpeg");

      // 3. Snapshot casting + live preview
      const snap = await post("/api/video/snap", { sourceId: "frigate:front_door", reticle: true });
      assert.equal(snap.status, 200);
      assert.equal(snap.json.ok, true);
      assert.ok(snap.json.pngBytes > 50);

      const stAfterSnap = await get("/api/state");
      assert.equal(stAfterSnap.json.activeScene.type, "visual");
      assert.deepEqual(stAfterSnap.json.activeScene.imageData.slice(0, 4), [137, 80, 78, 71]);

      const preview = await fetch(`${base}/api/video/preview.jpg`);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("content-type"), "image/jpeg");
      const previewBuf = Buffer.from(await preview.arrayBuffer());
      assert.ok(previewBuf.length > 100);

      // 4. Continuous Frigate snapshot streaming + stop
      const startFrigate = await post("/api/video/start", {
        sourceId: "frigate:backyard",
        intervalMs: 250,
      });
      assert.equal(startFrigate.status, 200);
      assert.equal(startFrigate.json.video.streaming, true);
      await new Promise((r) => setTimeout(r, 380));
      const vidStatus = await get("/api/video/status");
      assert.equal(vidStatus.json.video.streaming, true);
      assert.ok(vidStatus.json.video.frameCount >= 2);

      const stopFrigate = await post("/api/video/stop", {});
      assert.equal(stopFrigate.status, 200);
      assert.equal(stopFrigate.json.video.streaming, false);

      // 5. MJPEG multipart streaming + stop
      const startMjpeg = await post("/api/video/start", {
        sourceId: "lab-mjpeg",
        intervalMs: 250,
      });
      assert.equal(startMjpeg.status, 200);
      const beforeMjpegCount = startMjpeg.json.video.frameCount;
      await new Promise((r) => setTimeout(r, 400));
      const mjpegState = await get("/api/video/status");
      assert.ok(mjpegState.json.video.frameCount >= beforeMjpegCount + 1);
      await post("/api/video/stop", {});

      // 6. Direct push endpoints (JSON imageBase64, raw image/jpeg, pngData passthrough)
      const pushB64 = await post("/api/video/frame", {
        sourceId: "custom-b64",
        title: "CAM B64",
        imageBase64: jpegB.toString("base64"),
      });
      assert.equal(pushB64.status, 200);
      assert.equal(pushB64.json.scene.title, "CAM B64");

      const rawRes = await fetch(`${base}/api/video/frame?sourceId=raw-jpg&title=RAW+CAM&reticle=1`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: jpegA,
      });
      assert.equal(rawRes.status, 200);
      const rawJson = await rawRes.json();
      assert.equal(rawJson.scene.title, "RAW CAM");

      const pushPng = await post("/api/video/frame", {
        sourceId: "png-pass",
        title: "PNG PASS",
        pngData: [137, 80, 78, 71, 9, 8, 7, 6],
      });
      assert.equal(pushPng.status, 200);
      assert.deepEqual(pushPng.json.scene.imageData, [137, 80, 78, 71, 9, 8, 7, 6]);

      // 7. G2 Home Menu -> Live Video Streams -> Start & Stop
      await post("/api/hud/touch", { enabled: true });
      await post("/api/hud/preset", { preset: "home-menu" });
      const stMenu = await get("/api/state");
      const streamMenuIdx = stMenu.json.activeScene.items.findIndex((it) => it.id === "nav_video");
      assert.ok(streamMenuIdx >= 0, "Expected nav_video item in home-menu");
      await post("/api/hud/input", { kind: "list_select", index: streamMenuIdx });
      const stStreams = await get("/api/state");
      assert.equal(stStreams.json.activeScene.title, "Live Video Streams");
      const frigateItemIdx = stStreams.json.activeScene.items.findIndex((it) => it.id === "vid_frigate:front_door");
      assert.ok(frigateItemIdx >= 0);
      await post("/api/hud/input", { kind: "list_select", index: frigateItemIdx });
      await new Promise((r) => setTimeout(r, 150));
      const vidFromMenu = await get("/api/video/status");
      assert.equal(vidFromMenu.json.video.streaming, true);
      assert.equal(vidFromMenu.json.video.sourceId, "frigate:front_door");

      // Re-open menu shows "Stop ..." at top when active
      await post("/api/hud/preset", { preset: "home-menu" });
      await post("/api/hud/input", { kind: "list_select", index: streamMenuIdx });
      const stStreamsLive = await get("/api/state");
      assert.equal(stStreamsLive.json.activeScene.items[0].id, "vid_stop");
      await post("/api/hud/input", { kind: "list_select", index: 0 });
      const vidStopped = await get("/api/video/status");
      assert.equal(vidStopped.json.video.streaming, false);

      // 8. Command bus hud.video_stream action
      const cmdList = await post("/api/cmd/execute", {
        domain: "hud",
        scope: "even-caster",
        action: "video_stream",
        params: { action: "list" },
      });
      assert.equal(cmdList.status, 200);
      assert.equal(cmdList.json.ok, true);
      assert.ok(Array.isArray(cmdList.json.result.sources));

      const cmdSnap = await post("/api/cmd/execute", {
        domain: "hud",
        scope: "even-caster",
        action: "video_stream",
        params: { action: "snap", sourceId: "frigate:front_door" },
      });
      assert.equal(cmdSnap.status, 200);
      assert.equal(cmdSnap.json.ok, true);

      const cmdStart = await post("/api/cmd/execute", {
        domain: "hud",
        scope: "even-caster",
        action: "video_stream",
        params: { action: "start", sourceId: "frigate:backyard" },
      });
      assert.equal(cmdStart.status, 200);
      assert.equal(cmdStart.json.ok, true);

      const cmdStop = await post("/api/cmd/execute", {
        domain: "hud",
        scope: "even-caster",
        action: "video_stream",
        params: { action: "stop" },
      });
      assert.equal(cmdStop.status, 200);
      assert.equal(cmdStop.json.ok, true);

      // Delete custom source
      const delRes = await fetch(`${base}/api/video/sources/lab-mjpeg`, { method: "DELETE" });
      assert.equal(delRes.status, 200);
    } finally {
      for (const r of mjpegClients) {
        try { r.end(); } catch {}
      }
      if (app) await app.stop();
      await new Promise((r) => mockFrigate.close(r));
      await new Promise((r) => mockDrone.close(r));
      await new Promise((r) => mockMjpeg.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("prevents Pocket Call transcript sync from overwriting an active G2 video stream", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-guard-test-"));
    const jpeg = makeSampleJpeg("30,190,120", 160, 90);
    let callTurn = "Initial message";
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { front_door: {} } }));
      }
      if (req.url.includes("/latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        return res.end(jpeg);
      }
      res.writeHead(404);
      res.end();
    });
    const mockPocketCall = http.createServer((req, res) => {
      if (req.url.includes("/api/state")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            ok: true,
            call: { id: "c1", state: "listening", listeningPaused: false },
            turns: [{ id: "t1", role: "assistant", text: callTurn, ts: new Date().toISOString() }],
          })
        );
      }
      if (req.url.includes("/api/events")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(`event: turn_added\ndata: ${JSON.stringify({ callId: "c1", turn: { role: "assistant", text: callTurn } })}\n\n`);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    await new Promise((r) => mockPocketCall.listen(0, "127.0.0.1", r));

    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: false,
      disableCallBridge: false,
      dataDir: tmpDir,
      frigateUrl: `http://127.0.0.1:${mockFrigate.address().port}`,
      pocketCallUrl: `http://127.0.0.1:${mockPocketCall.address().port}`,
    });

    try {
      const info = await app.start();
      const base = `http://127.0.0.1:${info.port}/even-caster`;
      await new Promise((r) => setTimeout(r, 150));

      // Start video stream -> activeScene is visual video stream
      const startRes = await fetch(`${base}/api/video/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: "frigate:front_door" }),
      }).then((r) => r.json());
      assert.equal(startRes.ok, true);
      await new Promise((r) => setTimeout(r, 180));

      const stMid = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stMid.activeScene.type, "visual");
      assert.equal(stMid.video.streaming, true);

      // Even if Pocket Call pushes an incoming hud/push with channel "pocket-call" / default poll,
      // the call bridge's own shouldRenderToHud keeps the video visual intact while streaming
      callTurn = "Updated transcript reply";
      await new Promise((r) => setTimeout(r, 120));
      const stStillVideo = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stStillVideo.activeScene.type, "visual");

      await fetch(`${base}/api/video/stop`, { method: "POST", body: "{}" });
    } finally {
      await app.stop();
      await new Promise((r) => mockFrigate.close(r));
      await new Promise((r) => mockPocketCall.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports Even AI & HUD Ask voice camera requests ('Hey Even, show me Porch Cam') and attaches live preview frames to Even AI turns", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-ai-video-test-"));
    const jpeg = makeSampleJpeg("50,210,130", 160, 90);
    const routedPayloads = [];
    let runSeq = 0;

    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { garden_cam: {}, porch_cam: {} } }));
      }
      if (req.url.includes("/latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        return res.end(jpeg);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateBase = `http://127.0.0.1:${mockFrigate.address().port}`;

    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith(frigateBase)) {
        return fetch(u, init);
      }
      if (u.includes("/api/agy/models")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, models: [{ id: "gemini-4-carbon-low" }] }) };
      }
      if (u.includes("/api/agy/default-session")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, defaultSessionId: null }) };
      }
      if (u.includes("/api/agy/voice-command")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, matched: false }) };
      }
      if (u.includes("/api/ai/route")) {
        routedPayloads.push(JSON.parse(init.body || "{}"));
        runSeq += 1;
        return { ok: true, status: 202, json: async () => ({ ok: true, runId: `er_${runSeq}`, sessionId: "sess_ev_1" }) };
      }
      if (u.includes("/api/ai/stream/")) {
        const encoder = new TextEncoder();
        const lastPayload = routedPayloads[routedPayloads.length - 1] || {};
        const lastText = String((lastPayload.input && lastPayload.input.text) || "");
        const reply = /weather|time/i.test(lastText) ? "It is 54F and 5pm." : "All clear on the porch.";
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "delta", text: reply })}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done", sessionId: "sess_ev_1" })}\n\n`));
            controller.close();
          },
        });
        return { ok: true, status: 200, body };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      dataDir: tmpDir,
      frigateUrl: frigateBase,
      fetchFn: mockFetch,
    });

    try {
      const info = await app.start();
      const base = `http://127.0.0.1:${info.port}/even-caster`;

      const postChat = (content) =>
        fetch(`${base}/api/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: "pocket-cloud-agy", messages: [{ role: "user", content }] }),
        }).then((r) => r.json());

      // 1. "Hey Even, show me Porch Cam" starts frigate:porch_cam via fast-path & renders PNG visual on G2
      const startChat = await postChat("Hey Even, show me Porch Cam");
      assert.match(startChat.choices[0].message.content, /Frigate · Porch Cam/i);
      const st1 = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st1.video.streaming, true);
      assert.equal(st1.video.sourceId, "frigate:porch_cam");
      assert.equal(st1.activeScene.type, "visual");

      // 2. Follow-up question while Porch Cam is streaming attaches live preview image to Even AI prompt
      const askAboutMj = await postChat("What is happening on the porch right now?");
      assert.match(askAboutMj.choices[0].message.content, /porch/i);
      assert.equal(routedPayloads.length, 1);
      assert.equal(routedPayloads[0].input.modality, "image");
      assert.equal(routedPayloads[0].input.images.length, 1);
      assert.equal(routedPayloads[0].input.images[0].name, "frigate-porch_cam.jpg");

      // 2b. Unrelated question while Porch Cam is STILL streaming does NOT attach camera image
      const unrelatedWhileLive = await postChat("What time is it?");
      assert.match(unrelatedWhileLive.choices[0].message.content, /5pm/);
      assert.equal(routedPayloads.length, 2);
      assert.equal(routedPayloads[1].input.modality, "text");
      assert.equal((routedPayloads[1].input.images || []).length, 0);

      // 3. "Hey Even, stop camera" stops the stream AND restores active workflow (never stuck in camera mode)
      const stopChat = await postChat("Hey Even, stop camera");
      assert.match(stopChat.choices[0].message.content, /Stopped the G2 video stream/i);
      const st2 = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st2.video.streaming, false);
      assert.notEqual(st2.activeScene.type, "visual");

      // 4. Non-camera query ("Show me the weather") routes to AGY normally with modality=text
      const weatherChat = await postChat("Show me the weather");
      assert.match(weatherChat.choices[0].message.content, /54F/);
      assert.equal(routedPayloads.length, 3);
      assert.equal(routedPayloads[2].input.modality, "text");

      // 5. /api/hud/ask also fast-paths "show me Porch Cam"
      const askHud = await fetch(`${base}/api/hud/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "show me Porch Cam" }),
      }).then((r) => r.json());
      assert.equal(askHud.ok, true);
      assert.equal(askHud.fastPath, true);
      assert.match(askHud.summary, /Frigate · Porch Cam/i);
      const st3 = await fetch(`${base}/api/video/status`).then((r) => r.json());
      assert.equal(st3.video.streaming, true);
      assert.equal(st3.video.sourceId, "frigate:porch_cam");

      // 6. Glasses double_tap exits camera mode even in voice-only mode (touch disabled)
      const dblExit = await fetch(`${base}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "double_tap", eventSource: 1, fromGlasses: true }),
      }).then((r) => r.json());
      assert.equal(dblExit.ok, true);
      assert.equal(dblExit.stoppedVideo, true);
      const stAfterDbl = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stAfterDbl.video.streaming, false);
      assert.notEqual(stAfterDbl.activeScene.type, "visual");

      // 7. Even AI exit phrase ("exit camera mode") stops active camera
      await postChat("Hey Even, show me Porch Cam");
      const exitChat = await postChat("exit camera mode");
      assert.match(exitChat.choices[0].message.content, /Stopped the G2 video stream/i);
      const stAfterExit = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stAfterExit.video.streaming, false);
      assert.notEqual(stAfterExit.activeScene.type, "visual");
    } finally {
      await app.stop();
      await new Promise((r) => mockFrigate.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never boots or connects in stale camera mode from persisted HUD state", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-boot-video-"));
    fs.writeFileSync(
      path.join(tmpDir, "hud-state.json"),
      JSON.stringify({
        activeScene: {
          id: "stale_cam",
          type: "visual",
          title: "Frigate · Stale",
          source: "video:frigate:porch_cam",
          channel: "video",
          pinned: true,
        },
        history: [],
      })
    );
    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      dataDir: tmpDir,
    });
    try {
      const info = await app.start();
      const base = `http://127.0.0.1:${info.port}/even-caster`;
      const st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.notEqual(st.activeScene.type, "visual");
      assert.notEqual(st.activeScene.channel, "video");
      assert.equal(st.video.streaming, false);

      // Simulate an inactive video scene pushed manually, then glasses reconnect with ?wake=1
      await fetch(`${base}/api/hud/scene`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "visual",
          title: "Dead Frame",
          source: "video:stale",
          channel: "video",
          imageData: [137, 80, 78, 71, 1, 2, 3, 4],
          pinned: true,
        }),
      });
      const ctrl = new AbortController();
      const sseRes = await fetch(`${base}/api/hud/stream?wake=1`, { signal: ctrl.signal });
      const reader = sseRes.body.getReader();
      await reader.read();
      ctrl.abort();
      const stWoke = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.notEqual(stWoke.activeScene.type, "visual");
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("defeats mid-encode zombie frames, handles rapid switch/workflow/broken-URL chaos, shows lens exit cues, and wires EvenHub controls", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-chaos-video-"));
    const jpeg = makeSampleJpeg("80,190,220", 160, 90);

    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { porch_cam: {}, front_door: {}, backyard: {} } }));
      }
      if (req.url.includes("/latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        return res.end(jpeg);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateBase = `http://127.0.0.1:${mockFrigate.address().port}`;
    let raceApp = null;
    let app = null;

    try {
      // 1a. Stop-while-resolving race test (slow discovery canceled immediately -> never starts streaming)
      let encodeCalls = 0;
      let onFirstEncode = null;
      raceApp = createEvenCasterApp({
        port: 0,
        disableMqtt: true,
        disablePollers: true,
        disableCallBridge: true,
        dataDir: path.join(tmpDir, "race"),
        frigateUrl: frigateBase,
        droneCasterUrl: "",
        encodeVideoFrame: async () => {
          encodeCalls += 1;
          if (onFirstEncode) onFirstEncode();
          await new Promise((r) => setTimeout(r, 220));
          return [137, 80, 78, 71, 1, 2, 3, 4];
        },
      });
      const rInfo = await raceApp.start();
      const rBase = `http://127.0.0.1:${rInfo.port}/even-caster`;

      // 1b. Mid-encode zombie frame race test: stop IMMEDIATELY after encoder starts, wait for 220ms encode to finish
      const encodeStarted = new Promise((r) => { onFirstEncode = r; });
      const pStart = fetch(`${rBase}/api/video/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: "frigate:porch_cam" }),
      });
      await encodeStarted;
      await fetch(`${rBase}/api/video/stop`, { method: "POST", body: "{}" });
      await pStart;
      await new Promise((r) => setTimeout(r, 260));
      const stAfterRace = await fetch(`${rBase}/api/state`).then((r) => r.json());
      assert.ok(encodeCalls >= 1);
      assert.equal(stAfterRace.video.streaming, false);
      assert.notEqual(stAfterRace.activeScene.type, "visual");

      // 1c. Immediate 0ms stop before discovery resolves must also cancel cleanly
      const pRace2 = fetch(`${rBase}/api/video/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: "frigate:porch_cam" }),
      });
      await fetch(`${rBase}/api/video/stop`, { method: "POST", body: "{}" });
      await pRace2;
      const stAfterRace2 = await fetch(`${rBase}/api/state`).then((r) => r.json());
      assert.equal(stAfterRace2.video.streaming, false);
      assert.notEqual(stAfterRace2.activeScene.type, "visual");
      await raceApp.stop();
      raceApp = null;

      // 2. Rapid switch, workflow voice commands (copilot/canvas), broken URL recovery, and on-lens cues
      app = createEvenCasterApp({
        port: 0,
        disableMqtt: true,
        disablePollers: true,
        disableCallBridge: true,
        dataDir: path.join(tmpDir, "main"),
        frigateUrl: frigateBase,
      });
      const info = await app.start();
      const base = `http://127.0.0.1:${info.port}/even-caster`;

      const postJson = (p, body) =>
        fetch(`${base}${p}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body || {}),
        }).then((r) => r.json());

      // Switch front_door -> backyard -> verify on-lens exit hints & footer
      await postJson("/api/video/start", { sourceId: "frigate:front_door" });
      await postJson("/api/video/start", { sourceId: "frigate:backyard" });
      const stLens = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stLens.activeScene.type, "visual");
      assert.equal(stLens.video.sourceId, "frigate:backyard");
      assert.match(stLens.activeScene.footer || "", /double-tap|stop camera/i);
      assert.ok((stLens.activeScene.lines || []).some((l) => /stop camera|double-tap/i.test(l)));

      // Switch workflow -> copilot stops active stream; "show me Porch Cam" in copilot starts Porch Cam; "go back" exits cleanly
      const wfCopilot = await postJson("/api/workflows/activate", { id: "copilot" });
      assert.equal(wfCopilot.ok, true);
      const stAfterWf = await fetch(`${base}/api/video/status`).then((r) => r.json());
      assert.equal(stAfterWf.video.streaming, false);

      const voiceShowMj = await postJson("/api/voice/text", { text: "let me see Porch Cam" });
      assert.equal(voiceShowMj.ok, true);
      assert.equal(voiceShowMj.command, "video_start");
      const stMj = await fetch(`${base}/api/video/status`).then((r) => r.json());
      assert.equal(stMj.video.streaming, true);
      assert.equal(stMj.video.sourceId, "frigate:porch_cam");

      const voiceBack = await postJson("/api/voice/text", { text: "go back" });
      assert.equal(voiceBack.ok, true);
      assert.equal(voiceBack.command, "video_stop");
      assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, false);

      // Canvas workflow noun-only "Porch Cam camera" -> "done with camera"
      await postJson("/api/workflows/activate", { id: "canvas" });
      const nounCam = await postJson("/api/voice/text", { text: "Porch Cam camera" });
      assert.equal(nounCam.ok, true);
      assert.equal(nounCam.command, "video_start");
      const doneCam = await postJson("/api/voice/text", { text: "done with camera" });
      assert.equal(doneCam.ok, true);
      assert.equal(doneCam.command, "video_stop");
      assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, false);

      // Broken stream URL start immediately renders connecting/unavailable card with exit hints, then double-tap exits cleanly
      await postJson("/api/video/start", { url: "http://127.0.0.1:1/dead.jpg", streamType: "snapshot" });
      const stBroken = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stBroken.video.streaming, true);
      assert.equal(stBroken.activeScene.channel, "video");
      assert.match((stBroken.activeScene.lines || []).join(" "), /unavailable|connecting/i);
      assert.match(stBroken.activeScene.footer || "", /double-tap|stop camera/i);
      const dblBrokenExit = await postJson("/api/hud/input", { kind: "double_tap", eventSource: 1, fromGlasses: true });
      assert.equal(dblBrokenExit.ok, true);
      assert.equal(dblBrokenExit.stoppedVideo, true);
      assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, false);
      assert.notEqual((await fetch(`${base}/api/state`).then((r) => r.json())).activeScene.channel, "video");

      // Exit & override paths stop active videoCaster with zero zombie frames after >350ms
      const assertCleanExit = async (triggerFn) => {
        await postJson("/api/video/start", { sourceId: "frigate:porch_cam", intervalMs: 250 });
        assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, true);
        await triggerFn();
        assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, false);
        await new Promise((r) => setTimeout(r, 380));
        const after = await fetch(`${base}/api/state`).then((r) => r.json());
        assert.equal(after.video.streaming, false);
        assert.notEqual(after.activeScene.channel, "video");
      };
      await assertCleanExit(() => postJson("/api/hud/push", { kind: "clear", force: true }));
      await assertCleanExit(() => postJson("/api/hud/back", {}));
      await assertCleanExit(() => postJson("/api/hud/screen", { off: true }));
      await postJson("/api/hud/screen", { off: false });
      await assertCleanExit(() => postJson("/api/call/end", { reason: "test" }));
      await assertCleanExit(() => postJson("/api/voice/text", { text: "clear screen" }));
      await assertCleanExit(() => postJson("/api/voice/text", { text: "screen off" }));
      await postJson("/api/voice/text", { text: "screen on" });
      await assertCleanExit(() => postJson("/api/voice/text", { text: "copilot mode" }));

      // Exact natural user voice phrases (launch & exit) via parseVideoVoiceCandidate & /api/v1/chat/completions
      assert.equal(parseVideoVoiceCandidate("Stop showing me Kids camera or Nursery camera")?.kind, "stop");
      assert.equal(parseVideoVoiceCandidate("Turn off Nursery camera")?.kind, "stop");
      assert.equal(parseVideoVoiceCandidate("Get out of the cameras")?.kind, "stop");
      assert.equal(parseVideoVoiceCandidate("Stop showing me notifications"), null);
      assert.deepEqual(parseVideoVoiceCandidate("Launch Porch's camera"), { kind: "start", query: "Porch", url: "", strict: false, fullscreen: false });
      assert.deepEqual(parseVideoVoiceCandidate("Show me front door full screen"), { kind: "start", query: "front door", url: "", strict: false, fullscreen: true });
      assert.equal(parseVideoVoiceCandidate("full screen", { streaming: true })?.kind, "fullscreen");
      assert.equal(parseVideoVoiceCandidate("make it full screen", { streaming: true })?.kind, "fullscreen");
      assert.equal(parseVideoVoiceCandidate("shrink back down", { streaming: true })?.kind, "shrink");
      assert.equal(parseVideoVoiceCandidate("shrink camera")?.kind, "shrink");
      assert.equal(parseVideoVoiceCandidate("exit full screen")?.kind, "shrink");
      assert.equal(parseVideoVoiceCandidate("full screen", { streaming: false }), null);

      const postEvenChat = (content) =>
        fetch(`${base}/api/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: "pocket-cloud-agy", messages: [{ role: "user", content }] }),
        }).then((r) => r.json());
      const launchChat = await postEvenChat("Launch Porch's camera");
      assert.match(launchChat.choices[0].message.content, /Frigate · Porch Cam/i);
      assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, true);
      const stopMultiChat = await postEvenChat("Stop showing me Kids camera or Nursery camera");
      assert.match(stopMultiChat.choices[0].message.content, /Stopped the G2 video stream/i);
      assert.equal((await fetch(`${base}/api/video/status`).then((r) => r.json())).video.streaming, false);

      // Browser Studio & EvenHub companion UI wire double-tap video exit and 1-tap camera launch chips
      const pubJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
      const ehHtml = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "index.html"), "utf8");
      const ehJs = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "app.js"), "utf8");
      assert.ok(pubJs.includes("isDoubleTapEvent") && pubJs.includes("g2LastDoubleTapAt"));
      assert.ok(ehHtml.includes('id="live-stream-banner"'));
      assert.ok(ehHtml.includes('id="live-stream-exit-btn"'));
      assert.ok(ehHtml.includes('id="eh-video-chips"'));
      assert.ok(ehHtml.includes("Phone Cam") && ehHtml.includes("Live Cams"));
      assert.ok(ehJs.includes("DOUBLE_CLICK_EVENT") && ehJs.includes("isDoubleTapEvent"));
      assert.ok(ehJs.includes("ehVideoChips") && ehJs.includes("renderVideoChips"));
    } finally {
      if (raceApp) await raceApp.stop();
      if (app) await app.stop();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("encodes 2x2 tiled fullscreen frames (400x200) and supports /api/video/fullscreen + Bulb Cam voice & UI controls", async () => {
    const encoderScript = path.join(__dirname, "..", "lib", "g2-frame-encoder.py");
    const jpeg = makeSampleJpeg("20,180,100", 480, 270);
    const reqLine = JSON.stringify({
      b64: jpeg.toString("base64"),
      tiles: { cols: 2, rows: 2 },
      width: 200,
      height: 100,
      rotate: "0",
      reticle: false,
    });
    const encOut = spawnSync("python3", [encoderScript, "--loop"], {
      input: reqLine + "\n",
      encoding: "utf8",
    });
    assert.equal(encOut.status, 0, encOut.stderr);
    const parsed = JSON.parse(encOut.stdout.trim());
    assert.equal(parsed.tiles.length, 4);
    assert.ok(parsed.preview && parsed.preview.length > 50);
    for (const tb64 of parsed.tiles) {
      const buf = Buffer.from(tb64, "base64");
      assert.deepEqual(Array.from(buf.subarray(0, 4)), [137, 80, 78, 71]);
    }
    const dimPy = spawnSync(
      "python3",
      ["-c", "import base64,io,sys,json; from PIL import Image; d=json.loads(sys.stdin.read()); p=Image.open(io.BytesIO(base64.b64decode(d['preview']))); t=Image.open(io.BytesIO(base64.b64decode(d['tiles'][0]))); print(p.size, t.size)"],
      { input: encOut.stdout.trim(), encoding: "utf8" }
    );
    assert.equal(dimPy.status, 0, dimPy.stderr);
    assert.equal(dimPy.stdout.trim(), "(400, 200) (200, 100)");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-fullcam-"));
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            cameras: {
              wyze_pan_v1: { camera_fps: 0 },
              back_foyer_door: { camera_fps: 5.1 },
              foyer_front_door: { camera_fps: 5.0 },
            },
          })
        );
        return;
      }
      if (req.url.endsWith(".jpg") || req.url.includes("latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        res.end(jpeg);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateUrl = `http://127.0.0.1:${mockFrigate.address().port}`;
    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: true,
      dataDir: tmpDir,
      frigateUrl,
      homeHubUrl: "http://127.0.0.1:1",
    });
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}${info.basePath}`;
    const postJson = (p, body) =>
      fetch(`${base}${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      }).then((r) => r.json());

    try {
      // Online Frigate cameras sort ahead of offline cameras
      const srcRes = await fetch(`${base}/api/video/sources?refresh=1`).then((r) => r.json());
      assert.equal(srcRes.ok, true);
      const frigateIds = srcRes.sources.filter((s) => s.kind === "frigate").map((s) => s.id);
      assert.deepEqual(frigateIds, ["frigate:back_foyer_door", "frigate:foyer_front_door", "frigate:wyze_pan_v1"]);
      assert.equal(srcRes.sources.find((s) => s.id === "frigate:wyze_pan_v1").online, false);

      // Start foyer_front_door normal size, then expand to fullscreen via API
      const startRes = await postJson("/api/video/start", { sourceId: "frigate:foyer_front_door" });
      assert.equal(startRes.ok, true);
      assert.equal(startRes.video.fullscreen, false);
      let st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st.compiled.fullscreen, false);
      assert.equal(st.compiled.visual.placement, "left");
      assert.equal(st.compiled.imageUpdates.length, 1);

      const fullRes = await postJson("/api/video/fullscreen", { fullscreen: true });
      assert.equal(fullRes.ok, true);
      assert.equal(fullRes.fullscreen, true);
      st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st.compiled.fullscreen, true);
      assert.equal(st.compiled.visual.placement, "fullscreen");
      assert.equal(st.compiled.sdkContainer.containerTotalNum, 5);
      assert.equal(st.compiled.sdkContainer.textObject.length, 1);
      assert.equal(st.compiled.sdkContainer.textObject[0].isEventCapture, 1);
      assert.equal(st.compiled.sdkContainer.imageObject.length, 4);
      assert.equal(st.compiled.imageUpdates.length, 4);
      for (const im of st.compiled.sdkContainer.imageObject) {
        assert.ok(im.width <= 200 && im.height <= 100);
      }

      // Voice "shrink back down" shrinks immediately back to normal layout
      const shrinkVoice = await postJson("/api/voice/text", { text: "shrink back down" });
      assert.equal(shrinkVoice.ok, true);
      assert.equal(shrinkVoice.command, "video_shrink");
      assert.equal(shrinkVoice.fullscreen, false);
      st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st.compiled.fullscreen, false);
      assert.equal(st.compiled.visual.placement, "left");

      // Voice "full screen" via /api/hud/ask wins over generic display_mode while streaming
      const fullAsk = await postJson("/api/hud/ask", { prompt: "full screen" });
      assert.equal(fullAsk.ok, true);
      assert.match(fullAsk.summary, /full screen/i);
      st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st.compiled.fullscreen, true);

      // Start directly in fullscreen mode
      await postJson("/api/video/stop", {});
      const startFull = await postJson("/api/video/start", { sourceId: "frigate:back_foyer_door", fullscreen: true });
      assert.equal(startFull.ok, true);
      assert.equal(startFull.video.fullscreen, true);
      st = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(st.compiled.fullscreen, true);
      assert.equal(st.compiled.sdkContainer.imageObject.length, 4);
      await postJson("/api/video/stop", {});

      // EvenHub & Studio UI expose fullscreen/shrink buttons
      const ehHtml = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "index.html"), "utf8");
      const pubHtml = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
      assert.ok(ehHtml.includes('id="live-stream-fullscreen-btn"') && ehHtml.includes('id="eh-video-fullscreen-btn"'));
      assert.ok(pubHtml.includes('id="live-stream-fullscreen-btn"') && pubHtml.includes('id="video-fullscreen-btn"') && pubHtml.includes('id="video-chips"'));
    } finally {
      await app.stop();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("discovers frigate:pixel_8_pro with voice aliases and supports Node 16 nodeHttpFetch fallback", async () => {
    const jpeg = makeSampleJpeg("40,140,220", 320, 180);
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            cameras: {
              porch_cam: { camera_fps: 5.0 },
              pixel_8_pro: { camera_fps: 5.2 },
            },
          })
        );
        return;
      }
      if (req.url.startsWith("/api/pixel_8_pro/latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        res.end(jpeg);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateUrl = `http://127.0.0.1:${mockFrigate.address().port}`;
    const savedGlobalFetch = global.fetch;
    let caster = null;
    try {
      // Simulate Node 16 runtime without global.fetch
      global.fetch = undefined;
      caster = createVideoCaster({
        store: { getSnapshot: () => ({}), pushScene: () => ({}), updateActiveScene: () => {} },
        frigateUrl,
        frigateFallbackUrl: "",
        homeHubUrl: "http://127.0.0.1:1",
        droneCasterUrl: "",
        fetchFn: null,
        encodeFrameFn: async () => [137, 80, 78, 71, 13, 10, 26, 10],
      });

      const sources = await caster.listSources({ refresh: true });
      const pixelSrc = sources.find((s) => s.id === "frigate:pixel_8_pro");
      assert.ok(pixelSrc, "Expected frigate:pixel_8_pro to be discovered via nodeHttpFetch fallback");
      assert.equal(pixelSrc.online, true);
      assert.equal(pixelSrc.label, "Frigate · Pixel 8 Pro");
      assert.ok(Array.isArray(pixelSrc.aliases));

      // Verify voice parsing and alias matching
      const phrases = [
        "Show me pixel 8 pro",
        "Show me pixel",
        "Show me wife's phone",
        "Show me Partner's camera",
      ];
      for (const phrase of phrases) {
        const cand = parseVideoVoiceCandidate(phrase);
        assert.ok(cand && cand.kind === "start", `Expected start candidate for: ${phrase}`);
        const matched = matchVideoSource(sources, cand.query, { strict: cand.strict });
        assert.equal(matched && matched.id, "frigate:pixel_8_pro", `Expected pixel_8_pro match for: ${phrase} (query=${cand.query})`);
      }

      // Preserve existing "phone camera" guard
      assert.equal(parseVideoVoiceCandidate("Show me the phone camera"), null);

      // Verify nodeHttpFetch arrayBuffer works for snapshot fetch
      const snapRes = await nodeHttpFetch(pixelSrc.url);
      assert.equal(snapRes.ok, true);
      const snapBuf = Buffer.from(await snapRes.arrayBuffer());
      assert.deepEqual(snapBuf, jpeg);
    } finally {
      global.fetch = savedGlobalFetch;
      if (caster) caster.stop();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
    }
  });

  it("toggles paused listening and parks/restores camera feed on either temple tap (normal, fullscreen, snap, parked double-tap)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-cam-tap-"));
    const jpeg = makeSampleJpeg("30,190,120", 320, 180);
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ cameras: { porch_cam: { camera_fps: 5.0 } } }));
        return;
      }
      if (req.url.includes("/latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) });
        res.end(jpeg);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateUrl = `http://127.0.0.1:${mockFrigate.address().port}`;
    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      dataDir: tmpDir,
      frigateUrl,
      homeHubUrl: "http://127.0.0.1:1",
      droneCasterUrl: "",
    });
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}${info.basePath}`;
    const postJson = (p, body) =>
      fetch(`${base}${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      }).then((r) => r.json());

    try {
      // Ensure voice-only mode (touch disabled)
      await postJson("/api/hud/touch", { enabled: false });

      // 1. Start live stream -> right-temple tap parks camera & pauses listening into pause_dot
      const startRes = await postJson("/api/video/start", { sourceId: "frigate:porch_cam", intervalMs: 250 });
      assert.equal(startRes.ok, true);
      assert.equal(startRes.video.streaming, true);
      assert.equal(startRes.video.paused, false);

      const tapPause = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(tapPause.ok, true);
      assert.equal(tapPause.action, "toggle_pause");
      assert.equal(tapPause.paused, true);
      assert.equal(tapPause.cameraPaused, true);
      assert.equal(tapPause.videoActive, true);

      const stParked = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stParked.video.streaming, true);
      assert.equal(stParked.video.paused, true);
      assert.equal(stParked.call.listeningPaused, true);
      assert.equal(stParked.compiled.pauseIndicator, true);
      assert.equal(stParked.compiled.visual && stParked.compiled.visual.kind, "pause_dot");

      const parkedFrameCount = stParked.video.frameCount;
      await new Promise((r) => setTimeout(r, 380));
      const stStillParked = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stStillParked.video.frameCount, parkedFrameCount, "Frame polling must stay paused while camera is parked");
      assert.equal(stStillParked.compiled.pauseIndicator, true);

      // 2. Tap right temple again -> restores camera feed & resumes listening immediately
      const tapResume = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(tapResume.ok, true);
      assert.equal(tapResume.action, "toggle_pause");
      assert.equal(tapResume.paused, false);
      assert.equal(tapResume.cameraPaused, false);

      const stResumed = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stResumed.video.streaming, true);
      assert.equal(stResumed.video.paused, false);
      assert.equal(stResumed.call.listeningPaused, false);
      assert.equal(stResumed.compiled.pauseIndicator, false);
      assert.equal(stResumed.activeScene.type, "visual");

      await new Promise((r) => setTimeout(r, 420));
      const stAfterFrames = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.ok(stAfterFrames.video.frameCount > parkedFrameCount, "Live frames must resume after unpausing");

      // 3. Fullscreen 2x2 mode -> left-temple tap parks -> left-temple tap restores 4-tile fullscreen
      await postJson("/api/video/fullscreen", { fullscreen: true });
      let stFull = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stFull.compiled.fullscreen, true);
      assert.equal(stFull.compiled.sdkContainer.imageObject.length, 4);

      const fsPause = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_l", fromGlasses: true });
      assert.equal(fsPause.paused, true);
      const stFsParked = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stFsParked.compiled.pauseIndicator, true);
      assert.equal(stFsParked.compiled.visual.kind, "pause_dot");

      const fsResume = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_l", fromGlasses: true });
      assert.equal(fsResume.paused, false);
      stFull = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stFull.compiled.pauseIndicator, false);
      assert.equal(stFull.compiled.fullscreen, true);
      assert.equal(stFull.compiled.sdkContainer.imageObject.length, 4);

      // 4. Double-tap while parked exits camera mode cleanly
      await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      const stBeforeDbl = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stBeforeDbl.video.paused, true);
      const dblExit = await postJson("/api/hud/input", { kind: "double_tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(dblExit.ok, true);
      assert.equal(dblExit.stoppedVideo, true);
      const stAfterDbl = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stAfterDbl.video.streaming, false);
      assert.equal(stAfterDbl.video.paused, false);

      // 5. One-shot /api/video/snap toggles cleanly between pause_dot and snapped visual
      await postJson("/api/call/listening", { paused: false });
      const snapRes = await postJson("/api/video/snap", { sourceId: "frigate:porch_cam" });
      assert.equal(snapRes.ok, true);
      const snapPause = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(snapPause.paused, true);
      assert.equal((await fetch(`${base}/api/state`).then((r) => r.json())).compiled.pauseIndicator, true);
      const snapResume = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(snapResume.paused, false);
      const stSnapBack = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stSnapBack.compiled.pauseIndicator, false);
      assert.equal(stSnapBack.activeScene.type, "visual");

      // 6. Starting a camera while Polly is already paused displays it immediately, tap tucks it, next tap restores
      await postJson("/api/call/listening", { paused: true });
      await postJson("/api/video/start", { sourceId: "frigate:porch_cam" });
      const stStartWhilePaused = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stStartWhilePaused.video.streaming, true);
      assert.equal(stStartWhilePaused.video.paused, false);
      assert.equal(stStartWhilePaused.compiled.pauseIndicator, false);
      assert.equal(stStartWhilePaused.activeScene.type, "visual");

      const tuckAgain = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(tuckAgain.paused, true);
      assert.equal((await fetch(`${base}/api/state`).then((r) => r.json())).compiled.pauseIndicator, true);

      const bringBack = await postJson("/api/hud/input", { kind: "tap", eventSource: "glasses_r", fromGlasses: true });
      assert.equal(bringBack.paused, false);
      const stBroughtBack = await fetch(`${base}/api/state`).then((r) => r.json());
      assert.equal(stBroughtBack.compiled.pauseIndicator, false);
      assert.equal(stBroughtBack.activeScene.type, "visual");
      await postJson("/api/video/stop", {});

      // 7. Client bundles wire isTempleTapEvent for active video scenes
      const ehJs = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "app.js"), "utf8");
      const pubJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
      for (const src of [ehJs, pubJs]) {
        assert.ok(src.includes("isTempleTapEvent"), "Expected isTempleTapEvent helper");
        assert.ok(src.includes("videoActive && isTempleTapEvent"), "Expected videoActive temple tap handler");
      }
    } finally {
      await app.stop();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("diffs unchanged tiles, streams lean video_frame SSE, keeps state.json compact, and honors explicit optimistic pause", async () => {
    // 1. Python encoder tile diffing (identical frame -> all false; modified quadrant -> only changed tile true)
    const encoderScript = path.join(__dirname, "..", "lib", "g2-frame-encoder.py");
    const makeAnchoredFrame = (withPatch) => {
      const py = [
        "import io, sys",
        "from PIL import Image, ImageDraw",
        'im = Image.new("RGB", (400, 200), (20, 180, 100))',
        "d = ImageDraw.Draw(im)",
        "d.rectangle([10, 10, 390, 190], fill=(240, 240, 240))",
        // Full-range anchors (>2% area) so autocontrast cutoff=2 stays stable across frames
        "d.rectangle([0, 0, 50, 50], fill=(0, 0, 0))",
        "d.rectangle([350, 150, 399, 199], fill=(255, 255, 255))",
        withPatch ? "d.rectangle([60, 20, 160, 90], fill=(0, 0, 0))" : "pass",
        "buf = io.BytesIO()",
        'im.save(buf, format="JPEG", quality=85)',
        "sys.stdout.buffer.write(buf.getvalue())",
      ].join("\n");
      const out = spawnSync("python3", ["-c", py], { encoding: null });
      assert.equal(out.status, 0);
      return out.stdout;
    };
    const frameA = makeAnchoredFrame(false);
    const frameB = makeAnchoredFrame(true);

    const req1 = JSON.stringify({ b64: frameA.toString("base64"), tiles: { cols: 2, rows: 2 }, streamKey: "diff-cam", diffThreshold: 0.012, forceAll: true });
    const req2 = JSON.stringify({ b64: frameA.toString("base64"), tiles: { cols: 2, rows: 2 }, streamKey: "diff-cam", diffThreshold: 0.012 });
    const req3 = JSON.stringify({ b64: frameB.toString("base64"), tiles: { cols: 2, rows: 2 }, streamKey: "diff-cam", diffThreshold: 0.012 });
    const encRes = spawnSync("python3", [encoderScript, "--loop"], { input: [req1, req2, req3].join("\n") + "\n", encoding: "utf8" });
    assert.equal(encRes.status, 0, encRes.stderr);
    const lines = encRes.stdout.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.deepEqual(lines[0].changed, [true, true, true, true]);
    assert.deepEqual(lines[1].changed, [false, false, false, false]);
    assert.equal(lines[2].changed[0], true, "Top-left quadrant changed");
    assert.equal(lines[2].changed[3], false, "Bottom-right quadrant unchanged");

    // 2. Lean video_frame SSE + compact state.json + explicit paused override
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-fast-video-"));
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { porch_cam: { camera_fps: 5.0 } } }));
      }
      if (req.url.includes("latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(frameA.length) });
        return res.end(frameA);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const frigateUrl = `http://127.0.0.1:${mockFrigate.address().port}`;
    const app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      dataDir: tmpDir,
      frigateUrl,
      homeHubUrl: "http://127.0.0.1:1",
      droneCasterUrl: "",
    });
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}${info.basePath}`;
    const ac = new AbortController();
    const videoFrameEvents = [];

    const sseTask = (async () => {
      const res = await fetch(`${base}/api/hud/stream?fastVideo=1`, { signal: ac.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let sep;
          while ((sep = buf.indexOf("\n\n")) !== -1) {
            const blk = buf.slice(0, sep);
            buf = buf.slice(sep + 2);
            let ev = "message";
            let data = "";
            for (const ln of blk.split(/\r?\n/)) {
              if (ln.startsWith("event:")) ev = ln.slice(6).trim();
              else if (ln.startsWith("data:")) data += ln.slice(5).trim();
            }
            if (ev === "video_frame" && data) {
              videoFrameEvents.push({ rawBytes: data.length, parsed: JSON.parse(data) });
            }
          }
        }
      } catch (err) {
        if (!err || err.name !== "AbortError") throw err;
      }
    })();

    try {
      await new Promise((r) => setTimeout(r, 80));
      const post = (p, body) =>
        fetch(`${base}${p}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body || {}),
        }).then((r) => r.json());

      await post("/api/video/start", { sourceId: "frigate:porch_cam", fullscreen: true, intervalMs: 180 });
      await new Promise((r) => setTimeout(r, 550));
      assert.ok(videoFrameEvents.length >= 1, `Expected lean video_frame SSE events, got ${videoFrameEvents.length}`);
      for (const vf of videoFrameEvents) {
        assert.ok(vf.rawBytes < 24000, `Expected compact video_frame (<24KB), got ${vf.rawBytes}B`);
        assert.equal(vf.parsed.history, undefined);
        assert.equal(vf.parsed.call, undefined);
        assert.ok(Array.isArray(vf.parsed.tiles) && vf.parsed.tiles.length === 4);
      }
      // Identical frames must mark unchanged tiles changed=false with null b64
      assert.ok(videoFrameEvents[0].parsed.tiles.every((t) => t.changed === false && t.b64 === null));

      // state.json must stay compact (no raw imageData/imageTiles persisted)
      const stateJsonPath = path.join(tmpDir, "state.json");
      if (fs.existsSync(stateJsonPath)) {
        const stSize = fs.statSync(stateJsonPath).size;
        assert.ok(stSize < 25000, `Expected compact state.json (<25KB), got ${stSize}B`);
      }

      // Explicit optimistic paused=true/false honored idempotently
      const p1 = await post("/api/hud/input", { kind: "tap", eventSource: "glasses_r", paused: true, fromGlasses: true });
      assert.equal(p1.paused, true);
      const p2 = await post("/api/hud/input", { kind: "tap", eventSource: "glasses_r", paused: true, fromGlasses: true });
      assert.equal(p2.paused, true, "Explicit paused=true must not invert on repeated call");
      const r1 = await post("/api/hud/input", { kind: "tap", eventSource: "glasses_r", paused: false, fromGlasses: true });
      assert.equal(r1.paused, false);
      await post("/api/video/stop", {});

      // Both client bundles wire fastVideo=1, video_frame, lastTileKeys, and optimisticPause
      const ehJs = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "app.js"), "utf8");
      const pubJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
      for (const src of [ehJs, pubJs]) {
        assert.ok(src.includes("fastVideo=1"));
        assert.ok(src.includes("video_frame"));
        assert.ok(src.includes("lastTileKeys") || src.includes("g2LastTileKeys"));
        assert.ok(src.includes("optimisticPause") || src.includes("g2OptimisticPause"));
      }
    } finally {
      ac.abort();
      await sseTask.catch(() => {});
      await app.stop();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
