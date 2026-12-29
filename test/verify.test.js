"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { describe, it, before, after } = require("node:test");

const { createEvenCasterApp } = require("../server");
const { compileScene, wrapLines, MAX_LINE_CHARS } = require("../lib/hud-compiler");
const { matchFastIntent } = require("../lib/agy-hud-bridge");
const { formatForGlasses, resolveTargetModel } = require("../lib/even-ai-gateway");
const { distillTranscriptWithLocalAi } = require("../lib/palace-distiller");

function validateSdkContainer(sdkContainer) {
  assert.ok(sdkContainer && typeof sdkContainer === "object");
  assert.ok(sdkContainer.containerTotalNum >= 1 && sdkContainer.containerTotalNum <= 12);
  const allContainers = [
    ...(sdkContainer.textObject || []),
    ...(sdkContainer.listObject || []),
    ...(sdkContainer.imageObject || []),
  ];
  const captureCount = allContainers.filter((c) => c.isEventCapture === 1).length;
  assert.strictEqual(captureCount, 1, "Expected exactly one container with isEventCapture=1");
  const ids = allContainers.map((c) => c.containerID);
  assert.strictEqual(new Set(ids).size, ids.length, "Container IDs must be unique");
  if (sdkContainer.menuObject !== undefined) {
    assert.fail("Expected zero menuObject on pure floating G2 HUD containers");
  }
}

