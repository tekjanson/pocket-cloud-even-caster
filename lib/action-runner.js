"use strict";

const { loadShared } = require("./shared-loader");
const appKit = loadShared("app-kit");

function createActionRunner({
  store,
  telemetry,
  waymarkClient = null,
  palaceDistiller = null,
  agyComms = null,
  videoCaster = null,
  homeHubUrl = process.env.HOME_HUB_URL || "http://127.0.0.1:3100/home-hub",
  soundCasterUrl = process.env.SOUND_CASTER_URL || "http://127.0.0.1:3600/sound-caster",
  mediaCasterUrl = process.env.MEDIA_CASTER_URL || "http://127.0.0.1:3900/media-caster",
  paperCasterUrl = process.env.PAPER_CASTER_URL || "http://127.0.0.1:4000/paper-caster",
  pocketCallUrl = process.env.POCKET_CALL_URL || "http://127.0.0.1:4400/pocket-call",
  fetchFn = null,
  onPromptAgy = null,
  pocketCallBridge = null,
} = {}) {
  const doFetch = fetchFn || global.fetch;
  let callBridge = pocketCallBridge;

  function setPocketCallBridge(bridge) {
    callBridge = bridge || null;
  }

  function buildQuickMenuScene() {
    const cSnap = callBridge && typeof callBridge.getPublicState === "function" ? callBridge.getPublicState() : null;
    const paused = Boolean(cSnap && cSnap.listeningPaused);
    const running = cSnap && Array.isArray(cSnap.workloads) ? cSnap.workloads.filter((w) => w && w.status === "running").length : 0;
    const pending = cSnap && Array.isArray(cSnap.workloads) ? cSnap.workloads.filter((w) => w && w.status === "pending_approval").length : 0;
    return {
      type: "list",
      title: "Polly · Quick Menu",
      items: [
        {
          id: "qm_pause",
          label: paused ? "Resume Listening" : "Pause Listening",
          value: paused ? "OFF" : "LIVE",
          action: { type: "call_pause_toggle" },
        },
        {
          id: "qm_logs",
          label: "Recent Call Logs",
          value: String((cSnap && Array.isArray(cSnap.activityLogs) && cSnap.activityLogs.length) || 0),
          action: { type: "call_view", view: "logs" },
        },
        {
          id: "qm_workers",
          label: "Background Workers",
          value: pending ? `${pending} ask` : running ? `${running} run` : "0",
          action: { type: "call_view", view: "workers" },
        },
        {
          id: "qm_tools",
          label: "More Tools & Palace",
          value: "Menu",
          action: { type: "scene_preset", preset: "home-menu" },
        },
      ],
      footer: "",
      source: "preset:quick-menu",
    };
  }

  async function postJson(baseUrl, endpoint, payload = {}) {
    if (typeof doFetch !== "function") {
      return { ok: false, error: "fetch unavailable" };
    }
    const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
    const cleanEp = String(endpoint || "").startsWith("/") ? endpoint : `/${endpoint}`;
    const headers = { "Content-Type": "application/json" };
    const tok = appKit.resolveClusterToken();
    if (tok) headers["X-Cluster-Token"] = tok;
    try {
      const res = await doFetch(`${cleanBase}${cleanEp}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload || {}),
        signal: AbortSignal.timeout(4000),
      });
      const data = await res.json().catch(() => ({}));
      return { ok: Boolean(res && res.ok), status: res ? res.status : 0, data };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function buildHomeMenuScene() {
    const snap = store.getSnapshot();
    const scribeOn = Boolean(snap.scribe && snap.scribe.active);
    const micTag = snap.scribe && snap.scribe.micSource === "phone" ? "PH" : "G2";
    const chCount = Array.isArray(snap.channels) ? snap.channels.length : 0;
    return {
      type: "list",
      title: "Pocket Cloud · G2",
      items: [
        {
          id: "nav_palace",
          label: "Palace · Today's Highlights",
          value: String((waymarkClient && waymarkClient.getCachedSnapshot().memories.length) || 0),
          action: { type: "scene_preset", preset: "palace" },
        },
        {
          id: "nav_scribe",
          label: `Scribe (${micTag} Mic)`,
          value: scribeOn ? "LIVE" : "OFF",
          action: { type: "scribe_toggle" },
        },
        {
          id: "nav_comms",
          label: "AGY Comms · Sessions",
          value: "Live",
          action: { type: "comms_list" },
        },
        {
          id: "nav_channels",
          label: "Live Dashboards · Call",
          value: chCount ? String(chCount) : "Call",
          action: { type: "scene_preset", preset: "channels" },
        },
        {
          id: "nav_waymark",
          label: "Waymark · My Sheets",
          value: "Drive",
          action: { type: "waymark_list" },
        },
        {
          id: "nav_quick_note",
          label: "Quick Highlight (Voice)",
          value: micTag,
          action: { type: "voice_prompt", mode: "highlight" },
        },
        {
          id: "nav_home",
          label: "Home & Cluster Status",
          value: "Ctl",
          action: { type: "scene_preset", preset: "home" },
        },
        {
          id: "nav_screen_off",
          label: "Screen Off (Stay Live)",
          value: "Sleep",
          action: { type: "screen_toggle" },
        },
        {
          id: "nav_video",
          label: "Live Video Streams",
          value: (videoCaster && videoCaster.getPublicState().streaming) ? "LIVE" : "Cast",
          action: { type: "video_list" },
        },
      ],
      footer: "",
      source: "preset:home-menu",
    };
  }

  async function buildPalaceScene() {
    const memories = waymarkClient ? await waymarkClient.listMemories({ limit: 15 }) : [];
    const items = [
      {
        id: "palace_quick_note",
        label: "+ Add Highlight (Voice)",
        value: "Mic",
        action: { type: "voice_prompt", mode: "highlight" },
      },
      {
        id: "palace_recap",
        label: "Generate Day Recap",
        value: "Waymark",
        action: { type: "palace_recap" },
      },
    ];
    for (const m of memories.slice(0, 8)) {
      items.push({
        id: m.id,
        label: (m.title || m.content || "Memory").slice(0, 26),
        value: (m.category || "Mem").slice(0, 8),
        action: { type: "memory_open", memory: m },
      });
    }
    return {
      type: "list",
      title: "Mental Palace · Waymark",
      items,
      footer: "",
      source: "preset:palace",
    };
  }

  async function buildWaymarkListScene() {
    const sheets = waymarkClient ? await waymarkClient.listWaymarkSheets() : [];
    const items = [];
    for (const s of sheets.slice(0, 10)) {
      items.push({
        id: `wm_${s.id}`,
        label: s.name.slice(0, 28),
        value: s.isMentalPalace ? "Palace" : "Open",
        action: { type: "waymark_open", sheetId: s.id, name: s.name },
      });
    }
    if (!items.length) {
      return {
        type: "card",
        title: "Waymark Sheets",
        lines: ["No Waymark sheets found.", "Sign into Waymark Google OAuth on workstation to sync."],
        footer: "",
        source: "preset:waymark",
      };
    }
    return {
      type: "list",
      title: "Waymark · Sheets",
      items,
      footer: "",
      source: "preset:waymark",
    };
  }

  async function openWaymarkSheet(sheetId) {
    if (!waymarkClient) {
      return { ok: false, error: "Waymark client unavailable" };
    }
    const preview = await waymarkClient.readSheetPreview(sheetId, { maxRows: 20 });
    if (preview.isChecklist) {
      const items = preview.rows.slice(0, 12).map((row, idx) => {
        const label = String(row[0] || row[1] || `Row ${idx + 2}`).trim();
        const rawStatus = String(row[preview.statusCol] || "").trim();
        const isDone = /^(?:done|true|yes|x|complete|completed|checked)$/i.test(rawStatus);
        return {
          id: `wmr_${sheetId}_${idx + 2}`,
          label: `${isDone ? "[x]" : "[ ]"} ${label.slice(0, 26)}`,
          checked: isDone,
          value: "",
          action: {
            type: "waymark_checkbox",
            sheetId,
            rowNumber: idx + 2,
            statusCol: preview.statusCol,
            currentStatus: rawStatus,
          },
        };
      });
      return {
        ok: true,
        scene: store.pushScene({
          type: "list",
          title: preview.title.slice(0, 32),
          items,
          footer: "",
          source: `waymark:${sheetId}`,
        }),
      };
    }

    const lines = preview.rows.slice(0, 12).map((row) => row.filter(Boolean).slice(0, 3).join(" · "));
    return {
      ok: true,
      scene: store.pushScene({
        type: "card",
        title: preview.title.slice(0, 32),
        lines: lines.length ? lines : ["(Empty Waymark sheet)"],
        footer: "",
        source: `waymark:${sheetId}`,
      }),
    };
  }

  function buildChannelsListScene() {
    const channels = typeof store.listChannels === "function" ? store.listChannels() : [];
    const items = [];
    const hasPocketCall = channels.some((c) => c.id === "pocket-call");
    if (!hasPocketCall) {
      items.push({
        id: "ch_pocket-call",
        label: "Polly · Pocket Call HUD",
        value: "Live",
        action: { type: "scene_preset", preset: "pocket-call" },
      });
    }
    for (const ch of channels.slice(0, 10)) {
      items.push({
        id: `ch_${ch.id}`,
        label: String(ch.title || ch.id).slice(0, 26),
        value: String(ch.app || ch.id).slice(0, 8),
        action: { type: "channel_open", channel: ch.id },
      });
    }
    return {
      type: "list",
      title: "Live HUD Channels",
      items,
      footer: "",
      source: "preset:channels",
    };
  }

  async function openPocketCallDashboard() {
    const cleanUrl = String(pocketCallUrl || "").replace(/\/+$/, "");
    if (typeof doFetch === "function" && cleanUrl) {
      try {
        const headers = { Accept: "application/json" };
        const tok = appKit.resolveClusterToken();
        if (tok) headers["X-Cluster-Token"] = tok;
        const res = await doFetch(`${cleanUrl}/api/hud/dashboard`, {
          headers,
          signal: AbortSignal.timeout(2500),
        });
        if (res && res.ok) {
          const data = await res.json().catch(() => null);
          const scene = data && (data.scene || (data.title ? data : null));
          if (scene) {
            const payload = {
              ...scene,
              channel: "pocket-call",
              source: "channel:pocket-call",
            };
            if (typeof store.upsertChannel === "function") {
              store.upsertChannel("pocket-call", payload, { app: "pocket-call", source: "channel:pocket-call" });
            }
            return { ok: true, scene: store.pushScene(payload) };
          }
        }
      } catch {}
    }
    if (typeof store.openChannel === "function") {
      const opened = store.openChannel("pocket-call", { wake: true });
      if (opened) return { ok: true, cached: true, scene: opened.scene };
    }
    return {
      ok: true,
      offline: true,
      scene: store.pushScene({
        type: "card",
        channel: "pocket-call",
        title: "Polly · Pocket Call",
        lines: ["Pocket Call is offline or idle.", "Start a call or kick off a worker to stream live status."],
        footer: "",
        source: "channel:pocket-call",
      }),
    };
  }

  async function generateAndShowRecap() {
    const memories = waymarkClient ? await waymarkClient.listMemories({ limit: 50 }) : [];
    const sessions = agyComms ? await agyComms.listLiveSessions({ limit: 10 }).catch(() => []) : [];
    const recap = palaceDistiller
      ? palaceDistiller.buildDayRecap({ memories, agySessions: sessions })
      : {
          entry: { title: "Day Recap", category: "Day Recap", content: "No memories yet" },
          scene: { type: "card", title: "Day Recap", lines: ["No memories yet"] },
        };
    if (waymarkClient && recap.counts && recap.counts.total > 0) {
      await waymarkClient.appendMemory(recap.entry).catch(() => {});
    }
    return { ok: true, recap, scene: store.pushScene(recap.scene) };
  }

  async function loadPreset(presetName) {
    const key = String(presetName || "home-menu").trim().toLowerCase();
    if (key === "blank" || key === "clear") {
      return store.clearScene({ force: true, source: "preset:blank" });
    }
    if (key === "call-transcript" || key === "transcript" || key === "call") {
      if (callBridge) {
        const scene = callBridge.setView("transcript", { force: true, pushHistory: false });
        return { ok: true, scene };
      }
      return await openPocketCallDashboard();
    }
    if (key === "call-logs" || key === "logs") {
      if (callBridge) {
        const scene = callBridge.setView("logs", { force: true, pushHistory: true });
        return { ok: true, scene };
      }
    }
    if (key === "quick-menu") {
      return { ok: true, scene: store.pushScene(buildQuickMenuScene()) };
    }
    if (key === "home-menu" || key === "launcher" || key === "menu" || key === "tools") {
      return { ok: true, scene: store.pushScene(buildHomeMenuScene()) };
    }
    if (key === "palace" || key === "mental-palace") {
      return { ok: true, scene: store.pushScene(await buildPalaceScene()) };
    }
    if (key === "waymark") {
      return { ok: true, scene: store.pushScene(await buildWaymarkListScene()) };
    }
    if (key === "comms" || key === "agy-comms") {
      if (!agyComms) throw Object.assign(new Error("AGY Comms unavailable"), { statusCode: 503 });
      return { ok: true, scene: store.pushScene(await agyComms.buildSessionsListScene()) };
    }
    if (key === "channels" || key === "dashboards") {
      return { ok: true, scene: store.pushScene(buildChannelsListScene()) };
    }
    if (key === "pocket-call" || key === "polly") {
      return await openPocketCallDashboard();
    }
    if (key === "recap") {
      return await generateAndShowRecap();
    }
    if (key === "status") {
      const scene = await telemetry.buildStatusScene();
      return { ok: true, scene: store.pushScene(scene) };
    }
    if (key === "home" || key === "home-controls") {
      const scene = await telemetry.buildHomeControlsScene();
      return { ok: true, scene: store.pushScene(scene) };
    }
    if (key === "checklist-demo" || key === "checklist") {
      return {
        ok: true,
        scene: store.pushScene({
          type: "list",
          title: "Workbench Checklist",
          items: [
            { id: "chk_1", label: "Verify 3.3V rail", checked: true, action: { type: "check_toggle" } },
            { id: "chk_2", label: "Flash ESP32 firmware", checked: false, action: { type: "check_toggle" } },
            { id: "chk_3", label: "Check MQTT telemetry", checked: false, action: { type: "check_toggle" } },
            { id: "chk_4", label: "Run cluster smoke test", checked: false, action: { type: "check_toggle" } },
          ],
          footer: "",
          source: "preset:checklist-demo",
        }),
      };
    }
    if (key === "stepper-demo" || key === "stepper") {
      return {
        ok: true,
        scene: store.pushScene({
          type: "stepper",
          title: "Deploy Procedure",
          steps: [
            { title: "Verify Repo Gates", text: "Run make test and make gates before deploying to the cluster.", timerSec: 0 },
            { title: "Push App Bundle", text: "Deploy via clusterctl apps deploy even-caster across web nodes.", timerSec: 30 },
            { title: "Confirm Public HTTPS", text: "Scan QR in Even app and verify live SSE sync over remote gateway.", timerSec: 0 },
          ],
          footer: "",
          source: "preset:stepper-demo",
        }),
      };
    }
    if (key === "pinout-demo" || key === "pinout") {
      return {
        ok: true,
        scene: store.pushScene({
          type: "table",
          title: "ESP32-S3 SPI Pins",
          columns: ["Signal", "GPIO", "Note"],
          rows: [
            ["MOSI", "11", "Display SDI"],
            ["SCK", "12", "SPI Clock"],
            ["MISO", "13", "Optional"],
            ["CS", "10", "Chip Select"],
            ["DC", "9", "Data/Cmd"],
            ["RST", "8", "Active Low"],
          ],
          pin: true,
          footer: "",
          source: "preset:pinout-demo",
        }),
      };
    }
    throw Object.assign(new Error(`Unknown preset '${presetName}'`), { statusCode: 400 });
  }

  async function executeBoundAction(action, label = "Action") {
    if (!action || typeof action !== "object") {
      return { ok: true, noop: true };
    }
    const kind = String(action.type || "").toLowerCase();

    if (kind === "scribe_toggle") {
      const cur = store.getSnapshot().scribe;
      const next = store.setScribe({ active: !cur.active });
      if (store.getSnapshot().activeScene.source === "preset:home-menu") {
        store.pushScene(buildHomeMenuScene(), { pushHistory: false });
      }
      store.pushToast({
        title: next.active ? "Scribe LIVE" : "Scribe Paused",
        body: next.active ? `Recording via ${next.micSource} mic` : "Ambient capture paused",
        ttlMs: 3000,
      });
      return { ok: true, scribe: next };
    }

    if (kind === "voice_prompt") {
      return {
        ok: true,
        triggerVoice: true,
        mode: action.mode || "highlight",
        sessionId: action.sessionId || null,
      };
    }

    if (kind === "comms_list") {
      if (!agyComms) return { ok: false, error: "AGY Comms unavailable" };
      return { ok: true, scene: store.pushScene(await agyComms.buildSessionsListScene()) };
    }

    if (kind === "comms_open") {
      if (!agyComms) return { ok: false, error: "AGY Comms unavailable" };
      return { ok: true, scene: store.pushScene(await agyComms.buildSessionCardScene(action.sessionId)) };
    }

    if (kind === "comms_dispatch_confirm") {
      const pending = store.getSnapshot().pendingVoiceConfirm;
      store.clearPendingVoiceConfirm();
      if (action.confirmSend && pending && agyComms) {
        const res = await agyComms.dispatchToSession({
          sessionId: pending.sessionId || null,
          prompt: pending.transcript,
        });
        if (res && res.sessionId) {
          try {
            const card = await agyComms.buildSessionCardScene(res.sessionId);
            store.pushScene(card, { pushHistory: false });
          } catch {
            store.pushScene(await agyComms.buildSessionsListScene());
          }
        } else {
          store.pushScene(await agyComms.buildSessionsListScene());
        }
        return res;
      }
      return { ok: true, cancelled: true, ...store.goBack() };
    }

    if (kind === "waymark_list") {
      return { ok: true, scene: store.pushScene(await buildWaymarkListScene()) };
    }

    if (kind === "waymark_open") {
      return await openWaymarkSheet(action.sheetId);
    }

    if (kind === "waymark_checkbox") {
      if (!waymarkClient) return { ok: false, error: "Waymark unavailable" };
      const wasDone = /^(?:done|true|yes|x|complete|completed|checked)$/i.test(String(action.currentStatus || ""));
      const nextVal = wasDone ? "Open" : "Done";
      await waymarkClient.toggleSheetCheckbox(action.sheetId, action.rowNumber, action.statusCol, nextVal);
      store.updateActiveScene((s) => {
        const it = s.items[s.selectedIndex];
        if (it) {
          it.checked = !wasDone;
          const clean = it.label.replace(/^\[[ x]\]\s*/i, "");
          it.label = `${!wasDone ? "[x]" : "[ ]"} ${clean}`;
          it.action.currentStatus = nextVal;
        }
      }, "waymark_checkbox");
      store.pushToast({ title: "Waymark Synced", body: `${label} -> ${nextVal}`, ttlMs: 2500 });
      return { ok: true, value: nextVal };
    }

    if (kind === "memory_open" && action.memory) {
      const m = action.memory;
      return {
        ok: true,
        scene: store.pushScene({
          type: "card",
          title: `[${m.category || "Mem"}] ${m.title || "Highlight"}`.slice(0, 32),
          lines: [
            m.content || m.title || "",
            m.tags && m.tags.length ? `Tags: ${m.tags.join(", ")}` : "",
            m.updated ? `At: ${String(m.updated).slice(0, 16).replace("T", " ")}` : "",
          ].filter(Boolean),
          footer: "",
          source: `palace:${m.id}`,
        }),
      };
    }

    if (kind === "palace_recap") {
      return await generateAndShowRecap();
    }

    if (kind === "home_control") {
      const r = await postJson(homeHubUrl, action.endpoint || "/api/control", action.payload || {});
      store.logActivity("action", `Home: ${label} (${r.ok ? "ok" : r.error || r.status})`);
      store.pushToast({
        title: r.ok ? "Home Updated" : "Home Error",
        body: r.ok ? `${label} executed` : r.error || `HTTP ${r.status}`,
        ttlMs: 3000,
      });
      return r;
    }

    if (kind === "sound_control") {
      const r = await postJson(soundCasterUrl, action.endpoint || "/api/mute", action.payload || {});
      store.logActivity("action", `Sound: ${label} (${r.ok ? "ok" : r.error || r.status})`);
      store.pushToast({
        title: r.ok ? "Sound Updated" : "Sound Error",
        body: r.ok ? `${label} executed` : r.error || `HTTP ${r.status}`,
        ttlMs: 3000,
      });
      return r;
    }

    if (kind === "media_control") {
      const r = await postJson(mediaCasterUrl, action.endpoint || "/api/control", action.payload || {});
      store.logActivity("action", `Media: ${label} (${r.ok ? "ok" : r.error || r.status})`);
      store.pushToast({
        title: r.ok ? "Media Updated" : "Media Error",
        body: r.ok ? `${label} executed` : r.error || `HTTP ${r.status}`,
        ttlMs: 3000,
      });
      return r;
    }

    if (kind === "paper_handoff") {
      const snap = store.getSnapshot();
      const s = snap.activeScene;
      const bodyText = [s.title, ...(s.lines || [])].filter(Boolean).join("\n");
      const r = await postJson(paperCasterUrl, "/api/ai/card", {
        title: s.title || "From Glasses",
        body: bodyText || "Pinned from Even G2",
      });
      store.pushToast({
        title: r.ok ? "Sent to Paper Caster" : "Paper Handoff Failed",
        body: r.ok ? "Displayed on e-paper" : r.error || `HTTP ${r.status}`,
        ttlMs: 3000,
      });
      return r;
    }

    if (kind === "scene_preset") {
      return await loadPreset(action.preset || "home-menu");
    }

    if (kind === "channel_open") {
      if (action.channel === "pocket-call") {
        return await openPocketCallDashboard();
      }
      const opened = typeof store.openChannel === "function" ? store.openChannel(action.channel, { wake: true }) : null;
      if (!opened) return { ok: false, error: `Channel '${action.channel || ""}' not found` };
      return { ok: true, scene: opened.scene, channel: opened.channel.id };
    }

    if (kind === "screen_toggle") {
      return { ok: true, ...store.toggleScreenOff("action") };
    }

    if (kind === "display_mode_toggle") {
      const curMode = store.getSnapshot().displayMode === "full" ? "full" : "compact";
      const nextMode = curMode === "compact" ? "full" : "compact";
      const displayMode = store.setDisplayMode(nextMode);
      return { ok: true, displayMode };
    }

    if (kind === "call_pause_toggle" && callBridge) {
      return await callBridge.setListeningPaused({ trigger: "glasses" });
    }

    if (kind === "call_view" && callBridge) {
      const scene = callBridge.setView(action.view || "transcript", { force: true, pushHistory: true });
      return { ok: true, scene };
    }

    if (kind === "call_workload_approve" && callBridge) {
      return await callBridge.handleWorkloadDecision(action.workloadId, "approve");
    }

    if (kind === "call_workload_detail" && action.workload) {
      const w = action.workload;
      return {
        ok: true,
        scene: store.pushScene({
          type: "card",
          title: String(w.title || "Worker").slice(0, 32),
          lines: [
            `Status: ${w.status || "unknown"}`,
            w.resultSummary || w.error || w.progressNote || w.summary || "No details yet.",
          ],
          footer: "",
          source: "call:worker-detail",
        }),
      };
    }

    if (kind === "agy_prompt" && typeof onPromptAgy === "function") {
      return await onPromptAgy(String(action.prompt || label));
    }

    if (kind === "video_list" && videoCaster) {
      const sources = await videoCaster.listSources({ refresh: true }).catch(() => []);
      const curVid = videoCaster.getPublicState();
      const items = sources.map((s) => ({
        id: `vid_${s.id}`,
        label: s.label || s.id,
        value: curVid.streaming && curVid.sourceId === s.id ? "LIVE" : s.online === false ? "Off" : "Cast",
        action: { type: "video_start", sourceId: s.id },
      }));
      if (curVid.streaming) {
        items.unshift({
          id: "vid_fullscreen",
          label: curVid.fullscreen ? "Shrink Back Down" : "Full Screen",
          value: curVid.fullscreen ? "200×100" : "400×200",
          action: { type: "video_fullscreen", fullscreen: !curVid.fullscreen },
        });
        items.unshift({
          id: "vid_stop",
          label: `Stop ${curVid.title || "Stream"}`,
          value: `${curVid.fps}fps`,
          action: { type: "video_stop" },
        });
      }
      if (!items.length) {
        return {
          ok: true,
          scene: store.pushScene({
            type: "card",
            title: "Live Video Streams",
            lines: ["No Frigate, Drone, or custom video streams discovered."],
            footer: "",
            source: "video:list",
          }),
        };
      }
      return {
        ok: true,
        scene: store.pushScene({
          type: "list",
          title: "Live Video Streams",
          items,
          footer: "Select stream to cast to G2",
          source: "video:list",
        }),
      };
    }

    if (kind === "video_start" && videoCaster) {
      return await videoCaster.startStream(action);
    }

    if (kind === "video_fullscreen" && videoCaster) {
      const next = action.fullscreen !== undefined ? Boolean(action.fullscreen) : "toggle";
      return await videoCaster.setFullscreen(next);
    }

    if (kind === "video_stop" && videoCaster) {
      return videoCaster.stopStream({ clearScene: false, ...action });
    }

    return { ok: true, noop: true };
  }

  async function runOrConfirmAction(item) {
    if (!item || !item.action) return { ok: true, noop: true };
    const action = item.action;
    if (action.type === "check_toggle") {
      store.updateActiveScene((s) => {
        const target = s.items.find((it) => it.id === item.id) || s.items[s.selectedIndex];
        if (target) {
          target.checked = !target.checked;
        }
      }, "check_toggle");
      store.logActivity("check", `Toggled: ${item.label}`);
      return { ok: true, toggled: true };
    }

    const needsConfirm = Boolean(item.confirm || action.confirm || action.type === "lock_control" || action.type === "cluster_op");
    const actionId = `act_${item.id || item.label}`;
    if (needsConfirm) {
      const armed = store.consumePendingConfirm(actionId);
      if (!armed) {
        store.setPendingConfirm({
          actionId,
          label: item.label,
          action,
          ttlMs: 8000,
        });
        return { ok: true, confirmArmed: true, label: item.label };
      }
    }

    return await executeBoundAction(action, item.label);
  }

  function normalizeEventSource(raw) {
    if (raw === 1) return "glasses_r";
    if (raw === 3) return "glasses_l";
    if (raw === 2) return "ring";
    if (raw === 0 || raw === null || raw === undefined) return "";
    const s = String(raw).trim().toLowerCase();
    if (!s || s === "0" || s === "touch_event_form_dummy_null") return "";
    if (s === "1" || s === "touch_event_from_glasses_r" || s === "glasses_r" || s === "right") return "glasses_r";
    if (s === "3" || s === "touch_event_from_glasses_l" || s === "glasses_l" || s === "left") return "glasses_l";
    if (s === "2" || s === "touch_event_from_ring" || s === "ring") return "ring";
    return s;
  }

  async function handleInput(ev = {}) {
    const kind = String(ev.kind || "tap").trim().toLowerCase();
    const normSource = normalizeEventSource(ev.eventSource);
    const snap = store.getSnapshot();
    const scene = snap.activeScene;
    const isTranscriptScene = Boolean(scene && (scene.source === "call:transcript" || scene.source === "preset:call-transcript"));
    const isCallSubScene = Boolean(scene && String(scene.source || "").startsWith("call:") && !isTranscriptScene);
    const isFromGlasses = Boolean(ev.fromGlasses === true || ev.eventSource);
    store.updateDeviceStatus({
      lastEvent: kind,
      ...(ev.eventSource ? { lastEventSource: String(ev.eventSource) } : {}),
    });

    if (kind === "long_press") {
      if (normSource === "glasses_l" || normSource === "ring") {
        return { ok: true, ignored: true, reason: "non_right_temple", kind, eventSource: normSource };
      }
      if (videoCaster && videoCaster.getPublicState().streaming) {
        videoCaster.stopStream({ restoreScene: false });
      }
      const callRes =
        callBridge && typeof callBridge.endCall === "function"
          ? await callBridge.endCall({ reason: "glasses_right_long_press" })
          : null;
      store.clearScene({ force: true, source: "long_press_exit" });
      return {
        ok: true,
        action: "end_call_and_exit",
        exitApp: true,
        callEnded: Boolean(callRes && callRes.ended),
        callId: (callRes && callRes.callId) || null,
        remoteOk: Boolean(callRes && callRes.remoteOk),
      };
    }

    const isVideoFeedScene = Boolean(
      scene &&
        scene.type !== "list" &&
        scene.source !== "video:list" &&
        (String(scene.source || "").startsWith("video:") || scene.channel === "video")
    );
    const videoState =
      videoCaster && typeof videoCaster.getPublicState === "function" ? videoCaster.getPublicState() : null;
    const isVideoActive = Boolean(videoState && videoState.streaming);
    const hasActiveCamera = isVideoFeedScene || isVideoActive;

    if (
      hasActiveCamera &&
      (kind === "tap" || kind === "list_select") &&
      normSource !== "ring" &&
      (isFromGlasses || kind === "tap")
    ) {
      const callSnap = callBridge && typeof callBridge.getPublicState === "function" ? callBridge.getPublicState() : null;
      const callPausedNow = Boolean(callSnap && callSnap.listeningPaused);
      const cameraHiddenNow = isVideoActive ? Boolean(videoState && videoState.paused) : callPausedNow;
      const nextPaused = ev.paused !== undefined ? Boolean(ev.paused) : !cameraHiddenNow;
      if (isVideoActive && videoCaster && typeof videoCaster.setPaused === "function") {
        videoCaster.setPaused(nextPaused);
      }
      let pauseRes = null;
      if (callBridge && typeof callBridge.setListeningPaused === "function") {
        const trigger =
          normSource === "glasses_l"
            ? "glasses_left_camera_tap"
            : normSource === "glasses_r"
              ? "glasses_right_camera_tap"
              : "glasses_camera_tap";
        pauseRes = await callBridge.setListeningPaused({ paused: nextPaused, trigger });
      }
      store.logActivity(
        "call",
        nextPaused
          ? `Paused Polly & tucked camera (${normSource || "temple"} tap)`
          : `Resumed Polly & restored camera (${normSource || "temple"} tap)`
      );
      return {
        ok: true,
        action: "toggle_pause",
        paused: nextPaused,
        cameraPaused: nextPaused,
        videoActive: true,
        remoteOk: Boolean(pauseRes && pauseRes.remoteOk),
        eventSource: normSource || "glasses_r",
      };
    }

    if ((kind === "tap" || kind === "list_select") && normSource === "glasses_l") {
      if (callBridge && typeof callBridge.setListeningPaused === "function") {
        const pauseRes = await callBridge.setListeningPaused({ trigger: "glasses_left_tap" });
        store.logActivity(
          "call",
          pauseRes && pauseRes.paused ? "Paused Polly (left temple tap)" : "Resumed Polly (left temple tap)"
        );
        return {
          ok: true,
          action: "toggle_pause",
          paused: Boolean(pauseRes && pauseRes.paused),
          remoteOk: Boolean(pauseRes && pauseRes.remoteOk),
          eventSource: normSource,
        };
      }
      return { ok: true, ignored: true, reason: "call_bridge_unavailable", kind, eventSource: normSource };
    }

    if ((kind === "double_tap" || kind === "back") && hasActiveCamera) {
      if (videoCaster) {
        videoCaster.stopStream({ restoreScene: true });
      }
      const afterScene = store.getSnapshot().activeScene;
      const stillVideo = Boolean(
        afterScene &&
          afterScene.type !== "list" &&
          afterScene.source !== "video:list" &&
          (String(afterScene.source || "").startsWith("video:") || afterScene.channel === "video")
      );
      if (stillVideo && callBridge) {
        callBridge.setView("transcript", { force: true, pushHistory: false });
      }
      return {
        ok: true,
        action: "video_exit",
        stoppedVideo: true,
        scene: store.getSnapshot().activeScene,
      };
    }

    if (isFromGlasses && !snap.touchInputEnabled) {
      return { ok: true, ignored: true, reason: "voice_only_mode", kind };
    }

    // When screen is off (app still running), any tap/gesture wakes the display cleanly without running items
    if (snap.screenOff) {
      if (kind === "menu_click") {
        const itemId = Number(ev.itemId || 0);
        store.setScreenOff(false, "menu");
        if (itemId === 6) {
          return { ok: true, wokeScreen: true, screenOff: false, scene: store.getSnapshot().activeScene };
        }
      } else if (
        kind === "tap" ||
        kind === "list_select" ||
        kind === "double_tap" ||
        kind === "scroll_up" ||
        kind === "scroll_down" ||
        kind === "back"
      ) {
        store.setScreenOff(false, kind);
        return { ok: true, wokeScreen: true, screenOff: false, scene: store.getSnapshot().activeScene };
      }
    }

    if (snap.idleFaded && typeof store.wakeFromIdle === "function") {
      if (
        kind === "menu_click" ||
        kind === "tap" ||
        kind === "list_select" ||
        kind === "double_tap" ||
        kind === "scroll_up" ||
        kind === "scroll_down" ||
        kind === "back"
      ) {
        store.wakeFromIdle(kind);
        return { ok: true, wokeFromIdle: true, idleFaded: false, scene: store.getSnapshot().activeScene };
      }
    }

    if (typeof store.noteActivity === "function") {
      store.noteActivity(kind, { wake: true });
    }

    // Any tap dismisses an active toast cleanly
    if (snap.activeToast && (kind === "tap" || kind === "double_tap" || kind === "back")) {
      store.dismissToast();
      return { ok: true, dismissedToast: true };
    }

    if (kind === "confirm" && snap.pendingConfirm) {
      const pc = store.consumePendingConfirm();
      if (pc && pc.action) {
        return await executeBoundAction(pc.action, pc.label);
      }
      return { ok: false, error: "No pending confirmation" };
    }

    if (kind === "back") {
      if ((isCallSubScene || scene.source === "preset:quick-menu") && callBridge) {
        const nextScene = callBridge.setView("transcript", { force: true, pushHistory: false });
        return { ok: true, scene: nextScene };
      }
      return { ok: true, ...store.goBack() };
    }

    if (kind === "double_tap") {
      if (isTranscriptScene) {
        return { ok: true, scene: store.pushScene(buildQuickMenuScene()) };
      }
      if (isCallSubScene || scene.source === "preset:quick-menu") {
        if (callBridge) {
          const nextScene = callBridge.setView("transcript", { force: true, pushHistory: false });
          return { ok: true, scene: nextScene };
        }
      }
      if (scene.source === "preset:home-menu" || !snap.history || snap.history.length === 0) {
        return { ok: true, ...store.setScreenOff(true, "double_tap") };
      }
      return { ok: true, ...store.goBack() };
    }

    if (kind === "menu_click") {
      const itemId = Number(ev.itemId || 0);
      if (itemId === 1) {
        if (callBridge) return { ok: true, scene: callBridge.setView("transcript", { force: true, pushHistory: false }) };
        return await loadPreset("call-transcript");
      }
      if (itemId === 2) {
        if (callBridge) return await callBridge.setListeningPaused({ trigger: "menu" });
        return await executeBoundAction({ type: "scribe_toggle" }, "Scribe");
      }
      if (itemId === 3) {
        if (callBridge) return { ok: true, scene: callBridge.setView("logs", { force: true, pushHistory: true }) };
        return await loadPreset("call-logs");
      }
      if (itemId === 4) {
        if (callBridge) return { ok: true, scene: callBridge.setView("workers", { force: true, pushHistory: true }) };
        return await loadPreset("pocket-call");
      }
      if (itemId === 5) return await loadPreset("home-menu");
      if (itemId === 6) return { ok: true, ...store.setScreenOff(true, "menu") };
      return { ok: false, error: `Unknown menu itemID ${itemId}` };
    }

    if (kind === "long_press") {
      if (callBridge) {
        const cSnap = callBridge.getPublicState();
        if (cSnap && cSnap.listeningPaused) {
          return await callBridge.setListeningPaused({ paused: false, trigger: "long_press" });
        }
      }
      return { ok: true, triggerVoice: true, mode: "call" };
    }

    if (kind === "scroll_up" || kind === "scroll_down") {
      const dir = kind === "scroll_down" ? 1 : -1;
      if (isTranscriptScene && callBridge) {
        const nextScene = callBridge.scrollTranscript(dir);
        return { ok: true, scene: nextScene };
      }
      if (scene.type === "list" && scene.items.length > 0) {
        const nextIdx = Math.max(0, Math.min(scene.items.length - 1, scene.selectedIndex + dir));
        store.updateActiveScene((s) => {
          s.selectedIndex = nextIdx;
        }, "scroll");
        return { ok: true, selectedIndex: nextIdx };
      }
      if (scene.type === "stepper" && scene.steps.length > 0) {
        const nextStep = Math.max(0, Math.min(scene.steps.length - 1, scene.stepIndex + dir));
        store.updateActiveScene((s) => {
          s.stepIndex = nextStep;
        }, "scroll");
        return { ok: true, stepIndex: nextStep };
      }
      const nextPage = Math.max(0, scene.page + dir);
      store.updateActiveScene((s) => {
        s.page = nextPage;
      }, "scroll");
      return { ok: true, page: nextPage };
    }

    if (kind === "list_select" || kind === "tap") {
      if (scene.type === "blank") {
        const backRes = store.goBack();
        if (backRes.restored && backRes.scene && backRes.scene.type !== "blank") {
          return { ok: true, wokeScreen: true, ...backRes };
        }
        return await loadPreset("call-transcript");
      }
      if (isTranscriptScene && kind === "tap" && callBridge) {
        return await callBridge.setListeningPaused({ trigger: "glasses_tap" });
      }
      if (scene.type === "list" && scene.items.length > 0) {
        const pageSize = snap.displayMode === "full" ? 5 : 4;
        const startIdx = Math.floor((scene.selectedIndex || 0) / pageSize) * pageSize;
        const rawIdx = ev.index !== undefined && ev.index !== null ? Number(ev.index) || 0 : null;
        const resolvedIdx = rawIdx !== null ? (ev.pageLocal ? startIdx + rawIdx : rawIdx) : scene.selectedIndex;
        const idx = Math.max(0, Math.min(scene.items.length - 1, resolvedIdx));
        if (idx !== scene.selectedIndex) {
          store.updateActiveScene((s) => {
            s.selectedIndex = idx;
          }, "select");
        }
        const item = store.getSnapshot().activeScene.items[idx];
        return await runOrConfirmAction(item);
      }
      if (scene.type === "stepper" && scene.steps.length > 0) {
        const nextStep = (scene.stepIndex + 1) % scene.steps.length;
        store.updateActiveScene((s) => {
          s.stepIndex = nextStep;
        }, "step_next");
        return { ok: true, stepIndex: nextStep };
      }
      // On comms session detail card, tapping opens voice reply option
      if (scene.source && scene.source.startsWith("comms:session:")) {
        const sid = scene.source.slice("comms:session:".length);
        return { ok: true, triggerVoice: true, mode: "agy_reply", sessionId: sid };
      }
      return { ok: true, sceneId: scene.id };
    }

    return { ok: true, ignored: kind };
  }

  return {
    setPocketCallBridge,
    buildHomeMenuScene,
    buildQuickMenuScene,
    loadPreset,
    executeBoundAction,
    handleInput,
  };
}

module.exports = {
  createActionRunner,
};
