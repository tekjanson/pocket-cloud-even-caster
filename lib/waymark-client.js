"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const SHEETS_BASE_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const PALACE_SHEET_NAME = "Pocket Cloud Mental Palace";
const PALACE_HEADERS = ["Title", "Category", "Content", "Tags", "Author", "Updated", "Status", "Source"];
const MAX_LOCAL_MEMORIES = 200;

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function createWaymarkClient({
  dataDir = null,
  oauthTokenPath = null,
  fetchFn = null,
} = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const cachePath = path.join(rootDir, "palace.json");
  const tokenPath =
    oauthTokenPath ||
    process.env.WAYMARK_OAUTH_TOKEN_PATH ||
    path.join(os.homedir(), ".config", "gcloud", "waymark-oauth-token.json");
  const doFetch = fetchFn || global.fetch;

  let state = {
    sheetId: null,
    sheetUrl: null,
    memories: [],
    sheets: [],
    sheetsFetchedAt: 0,
    updatedAt: null,
  };

  function loadCache() {
    try {
      if (!fs.existsSync(cachePath)) return;
      const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (!parsed || typeof parsed !== "object") return;
      if (typeof parsed.sheetId === "string") state.sheetId = parsed.sheetId;
      if (typeof parsed.sheetUrl === "string") state.sheetUrl = parsed.sheetUrl;
      if (Array.isArray(parsed.memories)) state.memories = parsed.memories.slice(0, MAX_LOCAL_MEMORIES);
      if (Array.isArray(parsed.sheets)) state.sheets = parsed.sheets;
      if (typeof parsed.sheetsFetchedAt === "number") state.sheetsFetchedAt = parsed.sheetsFetchedAt;
      if (typeof parsed.updatedAt === "string") state.updatedAt = parsed.updatedAt;
    } catch {}
  }

  function saveCache() {
    try {
      fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
      const tmp = `${cachePath}.tmp.${process.pid}`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            sheetId: state.sheetId,
            sheetUrl: state.sheetUrl,
            memories: state.memories.slice(0, MAX_LOCAL_MEMORIES),
            sheets: state.sheets,
            sheetsFetchedAt: state.sheetsFetchedAt,
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ) + "\n",
        { mode: 0o600 }
      );
      fs.renameSync(tmp, cachePath);
    } catch {}
  }

  function readTokenFile() {
    try {
      if (!fs.existsSync(tokenPath)) return null;
      return JSON.parse(fs.readFileSync(tokenPath, "utf8"));
    } catch {
      return null;
    }
  }

  function writeTokenFile(tok) {
    try {
      fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
      const tmp = `${tokenPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(tok, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, tokenPath);
    } catch {}
  }

  function isAvailable() {
    const tok = readTokenFile();
    return Boolean(tok && (tok.access_token || tok.refresh_token));
  }

  async function getAccessToken() {
    const tok = readTokenFile();
    if (!tok) {
      throw Object.assign(new Error("Waymark OAuth token not found"), { statusCode: 503 });
    }
    const expiryMs = Number(tok.expiry_date || 0);
    if (tok.access_token && Number.isFinite(expiryMs) && Date.now() < expiryMs - 60000) {
      return tok.access_token;
    }
    if (!tok.refresh_token || !tok.client_id || !tok.client_secret) {
      if (tok.access_token) return tok.access_token;
      throw Object.assign(new Error("Waymark OAuth token expired and cannot refresh"), { statusCode: 401 });
    }
    const form = new URLSearchParams({
      client_id: tok.client_id,
      client_secret: tok.client_secret,
      refresh_token: tok.refresh_token,
      grant_type: "refresh_token",
    });
    const res = await doFetch(OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(`Waymark OAuth refresh failed (${res.status})`);
    }
    const updated = {
      ...tok,
      access_token: data.access_token,
      expiry_date: Date.now() + (Number(data.expires_in) || 3600) * 1000,
      updated_via: "even-caster",
      updated_at: new Date().toISOString(),
    };
    writeTokenFile(updated);
    return updated.access_token;
  }

  async function googleFetchJson(url, opts = {}) {
    if (typeof doFetch !== "function") {
      throw new Error("fetch unavailable");
    }
    const token = await getAccessToken();
    const res = await doFetch(url, {
      ...opts,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(opts.headers || {}),
      },
      signal: opts.signal || AbortSignal.timeout(12000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `Google API HTTP ${res.status}`;
      throw Object.assign(new Error(msg), { statusCode: res.status });
    }
    return data;
  }

  async function listWaymarkSheets({ force = false } = {}) {
    const now = Date.now();
    if (!force && state.sheets.length && now - state.sheetsFetchedAt < 5 * 60 * 1000) {
      return state.sheets;
    }
    if (!isAvailable()) {
      return state.sheets;
    }
    const q = encodeURIComponent("mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
    const fields = encodeURIComponent("files(id,name,modifiedTime,webViewLink)");
    const url = `${DRIVE_FILES_URL}?q=${q}&orderBy=modifiedTime%20desc&pageSize=40&fields=${fields}`;
    const data = await googleFetchJson(url);
    const files = Array.isArray(data.files) ? data.files : [];
    const safeSheets = files
      .filter((f) => f && f.id && f.name && !/pocket\s*cloud\s*vault/i.test(f.name))
      .map((f) => ({
        id: f.id,
        slug: slugify(f.name),
        name: String(f.name).trim(),
        modifiedTime: f.modifiedTime || null,
        webViewLink: f.webViewLink || `https://docs.google.com/spreadsheets/d/${f.id}/edit`,
        isMentalPalace: f.name.trim() === PALACE_SHEET_NAME,
      }));
    state.sheets = safeSheets;
    state.sheetsFetchedAt = now;
    const palace = safeSheets.find((s) => s.isMentalPalace);
    if (palace) {
      state.sheetId = palace.id;
      state.sheetUrl = palace.webViewLink;
    }
    saveCache();
    return safeSheets;
  }

  async function ensureMentalPalaceSheet() {
    if (!isAvailable()) {
      return { sheetId: state.sheetId, sheetUrl: state.sheetUrl, offline: true };
    }
    if (state.sheetId) {
      return { sheetId: state.sheetId, sheetUrl: state.sheetUrl, offline: false };
    }

    const existing = await listWaymarkSheets({ force: true });
    const found = existing.find((s) => s.name === PALACE_SHEET_NAME);
    if (found) {
      state.sheetId = found.id;
      state.sheetUrl = found.webViewLink;
      saveCache();
      return { sheetId: state.sheetId, sheetUrl: state.sheetUrl, offline: false };
    }

    const created = await googleFetchJson(SHEETS_BASE_URL, {
      method: "POST",
      body: JSON.stringify({
        properties: { title: PALACE_SHEET_NAME },
        sheets: [{ properties: { title: "Knowledge Base" } }],
      }),
    });
    const newId = created.spreadsheetId;
    const newUrl = created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${newId}/edit`;
    await googleFetchJson(
      `${SHEETS_BASE_URL}/${encodeURIComponent(newId)}/values/${encodeURIComponent("A1:H1")}?valueInputOption=RAW`,
      {
        method: "PUT",
        body: JSON.stringify({ range: "A1:H1", majorDimension: "ROWS", values: [PALACE_HEADERS] }),
      }
    );
    state.sheetId = newId;
    state.sheetUrl = newUrl;
    state.sheetsFetchedAt = 0;
    saveCache();
    return { sheetId: newId, sheetUrl: newUrl, created: true, offline: false };
  }

  function normalizeMemoryRow(row, idx) {
    const title = String((row && row[0]) || "").trim();
    const category = String((row && row[1]) || "Memory").trim();
    const content = String((row && row[2]) || "").trim();
    const tagsRaw = String((row && row[3]) || "").trim();
    const author = String((row && row[4]) || "Even G2").trim();
    const updated = String((row && row[5]) || new Date().toISOString()).trim();
    const status = String((row && row[6]) || "Active").trim();
    const source = String((row && row[7]) || "even-caster").trim();
    const tags = tagsRaw
      ? tagsRaw.split(/[,;]/).map((t) => t.trim()).filter(Boolean)
      : [];
    const idHash = crypto
      .createHash("sha1")
      .update(`${title}|${updated}|${idx}`)
      .digest("hex")
      .slice(0, 10);
    return {
      id: `mem_${idHash}`,
      rowNumber: idx + 2,
      title,
      category,
      content,
      tags,
      author,
      updated,
      status,
      source,
    };
  }

  async function listMemories({ limit = 40, force = false } = {}) {
    if (!isAvailable()) {
      return state.memories.slice(0, limit);
    }
    try {
      const { sheetId } = await ensureMentalPalaceSheet();
      if (!sheetId) return state.memories.slice(0, limit);
      if (!force && state.memories.length && Date.now() - (state._memoriesFetchedAt || 0) < 30000) {
        return state.memories.slice(0, limit);
      }
      const res = await googleFetchJson(
        `${SHEETS_BASE_URL}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent("A2:H250")}`
      );
      const rows = Array.isArray(res.values) ? res.values : [];
      const parsed = rows
        .map((r, i) => normalizeMemoryRow(r, i))
        .filter((m) => m.title || m.content)
        .reverse();
      state.memories = parsed.slice(0, MAX_LOCAL_MEMORIES);
      state._memoriesFetchedAt = Date.now();
      saveCache();
      return state.memories.slice(0, limit);
    } catch {
      return state.memories.slice(0, limit);
    }
  }

  async function appendMemory(entry = {}) {
    const nowIso = new Date().toISOString();
    const title = String(entry.title || "Highlight").trim().slice(0, 100);
    const category = String(entry.category || "Highlight").trim().slice(0, 40);
    const content = String(entry.content || title).trim().slice(0, 1000);
    const tagsList = Array.isArray(entry.tags)
      ? entry.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(entry.tags || "")
          .split(/[,;]/)
          .map((t) => t.trim())
          .filter(Boolean);
    const tagsStr = tagsList.join(", ");
    const author = String(entry.author || "Even G2").trim();
    const updated = String(entry.updated || nowIso).trim();
    const status = String(entry.status || (category === "Commitment" ? "Open" : "Active")).trim();
    const source = String(entry.source || "even-caster").trim();

    const id = `mem_${crypto.createHash("sha1").update(`${title}|${updated}|${Math.random()}`).digest("hex").slice(0, 10)}`;
    const memory = {
      id,
      title,
      category,
      content,
      tags: tagsList,
      author,
      updated,
      status,
      source,
      syncedToWaymark: false,
    };

    state.memories.unshift(memory);
    if (state.memories.length > MAX_LOCAL_MEMORIES) {
      state.memories.length = MAX_LOCAL_MEMORIES;
    }
    saveCache();

    if (isAvailable()) {
      try {
        const { sheetId } = await ensureMentalPalaceSheet();
        if (sheetId) {
          await googleFetchJson(
            `${SHEETS_BASE_URL}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent("A1:H1")}:append?valueInputOption=USER_ENTERED`,
            {
              method: "POST",
              body: JSON.stringify({
                range: "A1:H1",
                majorDimension: "ROWS",
                values: [[title, category, content, tagsStr, author, updated, status, source]],
              }),
            }
          );
          memory.syncedToWaymark = true;
          saveCache();
        }
      } catch (err) {
        memory.syncError = err && err.message ? err.message : String(err);
      }
    }

    return memory;
  }

  async function readSheetPreview(spreadsheetId, { maxRows = 25 } = {}) {
    if (!isAvailable()) {
      throw Object.assign(new Error("Waymark OAuth not configured"), { statusCode: 503 });
    }
    const meta = await googleFetchJson(
      `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties(title),sheets(properties(title))`
    );
    const sheetTitle = (meta.sheets && meta.sheets[0] && meta.sheets[0].properties && meta.sheets[0].properties.title) || "Sheet1";
    const range = `${sheetTitle}!A1:H${Math.min(60, maxRows + 1)}`;
    const valRes = await googleFetchJson(
      `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
    );
    const values = Array.isArray(valRes.values) ? valRes.values : [];
    const headers = values[0] || [];
    const rows = values.slice(1);
    const statusCol = headers.findIndex((h) => /status|done|checked|state/i.test(String(h || "")));
    const isChecklist = statusCol >= 0;
    return {
      id: spreadsheetId,
      title: (meta.properties && meta.properties.title) || "Waymark Sheet",
      sheetTitle,
      headers,
      rows,
      statusCol,
      isChecklist,
    };
  }

  async function toggleSheetCheckbox(spreadsheetId, rowNumber, statusColIndex, nextValue) {
    if (!isAvailable()) {
      throw Object.assign(new Error("Waymark OAuth not configured"), { statusCode: 503 });
    }
    const colLetter = String.fromCharCode(65 + Math.max(0, Math.min(25, statusColIndex)));
    const cellRef = `${colLetter}${rowNumber}`;
    await googleFetchJson(
      `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(cellRef)}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        body: JSON.stringify({
          range: cellRef,
          majorDimension: "ROWS",
          values: [[nextValue]],
        }),
      }
    );
    return { ok: true, cellRef, value: nextValue };
  }

  function getCachedSnapshot() {
    return {
      sheetId: state.sheetId,
      sheetUrl: state.sheetUrl,
      memories: state.memories,
      sheets: state.sheets,
      oauthAvailable: isAvailable(),
    };
  }

  loadCache();

  return {
    PALACE_SHEET_NAME,
    PALACE_HEADERS,
    isAvailable,
    listWaymarkSheets,
    ensureMentalPalaceSheet,
    listMemories,
    appendMemory,
    readSheetPreview,
    toggleSheetCheckbox,
    getCachedSnapshot,
  };
}

module.exports = {
  PALACE_SHEET_NAME,
  PALACE_HEADERS,
  slugify,
  createWaymarkClient,
};
