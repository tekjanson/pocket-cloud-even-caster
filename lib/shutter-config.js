"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_PRESETS = {
  analyze: {
    id: "analyze",
    label: "Quick Analyze",
    promptWrapper:
      "Analyze this SJCAM C300 snapshot captured via my shutter button. Identify what's shown, extract any actionable text, items, or details, and help me act on it concisely.",
  },
  whiteboard: {
    id: "whiteboard",
    label: "Whiteboard to Tasks",
    promptWrapper:
      "Transcribe all text, diagrams, and action items from this whiteboard/note photo cleanly and organize them into a checklist or Waymark tasks.",
  },
  receipt: {
    id: "receipt",
    label: "Receipt / Label OCR",
    promptWrapper:
      "Extract all text, prices, part numbers, dates, and totals from this receipt or label cleanly in structured form.",
  },
  hardware: {
    id: "hardware",
    label: "Hardware / Circuit ID",
    promptWrapper:
      "Identify the electronics, components, pinouts, connectors, or hardware shown in this photo, spot any wiring issues, and suggest next steps.",
  },
  cad: {
    id: "cad",
    label: "3D Print / CAD Idea",
    promptWrapper:
      "Inspect the object or space in this photo and propose a practical 3D-printable mount, enclosure, or bracket design (using Pocket Cloud CAD Studio / build123d if I ask to build it).",
  },
};

function deriveLabelFromPrompt(promptWrapper) {
  const clean = String(promptWrapper || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "");
  if (!clean) return "Custom Prompt";
  const words = clean.split(" ").slice(0, 5).join(" ");
  return words.length > 36 ? `${words.slice(0, 35)}…` : words;
}

