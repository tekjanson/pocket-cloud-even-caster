"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { describe, it, before, after } = require("node:test");

const { createEvenCasterApp } = require("../server");

describe("even-caster pure voice floating display & workflow platform", () => {
  let tmpDir;
  let app;
  let baseUrl;
  let nextLlmReply = "SILENT";
  let nextTranscript = "hello world";
  let llmCalls = [];

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-wf-"));
    // Seed a legacy persisted touch menu in state.json to verify clean reset on boot
    fs.writeFileSync(
      path.join(tmpDir, "state.json"),
      JSON.stringify({
        activeScene: {
          type: "list",
          title: "Pocket Cloud · G2",
          items: [{ id: "legacy", label: "Old Menu" }],
          source: "preset:home-menu",
        },
        displayMode: "full",
      })
    );

    app = createEvenCasterApp({
      port: 0,
      dataDir: tmpDir,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      workflowKgQueryFn: async () => ({ ok: false, nodes: [], contextText: "" }),
      workflowLlmFn: async ({ workflow, prompt }) => {
        llmCalls.push({ workflowId: workflow.id, prompt });
        return nextLlmReply;
      },
      workflowTranscribeFn: async () => ({
        ok: true,
        transcript: nextTranscript,
      }),
    });
    const info = await app.start();
    baseUrl = `http://127.0.0.1:${info.port}${info.basePath}`;
  });

  after(async () => {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("ignores persisted legacy touch menu on boot, serves /evenhub/, and supports /api/display with clear & ttlSec", async () => {
    const st = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(st.ok, true);
    assert.strictEqual(st.activeScene.source, "call:transcript");
    assert.strictEqual(st.compiled.sceneType, "card");
    assert.strictEqual(st.compiled.sdkContainer.menuObject, undefined);
    assert.strictEqual(st.compiled.sdkContainer.containerTotalNum, 2);
    assert.strictEqual(st.compiled.footer, "");
    assert.strictEqual(st.touchInputEnabled, false);
    assert.strictEqual(st.workflows.activeId, "call");

    const ehHtml = await fetch(`${baseUrl}/evenhub/`).then((r) => r.text());
    assert.ok(ehHtml.includes("Pocket Cloud"));
    assert.ok(ehHtml.includes("workflow-pills"));

    // Float a card with ttlSec = 1 and confirm auto-clear
    const disp = await fetch(`${baseUrl}/api/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Quick Fact", text: "Water boils at 100C.", ttlSec: 1 }),
    }).then((r) => r.json());
    assert.strictEqual(disp.ok, true);
    assert.strictEqual(disp.scene.title, "Quick Fact");
    assert.strictEqual(disp.compiled.sdkContainer.containerTotalNum, 2);
    assert.strictEqual(disp.compiled.sdkContainer.menuObject, undefined);

    await new Promise((r) => setTimeout(r, 1250));
    const afterTtl = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(afterTtl.activeScene.type, "blank");

    // Explicit clear
    await fetch(`${baseUrl}/api/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Temp", text: "Hello" }),
    });
    const clr = await fetch(`${baseUrl}/api/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clear: true }),
    }).then((r) => r.json());
    assert.strictEqual(clr.ok, true);
    assert.strictEqual(clr.cleared, true);
  });

  it("runs Conversation Co-Pilot silently until a helpful tip triggers and switches back cleanly via voice", async () => {
    const act = await fetch(`${baseUrl}/api/workflows/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "copilot" }),
    }).then((r) => r.json());
    assert.strictEqual(act.ok, true);
    assert.strictEqual(act.workflow.id, "copilot");

    // Clear lenses first so we can verify SILENT leaves lenses blank
    await fetch(`${baseUrl}/api/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clear: true }),
    });

    nextLlmReply = "SILENT";
    nextTranscript = "just grabbing coffee before the meeting";
    const silentRes = await fetch(`${baseUrl}/api/voice/audio?rate=16000`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(6400, 1),
    }).then((r) => r.json());
    assert.strictEqual(silentRes.ok, true);
    assert.strictEqual(silentRes.silent, true);

    const stSilent = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stSilent.activeScene.type, "blank");

    // Helpful tip floats onto lenses
    nextLlmReply = "Remind them the API cutover is Friday at 5pm.";
    const tipRes = await fetch(`${baseUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Wait, when did we schedule the API cutover?" }),
    }).then((r) => r.json());
    assert.strictEqual(tipRes.ok, true);
    assert.ok(tipRes.tip.includes("Friday at 5pm"));

    const stTip = await fetch(`${baseUrl}/api/state`).then((r) => r.json());
    assert.strictEqual(stTip.activeScene.title, "KG Co-Pilot");
    assert.ok(stTip.workflows.recentTips.length >= 1);

    // Pure voice command switches back to call mode
    const switchBack = await fetch(`${baseUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Switch to call mode" }),
    }).then((r) => r.json());
    assert.strictEqual(switchBack.ok, true);
    assert.strictEqual(switchBack.workflow.id, "call");
  });

  it("registers, persists, executes, and deletes custom G2 workflows", async () => {
    const created = await fetch(`${baseUrl}/api/workflows`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Spanish Tutor",
        mode: "direct",
        systemPrompt: "Translate cleanly to natural Spanish in 1-2 short lines.",
        triggerPhrases: ["spanish tutor", "spanish mode"],
        activate: true,
      }),
    }).then((r) => r.json());
    assert.strictEqual(created.ok, true);
    assert.strictEqual(created.workflow.id, "spanish-tutor");

    nextLlmReply = "¿Dónde está el baño?";
    const turn = await fetch(`${baseUrl}/api/voice/text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Where is the bathroom?" }),
    }).then((r) => r.json());
    assert.strictEqual(turn.ok, true);
    assert.strictEqual(turn.scene.title, "Spanish Tutor");
    assert.ok(turn.reply.includes("baño"));

    // Verify persistence in workflows.json
    const savedRaw = JSON.parse(fs.readFileSync(path.join(tmpDir, "workflows.json"), "utf8"));
    assert.ok(Array.isArray(savedRaw.workflows));
    assert.ok(savedRaw.workflows.some((w) => w.id === "spanish-tutor"));

    // Cannot delete builtin workflow
    const delBuiltin = await fetch(`${baseUrl}/api/workflows/call`, { method: "DELETE" });
    assert.strictEqual(delBuiltin.status, 400);

    // Deleting active custom workflow cleanly falls back to call mode
    const delCustom = await fetch(`${baseUrl}/api/workflows/spanish-tutor`, { method: "DELETE" }).then((r) => r.json());
    assert.strictEqual(delCustom.ok, true);
    assert.strictEqual(delCustom.workflow.id, "call");
  });

  it("fades out HUD smoothly on inactivity while keeping call live, defers when busy/pinned, and wakes on speech or input", async () => {
    const { createHudStore } = require("../lib/hud-store");
    const idleTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "even-caster-idle-"));
    const idleApp = createEvenCasterApp({
      port: 0,
      dataDir: idleTmpDir,
      disableMqtt: true,
      disablePollers: true,
      disableCallBridge: true,
      idleTimeoutSec: 0.12,
      idleFadeStepMs: 35,
      workflowLlmFn: async () => "SILENT",
      workflowTranscribeFn: async () => ({ ok: true, transcript: "hello" }),
    });
    const idleInfo = await idleApp.start();
    const idleBase = `http://127.0.0.1:${idleInfo.port}${idleInfo.basePath}`;

    const observedFadeLevels = [];
    const sseAc = new AbortController();
    const sseTask = (async () => {
      const res = await fetch(`${idleBase}/api/hud/stream`, { signal: sseAc.signal });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      try {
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
              if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed && parsed.state && parsed.state.compiled) {
                observedFadeLevels.push({
                  reason: parsed.reason,
                  level: parsed.state.compiled.idleFadeLevel,
                  faded: parsed.state.compiled.idleFaded,
                  containerTotalNum: parsed.state.compiled.sdkContainer.containerTotalNum,
                  textColors: (parsed.state.compiled.sdkContainer.textObject || []).map((t) => t.textColor),
                });
              }
            } catch {}
          }
        }
      } catch (err) {
        if (!err || err.name !== "AbortError") throw err;
      }
    })();

    try {
      // Wait for stepped fade 0 -> 1 -> 2 -> 3
      await new Promise((r) => setTimeout(r, 280));

      const dim1 = observedFadeLevels.find((f) => f.level === 1);
      const dim2 = observedFadeLevels.find((f) => f.level === 2);
      const faded = observedFadeLevels.find((f) => f.level === 3);
      assert.ok(dim1, "Expected stepped idleFadeLevel 1 event");
      assert.ok(dim2, "Expected stepped idleFadeLevel 2 event");
      assert.ok(faded, "Expected idleFadeLevel 3 faded event");
      assert.strictEqual(dim1.containerTotalNum, 2);
      assert.strictEqual(dim2.containerTotalNum, 2);
      assert.ok(dim1.textColors.every((c) => c >= 1 && c <= 4));
      assert.ok(dim2.textColors.every((c) => c >= 1 && c <= 4));
      assert.ok(Math.max(...dim1.textColors) <= 2, "Expected dimmed brightness at level 1");
      assert.ok(dim2.textColors.every((c) => c === 1), "Expected faintest brightness at level 2");

      const stFaded = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stFaded.idleFaded, true);
      assert.strictEqual(stFaded.idleFadeLevel, 3);
      assert.strictEqual(stFaded.activeScene.source, "call:transcript", "Call scene must remain preserved while faded");
      assert.strictEqual(stFaded.compiled.isBlank, true);
      assert.strictEqual(stFaded.compiled.idleFaded, true);
      assert.strictEqual(stFaded.compiled.sdkContainer.containerTotalNum, 1);
      assert.strictEqual(stFaded.compiled.sdkContainer.textObject[0].containerName, "hud-idle");
      assert.strictEqual(stFaded.compiled.sdkContainer.textObject[0].content, "");

      // Device status heartbeat must NOT wake a faded display
      await fetch(`${idleBase}/api/hud/device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "glasses", connected: true, batteryLevel: 88, isWearing: true }),
      });
      const stAfterHeartbeat = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stAfterHeartbeat.idleFaded, true);

      // Explicit wake API restores active transcript immediately
      const wakeRes = await fetch(`${idleBase}/api/hud/idle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wake: true }),
      }).then((r) => r.json());
      assert.strictEqual(wakeRes.ok, true);
      assert.strictEqual(wakeRes.idleFaded, false);
      assert.strictEqual(wakeRes.idleFadeLevel, 0);
      assert.strictEqual(wakeRes.compiled.isBlank, false);
      assert.strictEqual(wakeRes.compiled.sdkContainer.containerTotalNum, 2);

      // Let it fade again, then wake via Pocket Call SSE turn_added / speaking event
      await new Promise((r) => setTimeout(r, 260));
      assert.strictEqual((await fetch(`${idleBase}/api/state`).then((r) => r.json())).idleFaded, true);

      idleApp.pocketCallBridge.handleSseEvent("call_state", { state: "speaking" });
      let stSpeaking = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stSpeaking.idleFaded, false);
      assert.strictEqual(stSpeaking.idleFadeLevel, 0);

      // Busy call state ("speaking") defers fade-out even past idle timeout
      await new Promise((r) => setTimeout(r, 240));
      stSpeaking = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stSpeaking.idleFaded, false, "Should not fade while Polly is speaking");

      // Settling back to listening + turn_added restarts countdown and eventually fades
      idleApp.pocketCallBridge.handleSseEvent("turn_added", {
        turn: { id: "t_idle_1", role: "assistant", text: "Here is your update." },
      });
      idleApp.pocketCallBridge.handleSseEvent("call_state", { state: "listening" });
      await new Promise((r) => setTimeout(r, 260));
      const stAfterSettle = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stAfterSettle.idleFaded, true);

      // Pinned scene must NOT fade out on inactivity
      await fetch(`${idleBase}/api/hud/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: true }),
      });
      await fetch(`${idleBase}/api/hud/idle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wake: true }),
      });
      await new Promise((r) => setTimeout(r, 250));
      const stPinned = await fetch(`${idleBase}/api/state`).then((r) => r.json());
      assert.strictEqual(stPinned.activeScene.pinned, true);
      assert.strictEqual(stPinned.idleFaded, false, "Pinned scenes must not fade out");
      await fetch(`${idleBase}/api/hud/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: false }),
      });

      // Manual screenOff stays off even if idle wake is requested
      await fetch(`${idleBase}/api/hud/screen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ off: true }),
      });
      const wakeWhileOff = await fetch(`${idleBase}/api/hud/idle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wake: true }),
      }).then((r) => r.json());
      assert.strictEqual(wakeWhileOff.compiled.screenOff, true);
      assert.strictEqual(wakeWhileOff.compiled.isBlank, true);
      await fetch(`${idleBase}/api/hud/screen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ off: false }),
      });

      // Voice commands adjust idleTimeoutSec and persist to disk
      const cmdKeepOn = await fetch(`${idleBase}/api/voice/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "keep screen on" }),
      }).then((r) => r.json());
      assert.strictEqual(cmdKeepOn.ok, true);
      assert.strictEqual(cmdKeepOn.command, "idle_timeout");
      assert.strictEqual(cmdKeepOn.idleTimeoutSec, 0);

      const cmdFade15 = await fetch(`${idleBase}/api/voice/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "auto fade 15 seconds" }),
      }).then((r) => r.json());
      assert.strictEqual(cmdFade15.ok, true);
      assert.strictEqual(cmdFade15.command, "idle_timeout");
      assert.strictEqual(cmdFade15.idleTimeoutSec, 15);

      const reloaded = createHudStore({ dataDir: idleTmpDir });
      assert.strictEqual(reloaded.getSnapshot().idleTimeoutSec, 15);
      reloaded.dispose();
    } finally {
      sseAc.abort();
      await sseTask.catch(() => {});
      await idleApp.stop();
      fs.rmSync(idleTmpDir, { recursive: true, force: true });
    }
  });
});
