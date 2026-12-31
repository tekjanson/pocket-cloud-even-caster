"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { describe, it, before, after } = require("node:test");

let createPocketCallApp = null;
try {
  ({ createPocketCallApp } = require("../../pocket-call/server"));
} catch {
  // Optional sibling app absent in standalone checkout
}
const { createEvenCasterApp } = require("../server");

function startSseCollector(sseUrl) {
  const abort = new AbortController();
  const events = [];
  const stateFrames = [];

  const done = (async () => {
    const res = await fetch(sseUrl, {
      headers: { Accept: "text/event-stream" },
      signal: abort.signal,
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { done: fin, value } = await reader.read();
        if (fin) break;
        buf += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let evName = "message";
          let dataStr = "";
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (!dataStr) continue;
          try {
            const parsed = JSON.parse(dataStr);
            events.push({ event: evName, data: parsed });
            if (evName === "state" && parsed && parsed.state) {
              stateFrames.push({ reason: parsed.reason, state: parsed.state });
            }
          } catch {}
        }
      }
    } catch (err) {
      if (!err || err.name !== "AbortError") throw err;
    }
  })();

  return {
    events,
    stateFrames,
    close: async () => {
      abort.abort();
      await done.catch(() => {});
    },
  };
}

describe("Full-stack E2E: Pocket Call <-> Even Caster G2 <-> KG Co-Pilot", { skip: !createPocketCallApp }, () => {
  let tmpPc;
  let tmpEc;
  let mockKgServer;
  let mockKgUrl;
  let pcApp;
  let pcUrl;
  let ecApp;
  let ecUrl;
  let ttsCalls = 0;
  let kgQueries = [];
  let copilotPrompts = [];
  let nextWhisperText = "Check system health";
  let nextLlmReply = "All systems look good on workstation-1.";
  let nextCopilotReply = "SILENT";

  before(async () => {
    tmpPc = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-pc-"));
    tmpEc = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-ec-"));

    // Real HTTP Knowledge Graph stub server
    mockKgServer = http.createServer(async (req, res) => {
      if (req.url && req.url.endsWith("/api/query")) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        kgQueries.push(body);
        const q = String(body.query || "").toLowerCase();
        if (q.includes("zigbee") || q.includes("poco") || q.includes("broker") || q.includes("mqtt")) {
          const nodes = [
            {
              id: "singleton:zigbee2mqtt",
              type: "singleton",
              label: "Zigbee2MQTT (node-1)",
              attrs: { summary: "Runs on node-1 (192.0.2.48:8081), active host." },
            },
          ];
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(
            JSON.stringify({
              ok: true,
              nodes,
              contextText: "- [singleton] Zigbee2MQTT: Runs on node-1 (192.0.2.48:8081)",
            })
          );
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: true, nodes: [], contextText: "" }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, nodes: [] }));
    });
    await new Promise((resolve) => mockKgServer.listen(0, "127.0.0.1", resolve));
    mockKgUrl = `http://127.0.0.1:${mockKgServer.address().port}/knowledge-graph`;

    const realFetch = global.fetch;
    let ecPort = 0;

    const mockPcFetch = async (url, opts = {}) => {
      const u = String(url);
      // Forward real HTTP traffic targeting Even Caster
      if (ecPort && u.includes(`:${ecPort}/even-caster`)) {
        return realFetch(url, opts);
      }
      if (u.includes("/inference")) {
        return { ok: true, status: 200, json: async () => ({ text: nextWhisperText }) };
      }
      if (u.includes("/v1/audio/speech")) {
        ttsCalls += 1;
        return { ok: false, status: 503 };
      }
      if (u.includes("/api/ai/route")) {
        return { ok: true, status: 202, json: async () => ({ ok: true, runId: "run_e2e_1", threadId: "thr_e2e_1" }) };
      }
      if (u.includes("/api/ai/stream/run_e2e_1")) {
        const reply = nextLlmReply;
        const body = new ReadableStream({
          start(ctrl) {
            const enc = new TextEncoder();
            ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ type: "delta", text: reply })}\n\n`));
            ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ type: "done", reply })}\n\n`));
            ctrl.close();
          },
        });
        return { ok: true, status: 200, body };
      }
      if (u.includes("/api/agy/voice-command")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, matched: false }) };
      }
      if (u.includes("/api/knowledge-graph") || u.includes("/knowledge-graph/api/")) {
        return realFetch(`${mockKgUrl}/api/query`, opts);
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    pcApp = createPocketCallApp({
      port: 0,
      disableMqtt: true,
      disableReconcile: true,
      dataDir: tmpPc,
      fetchFn: mockPcFetch,
    });
    const pcInfo = await pcApp.start();
    pcUrl = `http://127.0.0.1:${pcInfo.port}${pcInfo.basePath}`;

    ecApp = createEvenCasterApp({
      port: 0,
      dataDir: tmpEc,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: false,
      pocketCallUrl: pcUrl,
      kgUrl: mockKgUrl,
      minPopupGapMs: 0,
      dedupeWindowMs: 60000,
      workflowLlmFn: async ({ workflow, prompt }) => {
        copilotPrompts.push({ workflowId: workflow.id, prompt });
        return nextCopilotReply;
      },
      workflowTranscribeFn: async () => ({
        ok: true,
        transcript: nextWhisperText,
      }),
    });
    const ecInfo = await ecApp.start();
    ecPort = ecInfo.port;
    ecUrl = `http://127.0.0.1:${ecInfo.port}${ecInfo.basePath}`;

    // Point Pocket Call's endpoint resolver directly at our live Even Caster server
    if (pcApp.endpointResolver && typeof pcApp.endpointResolver.overrideDefaults === "function") {
      pcApp.endpointResolver.overrideDefaults({ evenCasterUrl: ecUrl });
    }
    process.env.EVEN_CASTER_URL = ecUrl;
  });

  after(async () => {
    delete process.env.EVEN_CASTER_URL;
    await ecApp.stop();
    await pcApp.stop();
    await new Promise((resolve) => mockKgServer.close(resolve));
    fs.rmSync(tmpPc, { recursive: true, force: true });
    fs.rmSync(tmpEc, { recursive: true, force: true });
  });

  it("maintains zero-flash 2-container transcript across turns, pause/resume, scheduleCallSync, and quiet comms", async () => {
    const collector = startSseCollector(`${ecUrl}/api/hud/stream`);
    await new Promise((r) => setTimeout(r, 120));

    // Turn 1 via audio (PCM16 -> Pocket Call Whisper -> LLM -> SSE -> Even Caster transcript)
    nextWhisperText = "How is the workstation looking today";
    nextLlmReply = "Workstation is online and healthy.";
    const audRes = await fetch(`${ecUrl}/api/voice/audio?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(audRes.ok, true);
    assert.strictEqual(audRes.audioEnabled, false);
    assert.strictEqual(ttsCalls, 0);

    // Pause by voice, then resume by voice
    await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Polly, pause" }),
    });
    await new Promise((r) => setTimeout(r, 100));
    await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Polly, listen" }),
    });

    // Wait > 850ms so Pocket Call's 700ms scheduleCallSync fires into Even Caster /api/hud/push
    await new Promise((r) => setTimeout(r, 950));

    // Also inject an unsolicited background AGY thread event to confirm agy-comms stays quiet
    ecApp.agyComms.handleThreadEvent({
      type: "needs_input",
      note: "Unrelated worker needs confirmation",
    });
    await new Promise((r) => setTimeout(r, 80));

    const stNow = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stNow.activeScene.source, "call:transcript");
    assert.strictEqual(stNow.compiled.sdkContainer.menuObject, undefined);
    assert.strictEqual(stNow.compiled.sdkContainer.containerTotalNum, 2);

    // Audit EVERY single SSE frame recorded during the call
    assert.ok(collector.stateFrames.length >= 2);
    let sawPausedDot = false;
    let sawResumedActive = false;
    for (const f of collector.stateFrames) {
      const scn = f.state.activeScene;
      const cmp = f.state.compiled;
      assert.notStrictEqual(scn.source, "channel:pocket-call", "Background scheduleCallSync must NEVER flash Call HUD over transcript");
      assert.notStrictEqual(scn.title, "Polly · Call HUD");
      assert.strictEqual(cmp.sdkContainer.menuObject, undefined);
      assert.strictEqual(cmp.footer, "");
      if (cmp.pauseIndicator) {
        sawPausedDot = true;
        assert.strictEqual(cmp.isBlank, true);
        assert.strictEqual(cmp.header, "");
        assert.deepStrictEqual(cmp.bodyLines, []);
        assert.strictEqual(cmp.visual && cmp.visual.kind, "pause_dot");
        assert.strictEqual(cmp.sdkContainer.containerTotalNum, 2);
        assert.strictEqual(cmp.sdkContainer.imageObject[0].width, 24);
      } else if (!cmp.isBlank) {
        sawResumedActive = true;
        assert.strictEqual(cmp.sdkContainer.containerTotalNum, 2, "Active transcript must stay constant 2-container layout");
        assert.ok(cmp.visual && cmp.visual.kind && cmp.visual.kind.startsWith("call_"));
      }
      assert.strictEqual(f.state.activeToast, null, "Quiet call mode must suppress unsolicited toast overlays");
    }
    assert.ok(sawPausedDot, "Expected SSE state frame with single-dot pause indicator during Polly pause");
    assert.ok(sawResumedActive, "Expected SSE state frame with active minimal graphic after resume");

    await collector.close();
  });

  it("handles voice camera request SSE round-trip and vision frame upload", async () => {
    const collector = startSseCollector(`${ecUrl}/api/hud/stream`);
    await new Promise((r) => setTimeout(r, 80));

    nextWhisperText = "Open camera";
    const camCmd = await fetch(`${ecUrl}/api/voice/audio?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(camCmd.ok, true);

    await new Promise((r) => setTimeout(r, 120));
    assert.ok(collector.events.some((e) => e.event === "camera_requested"), "Expected camera_requested SSE event");

    const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const vis = await fetch(`${ecUrl}/api/vision/frame`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageBase64: tinyPng, sourceLabel: "e2e-cam" }),
    }).then((r) => r.json());
    assert.strictEqual(vis.ok, true);

    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(162, 0x33), Buffer.from([0xff, 0xd9])]);
    const rawVisRes = await fetch(`${ecUrl}/api/vision/frame?sourceType=sjcam-camera&sourceLabel=sjcam-c300&cacheOnly=1`, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: fakeJpeg,
    });
    assert.strictEqual(rawVisRes.status, 200);
    const rawVisText = await rawVisRes.text();
    assert.ok(rawVisText.length < 220, `Expected compact ESP32-friendly response, got ${rawVisText.length} bytes`);
    const rawVis = JSON.parse(rawVisText);
    assert.strictEqual(rawVis.ok, true);
    assert.strictEqual(rawVis.bytes, fakeJpeg.length);
    assert.strictEqual(rawVis.sourceType, "sjcam-camera");
    assert.strictEqual(rawVis.sourceLabel, "sjcam-c300");
    assert.strictEqual(rawVis.state, undefined);

    const latestJpg = await fetch(`${pcUrl}/api/vision/latest.jpg`);
    assert.strictEqual(latestJpg.status, 200);
    assert.deepStrictEqual(Buffer.from(await latestJpg.arrayBuffer()), fakeJpeg);

    await collector.close();
  });

  it("runs KG Co-Pilot silently on small talk, surfaces KG-grounded pop-up, deduplicates repeats, and switches back by voice", async () => {
    kgQueries = [];
    copilotPrompts = [];

    // Voice command from Polly Call into KG Co-Pilot
    const sw = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Switch to co-pilot mode" }),
    }).then((r) => r.json());
    assert.strictEqual(sw.ok, true);

    await new Promise((r) => setTimeout(r, 120));
    let st = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st.workflows.activeId, "copilot");

    // Clear ready whisper so lenses are blank
    await fetch(`${ecUrl}/api/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clear: true }),
    });

    // Filler / small talk must stay silent
    nextCopilotReply = "SILENT";
    const f1 = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Yeah cool" }),
    }).then((r) => r.json());
    assert.strictEqual(f1.silent, true);
    assert.strictEqual(f1.reason, "filler_filtered");

    const s1 = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "That lunch spot down the street was pretty solid today" }),
    }).then((r) => r.json());
    assert.strictEqual(s1.silent, true);

    st = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st.activeScene.type, "blank");

    // Mention Zigbee2MQTT -> queries real mock KG server, passes KG context to LLM, pops up crisp card
    nextCopilotReply = "Zigbee2MQTT runs on node-1\n192.0.2.48:8081";
    const pop = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Wait where is our zigbee2mqtt broker running again?" }),
    }).then((r) => r.json());
    assert.strictEqual(pop.ok, true);
    assert.ok(kgQueries.length >= 1);
    assert.ok(copilotPrompts.some((p) => p.prompt.includes("node-1 (192.0.2.48:8081)")));
    assert.strictEqual(pop.sourceTag, "KG · Cluster");
    assert.ok(pop.scene.lines.every((l) => l.length <= 40));

    // Repeat identical fact -> dedupe suppresses spam
    const dup = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "And zigbee2mqtt is on poco?" }),
    }).then((r) => r.json());
    assert.strictEqual(dup.silent, true);
    assert.strictEqual(dup.reason, "duplicate_tip");

    // Voice switch back to Polly Call
    const back = await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Back to call mode" }),
    }).then((r) => r.json());
    assert.strictEqual(back.ok, true);
    assert.strictEqual(back.workflow.id, "call");

    st = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st.activeScene.source, "call:transcript");
  });

  it("ends the active Pocket Call cleanly on right-temple long press without auto-creating a replacement call", async () => {
    // Start a fresh active call with a turn
    const started = await fetch(`${ecUrl}/api/call/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Long Press E2E Call" }),
    }).then((r) => r.json());
    assert.strictEqual(started.ok, true);
    const activeCallId = started.state && started.state.callId;
    assert.ok(activeCallId, "Expected an active callId after startCall");

    await fetch(`${ecUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Quick status check before hanging up" }),
    });

    // Trigger right-temple long press via /api/hud/input
    const lp = await fetch(`${ecUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "long_press", eventSource: "glasses_r", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(lp.ok, true);
    assert.strictEqual(lp.action, "end_call_and_exit");
    assert.strictEqual(lp.exitApp, true);
    assert.strictEqual(lp.callEnded, true);
    assert.strictEqual(lp.callId, activeCallId);

    // Wait 150ms for SSE events to settle and confirm no spurious new active call was auto-created
    await new Promise((r) => setTimeout(r, 150));

    const pcCalls = await fetch(`${pcUrl}/api/calls`).then((r) => r.json());
    assert.strictEqual(pcCalls.ok, true);
    const endedCall = (pcCalls.calls || []).find((c) => c.id === activeCallId);
    assert.ok(endedCall, "Expected ended call to remain in Pocket Call history");
    assert.strictEqual(endedCall.status, "ended");
    assert.ok(!pcCalls.calls.some((c) => c.status !== "ended" && !c.endedAt && c.createdAt > endedCall.createdAt),
      "call_ended SSE must NOT auto-create a replacement active call");

    const ecState = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(ecState.activeScene.type, "blank");
    assert.strictEqual(ecState.call.callId, null);
  });

  it("toggles Polly pause/resume via left-temple tap end-to-end across Pocket Call, Even Caster, and SSE pause_dot", async () => {
    const collector = startSseCollector(`${ecUrl}/api/hud/stream`);
    await new Promise((r) => setTimeout(r, 80));

    const started = await fetch(`${ecUrl}/api/call/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Left Tap Pause E2E" }),
    }).then((r) => r.json());
    assert.strictEqual(started.ok, true);
    assert.strictEqual(started.state.listeningPaused, false);

    // Left-temple single tap -> pauses Polly & blanks HUD to pause_dot
    const tapPause = await fetch(`${ecUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", eventSource: "glasses_l", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(tapPause.ok, true);
    assert.strictEqual(tapPause.action, "toggle_pause");
    assert.strictEqual(tapPause.paused, true);

    await new Promise((r) => setTimeout(r, 100));

    const pcPaused = await fetch(`${pcUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(pcPaused.callState.listeningPaused, true);

    // Audio turn while paused via left-temple tap is dropped
    nextWhisperText = "This should be ignored while paused";
    const droppedAudio = await fetch(`${ecUrl}/api/voice/audio?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(droppedAudio.ok, false);
    assert.strictEqual(droppedAudio.dropped, true);
    assert.strictEqual(droppedAudio.reason, "listening_paused");

    // Left-temple single tap again -> resumes Polly & restores active transcript HUD
    const tapResume = await fetch(`${ecUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", eventSource: "glasses_l", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(tapResume.ok, true);
    assert.strictEqual(tapResume.action, "toggle_pause");
    assert.strictEqual(tapResume.paused, false);

    await new Promise((r) => setTimeout(r, 100));

    const pcResumed = await fetch(`${pcUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(pcResumed.callState.listeningPaused, false);

    const ecResumed = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(ecResumed.call.listeningPaused, false);
    assert.strictEqual(ecResumed.compiled.pauseIndicator, false);
    assert.strictEqual(ecResumed.activeScene.source, "call:transcript");

    assert.ok(
      collector.stateFrames.some(
        (f) => f.state.compiled && f.state.compiled.pauseIndicator === true && f.state.compiled.visual && f.state.compiled.visual.kind === "pause_dot"
      ),
      "Expected SSE state frame with pause_dot after left-temple tap"
    );

    await collector.close();
  });

  it("toggles paused listening and camera feed together on temple tap and voice pause/listen", async () => {
    const collector = startSseCollector(`${ecUrl}/api/hud/stream`);
    await new Promise((r) => setTimeout(r, 80));

    // Push a valid camera visual frame via /api/video/frame + stub startStream source using local mock Frigate
    const { spawnSync } = require("node:child_process");
    const py = [
      "import io, sys",
      "from PIL import Image",
      'im = Image.new("RGB", (160, 90), (20, 180, 100))',
      "buf = io.BytesIO()",
      'im.save(buf, format="JPEG", quality=85)',
      "sys.stdout.buffer.write(buf.getvalue())",
    ].join("\n");
    const sampleJpg = spawnSync("python3", ["-c", py], { encoding: null }).stdout;
    const mockFrigate = http.createServer((req, res) => {
      if (req.url === "/api/stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ cameras: { porch_cam: { camera_fps: 5 } } }));
      }
      if (req.url.includes("latest.jpg")) {
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(sampleJpg.length) });
        return res.end(sampleJpg);
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => mockFrigate.listen(0, "127.0.0.1", r));
    const camUrl = `http://127.0.0.1:${mockFrigate.address().port}/api/porch_cam/latest.jpg`;

    try {
      await fetch(`${ecUrl}/api/call/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Camera Temple Tap E2E" }),
      });

      const started = await fetch(`${ecUrl}/api/video/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: camUrl, title: "Porch Cam", streamType: "snapshot", intervalMs: 300 }),
      }).then((r) => r.json());
      assert.strictEqual(started.ok, true);

      // Right-temple tap pauses Polly on Pocket Call & parks camera into pause_dot
      const tapPause = await fetch(`${ecUrl}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "tap", eventSource: "glasses_r", fromGlasses: true }),
      }).then((r) => r.json());
      assert.strictEqual(tapPause.ok, true);
      assert.strictEqual(tapPause.action, "toggle_pause");
      assert.strictEqual(tapPause.paused, true);
      assert.strictEqual(tapPause.cameraPaused, true);

      await new Promise((r) => setTimeout(r, 100));
      const pcPaused = await fetch(`${pcUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(pcPaused.callState.listeningPaused, true);
      const ecPaused = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(ecPaused.video.paused, true);
      assert.strictEqual(ecPaused.compiled.pauseIndicator, true);

      // Audio turn while parked/paused is dropped
      nextWhisperText = "Should drop while camera paused";
      const dropped = await fetch(`${ecUrl}/api/voice/audio?rate=16000`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: Buffer.alloc(6400, 1),
      }).then((r) => r.json());
      assert.strictEqual(dropped.dropped, true);
      assert.strictEqual(dropped.reason, "listening_paused");

      // Next temple tap resumes Polly & snaps camera feed right back up
      const tapResume = await fetch(`${ecUrl}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "tap", eventSource: "glasses_r", fromGlasses: true }),
      }).then((r) => r.json());
      assert.strictEqual(tapResume.ok, true);
      assert.strictEqual(tapResume.paused, false);
      assert.strictEqual(tapResume.cameraPaused, false);

      await new Promise((r) => setTimeout(r, 120));
      const pcResumed = await fetch(`${pcUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(pcResumed.callState.listeningPaused, false);
      const ecResumed = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(ecResumed.video.paused, false);
      assert.strictEqual(ecResumed.compiled.pauseIndicator, false);
      assert.strictEqual(ecResumed.activeScene.type, "visual");

      // Voice "Polly, pause" parks the active camera and "Polly, listen" snaps it back up
      await fetch(`${ecUrl}/api/voice/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Polly, pause" }),
      });
      await new Promise((r) => setTimeout(r, 150));
      const ecVoicePaused = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(ecVoicePaused.call.listeningPaused, true);
      assert.strictEqual(ecVoicePaused.video.paused, true);
      assert.strictEqual(ecVoicePaused.compiled.pauseIndicator, true);

      await fetch(`${ecUrl}/api/voice/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Polly, listen" }),
      });
      await new Promise((r) => setTimeout(r, 150));
      const ecVoiceResumed = await fetch(`${ecUrl}/api/state`).then((r) => r.json());
      assert.strictEqual(ecVoiceResumed.call.listeningPaused, false);
      assert.strictEqual(ecVoiceResumed.video.paused, false);
      assert.strictEqual(ecVoiceResumed.compiled.pauseIndicator, false);
      assert.strictEqual(ecVoiceResumed.activeScene.type, "visual");

      assert.ok(
        collector.stateFrames.some(
          (f) => f.state.video && f.state.video.paused === true && f.state.compiled && f.state.compiled.pauseIndicator === true
        ),
        "Expected SSE frame showing parked camera pause_dot"
      );

      await fetch(`${ecUrl}/api/video/stop`, { method: "POST", body: "{}" });
    } finally {
      await collector.close();
      mockFrigate.closeAllConnections?.();
      await new Promise((r) => mockFrigate.close(r));
    }
  });
});

describe("G2 HUD wake on glasses (re)connect", () => {
  it("wakes a faded HUD only when the glasses stream connects with wake=1", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-wake-"));
    const app = createEvenCasterApp({
      port: 0,
      dataDir: dir,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      idleTimeoutSec: 0.1,
      idleFadeStepMs: 30,
    });
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}${info.basePath}`;
    try {
      app.store.noteActivity("seed");
      app.store.pushScene({ type: "card", title: "T", lines: ["x"] });
      const deadline = Date.now() + 3000;
      while (!app.store.getSnapshot().idleFaded && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(app.store.getSnapshot().idleFaded, true, "precondition: HUD faded");

      let ac = new AbortController();
      await fetch(`${base}/api/hud/stream`, { signal: ac.signal });
      ac.abort();
      assert.equal(app.store.getSnapshot().idleFaded, true, "plain mirror connect must not wake");

      ac = new AbortController();
      await fetch(`${base}/api/hud/stream?wake=1`, { signal: ac.signal });
      ac.abort();
      assert.equal(app.store.getSnapshot().idleFaded, false, "glasses connect must wake");
    } finally {
      await app.stop();
    }
  });
});

describe("G2 reopen after long-press exit", () => {
  it("restores a non-blank HUD when the glasses reconnect after exit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-reopen-"));
    const app = createEvenCasterApp({
      port: 0,
      dataDir: dir,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      idleTimeoutSec: 0,
    });
    const info = await app.start();
    const base = `http://127.0.0.1:${info.port}${info.basePath}`;
    try {
      await fetch(`${base}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "long_press", eventSource: "glasses_r", fromGlasses: true }),
      });
      assert.equal(app.store.getSnapshot().activeScene.type, "blank", "precondition: blank after exit");
      const ac = new AbortController();
      await fetch(`${base}/api/hud/stream?wake=1`, { signal: ac.signal });
      ac.abort();
      assert.notEqual(app.store.getSnapshot().activeScene.type, "blank", "reopen must not leave a blank HUD");
    } finally {
      await app.stop();
    }
  });
});