function createShutterConfig({ dataDir = null } = {}) {
  const rootDir = dataDir || path.join(os.homedir(), ".cluster", "even-caster");
  const configPath = path.join(rootDir, "shutter-config.json");

  let state = {
    enabled: true,
    autoStartAgy: true,
    presetId: "analyze",
    label: DEFAULT_PRESETS.analyze.label,
    promptWrapper: DEFAULT_PRESETS.analyze.promptWrapper,
    sessionPolicy: "new",
    workspace: "android-server-cluster-setup",
    mode: "auto",
    castToG2: false,
    updatedAt: new Date().toISOString(),
    updatedBy: "default",
  };

  try {
    fs.mkdirSync(rootDir, { recursive: true });
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (parsed && typeof parsed === "object") {
        if (parsed.enabled !== undefined) state.enabled = Boolean(parsed.enabled);
        if (parsed.autoStartAgy !== undefined) state.autoStartAgy = Boolean(parsed.autoStartAgy);
        if (typeof parsed.presetId === "string" && parsed.presetId.trim()) {
          state.presetId = parsed.presetId.trim().slice(0, 48);
        }
        if (typeof parsed.label === "string" && parsed.label.trim()) {
          state.label = parsed.label.trim().slice(0, 80);
        }
        if (typeof parsed.promptWrapper === "string" && parsed.promptWrapper.trim()) {
          state.promptWrapper = parsed.promptWrapper.trim().slice(0, 2400);
        }
        if (parsed.sessionPolicy === "default" || parsed.sessionPolicy === "new") {
          state.sessionPolicy = parsed.sessionPolicy;
        }
        if (typeof parsed.workspace === "string" && parsed.workspace.trim()) {
          state.workspace = parsed.workspace.trim().slice(0, 120);
        }
        if (["auto", "plan", "safe"].includes(parsed.mode)) {
          state.mode = parsed.mode;
        }
        if (parsed.castToG2 !== undefined) state.castToG2 = Boolean(parsed.castToG2);
        if (typeof parsed.updatedAt === "string") state.updatedAt = parsed.updatedAt;
        if (typeof parsed.updatedBy === "string") state.updatedBy = parsed.updatedBy;
      }
    }
  } catch {}

  function persist() {
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      const tmp = `${configPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, configPath);
    } catch {}
  }

  function get() {
    return {
      ...state,
      presets: Object.values(DEFAULT_PRESETS),
    };
  }

  function update(patch = {}) {
    if (!patch || typeof patch !== "object") return get();
    const next = { ...state };

    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.autoStartAgy !== undefined) next.autoStartAgy = Boolean(patch.autoStartAgy);
    if (patch.castToG2 !== undefined) next.castToG2 = Boolean(patch.castToG2);

    if (patch.sessionPolicy !== undefined) {
      const sp = String(patch.sessionPolicy || "").trim().toLowerCase();
      if (sp === "new" || sp === "default") next.sessionPolicy = sp;
    }
    if (patch.workspace !== undefined) {
      const ws = String(patch.workspace || "").trim().slice(0, 120);
      if (ws) next.workspace = ws;
    }
    if (patch.mode !== undefined) {
      const m = String(patch.mode || "").trim().toLowerCase();
      if (["auto", "plan", "safe"].includes(m)) next.mode = m;
    }

    const reqPresetId = typeof patch.presetId === "string" ? patch.presetId.trim().toLowerCase() : "";
    const hasPromptField = patch.promptWrapper !== undefined;
    const rawPrompt = hasPromptField ? String(patch.promptWrapper || "").trim().slice(0, 2400) : "";

    if (reqPresetId && DEFAULT_PRESETS[reqPresetId] && !rawPrompt) {
      const preset = DEFAULT_PRESETS[reqPresetId];
      next.presetId = preset.id;
      next.label = typeof patch.label === "string" && patch.label.trim() ? patch.label.trim().slice(0, 80) : preset.label;
      next.promptWrapper = preset.promptWrapper;
    } else if (hasPromptField && rawPrompt) {
      const matchedPreset = Object.values(DEFAULT_PRESETS).find(
        (p) => p.promptWrapper.trim() === rawPrompt || p.id === reqPresetId
      );
      next.promptWrapper = rawPrompt;
      if (matchedPreset && (!reqPresetId || reqPresetId === matchedPreset.id)) {
        next.presetId = matchedPreset.id;
        next.label =
          typeof patch.label === "string" && patch.label.trim()
            ? patch.label.trim().slice(0, 80)
            : matchedPreset.label;
      } else {
        next.presetId = reqPresetId || "custom";
        next.label =
          typeof patch.label === "string" && patch.label.trim()
            ? patch.label.trim().slice(0, 80)
            : deriveLabelFromPrompt(rawPrompt);
      }
    } else if (typeof patch.label === "string" && patch.label.trim()) {
      next.label = patch.label.trim().slice(0, 80);
    }

    next.updatedAt = new Date().toISOString();
    next.updatedBy =
      typeof patch.updatedBy === "string" && patch.updatedBy.trim() ? patch.updatedBy.trim().slice(0, 48) : "api";
    state = next;
    persist();
    return get();
  }

  function buildPrompt(capture = {}, overrideWrapper = "") {
    const cap = capture && typeof capture === "object" ? capture : {};
    const template = String(overrideWrapper || state.promptWrapper || DEFAULT_PRESETS.analyze.promptWrapper).trim();
    const vars = {
      id: String(cap.id || ""),
      trigger: String(cap.trigger || "ble-shutter"),
      capturedAt: String(cap.capturedAt || new Date().toISOString()),
      captureUrl: String(cap.publicUrl || cap.url || ""),
      capturePath: String(cap.filePath || ""),
      note: String(cap.note || ""),
    };

    const usesTokens = /\{\{\s*(?:id|trigger|capturedAt|captureUrl|capturePath|note)\s*\}\}/.test(template);
    let rendered = template.replace(/\{\{\s*(id|trigger|capturedAt|captureUrl|capturePath|note)\s*\}\}/g, (_, k) => vars[k] || "");
    if (!usesTokens) {
      const ctxLines = [
        "",
        "[Capture Context]",
        `Capture ID: ${vars.id || "(unsaved)"}`,
        `Trigger: ${vars.trigger}`,
        `Captured At: ${vars.capturedAt}`,
        vars.capturePath ? `Local File: ${vars.capturePath}` : "",
        vars.captureUrl ? `Photo URL: ${vars.captureUrl}` : "",
        vars.note ? `Note: ${vars.note}` : "",
      ].filter(Boolean);
      rendered = `${rendered}\n${ctxLines.join("\n")}`;
    }
    return rendered.trim();
  }

  return {
    configPath,
    presets: DEFAULT_PRESETS,
    get,
    update,
    buildPrompt,
  };
}

function matchPresetFromText(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:the\s+)?(?:mode|preset)\s+/i, "")
    .replace(/\s+(?:mode|preset)$/i, "")
    .trim();
  if (!s) return null;
  if (/^(?:whiteboard|whiteboards|whiteboard to tasks?|notes?|checklist)$/.test(s)) return "whiteboard";
  if (/^(?:receipt|receipts|ocr|label|label ocr|receipt \/ label ocr)$/.test(s)) return "receipt";
  if (/^(?:hardware|circuit|circuit id|electronics|hardware \/ circuit id)$/.test(s)) return "hardware";
  if (/^(?:cad|3d print|3d printing|mount|enclosure|3d print \/ cad idea)$/.test(s)) return "cad";
  if (/^(?:analyze|quick analyze|default|general)$/.test(s)) return "analyze";
  return null;
}

function resolveShutterVoiceCommand(shutterConfig, rawText) {
  if (!shutterConfig) return null;
  const text = String(rawText || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const clean = text.replace(/[.!?]+$/, "").trim();

  if (/^(?:please\s+)?reset\s+(?:my\s+|the\s+)?(?:camera|shutter|ab\s+shutter|capture)(?:\s+button)?(?:\s+(?:prompt|wrapper|mode))?$/i.test(clean)) {
    const shutter = shutterConfig.update({ presetId: "analyze", autoStartAgy: true, enabled: true, updatedBy: "voice" });
    return {
      matched: true,
      action: "shutter_reset",
      reply: `Reset your shutter button prompt to ${shutter.label}.`,
      shutter,
    };
  }

  if (
    /^(?:what(?:'s| is)\s+(?:my\s+|the\s+)?(?:camera|shutter|ab\s+shutter|capture)(?:\s+button)?(?:\s+(?:prompt|wrapper|mode|preset|set\s+to))?|check\s+(?:my\s+|the\s+)?(?:camera|shutter)(?:\s+button)?(?:\s+(?:prompt|wrapper|mode))?|show\s+(?:my\s+|the\s+)?(?:camera|shutter)(?:\s+button)?\s+(?:prompt|wrapper))$/i.test(
      clean
    )
  ) {
    const shutter = shutterConfig.get();
    const stateDesc = shutter.autoStartAgy ? "auto-starting AGY sessions" : "saving photos without auto-starting AGY";
    return {
      matched: true,
      action: "shutter_inspect",
      reply: `Your shutter button is currently ${stateDesc} with ${shutter.label}: ${shutter.promptWrapper.slice(0, 120)}`,
      shutter,
    };
  }

  if (
    /^(?:please\s+)?(?:turn\s+off|disable|pause|stop)\s+(?:the\s+|my\s+)?(?:camera|shutter|ab\s+shutter)(?:\s+button)?\s+(?:agy|auto|auto\s+sessions?|sessions?)$/i.test(
      clean
    ) ||
    /^(?:please\s+)?(?:turn\s+off|disable|pause)\s+(?:shutter|camera\s+button)\s+auto$/i.test(clean)
  ) {
    const shutter = shutterConfig.update({ autoStartAgy: false, updatedBy: "voice" });
    return {
      matched: true,
      action: "shutter_agy_off",
      reply: "Paused automatic AGY sessions on shutter press. Photos will still be saved.",
      shutter,
    };
  }

  if (
    /^(?:please\s+)?(?:turn\s+on|enable|resume|start)\s+(?:the\s+|my\s+)?(?:camera|shutter|ab\s+shutter)(?:\s+button)?\s+(?:agy|auto|auto\s+sessions?|sessions?)$/i.test(
      clean
    )
  ) {
    const shutter = shutterConfig.update({ autoStartAgy: true, enabled: true, updatedBy: "voice" });
    return {
      matched: true,
      action: "shutter_agy_on",
      reply: `Enabled automatic AGY sessions on shutter press (${shutter.label}).`,
      shutter,
    };
  }

  let body = "";
  const setMatch = clean.match(
    /^(?:please\s+)?(?:set|change|update|make|switch)\s+(?:my\s+|the\s+)?(?:camera|shutter|ab\s+shutter|capture)(?:\s+button)?(?:\s+(?:prompt|wrapper|mode|preset|action))?\s+(?:to|as|for)\s+(.+)$/i
  );
  if (setMatch && setMatch[1]) {
    body = setMatch[1].trim();
  } else {
    const whenMatch = clean.match(
      /^when\s+i\s+(?:press|click|push|hit|tap)\s+(?:the\s+|my\s+)?(?:camera|shutter|ab\s+shutter|capture)(?:\s+button)?[,:\s]+(.+)$/i
    );
    if (whenMatch && whenMatch[1]) {
      body = whenMatch[1].trim();
    } else {
      const shortMatch = clean.match(/^(?:please\s+)?(?:set|change|update)\s+(?:shutter|camera)\s+(?:prompt|wrapper)\s+(?:to|as)\s+(.+)$/i);
      if (shortMatch && shortMatch[1]) {
        body = shortMatch[1].trim();
      }
    }
  }

  if (body) {
    const presetId = matchPresetFromText(body);
    if (presetId) {
      const shutter = shutterConfig.update({ presetId, autoStartAgy: true, enabled: true, updatedBy: "voice" });
      return {
        matched: true,
        action: "shutter_preset",
        reply: `Updated your shutter button preset to ${shutter.label}.`,
        shutter,
      };
    }
    const cleanWrapper = body.replace(/^["']|["']$/g, "").trim();
    if (cleanWrapper.length >= 2) {
      const shutter = shutterConfig.update({
        promptWrapper: cleanWrapper,
        autoStartAgy: true,
        enabled: true,
        updatedBy: "voice",
      });
      return {
        matched: true,
        action: "shutter_set",
        reply: `Updated your shutter button AGY prompt to: ${shutter.promptWrapper.slice(0, 120)}`,
        shutter,
      };
    }
  }

  return null;
}

module.exports = {
  DEFAULT_PRESETS,
  createShutterConfig,
  resolveShutterVoiceCommand,
};
