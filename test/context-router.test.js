"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createHudStore } = require("../lib/hud-store");
const { createEvenAiGateway } = require("../lib/even-ai-gateway");
const { createAgyHudBridge } = require("../lib/agy-hud-bridge");
const { createAgyComms } = require("../lib/agy-comms");

function createMockRes() {
  const chunks = [];
  let statusCode = 200;
  let headers = {};
  let resolveEnd;
  const donePromise = new Promise((r) => {
    resolveEnd = r;
  });
  return {
    writableEnded: false,
    destroyed: false,
    writeHead: (code, hdrs) => {
      statusCode = code;
      headers = hdrs || {};
    },
    write: (data) => chunks.push(String(data)),
    end: (data) => {
      if (data) chunks.push(String(data));
      resolveEnd();
    },
    on: () => {},
    removeListener: () => {},
    donePromise,
    getStatus: () => statusCode,
    getHeaders: () => headers,
    getBody: () => chunks.join(""),
  };
}

test("even-ai-gateway supports follow_active mode, voice handoff commands, and /api/ai/route", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ec-ctx-gw-"));
  const store = createHudStore({ dataDir: tmpDir });
  const routerCalls = [];
  const handoffCalls = [];

  const gw = createEvenAiGateway({
    clusterAgentUrl: "http://127.0.0.1:8080",
    store,
    fetchFn: async (url, init) => {
      const u = String(url);
      if (u.includes("/api/agy/models")) {
        return new Response(JSON.stringify({ ok: true, models: [{ id: "gemini-pro-orchestrator-neon" }] }), { status: 200 });
      }
      if (u.includes("/api/ai/active-thread")) {
        return new Response(
          JSON.stringify({ ok: true, activeThreadId: "thr_9", thread: { threadId: "thr_9", title: "Pocket Call Thread" } }),
          { status: 200 }
        );
      }
      if (u.includes("/api/ai/threads/thr_9/handoff")) {
        handoffCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, mode: "attach" }), { status: 200 });
      }
      if (u.endsWith("/api/ai/route")) {
        routerCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, threadId: "thr_9", runId: "run_g2_1", sessionId: "agy-9" }), {
          status: 202,
        });
      }
      if (u.includes("/api/ai/stream/run_g2_1")) {
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          start(c) {
            c.enqueue(enc.encode('data: {"type":"delta","text":"Plain glasses answer."}\n\n'));
            c.enqueue(enc.encode('data: {"type":"done","message":{"text":"Plain glasses answer."}}\n\n'));
            c.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    // Voice command: follow active thread
    const resCmd = createMockRes();
    await gw.handleChatCompletions(
      { url: "/v1/chat/completions", headers: {} },
      resCmd,
      { messages: [{ role: "user", content: "continue from pocket call" }], stream: false }
    );
    await resCmd.donePromise;
    assert.equal(store.getEvenAiConfig().sessionMode, "follow_active");
    assert.match(resCmd.getBody(), /Following active AI thread/);

    // Voice command: hand off to e-paper
    const resHandoff = createMockRes();
    await gw.handleChatCompletions(
      { url: "/v1/chat/completions", headers: {} },
      resHandoff,
      { messages: [{ role: "user", content: "send to e-paper" }], stream: false }
    );
    await resHandoff.donePromise;
    assert.equal(handoffCalls[0].targetSurface, "esp-epaper");

    // Normal routed chat turn
    const resTurn = createMockRes();
    await gw.handleChatCompletions(
      { url: "/v1/chat/completions", headers: {} },
      resTurn,
      { messages: [{ role: "user", content: "What did we decide?" }], stream: false }
    );
    await resTurn.donePromise;
    assert.equal(routerCalls[0].source.surface, "even-ai");
    assert.equal(routerCalls[0].routing.sessionPolicy, "follow_active");
    assert.equal(routerCalls[0].outputContract.format, "glasses_plain");
    assert.match(resTurn.getBody(), /Plain glasses answer/);
  } finally {
    store.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("agy-hud-bridge routes HUD prompts via /api/ai/route and agy-comms reacts to MQTT thread events", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ec-ctx-hud-"));
  const store = createHudStore({ dataDir: tmpDir });
  const hudRoutes = [];
  const subscribed = new Map();
  const fakeBus = {
    subscribe: (topic, fn) => subscribed.set(topic, fn),
  };

  try {
    const comms = createAgyComms({
      clusterAgentUrl: "http://127.0.0.1:8080",
      store,
      bus: fakeBus,
      disablePollers: true,
    });
    assert.ok(subscribed.has("pocketcloud/v1/ai/threads/+/events"));

    // Simulate MQTT handoff event
    const handler = subscribed.get("pocketcloud/v1/ai/threads/+/events");
    handler({
      json: {
        type: "handoff",
        threadId: "thr_55",
        targetSurface: "even-hud",
        title: "Router Sync",
        capsulePreview: "Summary line 1\nSummary line 2",
      },
    });
    const snap1 = store.getSnapshot();
    assert.equal(snap1.activeToast.title, "Handoff -> even-hud");
    assert.equal(snap1.activeScene.source, "comms:thread:thr_55");

    const bridge = createAgyHudBridge({
      store,
      actionRunner: { handleInput: async () => ({}), loadPreset: async () => ({}) },
      clusterAgentUrl: "http://127.0.0.1:8080",
      fetchFn: async (url, init) => {
        const u = String(url);
        if (u.includes("/api/agy/voice-command")) {
          return new Response(JSON.stringify({ ok: true, matched: false }), { status: 200 });
        }
        if (u.endsWith("/api/ai/route")) {
          hudRoutes.push(JSON.parse(init.body));
          return new Response(JSON.stringify({ ok: true, runId: "run_hud_1", sessionId: "agy-hud-1" }), { status: 202 });
        }
        if (u.includes("/api/ai/stream/run_hud_1")) {
          const enc = new TextEncoder();
          const stream = new ReadableStream({
            start(c) {
              c.enqueue(enc.encode('data: {"type":"done","sessionId":"agy-hud-1","message":{"text":"HUD Card Line 1"}}\n\n'));
              c.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response("{}", { status: 404 });
      },
    });

    const out = await bridge.askPrompt("Summarize system health");
    assert.equal(out.ok, true);
    assert.equal(hudRoutes[0].source.surface, "even-hud");
    assert.equal(hudRoutes[0].outputContract.format, "glasses_hud");
    await new Promise((r) => setTimeout(r, 30));
    assert.match(store.getSnapshot().activeScene.lines.join("\n"), /HUD Card Line 1/);

    comms.stopPolling();
  } finally {
    store.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
