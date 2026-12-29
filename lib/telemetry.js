"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadShared } = require("./shared-loader");
const { renderQrSvg } = require("./qr-encode");

const appKit = loadShared("app-kit");

function readJsonSafe(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function readCloudflareDomain(clusterDir) {
  const cfPath = path.join(clusterDir, "cloudflare.env");
  try {
    if (!fs.existsSync(cfPath)) return "";
    const raw = fs.readFileSync(cfPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.trim().match(/^CLOUDFLARE_DOMAIN\s*=\s*(.+)$/);
      if (m) return m[1].replace(/^['"]|['"]$/g, "").trim();
    }
  } catch {}
  return "";
}

function createTelemetry({
  clusterAgentUrl = process.env.CLUSTER_AGENT_URL || "http://127.0.0.1:8080",
  homeHubUrl = process.env.HOME_HUB_URL || "http://127.0.0.1:3100/home-hub",
  basePath = "/even-caster",
  clusterDir = path.join(os.homedir(), ".cluster"),
  fetchFn = null,
} = {}) {
  const doFetch = fetchFn || global.fetch;

  async function fetchJsonSafe(url, opts = {}) {
    if (typeof doFetch !== "function") return null;
    try {
      const tok = appKit.resolveClusterToken();
      const headers = { ...(opts.headers || {}) };
      if (tok && !headers["X-Cluster-Token"]) {
        headers["X-Cluster-Token"] = tok;
      }
      const res = await doFetch(url, {
        ...opts,
        headers,
        signal: opts.signal || AbortSignal.timeout(2500),
      });
      if (!res || !res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function buildStatusScene() {
    const cleanBase = String(clusterAgentUrl || "http://127.0.0.1:8080").replace(/\/+$/, "");
    const status = await fetchJsonSafe(`${cleanBase}/api/status`);
    const health = status ? null : await fetchJsonSafe(`${cleanBase}/health`);
    const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

    if (status && typeof status === "object") {
      const nodes = Array.isArray(status.nodes) ? status.nodes : [];
      const online = nodes.filter((n) => n && n.online).length;
      const total = nodes.length || status.totalNodes || 0;
      const powerW = status.powerW != null ? Number(status.powerW) : status.totalWatts != null ? Number(status.totalWatts) : null;
      const power = powerW != null && Number.isFinite(powerW) ? `${powerW}W` : "n/a";
      const guardian = status.guardian && status.guardian.mode ? `${status.guardian.mode}/${status.guardian.mood || "ok"}` : "ready";
      const leader = status.leader || status.nodeId || "cluster";
      return {
        type: "card",
        title: `Cluster · ${nowStr}`,
        visual: {
          kind: "cluster_status",
          online: total ? online : 1,
          total: total || 1,
          powerW,
        },
        lines: [
          `${total ? `${online}/${total} online` : "Online"} · ${power}`,
          `Leader: ${leader}`,
          `Guardian: ${guardian}`,
        ],
        footer: "",
        source: "preset:status",
      };
    }

    if (health) {
      return {
        type: "card",
        title: `Cluster · ${nowStr}`,
        visual: { kind: "cluster_status", online: 1, total: 1 },
        lines: [
          `Node: ${health.nodeId || "online"}`,
          "Agent: healthy",
        ],
        footer: "",
        source: "preset:status",
      };
    }

    return {
      type: "card",
      title: `Cluster · ${nowStr}`,
      visual: { kind: "cluster_status", online: 0, total: 1 },
      lines: [
        "Cluster agent offline",
        "Speak or pick a preset",
      ],
      footer: "",
      source: "preset:status",
    };
  }

  async function buildHomeControlsScene() {
    const cleanHome = String(homeHubUrl || "http://127.0.0.1:3100/home-hub").replace(/\/+$/, "");
    const overview = await fetchJsonSafe(`${cleanHome}/api/overview`);
    const items = [];

    if (overview && Array.isArray(overview.rooms)) {
      for (const room of overview.rooms.slice(0, 6)) {
        const roomName = room.name || room.id || "Room";
        const lights = Array.isArray(room.lights) ? room.lights : [];
        if (lights.length > 0) {
          const anyOn = lights.some((l) => l && (l.on || l.state === "ON" || l.state === "on"));
          items.push({
            id: `room_${room.id || roomName}`,
            label: `${roomName} Lights`,
            value: anyOn ? "ON" : "OFF",
            action: {
              type: "home_control",
              endpoint: `/api/rooms/${encodeURIComponent(room.id || roomName)}/lights`,
              payload: { state: anyOn ? "off" : "on" },
            },
          });
        }
      }
    }

    if (items.length === 0) {
      items.push(
        {
          id: "home_lights_off",
          label: "All Lights Off",
          value: "Scene",
          action: { type: "home_control", endpoint: "/api/scenes/lights-off", payload: {} },
        },
        {
          id: "home_pause_media",
          label: "Pause Active Media",
          value: "Media",
          action: { type: "media_control", endpoint: "/api/control", payload: { command: "pause" } },
        },
        {
          id: "home_mute_speakers",
          label: "Mute House Speakers",
          value: "Sound",
          action: { type: "sound_control", endpoint: "/api/mute", payload: { muted: true } },
        }
      );
    }

    items.push({
      id: "home_lock_all",
      label: "Lock All Doors",
      value: "2-tap",
      confirm: true,
      action: {
        type: "home_control",
        confirm: true,
        endpoint: "/api/locks/lock-all",
        payload: {},
      },
    });

    return {
      type: "list",
      title: "Home Controls",
      items,
      footer: "Tap to toggle · Locks require 2 taps",
      source: "preset:home",
    };
  }

  function resolvePairingInfo(req = null) {
    const bp = appKit.normalizeBasePath(basePath) || "/even-caster";
    const remoteCfg = readJsonSafe(path.join(clusterDir, "remote-config.json"), {});
    const remoteAuth = readJsonSafe(path.join(clusterDir, "remote-auth.json"), {});
    const handle = String(remoteCfg.handle || remoteAuth.handle || "").trim();
    const domain = String(readCloudflareDomain(clusterDir) || remoteCfg.domain || "pocket-cloud.dev").trim();

    let publicOrigin = handle && domain ? `https://${handle}.${domain}` : "";
    if (req && req.headers) {
      const xfHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim();
      const host = xfHost || String(req.headers.host || "").trim();
      const xfProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
      if (host && !host.startsWith("127.0.0.1") && !host.startsWith("localhost") && !host.endsWith(".local") && !host.includes(".local:")) {
        publicOrigin = `${xfProto || "https"}://${host}`;
      }
    }

    const lanUrl = `http://pocket-cloud.local:8080${bp}/?glasses=1`;
    const publicUrl = publicOrigin ? `${publicOrigin}${bp}/?glasses=1` : null;
    const primaryUrl = publicUrl || lanUrl;
    const evenAiPublicBaseUrl = publicOrigin ? `${publicOrigin}${bp}/api/v1` : null;
    const evenAiLanBaseUrl = `http://pocket-cloud.local:8080${bp}/api/v1`;

    return {
      ok: true,
      primaryUrl,
      publicUrl,
      publicConfigured: Boolean(publicUrl),
      lanUrl,
      evenAiRootUrl: publicOrigin || null,
      evenAiPublicBaseUrl,
      evenAiLanBaseUrl,
      evenAiModel: "pocket-cloud-agy",
      qrSvgPrimary: renderQrSvg(primaryUrl, { cellSize: 5, margin: 3 }),
      qrSvgLan: renderQrSvg(lanUrl, { cellSize: 5, margin: 3 }),
      remoteAuthNote: "Protected by Remote Gateway Passphrase + TOTP 2FA",
    };
  }

  return {
    buildStatusScene,
    buildHomeControlsScene,
    resolvePairingInfo,
  };
}

module.exports = {
  createTelemetry,
};
