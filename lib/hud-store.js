"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const VALID_SCENE_TYPES = new Set(["card", "list", "stepper", "table", "visual", "blank"]);
const VALID_PROFILES = new Set(["personal", "work", "home"]);
const VALID_DISPLAY_MODES = new Set(["compact", "full"]);
const VALID_EVEN_AI_MODES = new Set(["default", "pinned", "rolling", "follow_active"]);
const MAX_HISTORY = 25;
const MAX_ACTIVITY = 40;
const MAX_CHANNELS = 24;
const DEFAULT_IDLE_TIMEOUT_SEC = 20;
const DEFAULT_IDLE_FADE_STEP_MS = 700;
const IDLE_FADE_MAX_LEVEL = 3;

function normalizeIdleTimeoutSec(raw) {
  if (raw === null || raw === false || raw === "") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 1) return Math.max(0.05, Math.min(3600, n));
  return Math.max(1, Math.min(3600, Math.round(n)));
}

function sanitizeChannelId(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}

function makeId(prefix = "hud") {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function normalizeScene(input = {}, prev = null) {
  const rawType = String(input.type || (prev && prev.type) || "card").trim().toLowerCase();
  const type = VALID_SCENE_TYPES.has(rawType) ? rawType : "card";
  const now = new Date().toISOString();

  const items = Array.isArray(input.items)
    ? input.items.map((it, idx) => {
        if (typeof it === "string") {
          return {
            id: `item_${idx}`,
            label: it.trim(),
            checked: false,
            value: "",
            action: null,
            confirm: false,
          };
        }
        const obj = it && typeof it === "object" ? it : {};
        return {
          id: String(obj.id || `item_${idx}`),
          label: String(obj.label || obj.name || obj.text || `Item ${idx + 1}`).trim(),
          checked: Boolean(obj.checked),
          value: obj.value != null ? String(obj.value) : "",
          action: obj.action && typeof obj.action === "object" ? obj.action : null,
          confirm: Boolean(obj.confirm || (obj.action && obj.action.confirm)),
        };
      })
    : [];

  const steps = Array.isArray(input.steps)
    ? input.steps.map((st, idx) => {
        if (typeof st === "string") {
          return {
            title: `Step ${idx + 1}`,
            text: st.trim(),
            timerSec: 0,
          };
        }
        const obj = st && typeof st === "object" ? st : {};
        return {
          title: String(obj.title || `Step ${idx + 1}`).trim(),
          text: String(obj.text || obj.body || obj.detail || "").trim(),
          timerSec: Math.max(0, Math.min(86400, Number(obj.timerSec || 0) || 0)),
        };
      })
    : [];

  const lines = Array.isArray(input.lines)
    ? input.lines.map((l) => String(l ?? "").trimRight()).filter((l) => l.length > 0)
    : typeof input.body === "string" && input.body.trim()
      ? input.body
          .split(/\r?\n/)
          .map((l) => l.trimRight())
          .filter((l) => l.length > 0)
      : [];

  const columns = Array.isArray(input.columns) ? input.columns.map((c) => String(c || "").trim()).filter(Boolean) : [];
  const rows = Array.isArray(input.rows)
    ? input.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "").trim()) : [String(r ?? "").trim()]))
    : [];

  const ttlMs =
    input.ttlMs !== undefined && input.ttlMs !== null && Number(input.ttlMs) > 0
      ? Math.max(1000, Math.min(24 * 3600 * 1000, Number(input.ttlMs)))
      : null;

  return {
    id: String(input.id || makeId("scn")),
    type,
    title: String(input.title || (type === "blank" ? "" : "Pocket Cloud HUD")).trim().slice(0, 80),
    subtitle: String(input.subtitle || "").trim().slice(0, 80),
    lines,
    items,
    steps,
    stepIndex: Math.max(0, Math.min(Math.max(0, steps.length - 1), Number(input.stepIndex || 0) || 0)),
    columns,
    rows,
    imageData: Array.isArray(input.imageData) ? input.imageData : null,
    imageTiles: Array.isArray(input.imageTiles) ? input.imageTiles : null,
    fullscreen: Boolean(input.fullscreen),
    previewDataUrl: String(input.previewDataUrl || ""),
    imageWidth: Number(input.imageWidth || 0) || 0,
    imageHeight: Number(input.imageHeight || 0) || 0,
    imageKey: String(input.imageKey || "").trim().slice(0, 80),
    visual: input.visual && typeof input.visual === "object" ? { ...input.visual } : null,
    minimal: Boolean(input.minimal),
    footer: String(input.footer || "").trim().slice(0, 80),
    page: Math.max(0, Number(input.page || 0) || 0),
    selectedIndex: Math.max(
      0,
      Math.min(Math.max(0, items.length - 1), Number(input.selectedIndex || 0) || 0)
    ),
    pinned: Boolean(input.pinned !== undefined ? input.pinned : input.pin),
    channel: input.channel ? sanitizeChannelId(input.channel) : "",
    source: String(input.source || "manual").trim(),
    ttlMs,
    expiresAt: ttlMs ? Date.now() + ttlMs : null,
    createdAt: (input.createdAt && String(input.createdAt)) || now,
    updatedAt: now,
  };
}

