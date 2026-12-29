"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("path");
const { describe, it } = require("node:test");

const { createEvenCasterApp } = require("../server");
const { resolveFfmpegBin } = require("../lib/rtmp-ingest");
const { parseVideoVoiceCandidate, matchVideoSource } = require("../lib/video-caster");

function runFfmpegPublisher(ffmpegBin, rtmpUrl, durationSec = 2.0) {
  return new Promise((resolve) => {
    const proc = spawn(
      ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "warning",
        "-re",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x240:rate=15",
        "-t",
        String(durationSec),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-tune",
        "zerolatency",
        "-g",
        "15",
        "-f",
        "flv",
        rtmpUrl,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    let err = "";
    proc.stderr.on("data", (d) => {
      err += d.toString("utf8");
    });
    proc.on("close", (code) => resolve({ code, err }));
  });
}

describe("even-caster direct RTMP ingest", () => {
  it("matches SJCAM / C300 / RTMP voice commands to rtmp:live source", () => {
    const c1 = parseVideoVoiceCandidate("show me sjcam");
    assert.ok(c1 && c1.kind === "start");
    const c2 = parseVideoVoiceCandidate("patch in c300");
    assert.ok(c2 && c2.kind === "start");

    const sources = [
      { id: "rtmp:live", kind: "rtmp", camera: "sjcam c300 action wearable bodycam rtmp", label: "SJCAM C300 (RTMP Live)", online: true },
      { id: "frigate:front", kind: "frigate", label: "front", online: true },
    ];
    assert.equal(matchVideoSource(sources, c1.query, { strict: c1.strict }).id, "rtmp:live");
    assert.equal(matchVideoSource(sources, c2.query, { strict: c2.strict }).id, "rtmp:live");
  });

  it("enforces stream key, ingests live H.264 RTMP frames, serves /api/rtmp/frame.jpg, and feeds Polly", async () => {
    const ffmpegBin = resolveFfmpegBin();
    if (!ffmpegBin) {
      return; // Skip only if ffmpeg binary is absent in test env
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-rtmp-"));
    const visionPayloads = [];
    const agyCalls = [];
    const mockPcServer = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        if (req.url === "/api/agy/chat") {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          agyCalls.push(body);
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, runId: "run_rtmp_test_1", sessionId: "sess_rtmp_test_1" }));
          return;
        }
        if (req.url.includes("/api/vision/describe")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, observation: { summary: "Verified test capture scene" } }));
          return;
        }
        if (req.url.includes("/api/vision/frame")) {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          visionPayloads.push(body);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, frameCount: visionPayloads.length, bytes: 100 }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, callState: { state: "idle" } }));
      });
    });

    await new Promise((resolve) => mockPcServer.listen(0, "127.0.0.1", resolve));
    const pcPort = mockPcServer.address().port;
    const rtmpPort = 29350 + Math.floor(Math.random() * 500);

    const app = createEvenCasterApp({
      port: 0,
      dataDir: tmpDir,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      disableRtmpIngest: false,
      rtmpPort,
      ffmpegBin,
      pocketCallUrl: `http://127.0.0.1:${pcPort}/pocket-call`,
      clusterAgentUrl: `http://127.0.0.1:${pcPort}`,
      encodeVideoFrame: async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });

    const info = await app.start();
    const baseUrl = `http://127.0.0.1:${info.port}${info.basePath}`;

    try {
      await new Promise((r) => setTimeout(r, 350));
      const st0 = await (await fetch(`${baseUrl}/api/rtmp/status`)).json();
      assert.equal(st0.ok, true);
      assert.equal(st0.rtmp.available, true);
      assert.equal(st0.rtmp.listening, true);
      assert.equal(st0.rtmp.port, rtmpPort);
      assert.ok(st0.rtmp.streamKey.startsWith("sjcam_"));

      // 1. Unauthorized stream key must be rejected with zero frames stored
      await runFfmpegPublisher(ffmpegBin, `rtmp://127.0.0.1:${rtmpPort}/live/WRONG_KEY_999`, 1.2);
      await new Promise((r) => setTimeout(r, 300));
      const stBad = await (await fetch(`${baseUrl}/api/rtmp/status`)).json();
      assert.equal(stBad.rtmp.frameCount, 0);
      assert.ok(stBad.rtmp.rejectedCount >= 1);
      const frame503 = await fetch(`${baseUrl}/api/rtmp/frame.jpg`);
      assert.equal(frame503.status, 503);

      // Wait until ffmpeg listener has respawned and is listening again
      for (let i = 0; i < 30; i += 1) {
        const s = await (await fetch(`${baseUrl}/api/rtmp/status`)).json();
        if (s.rtmp && s.rtmp.listening) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      // 2. Valid stream key publishes frames, feeds Polly vision, and marks rtmp:live online
      const pubOk = await runFfmpegPublisher(ffmpegBin, `rtmp://127.0.0.1:${rtmpPort}/live/${st0.rtmp.streamKey}`, 2.5);
      assert.equal(pubOk.code, 0, `Publisher failed: ${pubOk.err}`);
      await new Promise((r) => setTimeout(r, 250));

      const stOk = await (await fetch(`${baseUrl}/api/rtmp/status`)).json();
      assert.ok(stOk.rtmp.frameCount >= 1, `Expected frameCount >= 1, got ${stOk.rtmp.frameCount}`);

      const jpgRes = await fetch(`${baseUrl}/api/rtmp/frame.jpg`);
      assert.equal(jpgRes.status, 200);
      assert.equal(jpgRes.headers.get("content-type"), "image/jpeg");
      const jpgBuf = Buffer.from(await jpgRes.arrayBuffer());
      assert.ok(jpgBuf.length > 500);
      assert.equal(jpgBuf[0], 0xff);
      assert.equal(jpgBuf[1], 0xd8);

      const sourcesRes = await (await fetch(`${baseUrl}/api/video/sources?refresh=1`)).json();
      const rtmpSrc = (sourcesRes.sources || []).find((s) => s.id === "rtmp:live");
      assert.ok(rtmpSrc, "Expected rtmp:live source in /api/video/sources");

      assert.ok(visionPayloads.length >= 1, "Expected auto-feed to Pocket Call /api/vision/frame");
      assert.equal(visionPayloads[0].sourceType, "sjcam-camera");
      assert.equal(visionPayloads[0].sourceLabel, "sjcam-c300");
      assert.equal(visionPayloads[0].cacheOnly, true);

      // 3. Config update: rotateKey changes key
      const rot = await (
        await fetch(`${baseUrl}/api/rtmp/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rotateKey: true }),
        })
      ).json();
      assert.equal(rot.ok, true);
      assert.notEqual(rot.rtmp.streamKey, st0.rtmp.streamKey);

      // 4. External Echo bridge JPEG push via POST /api/vision/frame also feeds Browser MJPEG + G2 rtmp:live
      const echoJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(162, 0x55), Buffer.from([0xff, 0xd9])]);
      const pushRes = await fetch(`${baseUrl}/api/vision/frame?sourceType=sjcam-camera&sourceLabel=sjcam-c300&cacheOnly=1`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: echoJpg,
      });
      assert.equal(pushRes.status, 200);
      const stEcho = await (await fetch(`${baseUrl}/api/rtmp/status`)).json();
      assert.equal(stEcho.rtmp.live, true);
      assert.equal(stEcho.rtmp.activeSource, "echo-bridge");
      const latestEcho = await fetch(`${baseUrl}/api/rtmp/frame.jpg`);
      assert.equal(latestEcho.status, 200);
      assert.deepEqual(Buffer.from(await latestEcho.arrayBuffer()), echoJpg);
      const srcsEcho = await (await fetch(`${baseUrl}/api/video/sources?refresh=1`)).json();
      const echoSrc = (srcsEcho.sources || []).find((s) => s.id === "rtmp:live");
      assert.ok(echoSrc && echoSrc.online === true);

      // 5. External Echo bridge H.264 IDR push via POST /api/vision/frame decodes to JPEG via ffmpeg
      const { spawnSync } = require("child_process");
      const { resolveFfmpegBin } = require("../lib/rtmp-ingest");
      const ff = resolveFfmpegBin();
      const ffRes = spawnSync(
        ff,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=orange:s=320x180:d=0.1",
          "-frames:v",
          "1",
          "-pix_fmt",
          "yuv420p",
          "-c:v",
          "libx264",
          "-f",
          "h264",
          "pipe:1",
        ],
        { encoding: null, timeout: 8000 },
      );
      assert.equal(ffRes.status, 0, `ffmpeg failed: ${ffRes.stderr?.toString()}`);
      const h264Buf = ffRes.stdout;
      assert.ok(h264Buf && h264Buf.length > 64);

      const h264PushRes = await fetch(`${baseUrl}/api/vision/frame?sourceType=sjcam-camera&sourceLabel=sjcam-c300&cacheOnly=1`, {
        method: "POST",
        headers: { "Content-Type": "video/h264" },
        body: h264Buf,
      });
      assert.equal(h264PushRes.status, 200);
      const h264PushJson = await h264PushRes.json();
      assert.equal(h264PushJson.ok, true);
      assert.ok(h264PushJson.bytes > 100);
      const decodedFrameRes = await fetch(`${baseUrl}/api/rtmp/frame.jpg`);
      assert.equal(decodedFrameRes.status, 200);
      const decodedBuf = Buffer.from(await decodedFrameRes.arrayBuffer());
      assert.equal(decodedBuf[0], 0xff);
      assert.equal(decodedBuf[1], 0xd8);
      assert.ok(decodedBuf.length > 100);
      const srcsH264 = await (await fetch(`${baseUrl}/api/video/sources?refresh=1`)).json();
      const h264Src = (srcsH264.sources || []).find((s) => s.id === "rtmp:live");
      assert.ok(h264Src && h264Src.online === true);

      // 6. Continuous persistent H.264 stream decoder (?stream=1)
      const beforeStreamFrames = (await (await fetch(`${baseUrl}/api/rtmp/status`)).json()).rtmp.frameCount;
      const ffMulti = spawnSync(
        ff,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc=size=320x180:rate=5",
          "-t",
          "0.6",
          "-pix_fmt",
          "yuv420p",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-tune",
          "zerolatency",
          "-profile:v",
          "baseline",
          "-g",
          "3",
          "-f",
          "h264",
          "pipe:1",
        ],
        { encoding: null, timeout: 8000 },
      );
      assert.equal(ffMulti.status, 0);
      for (let k = 0; k < 3; k += 1) {
        const streamRes = await fetch(`${baseUrl}/api/vision/frame?sourceType=sjcam-camera&sourceLabel=sjcam-c300&stream=1`, {
          method: "POST",
          headers: { "Content-Type": "video/h264" },
          body: ffMulti.stdout,
        });
        assert.equal(streamRes.status, 200);
        const streamJson = await streamRes.json();
        assert.equal(streamJson.ok, true);
        assert.equal(streamJson.streamed, true);
        if (k < 2) await new Promise((r) => setTimeout(r, 80));
      }
      let afterStreamFrames = beforeStreamFrames;
      for (let i = 0; i < 30; i += 1) {
        await new Promise((r) => setTimeout(r, 80));
        afterStreamFrames = (await (await fetch(`${baseUrl}/api/rtmp/status`)).json()).rtmp.frameCount;
        if (afterStreamFrames > beforeStreamFrames) break;
      }
      assert.ok(afterStreamFrames > beforeStreamFrames, `Expected stream=1 to decode frames (${beforeStreamFrames} -> ${afterStreamFrames})`);

      // 7. Physical button capture (?save=1&trigger=c300-button) persists JPEG + AI summary + REST routes
      const capRes = await fetch(
        `${baseUrl}/api/vision/frame?sourceType=sjcam-camera&sourceLabel=sjcam-c300&save=1&trigger=c300-button`,
        {
          method: "POST",
          headers: { "Content-Type": "video/h264" },
          body: h264Buf,
        }
      );
      assert.equal(capRes.status, 200);
      const capJson = await capRes.json();
      assert.equal(capJson.ok, true);
      assert.equal(capJson.saved, true);
      assert.ok(capJson.captureId.startsWith("cap_"));
      assert.ok(fs.existsSync(capJson.filePath));
      for (let i = 0; i < 20 && agyCalls.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(agyCalls.length, 1, "Expected c300-button capture to dispatch AGY to mock server");
      assert.equal(agyCalls[0].source, "even-caster:shutter");

      const capsList = await (await fetch(`${baseUrl}/api/captures`)).json();
      assert.equal(capsList.ok, true);
      assert.ok(capsList.captures.some((c) => c.id === capJson.captureId && c.trigger === "c300-button"));

      const capLatestJpg = await fetch(`${baseUrl}/api/captures/latest.jpg`);
      assert.equal(capLatestJpg.status, 200);
      const capLatestBuf = Buffer.from(await capLatestJpg.arrayBuffer());
      assert.equal(capLatestBuf[0], 0xff);
      assert.equal(capLatestBuf[1], 0xd8);

      const capByIdJpg = await fetch(`${baseUrl}/api/captures/${encodeURIComponent(capJson.captureId)}.jpg`);
      assert.equal(capByIdJpg.status, 200);

      const anRes = await (
        await fetch(`${baseUrl}/api/captures/${encodeURIComponent(capJson.captureId)}/analyze`, { method: "POST" })
      ).json();
      assert.equal(anRes.ok, true);
      assert.equal(anRes.capture.aiSummary, "Verified test capture scene");

      const delRes = await (
        await fetch(`${baseUrl}/api/captures/${encodeURIComponent(capJson.captureId)}`, { method: "DELETE" })
      ).json();
      assert.equal(delRes.ok, true);
      const cap404 = await fetch(`${baseUrl}/api/captures/${encodeURIComponent(capJson.captureId)}.jpg`);
      assert.equal(cap404.status, 404);
    } finally {
      await app.stop();
      mockPcServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
