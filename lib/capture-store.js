"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Persistent disk-backed store for SJCAM / Echo button snapshots and UI captures.
 */
function createCaptureStore({
  dataDir = null,
  maxItems = 100,
  basePath = "/even-caster",
  publicBaseUrl = "https://home.pocket-cloud.dev",
} = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const capturesDir = path.join(rootDir, "captures");
  const indexPath = path.join(capturesDir, "index.json");
  const cleanBasePath = String(basePath || "/even-caster").replace(/\/+$/, "");
  const cleanPublicBase = String(publicBaseUrl || "https://home.pocket-cloud.dev").replace(/\/+$/, "");
  const limitMax = Math.max(5, Math.min(500, Number(maxItems) || 100));

  let items = [];
  try {
    fs.mkdirSync(capturesDir, { recursive: true });
    if (fs.existsSync(indexPath)) {
      const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      if (Array.isArray(parsed)) {
        items = parsed.filter((x) => x && typeof x.id === "string" && /^cap_[a-zA-Z0-9_-]+$/.test(x.id));
      }
    }
  } catch {
    items = [];
  }

  function persistIndex() {
    try {
      fs.mkdirSync(capturesDir, { recursive: true });
      const tmp = `${indexPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(items, null, 2));
      fs.renameSync(tmp, indexPath);
    } catch {}
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function buildId(nowDate = new Date()) {
    const stamp =
      `${nowDate.getUTCFullYear()}${pad2(nowDate.getUTCMonth() + 1)}${pad2(nowDate.getUTCDate())}_` +
      `${pad2(nowDate.getUTCHours())}${pad2(nowDate.getUTCMinutes())}${pad2(nowDate.getUTCSeconds())}`;
    const rand = crypto.randomBytes(2).toString("hex");
    return `cap_${stamp}_${rand}`;
  }

  function sanitizeId(rawId) {
    const clean = String(rawId || "").trim();
    return /^cap_[a-zA-Z0-9_-]+$/.test(clean) ? clean : null;
  }

  function saveCapture(
    jpegBuf,
    { trigger = "api", sourceType = "sjcam-camera", sourceLabel = "sjcam-c300", note = "", aiSummary = "" } = {}
  ) {
    if (!Buffer.isBuffer(jpegBuf) || jpegBuf.length < 100 || jpegBuf[0] !== 0xff || jpegBuf[1] !== 0xd8) {
      throw Object.assign(new Error("Invalid JPEG capture buffer"), { statusCode: 400 });
    }
    fs.mkdirSync(capturesDir, { recursive: true });
    const now = new Date();
    const id = buildId(now);
    const filePath = path.join(capturesDir, `${id}.jpg`);
    const tmpFile = `${filePath}.tmp`;
    fs.writeFileSync(tmpFile, jpegBuf);
    fs.renameSync(tmpFile, filePath);

    const relUrl = `${cleanBasePath}/api/captures/${id}.jpg`;
    const entry = {
      id,
      capturedAt: now.toISOString(),
      trigger: String(trigger || "api").trim().slice(0, 48) || "api",
      sourceType: String(sourceType || "sjcam-camera").trim().slice(0, 48) || "sjcam-camera",
      sourceLabel: String(sourceLabel || "sjcam-c300").trim().slice(0, 64) || "sjcam-c300",
      bytes: jpegBuf.length,
      mimeType: "image/jpeg",
      filePath,
      url: relUrl,
      publicUrl: `${cleanPublicBase}${relUrl}`,
      note: String(note || "").trim().slice(0, 400),
      aiSummary: String(aiSummary || "").trim().slice(0, 1200),
    };

    items.unshift(entry);
    while (items.length > limitMax) {
      const dropped = items.pop();
      if (dropped && dropped.filePath) {
        try { fs.unlinkSync(dropped.filePath); } catch {}
      }
    }
    persistIndex();
    return entry;
  }

  function list(limit = 40) {
    const n = Math.max(1, Math.min(limitMax, Number(limit) || 40));
    return items.slice(0, n);
  }

  function get(id) {
    const clean = sanitizeId(id);
    if (!clean) return null;
    return items.find((x) => x.id === clean) || null;
  }

  function getImageBuffer(id) {
    const entry = get(id);
    if (!entry) return null;
    try {
      const file = entry.filePath || path.join(capturesDir, `${entry.id}.jpg`);
      if (!fs.existsSync(file)) return null;
      return fs.readFileSync(file);
    } catch {
      return null;
    }
  }

  function getLatest() {
    return items[0] || null;
  }

  function updateMeta(id, patch = {}) {
    const entry = get(id);
    if (!entry || !patch || typeof patch !== "object") return null;
    if (patch.note !== undefined) entry.note = String(patch.note || "").trim().slice(0, 400);
    if (patch.aiSummary !== undefined) entry.aiSummary = String(patch.aiSummary || "").trim().slice(0, 1200);
    if (patch.agySessionId !== undefined) entry.agySessionId = String(patch.agySessionId || "").trim().slice(0, 120);
    if (patch.agyRunId !== undefined) entry.agyRunId = String(patch.agyRunId || "").trim().slice(0, 120);
    if (patch.agyPromptLabel !== undefined) entry.agyPromptLabel = String(patch.agyPromptLabel || "").trim().slice(0, 100);
    if (patch.agyStartedAt !== undefined) entry.agyStartedAt = String(patch.agyStartedAt || "").trim().slice(0, 64);
    if (patch.agyError !== undefined) entry.agyError = String(patch.agyError || "").trim().slice(0, 300);
    persistIndex();
    return entry;
  }

  function remove(id) {
    const clean = sanitizeId(id);
    if (!clean) return false;
    const idx = items.findIndex((x) => x.id === clean);
    if (idx < 0) return false;
    const [removed] = items.splice(idx, 1);
    const file = (removed && removed.filePath) || path.join(capturesDir, `${clean}.jpg`);
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch {}
    persistIndex();
    return true;
  }

  return {
    capturesDir,
    saveCapture,
    list,
    get,
    getImageBuffer,
    getLatest,
    updateMeta,
    remove,
  };
}

module.exports = { createCaptureStore };
