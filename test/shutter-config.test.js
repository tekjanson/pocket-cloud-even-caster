"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { describe, it } = require("node:test");

const { createEvenCasterApp } = require("../server");
const { createShutterConfig, resolveShutterVoiceCommand } = require("../lib/shutter-config");

function buildFakeJpeg() {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(160, 0x22), Buffer.from([0xff, 0xd9])]);
}

describe("even-caster AB Shutter3 prompt wrapper & AGY session kickoff", () => {
  it("persists prompt wrappers, presets, and voice commands cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-shutter-cfg-"));
    const cfg = createShutterConfig({ dataDir: tmpDir });

    assert.equal(cfg.get().presetId, "analyze");
    assert.equal(cfg.get().autoStartAgy, true);

    const v1 = resolveShutterVoiceCommand(cfg, "set my camera button to whiteboard mode");
    assert.ok(v1 && v1.matched);
    assert.equal(v1.shutter.presetId, "whiteboard");

    const v2 = resolveShutterVoiceCommand(cfg, "when I press my shutter button, find all ESP32 pins shown and draft wiring steps");
    assert.ok(v2 && v2.matched);
    assert.equal(v2.shutter.presetId, "custom");
    assert.match(v2.shutter.promptWrapper, /ESP32 pins shown/);

    const v3 = resolveShutterVoiceCommand(cfg, "turn off shutter button agy");
    assert.ok(v3 && v3.matched);
    assert.equal(v3.shutter.autoStartAgy, false);

    const reloaded = createShutterConfig({ dataDir: tmpDir });
    assert.equal(reloaded.get().autoStartAgy, false);
    assert.match(reloaded.get().promptWrapper, /ESP32 pins shown/);
  });

  it("kicks off an AGY session with wrapped prompt and JPEG image when ble-shutter saves a capture", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-shutter-app-"));
    const agyCalls = [];
    const mockPcAndAgy = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (req.url === "/api/agy/chat") {
          agyCalls.push(body);
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, runId: "run_shutter_1", sessionId: "sess_shutter_1" }));
          return;
        }
        if (req.url.includes("/api/vision/describe")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, observation: { summary: "Circuit board closeup" } }));
          return;
        }
        if (req.url.includes("/api/vision/frame")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, frameCount: 1, bytes: 166 }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise((resolve) => mockPcAndAgy.listen(0, "127.0.0.1", resolve));
    const mockPort = mockPcAndAgy.address().port;
    const mockUrl = `http://127.0.0.1:${mockPort}`;

    const app = createEvenCasterApp({
      port: 0,
      dataDir: tmpDir,
      disablePollers: true,
      disableCallBridge: true,
      disableMqtt: true,
      disableRtmpIngest: true,
      pocketCallUrl: `${mockUrl}/pocket-call`,
      clusterAgentUrl: mockUrl,
    });
    const info = await app.start();
    const baseUrl = `http://127.0.0.1:${info.port}${info.basePath}`;

    try {
      // Update wrapper via voice endpoint
      const voiceRes = await fetch(`${baseUrl}/api/shutter/voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "set my camera button to inspect this hardware and list any missing resistors",
        }),
      });
      assert.equal(voiceRes.status, 200);
      const voiceJson = await voiceRes.json();
      assert.equal(voiceJson.matched, true);
      assert.match(voiceJson.shutter.promptWrapper, /missing resistors/);

      // Trigger shutter save via /api/vision/frame?save=1&trigger=ble-shutter
      const jpg = buildFakeJpeg();
      const saveRes = await fetch(`${baseUrl}/api/vision/frame?save=1&trigger=ble-shutter`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: jpg,
      });
      assert.equal(saveRes.status, 200);
      const saveJson = await saveRes.json();
      assert.equal(saveJson.saved, true);
      assert.ok(saveJson.captureId);

      // Allow async AGY dispatch microtask/HTTP round-trip to finish
      for (let i = 0; i < 20 && agyCalls.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(agyCalls.length, 1);
      assert.match(agyCalls[0].prompt, /missing resistors/);
      assert.match(agyCalls[0].prompt, /Trigger: ble-shutter/);
      assert.equal(agyCalls[0].images.length, 1);
      assert.equal(agyCalls[0].images[0].type, "image/jpeg");
      assert.equal(agyCalls[0].source, "even-caster:shutter");

      await new Promise((r) => setTimeout(r, 40));
      const capsRes = await fetch(`${baseUrl}/api/captures`).then((r) => r.json());
      const cap = capsRes.captures.find((c) => c.id === saveJson.captureId);
      assert.ok(cap);
      assert.equal(cap.agySessionId, "sess_shutter_1");
      assert.equal(cap.agyRunId, "run_shutter_1");

      // Also verify explicit re-run endpoint
      const rerunRes = await fetch(`${baseUrl}/api/captures/${cap.id}/run-agy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptWrapper: "Create a CAD mount for this part", label: "CAD Mount" }),
      });
      assert.equal(rerunRes.status, 200);
      assert.equal(agyCalls.length, 2);
      assert.match(agyCalls[1].prompt, /Create a CAD mount/);
    } finally {
      await app.stop();
      await new Promise((resolve) => mockPcAndAgy.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips live AGY dispatch under node --test when neither clusterAgentUrl nor fetchFn is mocked", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-shutter-guard-"));
    const app = createEvenCasterApp({
      port: 0,
      dataDir: tmpDir,
      disablePollers: true,
      disableCallBridge: true,
      disableMqtt: true,
      disableRtmpIngest: true,
    });
    const info = await app.start();
    const baseUrl = `http://127.0.0.1:${info.port}${info.basePath}`;

    try {
      const jpg = buildFakeJpeg();
      const saveRes = await fetch(`${baseUrl}/api/vision/frame?save=1&trigger=api`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: jpg,
      });
      assert.equal(saveRes.status, 200);
      const saveJson = await saveRes.json();
      assert.equal(saveJson.saved, true);
      assert.ok(saveJson.captureId);

      const rerunRes = await fetch(`${baseUrl}/api/captures/${encodeURIComponent(saveJson.captureId)}/run-agy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(rerunRes.status, 502);
      const rerunJson = await rerunRes.json();
      assert.equal(rerunJson.ok, false);
      assert.equal(rerunJson.skipped, true);
      assert.equal(rerunJson.reason, "test_unmocked_agy_guard");
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
