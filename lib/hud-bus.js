"use strict";

const { loadShared } = require("./shared-loader");
const { compileScene } = require("./hud-compiler");
const { sanitizeChannelId } = require("./hud-store");

const appKit = loadShared("app-kit");
const HUD_MQTT_TOPICS = appKit.HUD_MQTT_TOPICS || {
  push: "pocketcloud/v1/hud/push",
  scene: "pocketcloud/v1/hud/scene",
  toast: "pocketcloud/v1/hud/toast",
  clear: "pocketcloud/v1/hud/clear",
  channelsPrefix: "pocketcloud/v1/hud/channels",
  channelsFilter: "pocketcloud/v1/hud/channels/+",
  g2FinderHud: "pocketcloud/v1/g2/hud",
  cmdDomain: "hud",
  cmdScope: "even-caster",
};

const PUSH_ID_TTL_MS = 15000;
const MAX_PUSH_IDS = 200;

function createHudDispatcher({ store, actionRunner = null, bus = null, videoCaster = null } = {}) {
  const recentPushIds = new Map();
  let attachedBus = null;

  function isVideoScene(scene) {
    return Boolean(scene && (scene.channel === "video" || String(scene.source || "").startsWith("video:")));
  }

  function isVideoActive() {
    return Boolean(
      videoCaster && typeof videoCaster.getPublicState === "function" && videoCaster.getPublicState().streaming
    );
  }

  function stopVideoIfActive({ restoreScene = false } = {}) {
    if (!videoCaster || typeof videoCaster.stopStream !== "function") return { stopped: false };
    const cur = typeof store.getSnapshot === "function" ? store.getSnapshot().activeScene : null;
    if (isVideoActive() || isVideoScene(cur)) {
      return videoCaster.stopStream({ restoreScene });
    }
    return { stopped: false };
  }

  function recordAndCheckDuplicate(pushId) {
    if (!pushId) return false;
    const key = String(pushId).trim();
    if (!key) return false;
    const now = Date.now();
    const prev = recentPushIds.get(key);
    if (prev && now - prev < PUSH_ID_TTL_MS) {
      return true;
    }
    recentPushIds.set(key, now);
    if (recentPushIds.size > MAX_PUSH_IDS) {
      for (const [k, ts] of recentPushIds.entries()) {
        if (now - ts >= PUSH_ID_TTL_MS || recentPushIds.size > MAX_PUSH_IDS) {
          recentPushIds.delete(k);
        } else {
          break;
        }
      }
    }
    return false;
  }

  function buildScenePayload(raw = {}, sourceOverride = "") {
    return {
      type: raw.type || "card",
      title: raw.title,
      subtitle: raw.subtitle,
      lines: raw.lines,
      body: raw.body,
      items: raw.items,
      steps: raw.steps,
      columns: raw.columns,
      rows: raw.rows,
      imageData: raw.imageData,
      imageWidth: raw.imageWidth,
      imageHeight: raw.imageHeight,
      visual: raw.visual,
      minimal: raw.minimal,
      footer: raw.footer,
      pin: raw.pin,
      pinned: raw.pinned,
      ttlMs: raw.ttlMs,
      page: raw.page,
      selectedIndex: raw.selectedIndex,
      source: sourceOverride || raw.source || "hud-push",
    };
  }

  function pushOptionalToast(raw, defaultSource) {
    if (!raw || !raw.alsoToast || typeof raw.alsoToast !== "object") return null;
    const t = raw.alsoToast;
    return store.pushToast({
      title: t.title || raw.title || "Pocket Cloud",
      body: t.body || "",
      ttlMs: t.ttlMs,
      priority: t.priority || "normal",
      source: t.source || defaultSource || raw.source || "hud-push",
    });
  }

  function emitHudEvent(type, data) {
    if (!attachedBus || typeof attachedBus.emitEvent !== "function") return;
    try {
      attachedBus.emitEvent("hud", type, { data });
    } catch {}
  }

  async function handlePush(rawPayload = {}, { transport = "http" } = {}) {
    if (!rawPayload || typeof rawPayload !== "object") {
      return { ok: false, statusCode: 400, error: "Invalid HUD push payload" };
    }

    const pushId = rawPayload.pushId ? String(rawPayload.pushId).trim() : "";
    if (pushId && recordAndCheckDuplicate(pushId)) {
      return { ok: true, deduplicated: true, pushId, transport };
    }

    const source = String(rawPayload.source || (transport === "mqtt" ? "mqtt:hud" : "http:hud")).trim();
    const kind = String(
      rawPayload.kind || rawPayload.action || (rawPayload.toast === true ? "toast" : "scene")
    )
      .trim()
      .toLowerCase();

    if (kind === "toast") {
      if (rawPayload.wake === true && store.getSnapshot().screenOff) {
        store.setScreenOff(false, "hud_toast");
      }
      const res = store.pushToast({
        title: rawPayload.title || "Pocket Cloud",
        body: rawPayload.body || (Array.isArray(rawPayload.lines) ? rawPayload.lines.join(" · ") : ""),
        ttlMs: rawPayload.ttlMs,
        priority: rawPayload.priority || "normal",
        source,
      });
      return { ok: true, kind: "toast", transport, pushId: pushId || undefined, ...res, compiled: compileScene(store.getSnapshot()) };
    }

    if (kind === "clear") {
      stopVideoIfActive({ restoreScene: false });
      const res = store.clearScene({ force: rawPayload.force !== false, source });
      return { ok: true, kind: "clear", transport, pushId: pushId || undefined, ...res, compiled: compileScene(store.getSnapshot()) };
    }

    if (kind === "back") {
      const cur = typeof store.getSnapshot === "function" ? store.getSnapshot().activeScene : null;
      if (videoCaster && (isVideoActive() || isVideoScene(cur))) {
        videoCaster.stopStream({ restoreScene: true });
        return {
          ok: true,
          kind: "back",
          stoppedVideo: true,
          transport,
          pushId: pushId || undefined,
          scene: store.getSnapshot().activeScene,
          compiled: compileScene(store.getSnapshot()),
        };
      }
      const res = store.goBack();
      return { ok: true, kind: "back", transport, pushId: pushId || undefined, ...res, compiled: compileScene(store.getSnapshot()) };
    }

    if (kind === "preset") {
      if (!actionRunner) {
        return { ok: false, statusCode: 503, error: "Action runner unavailable" };
      }
      const targetPreset = String(rawPayload.preset || "home-menu").trim().toLowerCase();
      if (targetPreset !== "home-menu" && targetPreset !== "quick-menu" && isVideoActive()) {
        videoCaster.stopStream({ restoreScene: false });
      }
      const out = await actionRunner.loadPreset(rawPayload.preset || "home-menu");
      return { ok: true, kind: "preset", transport, pushId: pushId || undefined, ...out, compiled: compileScene(store.getSnapshot()) };
    }

    if (kind === "wake" || kind === "sleep" || kind === "screen") {
      const off =
        kind === "sleep"
          ? true
          : kind === "wake"
            ? false
            : Boolean(rawPayload.off !== undefined ? rawPayload.off : rawPayload.screenOff);
      if (off) {
        stopVideoIfActive({ restoreScene: true });
      }
      const res = store.setScreenOff(off, source);
      return { ok: true, kind, transport, pushId: pushId || undefined, ...res, compiled: compileScene(store.getSnapshot()) };
    }

    if (kind === "channel") {
      const chId = sanitizeChannelId(rawPayload.channel || rawPayload.id || "");
      if (chId && chId !== "video" && isVideoActive() && store.getSnapshot().channels && store.getSnapshot().channels[chId]) {
        videoCaster.stopStream({ restoreScene: false });
      }
      const opened = chId ? store.openChannel(chId, { wake: rawPayload.wake !== false }) : null;
      if (!opened) {
        return { ok: false, statusCode: 404, error: `Unknown HUD channel '${rawPayload.channel || ""}'` };
      }
      return {
        ok: true,
        kind: "channel",
        transport,
        pushId: pushId || undefined,
        channel: opened.channel.id,
        scene: opened.scene,
        compiled: compileScene(store.getSnapshot()),
      };
    }

    // Default: "scene" or "dashboard"
    const channelId = rawPayload.channel ? sanitizeChannelId(rawPayload.channel) : "";
    const sceneSource = channelId ? `channel:${channelId}` : source;
    const sceneInput = buildScenePayload(rawPayload, sceneSource);

    if (channelId) {
      sceneInput.channel = channelId;
      store.upsertChannel(channelId, sceneInput, {
        app: rawPayload.app || rawPayload.source || channelId,
        source: sceneSource,
      });

      const active = store.getSnapshot().activeScene;
      const activeSource = String((active && active.source) || "");
      const workflowOwned = activeSource.startsWith("call:") || activeSource.startsWith("workflow:");
      const isViewingChannel = Boolean(
        !workflowOwned && active && (active.channel === channelId || active.source === `channel:${channelId}`)
      );
      const shouldActivate =
        rawPayload.activate === true
          ? true
          : rawPayload.ifActiveChannel === true
            ? isViewingChannel
            : rawPayload.activate !== false;

      if (!shouldActivate) {
        const allowToast = !(
          workflowOwned &&
          rawPayload.ifActiveChannel === true &&
          rawPayload.alsoToast &&
          rawPayload.alsoToast.priority !== "high" &&
          rawPayload.alsoToast.priority !== "critical"
        );
        const toastRes = allowToast ? pushOptionalToast(rawPayload, sceneSource) : null;
        return {
          ok: true,
          kind,
          transport,
          pushId: pushId || undefined,
          channel: channelId,
          active: false,
          updatedChannelOnly: true,
          toast: toastRes,
        };
      }

      if (channelId !== "video" && isVideoActive()) {
        videoCaster.stopStream({ restoreScene: false });
      }
      if (rawPayload.wake !== false && (rawPayload.wake === true || !isViewingChannel) && store.getSnapshot().screenOff) {
        store.setScreenOff(false, "hud_push");
      }
      const scene = store.pushScene(sceneInput, {
        replace: Boolean(rawPayload.replace !== false && isViewingChannel),
        pushHistory: !isViewingChannel,
      });
      const toastRes = pushOptionalToast(rawPayload, sceneSource);
      emitHudEvent("scene_updated", {
        id: scene.id,
        type: scene.type,
        title: scene.title,
        channel: channelId,
        source: scene.source,
      });
      return {
        ok: true,
        kind,
        transport,
        pushId: pushId || undefined,
        channel: channelId,
        active: true,
        replacedInPlace: isViewingChannel,
        scene,
        toast: toastRes,
        compiled: compileScene(store.getSnapshot()),
      };
    }

    if (!String(sceneSource || "").startsWith("video:") && isVideoActive()) {
      videoCaster.stopStream({ restoreScene: false });
    }
    if (rawPayload.wake === true && store.getSnapshot().screenOff) {
      store.setScreenOff(false, "hud_push");
    }
    const scene = store.pushScene(sceneInput, { replace: Boolean(rawPayload.replace) });
    const toastRes = pushOptionalToast(rawPayload, source);
    emitHudEvent("scene_updated", {
      id: scene.id,
      type: scene.type,
      title: scene.title,
      source: scene.source,
    });
    return {
      ok: true,
      kind,
      transport,
      pushId: pushId || undefined,
      active: true,
      scene,
      toast: toastRes,
      compiled: compileScene(store.getSnapshot()),
    };
  }

  function handleG2FinderMessage(payload) {
    if (!payload || typeof payload !== "object") return;
    const state = String(payload.state || "idle").trim().toLowerCase();
    const query = String(payload.query || "").trim();
    const text = String(payload.text || "").trim();
    if (!text && !query) return;
    const lines = [
      query ? `Target: ${query}` : "",
      text || `State: ${state}`,
      payload.confidence ? `Confidence: ${Math.round(Number(payload.confidence) * 100)}%` : "",
      payload.nodeId ? `Node: ${payload.nodeId}` : "",
    ].filter(Boolean);
    handlePush(
      {
        kind: "dashboard",
        channel: "vision-lab",
        app: "vision-lab",
        type: "card",
        title: state === "found" ? `Found: ${query || "Target"}` : `G2 Finder · ${state}`,
        lines,
        footer: "Vision Lab · G2 Finder",
        ifActiveChannel: state !== "found",
        activate: state === "found" ? true : undefined,
        alsoToast: state === "found" ? { title: "G2 Finder", body: text || query, priority: "high", ttlMs: 5000 } : null,
        source: "mqtt:g2-finder",
      },
      { transport: "mqtt" }
    ).catch(() => {});
  }

  function handleBusEventEnvelope(topic, payload) {
    if (!payload || typeof payload !== "object") return;
    const t = String(topic || "").toLowerCase();
    const domain = String(payload.domain || "").toLowerCase();
    if (t.includes("frigate") || domain === "frigate") {
      const inner = payload.data && typeof payload.data === "object" ? payload.data : payload;
      const label = inner.label || "Motion";
      const cam = inner.camera || "Camera";
      store.pushToast({
        title: `Frigate: ${cam}`,
        body: `${label} detected`,
        priority: label === "person" ? "high" : "normal",
        ttlMs: 6000,
        source: "mqtt:frigate",
      });
    } else if (t.includes("guardian") || domain === "guardian") {
      const inner = payload.data && typeof payload.data === "object" ? payload.data : payload;
      const summary = payload.summary || inner.summary || inner.headline;
      const isSweep = t.endsWith("/sweep");
      const isEscalation = t.endsWith("/escalation");
      const isCogState = t.endsWith("/cog_state");
      const mood = String(inner.mood || "").toLowerCase();
      const mutatingCount = Number(inner.mutatingActionsExecuted || 0);
      if (isSweep) {
        if ((mood === "healthy" || mood === "adapted") && !(mutatingCount > 0)) return;
        if (inner.needsEscalation === true) return;
      }
      if (isCogState && inner.priority === "low") return;
      if (summary) {
        store.pushToast({
          title: "Guardian",
          body: String(summary),
          priority: inner.priority || payload.priority || (isEscalation || mood === "critical" ? "high" : "normal"),
          ttlMs: 6000,
          source: "mqtt:guardian",
        });
      }
    }
  }

  function attachBus(busClient, { skipOnCommand = false } = {}) {
    if (!busClient || attachedBus === busClient) return;
    attachedBus = busClient;

    if (typeof busClient.subscribe === "function") {
      busClient.subscribe(HUD_MQTT_TOPICS.push, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handlePush(payload, { transport: "mqtt" }).catch(() => {});
      });

      busClient.subscribe(HUD_MQTT_TOPICS.scene, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handlePush({ ...payload, kind: "scene" }, { transport: "mqtt" }).catch(() => {});
      });

      busClient.subscribe(HUD_MQTT_TOPICS.toast, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handlePush({ ...payload, kind: "toast" }, { transport: "mqtt" }).catch(() => {});
      });

      busClient.subscribe(HUD_MQTT_TOPICS.clear, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : {};
        handlePush({ ...payload, kind: "clear" }, { transport: "mqtt" }).catch(() => {});
      });

      busClient.subscribe(HUD_MQTT_TOPICS.channelsFilter, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (!payload || !msg.topic) return;
        const ch = sanitizeChannelId(String(msg.topic).split("/").pop() || payload.channel || "");
        if (!ch) return;
        handlePush(
          {
            ...payload,
            kind: payload.kind || "dashboard",
            channel: ch,
            ifActiveChannel: payload.activate === true ? false : payload.ifActiveChannel !== false,
          },
          { transport: "mqtt" }
        ).catch(() => {});
      });

      busClient.subscribe(HUD_MQTT_TOPICS.g2FinderHud, (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handleG2FinderMessage(payload);
      });

      busClient.subscribe("pocketcloud/v1/events/+/+/+", (msg) => {
        const payload = msg && msg.json && typeof msg.json === "object" ? msg.json : null;
        if (payload) handleBusEventEnvelope(msg.topic, payload);
      });
    }

    if (!skipOnCommand && typeof busClient.onCommand === "function") {
      busClient.onCommand(HUD_MQTT_TOPICS.cmdDomain, HUD_MQTT_TOPICS.cmdScope, async (action, params = {}) => {
        const act = String(action || "status").trim().toLowerCase();
        if (act === "status") {
          const snap = store.getSnapshot();
          return { ok: true, activeScene: snap.activeScene, channels: snap.channels, compiled: compileScene(snap) };
        }
        if (act === "channels") {
          return { ok: true, channels: store.listChannels() };
        }
        if (["push", "scene", "dashboard", "toast", "clear", "back", "preset", "channel", "wake", "sleep", "screen"].includes(act)) {
          return await handlePush({ ...params, kind: act === "push" ? params.kind || "scene" : act }, { transport: "mqtt_cmd" });
        }
        throw new Error(`Unsupported HUD command '${act}'`);
      });
    }
  }

  if (bus) {
    attachBus(bus);
  }

  return {
    handlePush,
    attachBus,
  };
}

module.exports = {
  createHudDispatcher,
  HUD_MQTT_TOPICS,
};