describe("apps/even-caster verification suite", () => {
  let app;
  let baseUrl;
  let tmpDir;
  let clusterDir;
  let homeCalls = [];
  let whisperCalls = [];
  let agyChatCalls = [];
  let nextWhisperText = "show my test checklist";
  let nextAgyReply = "Mock checklist ready:\nItem Alpha\nItem Beta";
  let nextStreamDeltas = null;
  let nextStreamDelayMs = 0;
  let mockSess1Running = false;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-test-"));
    clusterDir = path.join(tmpDir, "cluster");
    fs.mkdirSync(clusterDir, { recursive: true });
    fs.writeFileSync(
      path.join(clusterDir, "remote-config.json"),
      JSON.stringify({ handle: "demo-cluster", domain: "example.com" })
    );

    const mockFetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.endsWith("/api/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            leader: "test-leader",
            powerW: 12.4,
            nodes: [{ id: "n1", online: true }, { id: "n2", online: true }],
            guardian: { mode: "auto", mood: "ok" },
          }),
        };
      }
      if (u.includes("/api/overview")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            rooms: [{ id: "office", name: "Office", lights: [{ id: "l1", on: false }] }],
          }),
        };
      }
      if (u.includes("/home-hub/api/")) {
        homeCalls.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (u.includes("/api/agy/voice-command")) {
        const parsed = opts.body ? JSON.parse(opts.body) : {};
        if (String(parsed.text || "").toLowerCase().includes("turn off kitchen lights")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, matched: true, summary: "Turned off kitchen lights." }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, matched: false }) };
      }
      if (u.includes("/api/agy/models")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            defaultModel: "gemini-pro-orchestrator-neon",
            models: [
              { id: "gemini-pro-orchestrator-neon", label: "Gemini Pro" },
              { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
              { id: "gemini-flash", label: "Gemini Flash" },
            ],
          }),
        };
      }
      if (u.includes("/api/agy/whisper")) {
        whisperCalls.push({ url: u, size: opts.body ? opts.body.length : 0 });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, transcript: nextWhisperText, whisperMs: 90 }),
        };
      }
      if (u.match(/\/api\/agy\/sessions\/[^/?]+/)) {
        if (u.includes("sess_1")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              session: {
                id: "sess_1",
                title: "Cluster Battery Check",
                runStatus: mockSess1Running ? "running" : "done",
                status: mockSess1Running ? "running" : "done",
              },
              messages: mockSess1Running
                ? [{ role: "user", text: "Check cluster battery levels" }]
                : [
                    { role: "user", text: "Check cluster battery levels" },
                    { role: "assistant", status: "done", text: "Mock checklist ready:\nItem Alpha\nItem Beta" },
                  ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            session: { id: "sess_live_1", title: "Kitchen Light Automations", status: "done" },
            messages: [
              { role: "user", text: "Check kitchen lights" },
              { role: "assistant", text: "Kitchen lights are online and ready for dusk scene." },
            ],
          }),
        };
      }
      if (u.includes("/api/agy/sessions")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sessions: [
              {
                id: "sess_live_1",
                title: "Kitchen Light Automations",
                status: "done",
                running: false,
                needsInput: false,
                updatedAt: new Date().toISOString(),
              },
            ],
          }),
        };
      }
      if (u.includes("/api/agy/chat")) {
        agyChatCalls.push(opts.body ? JSON.parse(opts.body) : null);
        return {
          ok: true,
          status: 202,
          json: async () => ({ ok: true, runId: "run_mock_1", sessionId: "sess_1" }),
        };
      }
      if (u.includes("/api/agy/stream/")) {
        const replySnapshot = nextAgyReply;
        const deltasSnapshot = Array.isArray(nextStreamDeltas) ? nextStreamDeltas.slice() : null;
        const delayMs = nextStreamDelayMs;
        let timer = null;
        const sseBody = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            const emit = () => {
              try {
                if (deltasSnapshot) {
                  for (const d of deltasSnapshot) {
                    controller.enqueue(enc.encode(`event: delta\ndata: ${JSON.stringify({ type: "delta", text: d })}\n\n`));
                  }
                }
                controller.enqueue(
                  enc.encode(
                    `event: done\ndata: ${JSON.stringify({
                      type: "done",
                      runId: "run_mock_1",
                      sessionId: "sess_1",
                      message: { text: replySnapshot },
                    })}\n\n`
                  )
                );
                controller.close();
              } catch {}
            };
            if (delayMs > 0) {
              timer = setTimeout(emit, delayMs);
              if (typeof timer.unref === "function") timer.unref();
            } else {
              emit();
            }
          },
          cancel() {
            if (timer) clearTimeout(timer);
          },
        });
        return { ok: true, status: 200, body: sseBody };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    app = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      dataDir: path.join(tmpDir, "data"),
      clusterDir,
      fetchFn: mockFetch,
    });
    const info = await app.start();
    baseUrl = `http://127.0.0.1:${info.port}${info.basePath}`;
  });

  after(async () => {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves health, pairing QR SVGs, static HTML, shared-ui, and vendored Even Hub SDK", async () => {
    const h = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.strictEqual(h.ok, true);
    assert.strictEqual(h.app, "even-caster");
    assert.strictEqual(h.defaultModel, "gemini-helium-medium");

    const pair = await fetch(`${baseUrl}/api/pairing`).then((r) => r.json());
    assert.strictEqual(pair.ok, true);
    assert.strictEqual(pair.publicUrl, "https://demo-cluster.example.com/even-caster/?glasses=1");
    assert.strictEqual(pair.evenAiPublicBaseUrl, "https://demo-cluster.example.com/even-caster/api/v1");
    assert.strictEqual(pair.evenAiLanBaseUrl, "http://pocket-cloud.local:8080/even-caster/api/v1");
    assert.strictEqual(pair.evenAiModel, "pocket-cloud-agy");
    assert.ok(pair.qrSvgPrimary.includes("<svg"));
    assert.ok(pair.qrSvgLan.includes("<svg"));

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("./shared-ui/tokens.css"));
    assert.ok(html.includes("./shared-ui/dom.js"));
    assert.ok(html.includes("<h1>Even Caster</h1>"));

    const tokRes = await fetch(`${baseUrl}/shared-ui/tokens.css`);
    assert.strictEqual(tokRes.status, 200);
    const sdkRes = await fetch(`${baseUrl}/vendor/even-hub-sdk.mjs`);
    assert.strictEqual(sdkRes.status, 200);
  });

  it("boots into Polly Pocket Call transcript mode, opens Tools Menu via item 5, and defaults Scribe mic to G2 glasses", async () => {
    const bootState = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(bootState.activeScene.type, "card");
    assert.strictEqual(bootState.activeScene.source, "call:transcript");
    assert.strictEqual(bootState.call.audioEnabled, false);
    assert.strictEqual(bootState.scribe.micSource, "glasses");
    assert.strictEqual(bootState.scribe.active, false);

    // Menu item 5 opens the Tools / Home Menu
    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "menu_click", itemId: 5 }),
    });
    const stMenu = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stMenu.activeScene.source, "preset:home-menu");
    assert.ok(stMenu.activeScene.items.some((it) => it.id === "nav_palace"));
    assert.ok(stMenu.activeScene.items.some((it) => it.id === "nav_scribe"));
    assert.ok(stMenu.activeScene.items.some((it) => it.id === "nav_comms"));

    // Return to transcript via menu item 1
    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "menu_click", itemId: 1 }),
    });
    const stBack = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stBack.activeScene.source, "call:transcript");

    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "home-menu" }),
    });
  });

  it("compiles all HUD scene types cleanly with wrapping <= 40 chars and valid SDK containers", () => {
    const wrapped = wrapLines(["This is a deliberately very long single line that must wrap cleanly under forty columns."]);
    assert.ok(wrapped.length >= 2);
    for (const w of wrapped) {
      assert.ok(w.length <= MAX_LINE_CHARS, `Line exceeded ${MAX_LINE_CHARS}: ${w}`);
    }

    const types = [
      { type: "card", title: "Card", lines: ["Line 1", "Line 2"] },
      { type: "list", title: "List", items: [{ id: "a", label: "First" }, { id: "b", label: "Second" }] },
      { type: "stepper", title: "Stepper", steps: [{ title: "One", text: "Do step one", timerSec: 15 }] },
      { type: "table", title: "Pins", columns: ["Pin", "Fn"], rows: [["10", "CS"], ["11", "MOSI"]] },
      { type: "visual", title: "Cam", lines: ["Front Door"], imageData: [0, 15, 128, 255], imageWidth: 160, imageHeight: 120 },
      { type: "blank", title: "" },
    ];
    for (const s of types) {
      const compiled = compileScene({ activeScene: { ...s, id: "t1", page: 0, selectedIndex: 0 }, profile: "personal" });
      validateSdkContainer(compiled.sdkContainer);
    }
  });

  it("handles scene history stack, pinning, toast overlay, and work-mode focus gating", async () => {
    await fetch(`${baseUrl}/api/hud/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "card", title: "First Scene", lines: ["Alpha"] }),
    });
    await fetch(`${baseUrl}/api/hud/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "card", title: "Second Scene", lines: ["Beta"], pin: true }),
    });

    const st1 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st1.activeScene.title, "Second Scene");
    assert.strictEqual(st1.activeScene.pinned, true);

    // Clear without force respects pin
    const clrBlocked = await fetch(`${baseUrl}/api/hud/clear`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    }).then((r) => r.json());
    assert.strictEqual(clrBlocked.cleared, false);

    // Go back restores First Scene
    const back = await fetch(`${baseUrl}/api/hud/back`, { method: "POST" }).then((r) => r.json());
    assert.strictEqual(back.restored, true);
    assert.strictEqual(back.scene.title, "First Scene");

    // Work profile suppresses normal toasts but allows high-priority toasts
    await fetch(`${baseUrl}/api/hud/profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: "work" }),
    });
    const muted = await fetch(`${baseUrl}/api/hud/toast`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Motion", body: "Driveway", priority: "normal" }),
    }).then((r) => r.json());
    assert.strictEqual(muted.shown, false);
    assert.strictEqual(muted.muted, true);

    const high = await fetch(`${baseUrl}/api/hud/toast`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Doorbell", body: "Person at door", priority: "high" }),
    }).then((r) => r.json());
    assert.strictEqual(high.shown, true);

    // Tap dismisses toast
    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap" }),
    });
    await fetch(`${baseUrl}/api/hud/profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: "personal" }),
    });
  });

  it("supports checklist toggling and two-tap confirmation gate for physical home actions", async () => {
    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "checklist-demo" }),
    });
    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "list_select", index: 1 }),
    });
    const stCheck = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stCheck.activeScene.items[1].checked, true);

    // Load home controls and test 2-tap gate on Lock All Doors
    homeCalls = [];
    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "home" }),
    });
    const stHome = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const lockIdx = stHome.activeScene.items.findIndex((it) => it.id === "home_lock_all");
    assert.ok(lockIdx >= 0);

    // First tap arms confirmation without calling home-hub
    const firstTap = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "list_select", index: lockIdx }),
    }).then((r) => r.json());
    assert.strictEqual(firstTap.confirmArmed, true);
    assert.strictEqual(homeCalls.length, 0);

    // Second tap executes lock-all
    const secondTap = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "list_select", index: lockIdx }),
    }).then((r) => r.json());
    assert.strictEqual(secondTap.ok, true);
    assert.strictEqual(homeCalls.length, 1);
    assert.ok(homeCalls[0].url.includes("/api/locks/lock-all"));
  });

  it("handles Tier 1 fast intents and Tier 2 Whisper + AGY fallback card rendering", async () => {
    const fast = matchFastIntent("Clear HUD");
    assert.deepStrictEqual(fast, { kind: "clear" });

    const askFast = await fetch(`${baseUrl}/api/hud/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "clear" }),
    }).then((r) => r.json());
    assert.strictEqual(askFast.fastPath, true);
    assert.strictEqual(askFast.cleared, true);

    // Voice PCM -> Whisper -> AGY stream -> fallback card
    const pcm = Buffer.alloc(6400, 1);
    const voiceRes = await fetch(`${baseUrl}/api/hud/voice?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: pcm,
    }).then((r) => r.json());
    assert.strictEqual(voiceRes.ok, true);
    assert.strictEqual(voiceRes.transcript, "show my test checklist");
    assert.strictEqual(whisperCalls.length, 1);
    assert.strictEqual(agyChatCalls.length, 1);

    // Give background stream watcher a brief moment to push fallback card
    await new Promise((r) => setTimeout(r, 150));
    const st = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st.activeScene.type, "card");
    assert.ok(st.activeScene.lines.some((l) => l.includes("Item Alpha")));
    assert.strictEqual(st.agySessionId, "sess_1");

    // Follow-up reuses conversational agySessionId and resets on "new chat"
    await fetch(`${baseUrl}/api/hud/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Make it shorter" }),
    });
    assert.strictEqual(agyChatCalls[agyChatCalls.length - 1].sessionId, "sess_1");

    const resetRes = await fetch(`${baseUrl}/api/hud/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "new chat" }),
    }).then((r) => r.json());
    assert.strictEqual(resetRes.fastPath, true);
    const stAfterReset = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stAfterReset.agySessionId, null);
  });

  it("supports Waymark Mental Palace memory capture, graph export, Day Recap, and Scribe distillation", async () => {
    const savedRes = await fetch(`${baseUrl}/api/palace/memory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Kitchen Espresso Grinder Calibration",
        category: "Fact",
        content: "Dial set to 14 clicks in kitchen for light roast",
        tags: ["kitchen", "coffee"],
      }),
    }).then((r) => r.json());
    assert.strictEqual(savedRes.ok, true);
    assert.ok(savedRes.memory && savedRes.memory.id);

    const palaceRes = await fetch(`${baseUrl}/api/palace`).then((r) => r.json());
    assert.strictEqual(palaceRes.ok, true);
    assert.ok(palaceRes.memories.some((m) => m.title.includes("Grinder Calibration")));

    const graphRes = await fetch(`${baseUrl}/api/palace/graph`).then((r) => r.json());
    assert.strictEqual(graphRes.ok, true);
    assert.ok(Array.isArray(graphRes.days) && graphRes.days.length >= 1);
    assert.ok(Array.isArray(graphRes.topics) && graphRes.topics.some((t) => t.slug === "coffee"));

    const toggleOn = await fetch(`${baseUrl}/api/scribe/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: true }),
    }).then((r) => r.json());
    assert.strictEqual(toggleOn.ok, true);
    assert.strictEqual(toggleOn.scribe.active, true);
    assert.strictEqual(toggleOn.scribe.micSource, "glasses");

    // Noise/filler is dropped cleanly at both STT and Distiller layers
    nextWhisperText = "[BLANK_AUDIO]";
    const blankRes = await fetch(`${baseUrl}/api/scribe/chunk?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(blankRes.ok, false);

    nextWhisperText = "Okay";
    const fillerRes = await fetch(`${baseUrl}/api/scribe/chunk?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(fillerRes.ok, true);
    assert.strictEqual(fillerRes.kept, false);
    assert.strictEqual(fillerRes.reason, "noise-or-filler");

    // Real commitment is distilled and kept, recalling matching kitchen/coffee memory if overlapping
    nextWhisperText = "Remember to clean the kitchen espresso grinder before dinner tonight";
    const keepRes = await fetch(`${baseUrl}/api/scribe/chunk?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(keepRes.ok, true);
    assert.strictEqual(keepRes.kept, true);
    assert.strictEqual(keepRes.memory.category, "Commitment");
    assert.ok(keepRes.recall && keepRes.recall.title.includes("Recall"));

    const recapRes = await fetch(`${baseUrl}/api/palace/recap`, { method: "POST" }).then((r) => r.json());
    assert.strictEqual(recapRes.ok, true);
    assert.strictEqual(recapRes.scene.type, "card");

    // Reset default whisper transcript
    nextWhisperText = "show my test checklist";
  });

  it("supports live AGY Comms sessions and deliberate Confirm/Cancel voice task dispatch", async () => {
    const sessRes = await fetch(`${baseUrl}/api/comms/sessions`).then((r) => r.json());
    assert.strictEqual(sessRes.ok, true);
    assert.ok(sessRes.sessions.some((s) => s.id === "sess_live_1"));

    const chatsBefore = agyChatCalls.length;
    nextWhisperText = "Check cluster battery levels across all Android nodes";
    const capRes = await fetch(`${baseUrl}/api/voice/capture?mode=agy_new&rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());

    assert.strictEqual(capRes.ok, true);
    assert.strictEqual(capRes.confirmRequired, true);
    assert.strictEqual(capRes.scene.type, "list");
    assert.strictEqual(capRes.scene.source, "comms:confirm");
    assert.strictEqual(agyChatCalls.length, chatsBefore, "Should NOT dispatch AGY before user confirms");

    // Tap index 0 ("Send: ...") to confirm dispatch
    const confirmTap = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "list_select", index: 0 }),
    }).then((r) => r.json());
    assert.strictEqual(confirmTap.ok, true);
    assert.strictEqual(confirmTap.dispatched, true);
    assert.strictEqual(agyChatCalls.length, chatsBefore + 1);
    assert.strictEqual(agyChatCalls[agyChatCalls.length - 1].model, "gemini-helium-medium");
    assert.ok(agyChatCalls[agyChatCalls.length - 1].prompt.includes("cluster battery levels"));

    // Confirming opens the live session card and SSE stream updates it with AGY's response
    await new Promise((r) => setTimeout(r, 120));
    const stAfterComms = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stAfterComms.activeScene.source, "comms:session:sess_1");
    assert.ok(stAfterComms.activeScene.lines.some((l) => l.includes("Item Alpha")));

    nextWhisperText = "show my test checklist";
  });

  it("uses the conversation model (helium-medium) by default, supports unlimited ramble chunking, screen-off toggle, and compact HUD mode", async () => {
    // 1. Direct /api/hud/ask uses gemini-helium-medium (conversation model; workers stay on orchestrator-neon)
    const askBefore = agyChatCalls.length;
    await fetch(`${baseUrl}/api/hud/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "Summarize today's energy usage" }),
    });
    assert.strictEqual(agyChatCalls.length, askBefore + 1);
    assert.strictEqual(agyChatCalls[agyChatCalls.length - 1].model, "gemini-helium-medium");

    // 2. Streaming voice chunk endpoint handles speech and silent pauses gracefully
    nextWhisperText = "first part of a long ramble";
    const chunkRes = await fetch(`${baseUrl}/api/voice/chunk?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(chunkRes.ok, true);
    assert.strictEqual(chunkRes.transcript, "first part of a long ramble");

    nextWhisperText = "[BLANK_AUDIO]";
    const silentChunk = await fetch(`${baseUrl}/api/voice/chunk?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(silentChunk.ok, true);
    assert.strictEqual(silentChunk.silent, true);
    assert.strictEqual(silentChunk.transcript, "");

    // Stitched multi-chunk transcript JSON accepted by /api/voice/capture
    const stitched = await fetch(`${baseUrl}/api/voice/capture`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "agy_new",
        transcript: "first part of a long ramble and second part of the thought",
      }),
    }).then((r) => r.json());
    assert.strictEqual(stitched.ok, true);
    assert.strictEqual(stitched.confirmRequired, true);
    assert.ok(stitched.transcript.includes("second part"));

    // 3. Default displayMode is full, can toggle to compact and back
    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "home-menu" }),
    });
    const stFull = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stFull.displayMode, "full");
    assert.strictEqual(stFull.compiled.displayMode, "full");
    assert.strictEqual(stFull.compiled.footer, "");
    validateSdkContainer(stFull.compiled.sdkContainer);

    const compactRes = await fetch(`${baseUrl}/api/hud/display-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "compact" }),
    }).then((r) => r.json());
    assert.strictEqual(compactRes.ok, true);
    assert.strictEqual(compactRes.displayMode, "compact");
    validateSdkContainer(compactRes.compiled.sdkContainer);

    await fetch(`${baseUrl}/api/hud/display-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "full" }),
    });

    // 4. Screen Off keeps app running, blanks lenses even on toast, and tap wakes cleanly
    const offRes = await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: true }),
    }).then((r) => r.json());
    assert.strictEqual(offRes.ok, true);
    assert.strictEqual(offRes.screenOff, true);
    assert.strictEqual(offRes.compiled.isBlank, true);
    assert.strictEqual(offRes.compiled.screenOff, true);
    assert.strictEqual(offRes.compiled.sdkContainer.textObject[0].content, "");
    validateSdkContainer(offRes.compiled.sdkContainer);

    // Toast pushed while screenOff stays dark on lenses
    await fetch(`${baseUrl}/api/hud/toast`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Background", body: "Silent while dark", priority: "high" }),
    });
    const stWhileDark = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stWhileDark.screenOff, true);
    assert.strictEqual(stWhileDark.compiled.isBlank, true);
    assert.strictEqual(stWhileDark.compiled.sdkContainer.textObject[0].content, "");

    // Tap wakes screen without executing list item
    const wakeRes = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap" }),
    }).then((r) => r.json());
    assert.strictEqual(wakeRes.ok, true);
    assert.strictEqual(wakeRes.wokeScreen, true);
    assert.strictEqual(wakeRes.screenOff, false);
    assert.strictEqual(wakeRes.scene.source, "preset:home-menu");

    // Menu item 6 toggles screen off, and double_tap on home-menu also turns screen off
    const menuOff = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "menu_click", itemId: 6 }),
    }).then((r) => r.json());
    assert.strictEqual(menuOff.screenOff, true);

    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap" }),
    });
    const dblOff = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "double_tap" }),
    }).then((r) => r.json());
    assert.strictEqual(dblOff.screenOff, true);

    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: false }),
    });

    // 5. pollOnce updates active running comms card when session finishes
    mockSess1Running = true;
    await fetch(`${baseUrl}/api/comms/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "sess_1" }),
    });
    const stRunning = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stRunning.activeScene.source, "comms:session:sess_1");
    assert.ok(stRunning.activeScene.lines[0].includes("AGY is actively working"));

    mockSess1Running = false;
    await app.agyComms.pollOnce();
    const stDone = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stDone.activeScene.source, "comms:session:sess_1");
    assert.ok(stDone.activeScene.lines.some((l) => l.includes("Item Alpha")));

    nextWhisperText = "show my test checklist";
  });

  it("streams live state updates over SSE", async () => {
    const ac = new AbortController();
    const res = await fetch(`${baseUrl}/api/hud/stream`, { signal: ac.signal });
    assert.strictEqual(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    const txt = decoder.decode(first.value);
    assert.ok(txt.includes("event: state"));
    ac.abort();
  });

  it("exposes OpenAI-compatible Even AI Custom Agent endpoints backed by Pocket Cloud AGY", async () => {
    assert.strictEqual(
      formatForGlasses("### Heading\n**Bold** and `code` with snake_case_id\n* Bullet 1\n```\nline\n```"),
      "Heading\nBold and code with snake_case_id\n- Bullet 1\nline"
    );
    assert.strictEqual(
      resolveTargetModel(
        "pocket-cloud-fast",
        [{ id: "gemini-4-neon-high" }, { id: "gemini-4-neon-low" }],
        "gemini-pro-orchestrator-neon"
      ),
      "gemini-4-neon-low"
    );
    assert.strictEqual(
      resolveTargetModel("pocket-cloud-fast", [], "gemini-pro-orchestrator-neon"),
      "gemini-pro-orchestrator-neon"
    );
    assert.strictEqual(
      resolveTargetModel(
        "pocket-cloud-fast",
        [{ id: "gemini-flash" }, { id: "gemini-4-neon-low" }],
        "gemini-pro-orchestrator-neon"
      ),
      "gemini-flash"
    );
    assert.strictEqual(
      resolveTargetModel("openclaw", [{ id: "gemini-4-neon-low" }], "gemini-pro-orchestrator-neon"),
      "gemini-4-neon-low"
    );
    assert.strictEqual(
      resolveTargetModel(
        "pocket-cloud-agy",
        [{ id: "gemini-pro-orchestrator-neon" }, { id: "gemini-4-neon-low" }],
        "gemini-pro-orchestrator-neon"
      ),
      "gemini-pro-orchestrator-neon"
    );
    assert.strictEqual(
      resolveTargetModel(
        "openclaw",
        [{ id: "gemini-pro-orchestrator-neon" }, { id: "gemini-4-neon-low" }],
        "gemini-pro-orchestrator-neon"
      ),
      "gemini-pro-orchestrator-neon"
    );
    assert.strictEqual(
      resolveTargetModel("pocket-cloud-agy", [{ id: "gemini-4-neon-low" }], "gemini-4-neon-low"),
      "gemini-4-neon-low"
    );

    // 1. /api/v1/models and /api/models expose pocket-cloud-agy, pocket-cloud-fast, and live AGY models
    const m1 = await fetch(`${baseUrl}/api/v1/models`).then((r) => r.json());
    assert.strictEqual(m1.object, "list");
    const modelIds = m1.data.map((m) => m.id);
    assert.ok(modelIds.includes("pocket-cloud-agy"));
    assert.ok(modelIds.includes("pocket-cloud-fast"));
    assert.ok(modelIds.includes("gemini-flash"));

    const m2 = await fetch(`${baseUrl}/api/models`).then((r) => r.json());
    assert.strictEqual(m2.object, "list");

    const m3 = await fetch(`${baseUrl}/api/v1/v1/models`).then((r) => r.json());
    assert.strictEqual(m3.object, "list");
    assert.ok(m3.data.some((m) => m.id === "pocket-cloud-agy"));

    const mRoot = await fetch(`${baseUrl}/api/v1`).then((r) => r.json());
    assert.strictEqual(mRoot.object, "list");
    assert.ok(mRoot.data.some((m) => m.id === "pocket-cloud-agy"));

    const cRoot = await fetch(`${baseUrl}/api/v1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "openclaw", messages: [{ role: "user", content: "new chat" }] }),
    }).then((r) => r.json());
    assert.strictEqual(cRoot.object, "chat.completion");
    assert.ok(cRoot.choices[0].message.content.includes("fresh Pocket Cloud chat"));

    // 2. Non-streaming chat completion calls AGY, cleans markdown, and reuses rolling sessionId
    agyChatCalls = [];
    nextAgyReply = "## Status\n**All 12 nodes** are `online`.";
    const c1 = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "pocket-cloud-agy",
        user: "g2-glasses",
        messages: [{ role: "user", content: "How is the cluster?" }],
      }),
    }).then((r) => r.json());
    assert.strictEqual(c1.object, "chat.completion");
    assert.strictEqual(c1.model, "pocket-cloud-agy");
    assert.strictEqual(c1.choices[0].message.role, "assistant");
    assert.strictEqual(c1.choices[0].message.content, "Status\nAll 12 nodes are online.");
    assert.strictEqual(agyChatCalls.length, 1);
    assert.strictEqual(agyChatCalls[0].model, "gemini-pro-orchestrator-neon");
    assert.strictEqual(agyChatCalls[0].sessionId, undefined);

    // Follow-up turn reuses rolling sessionId and respects pocket-cloud-fast alias
    const c2 = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "pocket-cloud-fast",
        user: "g2-glasses",
        messages: [{ role: "user", content: "And power draw?" }],
      }),
    }).then((r) => r.json());
    assert.strictEqual(c2.object, "chat.completion");
    assert.strictEqual(agyChatCalls.length, 2);
    assert.strictEqual(agyChatCalls[1].sessionId, "sess_1");
    assert.strictEqual(agyChatCalls[1].model, "gemini-flash");

    // 3. Streaming chat completion emits OpenAI chunks ending with [DONE]
    nextStreamDeltas = ["First ", "part."];
    nextAgyReply = "First part.";
    const sRes = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "pocket-cloud-agy",
        user: "g2-glasses",
        stream: true,
        messages: [{ role: "user", content: "Stream check" }],
      }),
    });
    assert.strictEqual(sRes.status, 200);
    assert.ok(String(sRes.headers.get("content-type") || "").includes("text/event-stream"));
    const sseText = await sRes.text();
    assert.ok(sseText.includes('"object":"chat.completion.chunk"'));
    assert.ok(sseText.includes("First "));
    assert.ok(sseText.includes("data: [DONE]"));
    nextStreamDeltas = null;

    // 4. Fast-path smart-home voice command & "new chat" reset bypass /api/agy/chat
    const beforeFastCount = agyChatCalls.length;
    const voiceFast = await fetch(`${baseUrl}/api/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "pocket-cloud-agy",
        messages: [{ role: "user", content: "Turn off kitchen lights" }],
      }),
    }).then((r) => r.json());
    assert.strictEqual(voiceFast.choices[0].message.content, "Turned off kitchen lights.");
    assert.strictEqual(agyChatCalls.length, beforeFastCount);

    const resetFast = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "pocket-cloud-agy",
        user: "g2-glasses",
        messages: [{ role: "user", content: "new chat" }],
      }),
    }).then((r) => r.json());
    assert.ok(resetFast.choices[0].message.content.includes("fresh Pocket Cloud chat"));
    assert.strictEqual(agyChatCalls.length, beforeFastCount);

    const st = await fetch(`${baseUrl}/api/even-ai/status`).then((r) => r.json());
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.activeSessions.length, 0);
    assert.ok(st.recent.length >= 4);

    const resetAll = await fetch(`${baseUrl}/api/even-ai/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    assert.strictEqual(resetAll.ok, true);

    nextAgyReply = "Mock checklist ready:\nItem Alpha\nItem Beta";
  });

  it("keeps SSE alive, hands off cleanly on slow turns, and preserves results across disconnects", async () => {
    const slowTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-slow-"));
    const slowFetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("/api/agy/models")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            models: [{ id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" }],
          }),
        };
      }
      if (u.includes("/api/agy/voice-command")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, matched: false }) };
      }
      if (u.includes("/api/agy/chat")) {
        agyChatCalls.push(opts.body ? JSON.parse(opts.body) : null);
        return {
          ok: true,
          status: 202,
          json: async () => ({ ok: true, runId: "run_slow_1", sessionId: "sess_slow_1" }),
        };
      }
      if (u.includes("/api/agy/stream/")) {
        const replySnapshot = nextAgyReply;
        const delayMs = nextStreamDelayMs;
        let timer = null;
        const sseBody = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            const emit = () => {
              try {
                controller.enqueue(
                  enc.encode(
                    `event: done\ndata: ${JSON.stringify({
                      type: "done",
                      runId: "run_slow_1",
                      sessionId: "sess_slow_1",
                      message: { text: replySnapshot },
                    })}\n\n`
                  )
                );
                controller.close();
              } catch {}
            };
            timer = setTimeout(emit, delayMs);
            if (typeof timer.unref === "function") timer.unref();
          },
          cancel() {
            if (timer) clearTimeout(timer);
          },
        });
        return { ok: true, status: 200, body: sseBody };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    const slowApp = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      dataDir: path.join(slowTmpDir, "data"),
      clusterDir,
      fetchFn: slowFetch,
      evenAiKeepaliveMs: 25,
      evenAiSoftTimeoutMs: 50,
    });
    const slowInfo = await slowApp.start();
    const slowBase = `http://127.0.0.1:${slowInfo.port}${slowInfo.basePath}`;

    try {
      // 1. SSE keepalive heartbeats emitted before slow completion (softTimeout temporarily bypassed with evenAiSoftTimeoutMs? No, 50ms < 90ms so let's test keepalive within 40ms or use a second check)
      // Wait: softTimeout is 50ms and delay is 90ms would trigger handoff; test keepalive at 25ms with softTimeout=50ms -> at least 1 heartbeat at 25ms before 50ms handoff!
      nextStreamDelayMs = 90;
      nextAgyReply = "Delayed answer ready.";
      const sseRes = await fetch(`${slowBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "keepalive-user",
          stream: true,
          messages: [{ role: "user", content: "Check keepalive" }],
        }),
      });
      assert.strictEqual(sseRes.status, 200);
      const sseBody = await sseRes.text();
      assert.ok(sseBody.includes(": keepalive"), "Expected SSE keepalive comment");
      assert.ok(sseBody.includes('"content":""'), "Expected empty delta keepalive chunk");
      assert.ok(sseBody.includes("data: [DONE]"));

      // Wait for background completion and retrieve via "status"
      await new Promise((r) => setTimeout(r, 90));
      const statusAfterSse = await fetch(`${slowBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "keepalive-user",
          messages: [{ role: "user", content: "status" }],
        }),
      }).then((r) => r.json());
      assert.strictEqual(statusAfterSse.choices[0].message.content, "Delayed answer ready.");

      // 2. Non-streaming soft handoff + pinned HUD protection + status polling
      const pinRes = await fetch(`${slowBase}/api/hud/scene`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "stepper",
          title: "Pinned Taco Recipe",
          pinned: true,
          steps: [{ title: "Step 1", text: "Keep pinned" }],
        }),
      });
      assert.strictEqual(pinRes.status, 200);

      const beforeCalls = agyChatCalls.length;
      nextStreamDelayMs = 140;
      nextAgyReply = "Full background response from AGY.";
      const handoffRes = await fetch(`${slowBase}/api/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "handoff-user",
          messages: [{ role: "user", content: "Do slow task" }],
        }),
      }).then((r) => r.json());
      assert.ok(handoffRes.choices[0].message.content.includes("Still working on that in the background"));
      assert.strictEqual(agyChatCalls.length, beforeCalls + 1);

      // Status while still running
      const runningStatus = await fetch(`${slowBase}/api/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "handoff-user",
          messages: [{ role: "user", content: "status" }],
        }),
      }).then((r) => r.json());
      assert.ok(runningStatus.choices[0].message.content.includes("Still working on"));
      assert.strictEqual(agyChatCalls.length, beforeCalls + 1);

      // Wait for background run to finish
      await new Promise((r) => setTimeout(r, 150));
      const doneStatus = await fetch(`${slowBase}/api/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "handoff-user",
          messages: [{ role: "user", content: "status" }],
        }),
      }).then((r) => r.json());
      assert.strictEqual(doneStatus.choices[0].message.content, "Full background response from AGY.");
      assert.strictEqual(agyChatCalls.length, beforeCalls + 1);

      // Verify toast pushed and pinned scene was NOT overwritten
      const hudState = await fetch(`${slowBase}/api/state`).then((r) => r.json());
      assert.strictEqual(hudState.activeScene.title, "Pinned Taco Recipe");
      assert.strictEqual(hudState.activeScene.pinned, true);
      assert.ok(hudState.activeToast && hudState.activeToast.title === "AGY Ready");

      // 3. Client disconnect preserves background result
      const ac = new AbortController();
      nextStreamDelayMs = 120;
      nextAgyReply = "Survived client abort.";
      const abortTimer = setTimeout(() => ac.abort(), 15);
      await assert.rejects(
        () =>
          fetch(`${slowBase}/api/v1`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "openclaw",
              user: "abort-user",
              messages: [{ role: "user", content: "Disconnect me" }],
            }),
            signal: ac.signal,
          }),
        /AbortError|aborted/i
      );
      clearTimeout(abortTimer);

      await new Promise((r) => setTimeout(r, 150));
      const afterAbort = await fetch(`${slowBase}/api/v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "openclaw",
          user: "abort-user",
          messages: [{ role: "user", content: "status" }],
        }),
      }).then((r) => r.json());
      assert.strictEqual(afterAbort.choices[0].message.content, "Survived client abort.");
    } finally {
      nextStreamDelayMs = 0;
      await slowApp.stop();
      fs.rmSync(slowTmpDir, { recursive: true, force: true });
    }
  });

  it("supports configurable default/pinned/rolling session routing and voice session switching", async () => {
    const { createHudStore } = require("../lib/hud-store");
    const routeTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-routing-"));
    const dataDir = path.join(routeTmpDir, "data");
    const routeChatCalls = [];
    let agyDefaultId = "sess_alpha";
    const mockSessions = [
      { id: "sess_alpha", title: "Alpha Cluster Ops", workspaceName: "android-server-cluster-setup", status: "done", updatedAt: "2026-12-05T15:00:00Z" },
      { id: "sess_beta", title: "Waymark Roadmap", workspaceName: "Waymark", status: "done", updatedAt: "2026-12-05T14:00:00Z" },
      { id: "sess_gamma", title: "Kitchen Automation", workspaceName: "home-hub", status: "done", updatedAt: "2026-12-05T13:00:00Z" },
    ];

    const routeFetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String((opts && opts.method) || "GET").toUpperCase();
      if (u.includes("/api/agy/models")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            models: [{ id: "gemini-pro-orchestrator-neon", label: "Gemini Pro" }],
          }),
        };
      }
      if (u.includes("/api/agy/voice-command")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, matched: false }) };
      }
      if (u.includes("/api/agy/default-session")) {
        if (method === "POST") {
          const parsed = opts.body ? JSON.parse(opts.body) : {};
          if (parsed.sessionId) {
            const found = mockSessions.find((s) => s.id === parsed.sessionId);
            if (!found) {
              return { ok: false, status: 404, json: async () => ({ error: "Session not found" }) };
            }
            agyDefaultId = found.id;
          } else {
            agyDefaultId = null;
          }
        }
        const defObj = mockSessions.find((s) => s.id === agyDefaultId) || null;
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, defaultSessionId: agyDefaultId, session: defObj }),
        };
      }
      if (u.includes("/api/agy/sessions")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            defaultSessionId: agyDefaultId,
            sessions: mockSessions.map((s) => ({ ...s, isDefault: s.id === agyDefaultId })),
          }),
        };
      }
      if (u.includes("/api/agy/chat")) {
        const parsed = opts.body ? JSON.parse(opts.body) : {};
        routeChatCalls.push(parsed);
        const sid = parsed.sessionId || `sess_roll_${routeChatCalls.length}`;
        return {
          ok: true,
          status: 202,
          json: async () => ({ ok: true, runId: `run_route_${routeChatCalls.length}`, sessionId: sid }),
        };
      }
      if (u.includes("/api/agy/stream/")) {
        const idx = routeChatCalls.length;
        const sid = (routeChatCalls[idx - 1] && routeChatCalls[idx - 1].sessionId) || `sess_roll_${idx}`;
        const sseBody = new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode(
                `event: done\ndata: ${JSON.stringify({
                  type: "done",
                  runId: `run_route_${idx}`,
                  sessionId: sid,
                  message: { text: `Reply from ${sid}` },
                })}\n\n`
              )
            );
            controller.close();
          },
        });
        return { ok: true, status: 200, body: sseBody };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    };

    const routeApp = createEvenCasterApp({
      port: 0,
      disableMqtt: true,
      dataDir,
      clusterDir,
      fetchFn: routeFetch,
    });
    const routeInfo = await routeApp.start();
    const routeBase = `http://127.0.0.1:${routeInfo.port}${routeInfo.basePath}`;

    try {
      // 1. Default mode routes to AGY pinned default session with useDefaultSession=true and via="even-ai"
      const cfg1 = await fetch(`${routeBase}/api/even-ai/config`).then((r) => r.json());
      assert.strictEqual(cfg1.ok, true);
      assert.strictEqual(cfg1.config.sessionMode, "default");
      assert.strictEqual(cfg1.agyDefaultSessionId, "sess_alpha");
      assert.strictEqual(cfg1.effectiveSessionId, "sess_alpha");

      const r1 = await fetch(`${routeBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "pocket-cloud-agy", user: "g2-main", messages: [{ role: "user", content: "Hello Alpha" }] }),
      }).then((r) => r.json());
      assert.strictEqual(r1.choices[0].message.content, "Reply from sess_alpha");
      assert.strictEqual(routeChatCalls.length, 1);
      assert.strictEqual(routeChatCalls[0].sessionId, "sess_alpha");
      assert.strictEqual(routeChatCalls[0].useDefaultSession, true);
      assert.strictEqual(routeChatCalls[0].via, "even-ai");

      // 2. Updating defaultSessionId via POST /api/even-ai/config redirects next completion immediately
      const cfg2 = await fetch(`${routeBase}/api/even-ai/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionMode: "default", defaultSessionId: "sess_beta" }),
      }).then((r) => r.json());
      assert.strictEqual(cfg2.agyDefaultSessionId, "sess_beta");
      assert.strictEqual(cfg2.effectiveSessionId, "sess_beta");

      const r2 = await fetch(`${routeBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "pocket-cloud-agy", user: "g2-main", messages: [{ role: "user", content: "Hello Beta" }] }),
      }).then((r) => r.json());
      assert.strictEqual(r2.choices[0].message.content, "Reply from sess_beta");
      assert.strictEqual(routeChatCalls[1].sessionId, "sess_beta");
      assert.strictEqual(routeChatCalls[1].useDefaultSession, true);

      // 3. Pinned mode routes independently of AGY default and persists across hud-store reload
      const cfg3 = await fetch(`${routeBase}/api/even-ai/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionMode: "pinned", pinnedSessionId: "sess_gamma" }),
      }).then((r) => r.json());
      assert.strictEqual(cfg3.config.sessionMode, "pinned");
      assert.strictEqual(cfg3.config.pinnedSessionId, "sess_gamma");
      assert.strictEqual(cfg3.agyDefaultSessionId, "sess_beta");
      assert.strictEqual(cfg3.effectiveSessionId, "sess_gamma");

      const r3 = await fetch(`${routeBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "pocket-cloud-agy", user: "g2-main", messages: [{ role: "user", content: "Hello Gamma" }] }),
      }).then((r) => r.json());
      assert.strictEqual(r3.choices[0].message.content, "Reply from sess_gamma");
      assert.strictEqual(routeChatCalls[2].sessionId, "sess_gamma");
      assert.strictEqual(routeChatCalls[2].useDefaultSession, undefined);

      // Reload store from disk to verify persistence
      const reloadedStore = createHudStore({ dataDir });
      assert.strictEqual(reloadedStore.getEvenAiConfig().sessionMode, "pinned");
      assert.strictEqual(reloadedStore.getEvenAiConfig().pinnedSessionId, "sess_gamma");
      reloadedStore.dispose();

      // 4. Rolling mode omits useDefaultSession and isolates per bucket
      await fetch(`${routeBase}/api/even-ai/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionMode: "rolling" }),
      });
      await fetch(`${routeBase}/api/even-ai/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await fetch(`${routeBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "pocket-cloud-agy", user: "bucket-a", messages: [{ role: "user", content: "Bucket A 1" }] }),
      });
      await fetch(`${routeBase}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "pocket-cloud-agy", user: "bucket-b", messages: [{ role: "user", content: "Bucket B 1" }] }),
      });
      assert.strictEqual(routeChatCalls[3].sessionId, undefined);
      assert.strictEqual(routeChatCalls[3].useDefaultSession, undefined);
      assert.strictEqual(routeChatCalls[4].sessionId, undefined);
      assert.strictEqual(routeChatCalls[4].useDefaultSession, undefined);

      // 5. Voice fast-path commands bypass /api/agy/chat
      const callsBeforeVoice = routeChatCalls.length;
      const askVoice = async (text) =>
        fetch(`${routeBase}/api/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: "pocket-cloud-agy", user: "voice-user", messages: [{ role: "user", content: text }] }),
        }).then((r) => r.json());

      const vWhich1 = await askVoice("which session");
      assert.ok(vWhich1.choices[0].message.content.includes("Session mode: rolling"));

      const vList = await askVoice("list sessions");
      assert.ok(vList.choices[0].message.content.includes("1. Alpha Cluster Ops"));
      assert.ok(vList.choices[0].message.content.includes("2. Waymark Roadmap"));

      const vSwitchNum = await askVoice("switch to 2");
      assert.ok(vSwitchNum.choices[0].message.content.includes("Waymark Roadmap"));

      const vDefaultMode = await askVoice("use default session");
      assert.ok(vDefaultMode.choices[0].message.content.includes("default AGY session mode"));

      const vSwitchName = await askVoice("switch session to Kitchen Automation");
      assert.ok(vSwitchName.choices[0].message.content.includes("Default AGY session set to"));
      assert.strictEqual(agyDefaultId, "sess_gamma");

      const vRolling = await askVoice("use rolling chat");
      assert.ok(vRolling.choices[0].message.content.includes("rolling chat mode"));

      assert.strictEqual(routeChatCalls.length, callsBeforeVoice);
    } finally {
      await routeApp.stop();
      fs.rmSync(routeTmpDir, { recursive: true, force: true });
    }
  });

  it("distillTranscriptWithLocalAi refines transcripts via local GPU AI and fails open gracefully", async () => {
    const refined = await distillTranscriptWithLocalAi({
      transcript: "We should check the nursery humidifier filter tomorrow morning before breakfast",
      localAi: {
        async extractJson() {
          return {
            ok: true,
            data: {
              category: "Commitment",
              title: "Check nursery humidifier filter",
              tags: ["nursery", "maintenance"],
              summary: "Check the nursery humidifier filter tomorrow morning.",
            },
          };
        },
      },
    });
    assert.strictEqual(refined.keep, true);
    assert.strictEqual(refined.aiRefined, true);
    assert.strictEqual(refined.entry.category, "Commitment");
    assert.strictEqual(refined.entry.title, "Check nursery humidifier filter");
    assert.ok(refined.entry.tags.includes("maintenance"));

    // Fail-open when localAi errors
    const fallback = await distillTranscriptWithLocalAi({
      transcript: "Remember to order extra PLA filament spools for the printer",
      localAi: {
        async extractJson() {
          throw new Error("GPU offline");
        },
      },
    });
    assert.strictEqual(fallback.keep, true);
    assert.strictEqual(fallback.aiRefined, undefined);
    assert.strictEqual(fallback.entry.category, "Commitment");
  });

  it("exposes universal /api/hud/push, live channels, in-place replacement, deduplication, and MQTT bus sink", async () => {
    // 1. Sleep screen first so we verify wake:true
    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: true }),
    });

    // 2. Push a dashboard onto channel "pocket-call" with wake & alsoToast
    const push1 = await fetch(`${baseUrl}/api/hud/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pushId: "push_dedup_1",
        kind: "dashboard",
        channel: "Pocket Call",
        app: "pocket-call",
        title: "Polly · 1 Active",
        lines: ["Call: Even G2 HUD", "[RUN] Build HUD bridge"],
        footer: "1 run · 0 ask · 0 done",
        wake: true,
        alsoToast: { title: "Worker Started", body: "Build HUD bridge", priority: "normal" },
      }),
    }).then((r) => r.json());

    assert.strictEqual(push1.ok, true);
    assert.strictEqual(push1.channel, "pocket-call");
    assert.strictEqual(push1.active, true);
    assert.strictEqual(push1.compiled.screenOff, false);
    assert.strictEqual(push1.scene.channel, "pocket-call");
    assert.strictEqual(push1.scene.source, "channel:pocket-call");
    assert.ok(push1.toast && push1.toast.shown);

    // 3. Duplicate pushId is deduplicated
    const dupRes = await fetch(`${baseUrl}/api/hud/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pushId: "push_dedup_1", kind: "scene", title: "Duplicate Ignored" }),
    }).then((r) => r.json());
    assert.strictEqual(dupRes.ok, true);
    assert.strictEqual(dupRes.deduplicated, true);

    // 4. In-place channel update preserves history length (does not stack duplicate cards)
    const stateBeforeReplace = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    const histLenBefore = stateBeforeReplace.history.length;

    const push2 = await fetch(`${baseUrl}/api/hud/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "dashboard",
        channel: "pocket-call",
        title: "Polly · Call HUD",
        lines: ["Call: Even G2 HUD", "[OK] Build HUD bridge"],
        replace: true,
      }),
    }).then((r) => r.json());
    assert.strictEqual(push2.ok, true);
    assert.strictEqual(push2.replacedInPlace, true);

    const stateAfterReplace = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stateAfterReplace.history.length, histLenBefore);
    assert.strictEqual(stateAfterReplace.activeScene.title, "Polly · Call HUD");

    // 5. Switch away to home-menu, then push with ifActiveChannel:true (non-hijacking)
    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "home-menu" }),
    });
    const bgUpdate = await fetch(`${baseUrl}/api/hud/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "dashboard",
        channel: "pocket-call",
        title: "Polly · Background Sync",
        lines: ["Call: Synced silently"],
        ifActiveChannel: true,
      }),
    }).then((r) => r.json());
    assert.strictEqual(bgUpdate.ok, true);
    assert.strictEqual(bgUpdate.active, false);
    assert.strictEqual(bgUpdate.updatedChannelOnly, true);

    const stWhileHome = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stWhileHome.activeScene.source, "preset:home-menu");

    // 6. Channels list & open endpoint restore the updated channel
    const chList = await fetch(`${baseUrl}/api/hud/channels`).then((r) => r.json());
    assert.strictEqual(chList.ok, true);
    assert.ok(chList.channels.some((c) => c.id === "pocket-call" && c.title === "Polly · Background Sync"));

    const chOpen = await fetch(`${baseUrl}/api/hud/channels/pocket-call/open`, { method: "POST" }).then((r) => r.json());
    assert.strictEqual(chOpen.ok, true);
    assert.strictEqual(chOpen.scene.title, "Polly · Background Sync");

    const channelsPreset = await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "channels" }),
    }).then((r) => r.json());
    assert.strictEqual(channelsPreset.ok, true);
    assert.strictEqual(channelsPreset.scene.source, "preset:channels");
    assert.ok(channelsPreset.scene.items.some((it) => it.id === "ch_pocket-call"));

    // 7. MQTT bus sink & onCommand('hud', 'even-caster') integration
    const subs = new Map();
    let cmdHandler = null;
    const mockBus = {
      TOPIC_ROOT: "pocketcloud/v1",
      subscribe(filter, fn) {
        subs.set(filter, fn);
      },
      onCommand(domain, scope, fn) {
        if (domain === "hud" && scope === "even-caster") cmdHandler = fn;
      },
      emitEvent() {},
    };
    app.hudDispatcher.attachBus(mockBus);
    assert.ok(subs.has("pocketcloud/v1/hud/push"));
    assert.ok(subs.has("pocketcloud/v1/hud/channels/+"));
    assert.ok(typeof cmdHandler === "function");

    subs.get("pocketcloud/v1/hud/push")({
      topic: "pocketcloud/v1/hud/push",
      json: {
        kind: "card",
        title: "MQTT Universal Push",
        lines: ["Sent directly over bus"],
        source: "mqtt:test",
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    const stMqtt = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stMqtt.activeScene.title, "MQTT Universal Push");

    const cmdOut = await cmdHandler("toast", { title: "Cmd Toast", body: "From bus command" });
    assert.strictEqual(cmdOut.ok, true);
    assert.strictEqual(cmdOut.kind, "toast");
  });

  it("ignores glasses touch input by default, supports Polly Call proxies & Audio OFF default, and keeps pageLocal math working when touch enabled", async () => {
    // Dismiss any lingering toast from prior subtest (desktop simulator input without fromGlasses)
    await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap" }),
    });

    // 1. Hardware glasses input (fromGlasses/eventSource) is ignored by default (voice-only mode)
    const st0 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st0.touchInputEnabled, false);
    const ignoredTap = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", eventSource: "glasses_r", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(ignoredTap.ok, true);
    assert.strictEqual(ignoredTap.ignored, true);
    assert.strictEqual(ignoredTap.reason, "voice_only_mode");

    // 2. When touchInputEnabled is explicitly turned on, Page 2+ pageLocal list selection works
    await fetch(`${baseUrl}/api/hud/touch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    await fetch(`${baseUrl}/api/hud/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "home-menu" }),
    });
    // Scroll down 5 times to enter page 2 (items 5..7 in full mode, pageSize=5)
    for (let i = 0; i < 5; i += 1) {
      await fetch(`${baseUrl}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "scroll_down" }),
      });
    }
    const stPage2 = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stPage2.compiled.page, 1);
    assert.strictEqual(stPage2.activeScene.selectedIndex, 5);

    // Selecting page-local index 2 on page 2 is absolute index 7 (nav_screen_off)
    const page2Tap = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "list_select", index: 2, pageLocal: true, eventSource: "glasses_r" }),
    }).then((r) => r.json());
    assert.strictEqual(page2Tap.ok, true);
    assert.strictEqual(page2Tap.screenOff, true);

    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: false }),
    });

    // Restore default voice-only mode
    await fetch(`${baseUrl}/api/hud/touch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    // 3. Call state & audio toggle (default false)
    const callSt0 = await fetch(`${baseUrl}/api/call/state`).then((r) => r.json());
    assert.strictEqual(callSt0.ok, true);
    assert.strictEqual(callSt0.call.audioEnabled, false);

    const audOn = await fetch(`${baseUrl}/api/call/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    }).then((r) => r.json());
    assert.strictEqual(audOn.ok, true);
    assert.strictEqual(audOn.audioEnabled, true);

    const audOff = await fetch(`${baseUrl}/api/call/audio`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }).then((r) => r.json());
    assert.strictEqual(audOff.audioEnabled, false);

    // 4. Desktop simulator controls remain functional when calling transcript view
    await fetch(`${baseUrl}/api/call/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ view: "transcript" }),
    });
    const stTranscript = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stTranscript.activeScene.source, "call:transcript");
    assert.strictEqual(stTranscript.compiled.footer, "");
    validateSdkContainer(stTranscript.compiled.sdkContainer);
  });

  it("handles right-temple long press to end call and exit app even in voice-only, screen-off, and idle-faded states", async () => {
    // Ensure voice-only mode is active
    await fetch(`${baseUrl}/api/hud/touch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    // Left temple and ring long presses are ignored
    const leftIgnored = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "long_press", eventSource: "glasses_l", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(leftIgnored.ok, true);
    assert.strictEqual(leftIgnored.ignored, true);
    assert.strictEqual(leftIgnored.reason, "non_right_temple");

    const ringIgnored = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "long_press", eventSource: "ring", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(ringIgnored.ok, true);
    assert.strictEqual(ringIgnored.ignored, true);
    assert.strictEqual(ringIgnored.reason, "non_right_temple");

    // Put HUD into screenOff + idle-faded state to verify long_press bypasses wake-only guards
    await fetch(`${baseUrl}/api/hud/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "card", title: "Live Call", lines: ["Active turn"] }),
    });
    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: true }),
    });
    app.store.setIdleTimeout(0.05, "test");
    await new Promise((r) => setTimeout(r, 80));

    const lp = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "long_press", eventSource: "glasses_r", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(lp.ok, true);
    assert.strictEqual(lp.action, "end_call_and_exit");
    assert.strictEqual(lp.exitApp, true);

    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: false }),
    });
    app.store.setIdleTimeout(0, "test");

    const afterLp = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(afterLp.activeScene.type, "blank");
    assert.strictEqual(afterLp.activeScene.source, "long_press_exit");

    // POST /api/call/end clears HUD scene and returns ok
    await fetch(`${baseUrl}/api/hud/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "card", title: "Before End", lines: ["Line"] }),
    });
    const endRes = await fetch(`${baseUrl}/api/call/end`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "test_end" }),
    }).then((r) => r.json());
    assert.strictEqual(endRes.ok, true);
    const afterEnd = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(afterEnd.activeScene.type, "blank");

    // Client bundles bind right-temple LONG_PRESS_EVENT -> shutDownPageContainer(0)
    const evenhubJs = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "app.js"), "utf8");
    const publicJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
    for (const src of [evenhubJs, publicJs]) {
      assert.ok(src.includes("LONG_PRESS_EVENT"));
      assert.ok(src.includes("TOUCH_EVENT_FROM_GLASSES_R"));
      assert.ok(src.includes("shutDownPageContainer(0)"));
    }
  });

  it("renders valid grayscale PNG graphics, blanks paused call HUD to a single corner dot, and keeps active views minimal", async () => {
    const { encodeGrayPng, renderHudGraphic } = require("../lib/hud-graphics");
    const { GRAPHIC_LINE_CHARS } = require("../lib/hud-compiler");
    const { validateEvenHubPageContainer } = await import("../public/vendor/even-hub-sdk.mjs");

    // 1. Direct PNG encoder + graphic cache + fade scaling
    const tinyBuf = encodeGrayPng(4, 4, new Uint8Array(16).fill(200));
    assert.strictEqual(tinyBuf.readUInt32BE(0), 0x89504e47);
    assert.strictEqual(tinyBuf.readUInt32BE(16), 4);
    assert.strictEqual(tinyBuf.readUInt32BE(20), 4);
    assert.strictEqual(tinyBuf[24], 8);
    assert.strictEqual(tinyBuf[25], 0);

    const allKinds = [
      "pause_dot",
      "call_live",
      "call_speak",
      "call_think",
      "call_stt",
      "call_idle",
      "workers",
      "logs",
      "brief",
      "copilot",
      "cluster_status",
      "stepper",
      "palace",
      "agy",
      "alert",
      "confirm",
      "card",
    ];
    const keys = new Set();
    for (const kind of allKinds) {
      const g = renderHudGraphic({
        kind,
        cam: true,
        audio: true,
        running: 1,
        pending: 1,
        done: 2,
        online: 4,
        total: 6,
        stepIndex: 1,
      });
      const buf = Buffer.from(g.imageData);
      assert.strictEqual(buf.readUInt32BE(0), 0x89504e47, `${kind} should produce PNG signature`);
      assert.strictEqual(buf.readUInt32BE(16), kind === "pause_dot" ? 24 : 88);
      assert.strictEqual(buf.readUInt32BE(20), kind === "pause_dot" ? 24 : 88);
      assert.ok(g.dataUrl.startsWith("data:image/png;base64,"));
      keys.add(g.key);
    }
    assert.strictEqual(keys.size, allKinds.length);

    // Memoization & fadeLevel scaling
    const gA = renderHudGraphic({ kind: "call_speak", width: 88, height: 88, fadeLevel: 0 });
    const gB = renderHudGraphic({ kind: "call_speak", width: 88, height: 88, fadeLevel: 0 });
    assert.strictEqual(gA, gB);
    const gDim = renderHudGraphic({ kind: "call_speak", width: 88, height: 88, fadeLevel: 2 });
    assert.notStrictEqual(gDim.key, gA.key);

    // 2. Paused single-dot indicator vs screenOff vs idleFaded
    const baseCallScene = {
      id: "scn_call_1",
      type: "card",
      title: "Polly",
      minimal: true,
      visual: { kind: "call_live", cam: false, audio: false, running: 0, pending: 0 },
      lines: ["Workstation is healthy."],
      page: 0,
      source: "call:transcript",
    };

    const pausedCmp = compileScene({
      activeScene: baseCallScene,
      call: { listeningPaused: true, state: "paused", audioEnabled: false, vision: { cameraActive: false }, workloads: [] },
      workflows: { activeId: "call" },
    });
    assert.strictEqual(pausedCmp.pauseIndicator, true);
    assert.strictEqual(pausedCmp.isBlank, true);
    assert.strictEqual(pausedCmp.header, "");
    assert.deepStrictEqual(pausedCmp.bodyLines, []);
    assert.strictEqual(pausedCmp.footer, "");
    assert.strictEqual(pausedCmp.sdkContainer.containerTotalNum, 2);
    assert.strictEqual(pausedCmp.sdkContainer.textObject[0].containerName, "hud-pause-dot");
    assert.strictEqual(pausedCmp.sdkContainer.textObject[0].content, "");
    assert.strictEqual(pausedCmp.sdkContainer.imageObject[0].width, 24);
    assert.strictEqual(pausedCmp.sdkContainer.imageObject[0].height, 24);
    assert.strictEqual(pausedCmp.visual.kind, "pause_dot");
    assert.strictEqual(pausedCmp.visual.placement, "corner");
    assert.ok(pausedCmp.imageUpdate && Array.isArray(pausedCmp.imageUpdate.imageData));
    assert.strictEqual(Buffer.from(pausedCmp.imageUpdate.imageData).readUInt32BE(16), 24);
    assert.strictEqual(validateEvenHubPageContainer(pausedCmp.sdkContainer).valid, true);
    validateSdkContainer(pausedCmp.sdkContainer);

    // Paused dot remains visible even when idleFaded=true
    const pausedIdleCmp = compileScene({
      activeScene: baseCallScene,
      idleFaded: true,
      idleFadeLevel: 3,
      call: { listeningPaused: true, state: "paused", audioEnabled: false, vision: { cameraActive: false }, workloads: [] },
      workflows: { activeId: "call" },
    });
    assert.strictEqual(pausedIdleCmp.pauseIndicator, true);
    assert.strictEqual(pausedIdleCmp.visual.kind, "pause_dot");

    // Manual screenOff overrides pause dot and blanks completely
    const pausedOffCmp = compileScene({
      activeScene: baseCallScene,
      screenOff: true,
      call: { listeningPaused: true, state: "paused", audioEnabled: false, vision: { cameraActive: false }, workloads: [] },
      workflows: { activeId: "call" },
    });
    assert.strictEqual(pausedOffCmp.pauseIndicator, false);
    assert.strictEqual(pausedOffCmp.isBlank, true);
    assert.strictEqual(pausedOffCmp.imageUpdate, null);
    assert.strictEqual(pausedOffCmp.visual, null);
    assert.strictEqual(pausedOffCmp.sdkContainer.containerTotalNum, 1);

    // 3. Minimal active views maintain 2-container layout, <=32 chars/line, distinct visuals, zero menus
    const activeViews = [
      {
        scene: baseCallScene,
        call: { listeningPaused: false, state: "speaking", audioEnabled: true, vision: { cameraActive: true }, workloads: [] },
        expectedKind: "call_speak",
      },
      {
        scene: {
          id: "scn_w",
          type: "card",
          title: "Workers · 1",
          visual: { kind: "workers", running: 1, pending: 0, done: 1, failed: 0, total: 2 },
          lines: ["● Build HUD graphics", "✓ Deploy bridge"],
          source: "call:workers",
        },
        call: { listeningPaused: false, state: "listening", workloads: [] },
        expectedKind: "workers",
      },
      {
        scene: {
          id: "scn_l",
          type: "card",
          title: "Activity",
          visual: { kind: "logs", count: 2 },
          lines: ["17:10 · Call started", "17:12 · Pushed scene"],
          source: "call:logs",
        },
        call: { listeningPaused: false, state: "listening", workloads: [] },
        expectedKind: "logs",
      },
      {
        scene: {
          id: "scn_b",
          type: "card",
          title: "Brief",
          visual: { kind: "brief" },
          lines: ["Minimal HUD", "Graphic-first layout"],
          source: "call:brief",
        },
        call: { listeningPaused: false, state: "listening", workloads: [] },
        expectedKind: "brief",
      },
      {
        scene: {
          id: "scn_c",
          type: "card",
          title: "KG Co-Pilot",
          visual: { kind: "copilot" },
          lines: ["Zigbee2MQTT runs on node-1 at 192.0.2.48"],
          source: "workflow:copilot:tip",
        },
        call: { listeningPaused: false, state: "listening", workloads: [] },
        expectedKind: "copilot",
      },
      {
        scene: {
          id: "scn_s",
          type: "card",
          title: "Cluster · 17:15",
          visual: { kind: "cluster_status", online: 5, total: 6, powerW: 18 },
          lines: ["5/6 online · 18W", "Leader: workstation-1"],
          source: "preset:status",
        },
        call: { listeningPaused: false, state: "listening", workloads: [] },
        expectedKind: "cluster_status",
      },
    ];

    const seenImgKeys = new Set();
    for (const v of activeViews) {
      const cmp = compileScene({ activeScene: v.scene, call: v.call, profile: "personal" });
      assert.strictEqual(cmp.pauseIndicator, false);
      assert.strictEqual(cmp.isBlank, false);
      assert.strictEqual(cmp.sdkContainer.containerTotalNum, 2);
      assert.strictEqual(cmp.sdkContainer.menuObject, undefined);
      assert.strictEqual(cmp.visual.kind, v.expectedKind);
      assert.ok(cmp.imageUpdate && cmp.imageUpdate.key);
      seenImgKeys.add(cmp.imageUpdate.key);
      for (const line of cmp.bodyLines) {
        assert.ok(line.length <= GRAPHIC_LINE_CHARS, `Line exceeded ${GRAPHIC_LINE_CHARS}: ${line}`);
      }
      assert.strictEqual(validateEvenHubPageContainer(cmp.sdkContainer).valid, true);
      validateSdkContainer(cmp.sdkContainer);
    }
    assert.strictEqual(seenImgKeys.size, activeViews.length);
  });

  it("toggles Polly listening pause on left-temple single tap even in voice-only, idle-faded, and screen-off states", async () => {
    // Ensure voice-only mode is active
    await fetch(`${baseUrl}/api/hud/touch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    await fetch(`${baseUrl}/api/call/listening`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: false }),
    });
    await fetch(`${baseUrl}/api/call/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ view: "transcript" }),
    });

    // Right-temple tap, ring tap, and left-temple double_tap/scroll_down stay ignored in voice-only mode
    for (const ignoredEv of [
      { kind: "tap", eventSource: "glasses_r", fromGlasses: true },
      { kind: "tap", eventSource: "ring", fromGlasses: true },
      { kind: "double_tap", eventSource: "glasses_l", fromGlasses: true },
      { kind: "scroll_down", eventSource: "glasses_l", fromGlasses: true },
    ]) {
      const res = await fetch(`${baseUrl}/api/hud/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ignoredEv),
      }).then((r) => r.json());
      assert.strictEqual(res.ok, true);
      assert.strictEqual(res.ignored, true);
      assert.strictEqual(res.reason, "voice_only_mode");
    }

    // Put HUD into idle-faded + screenOff state to confirm left-temple tap bypasses wake-only guards
    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: true }),
    });
    app.store.setIdleTimeout(0.05, "test");
    await new Promise((r) => setTimeout(r, 80));

    // Left-temple single tap (string eventSource) pauses Polly
    const pauseRes = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", eventSource: "glasses_l", fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(pauseRes.ok, true);
    assert.strictEqual(pauseRes.action, "toggle_pause");
    assert.strictEqual(pauseRes.paused, true);
    assert.strictEqual(pauseRes.eventSource, "glasses_l");

    await fetch(`${baseUrl}/api/hud/screen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ off: false }),
    });
    const stPaused = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stPaused.call.listeningPaused, true);
    assert.strictEqual(stPaused.compiled.pauseIndicator, true);

    // Left-temple single tap (numeric eventSource: 3) resumes Polly
    const resumeRes = await fetch(`${baseUrl}/api/hud/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "tap", eventSource: 3, fromGlasses: true }),
    }).then((r) => r.json());
    assert.strictEqual(resumeRes.ok, true);
    assert.strictEqual(resumeRes.action, "toggle_pause");
    assert.strictEqual(resumeRes.paused, false);
    assert.strictEqual(resumeRes.eventSource, "glasses_l");

    app.store.setIdleTimeout(0, "test");
    const stResumed = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stResumed.call.listeningPaused, false);
    assert.strictEqual(stResumed.compiled.pauseIndicator, false);

    // Client bundles bind left-temple CLICK_EVENT (TOUCH_EVENT_FROM_GLASSES_L) -> glasses_l tap
    const evenhubJs = fs.readFileSync(path.join(__dirname, "..", "evenhub", "dist", "app.js"), "utf8");
    const publicJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
    for (const src of [evenhubJs, publicJs]) {
      assert.ok(src.includes("TOUCH_EVENT_FROM_GLASSES_L"));
      assert.ok(src.includes("CLICK_EVENT"));
      assert.ok(src.includes("glasses_l"));
    }
  });

  it("filters routine Guardian sweeps and avoids double-toasting escalations on Even G2 HUD", () => {
    const { createHudDispatcher } = require("../lib/hud-bus");
    const pushed = [];
    let eventHandler = null;
    const mockStore = {
      pushToast: (t) => pushed.push(t),
      getSnapshot: () => ({ activeScene: null, channels: [] }),
    };
    const mockBus = {
      subscribe: (topic, fn) => {
        if (topic === "pocketcloud/v1/events/+/+/+") eventHandler = fn;
        return () => {};
      },
      onCommand: () => () => {},
    };
    createHudDispatcher({ store: mockStore, bus: mockBus });
    assert.ok(eventHandler, "Expected hud-bus to subscribe to pocketcloud/v1/events/+/+/+");

    // Quiet healthy sweep -> suppressed
    eventHandler({
      topic: "pocketcloud/v1/events/guardian/cluster-agent-ai/sweep",
      json: { domain: "guardian", summary: "All cogs healthy", data: { mood: "healthy", mutatingActionsExecuted: 0, needsEscalation: false } },
    });
    assert.strictEqual(pushed.length, 0);

    // Escalation sweep -> suppressed (companion escalation event carries the high-priority toast)
    eventHandler({
      topic: "pocketcloud/v1/events/guardian/cluster-agent-ai/sweep",
      json: { domain: "guardian", summary: "Unhealed swap alert", data: { mood: "degraded", mutatingActionsExecuted: 0, needsEscalation: true } },
    });
    assert.strictEqual(pushed.length, 0);

    // Low-priority cog_state -> suppressed
    eventHandler({
      topic: "pocketcloud/v1/events/guardian/cluster-agent-ai/cog_state",
      json: { domain: "guardian", summary: "Cog roaming", data: { eventType: "cog_roaming", priority: "low" } },
    });
    assert.strictEqual(pushed.length, 0);

    // Companion escalation event -> single high-priority toast
    eventHandler({
      topic: "pocketcloud/v1/events/guardian/cluster-agent-ai/escalation",
      json: { domain: "guardian", summary: "Unhealed swap alert", data: { mood: "degraded", needsEscalation: true, priority: "high" } },
    });
    assert.strictEqual(pushed.length, 1);
    assert.strictEqual(pushed[0].title, "Guardian");
    assert.strictEqual(pushed[0].body, "Unhealed swap alert");
    assert.strictEqual(pushed[0].priority, "high");
    assert.strictEqual(pushed[0].source, "mqtt:guardian");

    // Healed sweep with mutating action -> normal toast
    eventHandler({
      topic: "pocketcloud/v1/events/guardian/cluster-agent-ai/sweep",
      json: { domain: "guardian", summary: "Cleaned 5 orphans on node-1", data: { mood: "recovering", mutatingActionsExecuted: 1, needsEscalation: false } },
    });
    assert.strictEqual(pushed.length, 2);
    assert.strictEqual(pushed[1].priority, "normal");
  });
});