function createBlankScene(source = "system") {
  return normalizeScene({
    type: "blank",
    title: "",
    lines: [],
    footer: "",
    pinned: false,
    source,
  });
}

function stripHeavySceneMedia(scene) {
  if (!scene || typeof scene !== "object") return scene;
  const hasMedia =
    (Array.isArray(scene.imageData) && scene.imageData.length > 0) ||
    (Array.isArray(scene.imageTiles) && scene.imageTiles.length > 0) ||
    Boolean(scene.previewDataUrl);
  if (!hasMedia) return scene;
  return {
    ...scene,
    imageData: null,
    imageTiles: null,
    previewDataUrl: "",
  };
}

function createHudStore({
  dataDir = null,
  onChange = null,
  idleTimeoutSec = undefined,
  idleFadeStepMs = undefined,
  isBusy = null,
} = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const statePath = path.join(rootDir, "state.json");
  const hasExplicitIdleTimeout = idleTimeoutSec !== undefined;
  const initialIdleTimeoutSec = hasExplicitIdleTimeout
    ? normalizeIdleTimeoutSec(idleTimeoutSec)
    : process.env.HUD_IDLE_TIMEOUT_SEC !== undefined
      ? normalizeIdleTimeoutSec(process.env.HUD_IDLE_TIMEOUT_SEC)
      : DEFAULT_IDLE_TIMEOUT_SEC;
  const fadeStepMs =
    idleFadeStepMs !== undefined && Number.isFinite(Number(idleFadeStepMs))
      ? Math.max(25, Number(idleFadeStepMs))
      : DEFAULT_IDLE_FADE_STEP_MS;

  let state = {
    activeScene: createBlankScene("boot"),
    activeToast: null,
    history: [],
    profile: "personal",
    screenOff: false,
    idleTimeoutSec: initialIdleTimeoutSec,
    idleFadeLevel: 0,
    idleFaded: false,
    lastActivityAt: Date.now(),
    displayMode: "full",
    touchInputEnabled: false,
    activeWorkflowId: "call",
    deviceStatus: {
      mode: "simulator",
      connected: false,
      sn: "",
      batteryLevel: null,
      isWearing: false,
      isCharging: false,
      isInCase: false,
      lastSeenAt: null,
      lastEvent: null,
    },
    pendingConfirm: null,
    pendingVoiceConfirm: null,
    scribe: {
      active: false,
      micSource: "glasses",
      chunksProcessed: 0,
      memoriesCaptured: 0,
      lastHeard: "",
      lastRecall: null,
      updatedAt: null,
    },
    agySessionId: null,
    agyStatus: {
      state: "idle",
      transcript: "",
      detail: "",
      lastPrompt: "",
      lastRunId: null,
      lastError: null,
      updatedAt: null,
    },
    evenAi: {
      sessionMode: "default",
      pinnedSessionId: null,
      pinnedSessionTitle: null,
      updatedAt: null,
    },
    channels: {},
    activityLog: [],
    revision: 1,
  };

  let toastTimer = null;
  let confirmTimer = null;
  let sceneTtlTimer = null;
  let idleTimer = null;
  let busyCheckFn = typeof isBusy === "function" ? isBusy : null;

  function load() {
    try {
      if (!fs.existsSync(statePath)) return;
      const raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (!raw || typeof raw !== "object") return;
      if (raw.activeScene && typeof raw.activeScene === "object") {
        const loadedScene = normalizeScene(raw.activeScene);
        const isStaleTouchMenu =
          loadedScene.type === "list" ||
          loadedScene.source === "preset:home-menu" ||
          loadedScene.source === "preset:quick-menu";
        if (!isStaleTouchMenu) {
          state.activeScene = loadedScene;
        }
      }
      if (Array.isArray(raw.history)) {
        state.history = raw.history.slice(0, MAX_HISTORY).map((s) => stripHeavySceneMedia(normalizeScene(s)));
      }
      if (VALID_PROFILES.has(raw.profile)) {
        state.profile = raw.profile;
      }
      if (!hasExplicitIdleTimeout && raw.idleTimeoutSec !== undefined) {
        state.idleTimeoutSec = normalizeIdleTimeoutSec(raw.idleTimeoutSec);
      }
      if (VALID_DISPLAY_MODES.has(raw.displayMode)) {
        state.displayMode = raw.displayMode;
      }
      if (typeof raw.touchInputEnabled === "boolean") {
        state.touchInputEnabled = raw.touchInputEnabled;
      }
      if (typeof raw.activeWorkflowId === "string" && raw.activeWorkflowId.trim()) {
        state.activeWorkflowId = raw.activeWorkflowId.trim();
      }
      if (typeof raw.agySessionId === "string" && raw.agySessionId.trim()) {
        state.agySessionId = raw.agySessionId.trim();
      }
      if (raw.scribe && typeof raw.scribe === "object") {
        state.scribe.micSource = raw.scribe.micSource === "phone" ? "phone" : "glasses";
      }
      if (raw.evenAi && typeof raw.evenAi === "object") {
        const rawMode = String(raw.evenAi.sessionMode || "").trim().toLowerCase();
        if (VALID_EVEN_AI_MODES.has(rawMode)) {
          state.evenAi.sessionMode = rawMode;
        }
        state.evenAi.pinnedSessionId =
          typeof raw.evenAi.pinnedSessionId === "string" && raw.evenAi.pinnedSessionId.trim()
            ? raw.evenAi.pinnedSessionId.trim()
            : null;
        state.evenAi.pinnedSessionTitle =
          typeof raw.evenAi.pinnedSessionTitle === "string" && raw.evenAi.pinnedSessionTitle.trim()
            ? raw.evenAi.pinnedSessionTitle.trim()
            : null;
        state.evenAi.updatedAt = raw.evenAi.updatedAt ? String(raw.evenAi.updatedAt) : null;
      }
      if (Array.isArray(raw.activityLog)) {
        state.activityLog = raw.activityLog.slice(0, MAX_ACTIVITY);
      }
      if (raw.channels && typeof raw.channels === "object") {
        const entries = Array.isArray(raw.channels) ? raw.channels : Object.values(raw.channels);
        for (const ch of entries.slice(0, MAX_CHANNELS)) {
          if (!ch || typeof ch !== "object") continue;
          const id = sanitizeChannelId(ch.id || ch.channel || "");
          if (!id || !ch.scene || typeof ch.scene !== "object") continue;
          const scene = normalizeScene({ ...ch.scene, channel: id, source: ch.source || `channel:${id}` });
          state.channels[id] = {
            id,
            channel: id,
            app: String(ch.app || id).trim(),
            source: String(ch.source || `channel:${id}`).trim(),
            title: String(ch.title || scene.title || id).trim(),
            scene,
            updatedAt: String(ch.updatedAt || scene.updatedAt || new Date().toISOString()),
          };
        }
      }
    } catch {
      // Ignore corrupt persisted state on startup
    }
    if (state.activeScene && state.activeScene.type !== "blank") {
      scheduleIdleFade();
    }
  }

  function saveAtomic() {
    try {
      fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
      const tmp = `${statePath}.tmp.${process.pid}`;
      const isLiveVideoScene =
        state.activeScene &&
        (state.activeScene.channel === "video" || String(state.activeScene.source || "").startsWith("video:"));
      const snapshot = {
        activeScene: isLiveVideoScene ? stripHeavySceneMedia(state.activeScene) : state.activeScene,
        history: state.history.map(stripHeavySceneMedia),
        profile: state.profile,
        idleTimeoutSec: state.idleTimeoutSec,
        displayMode: state.displayMode,
        touchInputEnabled: state.touchInputEnabled,
        activeWorkflowId: state.activeWorkflowId,
        agySessionId: state.agySessionId,
        scribe: { micSource: state.scribe.micSource },
        evenAi: state.evenAi,
        channels: state.channels,
        activityLog: state.activityLog,
      };
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, statePath);
    } catch {
      // Non-fatal persistence error
    }
  }

  function notify(reason = "update") {
    state.revision += 1;
    if (typeof onChange === "function") {
      try {
        onChange(reason, getSnapshot());
      } catch {}
    }
  }

  function logActivity(kind, message, meta = null) {
    state.activityLog.unshift({
      id: makeId("act"),
      ts: new Date().toISOString(),
      kind: String(kind || "info"),
      message: String(message || ""),
      meta: meta || undefined,
    });
    if (state.activityLog.length > MAX_ACTIVITY) {
      state.activityLog.length = MAX_ACTIVITY;
    }
  }

  function scheduleSceneTtl() {
    if (sceneTtlTimer) {
      clearTimeout(sceneTtlTimer);
      sceneTtlTimer = null;
    }
    const exp = state.activeScene && state.activeScene.expiresAt;
    if (!exp || state.activeScene.pinned) return;
    const waitMs = Math.max(250, exp - Date.now());
    sceneTtlTimer = setTimeout(() => {
      sceneTtlTimer = null;
      if (state.activeScene && state.activeScene.expiresAt && !state.activeScene.pinned && Date.now() >= state.activeScene.expiresAt) {
        clearScene({ force: false, source: "ttl" });
      }
    }, waitMs);
    if (typeof sceneTtlTimer.unref === "function") sceneTtlTimer.unref();
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function isCurrentlyBusy() {
    if (state.activeToast && Date.now() < state.activeToast.expiresAt) return true;
    if (state.pendingConfirm && Date.now() < state.pendingConfirm.expiresAt) return true;
    if (state.agyStatus && state.agyStatus.state && state.agyStatus.state !== "idle") return true;
    if (typeof busyCheckFn === "function") {
      try {
        if (busyCheckFn()) return true;
      } catch {}
    }
    return false;
  }

  function scheduleIdleFade() {
    clearIdleTimer();
    if (
      state.idleTimeoutSec <= 0 ||
      state.screenOff ||
      state.idleFadeLevel >= IDLE_FADE_MAX_LEVEL ||
      !state.activeScene ||
      state.activeScene.type === "blank" ||
      state.activeScene.pinned
    ) {
      return;
    }
    const waitMs =
      state.idleFadeLevel === 0
        ? Math.max(50, Math.round(state.idleTimeoutSec * 1000))
        : Math.max(25, fadeStepMs);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (
        state.idleTimeoutSec <= 0 ||
        state.screenOff ||
        !state.activeScene ||
        state.activeScene.type === "blank" ||
        state.activeScene.pinned
      ) {
        return;
      }
      if (isCurrentlyBusy()) {
        if (state.idleFadeLevel > 0 || state.idleFaded) {
          state.idleFadeLevel = 0;
          state.idleFaded = false;
          notify("idle_wake");
        }
        const recheckMs = Math.min(1000, Math.max(100, Math.round(state.idleTimeoutSec * 1000)));
        idleTimer = setTimeout(() => {
          idleTimer = null;
          scheduleIdleFade();
        }, recheckMs);
        if (typeof idleTimer.unref === "function") idleTimer.unref();
        return;
      }
      state.idleFadeLevel = Math.min(IDLE_FADE_MAX_LEVEL, state.idleFadeLevel + 1);
      state.idleFaded = state.idleFadeLevel >= IDLE_FADE_MAX_LEVEL;
      if (state.idleFaded) {
        logActivity("idle", "HUD faded out after inactivity (call stays live)");
        notify("idle_faded");
      } else {
        notify("idle_dim");
        scheduleIdleFade();
      }
    }, waitMs);
    if (typeof idleTimer.unref === "function") idleTimer.unref();
  }

  function resetIdleRuntime({ wake = true } = {}) {
    state.lastActivityAt = Date.now();
    const wasDimOrFaded = state.idleFadeLevel > 0 || state.idleFaded;
    if (wake && wasDimOrFaded) {
      state.idleFadeLevel = 0;
      state.idleFaded = false;
    }
    return wasDimOrFaded;
  }

  function noteActivity(source = "activity", { wake = true, silent = false } = {}) {
    if (!wake && state.idleFaded) {
      return { woke: false, idleFaded: true, idleFadeLevel: state.idleFadeLevel };
    }
    const wasDimOrFaded = resetIdleRuntime({ wake });
    scheduleIdleFade();
    if (wake && wasDimOrFaded && !silent) {
      notify("idle_wake");
    }
    return {
      woke: Boolean(wake && wasDimOrFaded),
      idleFaded: state.idleFaded,
      idleFadeLevel: state.idleFadeLevel,
    };
  }

  function wakeFromIdle(source = "manual") {
    return noteActivity(source, { wake: true, silent: false });
  }

  function setIdleTimeout(seconds, source = "manual") {
    const nextSec = normalizeIdleTimeoutSec(seconds);
    state.idleTimeoutSec = nextSec;
    if (nextSec === 0 && (state.idleFadeLevel > 0 || state.idleFaded)) {
      state.idleFadeLevel = 0;
      state.idleFaded = false;
    }
    scheduleIdleFade();
    logActivity(
      "idle",
      nextSec > 0 ? `Idle HUD fade timeout set to ${nextSec}s (${source})` : `Idle HUD fade disabled (${source})`
    );
    saveAtomic();
    notify("idle_timeout");
    return {
      idleTimeoutSec: state.idleTimeoutSec,
      idleFaded: state.idleFaded,
      idleFadeLevel: state.idleFadeLevel,
    };
  }

  function setBusyCheck(fn) {
    busyCheckFn = typeof fn === "function" ? fn : null;
  }

  function clearPendingConfirm() {
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
    state.pendingConfirm = null;
  }

  function setPendingConfirm({ actionId, label, action, ttlMs = 8000 }) {
    clearPendingConfirm();
    const expiresAt = Date.now() + Math.max(2000, ttlMs);
    state.pendingConfirm = {
      actionId: String(actionId || makeId("cfm")),
      label: String(label || "Confirm action"),
      action: action || null,
      expiresAt,
    };
    confirmTimer = setTimeout(() => {
      confirmTimer = null;
      if (state.pendingConfirm && Date.now() >= state.pendingConfirm.expiresAt) {
        state.pendingConfirm = null;
        notify("confirm_expired");
      }
    }, Math.max(2000, ttlMs) + 50);
    if (typeof confirmTimer.unref === "function") confirmTimer.unref();
    logActivity("confirm", `Armed confirmation: ${state.pendingConfirm.label}`);
    notify("confirm_armed");
    return state.pendingConfirm;
  }

  function consumePendingConfirm(actionId = null) {
    const pc = state.pendingConfirm;
    if (!pc) return null;
    if (Date.now() > pc.expiresAt) {
      clearPendingConfirm();
      return null;
    }
    if (actionId && pc.actionId !== actionId) return null;
    clearPendingConfirm();
    return pc;
  }

  function pushScene(input, opts = {}) {
    clearPendingConfirm();
    const prev = state.activeScene;
    const next = normalizeScene(input, prev);
    const shouldReplaceInPlace =
      Boolean(opts.replace) ||
      Boolean(input && input.replace === true && prev && prev.source && prev.source === next.source);

    if (shouldReplaceInPlace && prev && prev.type !== "blank") {
      if (input.page === undefined && typeof prev.page === "number") {
        next.page = Math.max(0, prev.page);
      }
      if (input.selectedIndex === undefined && typeof prev.selectedIndex === "number" && next.items.length > 0) {
        next.selectedIndex = Math.max(0, Math.min(next.items.length - 1, prev.selectedIndex));
      }
    }

    if (prev && prev.type !== "blank" && prev.id !== next.id && opts.pushHistory !== false && !shouldReplaceInPlace) {
      state.history.unshift(stripHeavySceneMedia(prev));
      if (state.history.length > MAX_HISTORY) {
        state.history.length = MAX_HISTORY;
      }
    }
    state.activeScene = next;
    state.idleFadeLevel = 0;
    state.idleFaded = false;
    state.lastActivityAt = Date.now();
    scheduleSceneTtl();
    scheduleIdleFade();
    if (!opts.ephemeral) {
      logActivity("scene", `${next.type}: ${next.title || "(blank)"}`, { source: next.source });
      saveAtomic();
    }
    notify(opts.reason || "scene");
    return next;
  }

  function listChannels() {
    return Object.values(state.channels)
      .slice()
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  function getChannel(channelId) {
    const id = sanitizeChannelId(channelId);
    return id && state.channels[id] ? state.channels[id] : null;
  }

  function upsertChannel(channelId, sceneInput = {}, meta = {}) {
    const id = sanitizeChannelId(channelId || (sceneInput && sceneInput.channel));
    if (!id) {
      throw Object.assign(new Error("Invalid channel id"), { statusCode: 400 });
    }
    const source = String(meta.source || (sceneInput && sceneInput.source) || `channel:${id}`).trim();
    const normalized = normalizeScene({
      ...sceneInput,
      channel: id,
      source,
    });
    const now = new Date().toISOString();
    const record = {
      id,
      channel: id,
      app: String(meta.app || (sceneInput && sceneInput.app) || id).trim(),
      source,
      title: String(normalized.title || id).trim(),
      scene: normalized,
      updatedAt: now,
    };
    state.channels[id] = record;

    const all = listChannels();
    if (all.length > MAX_CHANNELS) {
      for (const stale of all.slice(MAX_CHANNELS)) {
        delete state.channels[stale.id];
      }
    }
    saveAtomic();
    notify("channel_updated");
    return record;
  }

  function openChannel(channelId, { wake = true } = {}) {
    const ch = getChannel(channelId);
    if (!ch) return null;
    if (wake && state.screenOff) {
      setScreenOff(false, "channel_open");
    }
    const scene = pushScene({
      ...ch.scene,
      id: makeId("scn"),
      channel: ch.id,
      source: `channel:${ch.id}`,
    });
    return { channel: ch, scene };
  }

  function updateActiveScene(mutator, reason = "scene_patch") {
    const copy = normalizeScene({ ...state.activeScene, updatedAt: new Date().toISOString() });
    mutator(copy);
    copy.updatedAt = new Date().toISOString();
    state.activeScene = copy;
    resetIdleRuntime({ wake: true });
    scheduleIdleFade();
    saveAtomic();
    notify(reason);
    return copy;
  }

  function goBack() {
    clearPendingConfirm();
    if (!state.history.length) {
      const blank = createBlankScene("back");
      state.activeScene = blank;
      state.idleFadeLevel = 0;
      state.idleFaded = false;
      clearIdleTimer();
      saveAtomic();
      notify("back_empty");
      return { restored: false, scene: blank };
    }
    const prev = state.history.shift();
    state.activeScene = normalizeScene({ ...prev, page: prev.page || 0, updatedAt: new Date().toISOString() });
    state.idleFadeLevel = 0;
    state.idleFaded = false;
    state.lastActivityAt = Date.now();
    scheduleSceneTtl();
    scheduleIdleFade();
    logActivity("nav", `Restored: ${state.activeScene.title || state.activeScene.type}`);
    saveAtomic();
    notify("back");
    return { restored: true, scene: state.activeScene };
  }

  function restoreById(id) {
    const idx = state.history.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    const [picked] = state.history.splice(idx, 1);
    return pushScene({ ...picked, id: picked.id, updatedAt: new Date().toISOString() });
  }

  function clearScene({ force = false, source = "manual" } = {}) {
    clearPendingConfirm();
    if (state.activeScene && state.activeScene.pinned && !force) {
      return { cleared: false, reason: "Scene is pinned (use force to clear)", scene: state.activeScene };
    }
    const blank = createBlankScene(source);
    if (state.activeScene && state.activeScene.type !== "blank") {
      state.history.unshift(stripHeavySceneMedia(state.activeScene));
      if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
    }
    state.activeScene = blank;
    state.idleFadeLevel = 0;
    state.idleFaded = false;
    clearIdleTimer();
    scheduleSceneTtl();
    logActivity("clear", `Cleared HUD (${source})`);
    saveAtomic();
    notify("clear");
    return { cleared: true, scene: blank };
  }

  function setPinned(pinned) {
    const val = pinned === undefined || pinned === null ? !state.activeScene.pinned : Boolean(pinned);
    const updated = updateActiveScene((s) => {
      s.pinned = val;
      if (val) s.expiresAt = null;
    }, "pin");
    scheduleSceneTtl();
    scheduleIdleFade();
    logActivity("pin", val ? `Pinned: ${updated.title || updated.type}` : `Unpinned: ${updated.title || updated.type}`);
    saveAtomic();
    return updated;
  }

  function pushToast({ title = "Alert", body = "", ttlMs = 5000, priority = "normal", source = "system" } = {}) {
    const prio = String(priority || "normal").toLowerCase();
    if (state.profile === "work" && prio !== "high" && prio !== "critical") {
      logActivity("toast_muted", `Muted in work mode: ${title}`);
      notify("toast_muted");
      return { shown: false, muted: true, reason: "Suppressed in work context profile" };
    }
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const duration = Math.max(1500, Math.min(30000, Number(ttlMs || 5000) || 5000));
    const toast = {
      id: makeId("tst"),
      title: String(title || "Alert").trim().slice(0, 60),
      body: String(body || "").trim().slice(0, 200),
      priority: prio,
      source: String(source || "system"),
      createdAt: new Date().toISOString(),
      expiresAt: Date.now() + duration,
    };
    state.activeToast = toast;
    if (!state.screenOff) {
      state.idleFadeLevel = 0;
      state.idleFaded = false;
      state.lastActivityAt = Date.now();
      scheduleIdleFade();
    }
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (state.activeToast && state.activeToast.id === toast.id) {
        state.activeToast = null;
        scheduleIdleFade();
        notify("toast_expired");
      }
    }, duration + 40);
    if (typeof toastTimer.unref === "function") toastTimer.unref();
    logActivity("toast", `${toast.title}: ${toast.body}`);
    saveAtomic();
    notify("toast");
    return { shown: true, toast };
  }

  function dismissToast() {
    if (!state.activeToast) return false;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    state.activeToast = null;
    scheduleIdleFade();
    notify("toast_dismissed");
    return true;
  }

  function setProfile(nextProfile) {
    const p = String(nextProfile || "").trim().toLowerCase();
    if (!VALID_PROFILES.has(p)) {
      throw Object.assign(new Error(`Invalid profile '${nextProfile}' (expected personal|work|home)`), { statusCode: 400 });
    }
    state.profile = p;
    logActivity("profile", `Switched context profile to ${p}`);
    saveAtomic();
    notify("profile");
    return state.profile;
  }

  function setScreenOff(off, source = "manual") {
    const nextOff = Boolean(off);
    state.screenOff = nextOff;
    state.idleFadeLevel = 0;
    state.idleFaded = false;
    if (nextOff) {
      clearIdleTimer();
    } else {
      state.lastActivityAt = Date.now();
      scheduleIdleFade();
    }
    if (nextOff && state.activeToast) {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      state.activeToast = null;
    }
    logActivity("screen", nextOff ? `Screen OFF (app running, ${source})` : `Screen ON (${source})`);
    saveAtomic();
    notify(nextOff ? "screen_off" : "screen_on");
    return { screenOff: state.screenOff, scene: state.activeScene };
  }

  function toggleScreenOff(source = "manual") {
    return setScreenOff(!state.screenOff, source);
  }

  function setDisplayMode(mode) {
    const m = String(mode || "").trim().toLowerCase();
    if (!VALID_DISPLAY_MODES.has(m)) {
      throw Object.assign(new Error(`Invalid displayMode '${mode}' (expected compact|full)`), { statusCode: 400 });
    }
    state.displayMode = m;
    resetIdleRuntime({ wake: true });
    scheduleIdleFade();
    logActivity("display", `HUD display mode: ${m}`);
    saveAtomic();
    notify("display_mode");
    return state.displayMode;
  }

  function setTouchInputEnabled(enabled) {
    state.touchInputEnabled = Boolean(enabled);
    logActivity("touch", `Glasses touch input: ${state.touchInputEnabled ? "enabled" : "disabled (voice-only)"}`);
    saveAtomic();
    notify("touch_input");
    return state.touchInputEnabled;
  }

  function setActiveWorkflowId(workflowId) {
    const clean = sanitizeChannelId(workflowId || "call") || "call";
    state.activeWorkflowId = clean;
    saveAtomic();
    notify("workflow_changed");
    return state.activeWorkflowId;
  }

  function updateDeviceStatus(patch = {}) {
    state.deviceStatus = {
      ...state.deviceStatus,
      ...(patch.mode !== undefined ? { mode: String(patch.mode) } : {}),
      ...(patch.connected !== undefined ? { connected: Boolean(patch.connected) } : {}),
      ...(patch.sn !== undefined ? { sn: String(patch.sn || "") } : {}),
      ...(patch.batteryLevel !== undefined ? { batteryLevel: patch.batteryLevel } : {}),
      ...(patch.isWearing !== undefined ? { isWearing: Boolean(patch.isWearing) } : {}),
      ...(patch.isCharging !== undefined ? { isCharging: Boolean(patch.isCharging) } : {}),
      ...(patch.isInCase !== undefined ? { isInCase: Boolean(patch.isInCase) } : {}),
      ...(patch.lastEvent !== undefined ? { lastEvent: String(patch.lastEvent || "") } : {}),
      lastSeenAt: new Date().toISOString(),
    };
    notify("device");
    return state.deviceStatus;
  }

  function setScribe(patch = {}) {
    state.scribe = {
      ...state.scribe,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (patch.active !== undefined) {
      logActivity("scribe", `Scribe ${state.scribe.active ? "ON" : "OFF"} (${state.scribe.micSource})`);
    }
    saveAtomic();
    notify("scribe");
    return state.scribe;
  }

  function setPendingVoiceConfirm(obj) {
    state.pendingVoiceConfirm = obj || null;
    notify("voice_confirm");
    return state.pendingVoiceConfirm;
  }

  function clearPendingVoiceConfirm() {
    state.pendingVoiceConfirm = null;
    notify("voice_confirm_cleared");
  }

  function setAgySessionId(sessionId) {
    const clean = sessionId ? String(sessionId).trim() : null;
    if (state.agySessionId === clean) return state.agySessionId;
    state.agySessionId = clean;
    saveAtomic();
    return state.agySessionId;
  }

  function resetAgySession() {
    state.agySessionId = null;
    logActivity("agy", "Reset conversational HUD session");
    saveAtomic();
    notify("agy_reset");
    return null;
  }

  function setAgyStatus(patch = {}) {
    state.agyStatus = {
      ...state.agyStatus,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (state.agyStatus.state && state.agyStatus.state !== "idle") {
      state.idleFadeLevel = 0;
      state.idleFaded = false;
      state.lastActivityAt = Date.now();
      clearIdleTimer();
    } else {
      state.lastActivityAt = Date.now();
      scheduleIdleFade();
    }
    notify("agy_status");
    return state.agyStatus;
  }

  function getEvenAiConfig() {
    return { ...state.evenAi };
  }

  function setEvenAiConfig(patch = {}) {
    const next = { ...state.evenAi };
    if (patch.sessionMode !== undefined) {
      const m = String(patch.sessionMode || "").trim().toLowerCase();
      if (!VALID_EVEN_AI_MODES.has(m)) {
        throw Object.assign(
          new Error(`Invalid Even AI sessionMode '${patch.sessionMode}' (expected default|pinned|rolling|follow_active)`),
          { statusCode: 400 }
        );
      }
      next.sessionMode = m;
    }
    if (patch.pinnedSessionId !== undefined) {
      const cleanId = patch.pinnedSessionId ? String(patch.pinnedSessionId).trim() : null;
      next.pinnedSessionId = cleanId || null;
      if (!next.pinnedSessionId && patch.pinnedSessionTitle === undefined) {
        next.pinnedSessionTitle = null;
      }
    }
    if (patch.pinnedSessionTitle !== undefined) {
      const cleanTitle = patch.pinnedSessionTitle ? String(patch.pinnedSessionTitle).trim() : null;
      next.pinnedSessionTitle = cleanTitle || null;
    }
    next.updatedAt = new Date().toISOString();
    state.evenAi = next;
    logActivity(
      "even-ai",
      `Session routing: ${next.sessionMode}${next.pinnedSessionId ? ` (${next.pinnedSessionTitle || next.pinnedSessionId})` : ""}`
    );
    saveAtomic();
    notify("even_ai_config");
    return { ...state.evenAi };
  }

  function getSnapshot() {
    if (state.activeToast && Date.now() >= state.activeToast.expiresAt) {
      state.activeToast = null;
    }
    if (state.pendingConfirm && Date.now() >= state.pendingConfirm.expiresAt) {
      state.pendingConfirm = null;
    }
    return {
      activeScene: state.activeScene,
      activeToast: state.activeToast,
      history: state.history,
      profile: state.profile,
      screenOff: state.screenOff,
      idleTimeoutSec: state.idleTimeoutSec,
      idleFadeLevel: state.idleFadeLevel,
      idleFaded: state.idleFaded,
      lastActivityAt: state.lastActivityAt,
      displayMode: state.displayMode,
      touchInputEnabled: state.touchInputEnabled,
      activeWorkflowId: state.activeWorkflowId,
      deviceStatus: state.deviceStatus,
      pendingConfirm: state.pendingConfirm,
      pendingVoiceConfirm: state.pendingVoiceConfirm,
      scribe: state.scribe,
      agySessionId: state.agySessionId,
      agyStatus: state.agyStatus,
      evenAi: { ...state.evenAi },
      channels: listChannels(),
      activityLog: state.activityLog,
      revision: state.revision,
    };
  }

  function dispose() {
    if (toastTimer) clearTimeout(toastTimer);
    if (confirmTimer) clearTimeout(confirmTimer);
    if (sceneTtlTimer) clearTimeout(sceneTtlTimer);
    clearIdleTimer();
    toastTimer = null;
    confirmTimer = null;
    sceneTtlTimer = null;
  }

  load();

  return {
    pushScene,
    updateActiveScene,
    goBack,
    restoreById,
    clearScene,
    setPinned,
    pushToast,
    dismissToast,
    setProfile,
    setScreenOff,
    toggleScreenOff,
    setIdleTimeout,
    noteActivity,
    wakeFromIdle,
    setBusyCheck,
    setDisplayMode,
    setTouchInputEnabled,
    setActiveWorkflowId,
    setPendingConfirm,
    consumePendingConfirm,
    clearPendingConfirm,
    updateDeviceStatus,
    setScribe,
    setPendingVoiceConfirm,
    clearPendingVoiceConfirm,
    setAgySessionId,
    resetAgySession,
    setAgyStatus,
    getEvenAiConfig,
    setEvenAiConfig,
    upsertChannel,
    getChannel,
    listChannels,
    openChannel,
    logActivity,
    getSnapshot,
    dispose,
  };
}

module.exports = {
  DEFAULT_IDLE_TIMEOUT_SEC,
  DEFAULT_IDLE_FADE_STEP_MS,
  IDLE_FADE_MAX_LEVEL,
  VALID_SCENE_TYPES,
  VALID_PROFILES,
  VALID_DISPLAY_MODES,
  VALID_EVEN_AI_MODES,
  sanitizeChannelId,
  normalizeIdleTimeoutSec,
  normalizeScene,
  createBlankScene,
  createHudStore,
};
