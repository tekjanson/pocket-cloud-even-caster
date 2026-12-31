"use strict";

const { renderHudGraphic, inferGraphicSpec } = require("./hud-graphics");

const DISPLAY_WIDTH = 576;
const DISPLAY_HEIGHT = 288;
const MAX_LINE_CHARS = 40;
const GRAPHIC_LINE_CHARS = 32;
const LINES_PER_PAGE = 7;
const LIST_PAGE_SIZE = 5;

const DEFAULT_MENU_ITEMS = [];

function wrapText(text, maxChars = MAX_LINE_CHARS) {
  const clean = String(text ?? "").replace(/\r/g, "");
  if (!clean) return [];
  const out = [];
  for (const rawLine of clean.split("\n")) {
    const trimmed = rawLine.trimEnd();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      out.push(trimmed);
      continue;
    }
    let rest = trimmed;
    while (rest.length > maxChars) {
      let cut = rest.lastIndexOf(" ", maxChars);
      if (cut < Math.floor(maxChars * 0.45)) cut = maxChars;
      out.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    if (rest.length) out.push(rest);
  }
  return out;
}

function wrapLines(lines, maxChars = MAX_LINE_CHARS) {
  const out = [];
  for (const line of Array.isArray(lines) ? lines : [lines]) {
    out.push(...wrapText(line, maxChars));
  }
  return out;
}

function formatTableLines(columns = [], rows = [], maxChars = MAX_LINE_CHARS) {
  const colNames = Array.isArray(columns) ? columns : [];
  const rowList = Array.isArray(rows) ? rows : [];
  const numCols = Math.max(colNames.length, ...rowList.map((r) => (Array.isArray(r) ? r.length : 1)), 0);
  if (numCols === 0) return [];
  const gap = 2;
  const avail = Math.max(12, maxChars - gap * (numCols - 1));
  const widths = new Array(numCols).fill(Math.max(4, Math.floor(avail / numCols)));
  const formatRow = (cells) =>
    widths
      .map((w, i) => {
        const s = String((cells && cells[i]) ?? "");
        return s.length > w ? s.slice(0, Math.max(1, w - 1)) + "…" : s.padEnd(w, " ");
      })
      .join(" ".repeat(gap))
      .trimEnd();

  const lines = [];
  if (colNames.length) {
    lines.push(formatRow(colNames));
    lines.push("-".repeat(Math.min(maxChars, lines[0].length || 16)));
  }
  for (const r of rowList) {
    lines.push(formatRow(Array.isArray(r) ? r : [r]));
  }
  return lines;
}

function buildStatusTag(snapshot) {
  const tags = [];
  const scene = snapshot.activeScene;
  const src = String((scene && scene.source) || "");
  if (!src.startsWith("call:") && snapshot.call && snapshot.call.listeningPaused) {
    tags.push("PAUSED");
  }
  if (snapshot.scribe && snapshot.scribe.active) {
    tags.push(snapshot.scribe.micSource === "phone" ? "SCRIBE:PH" : "SCRIBE:G2");
  }
  if (scene && scene.pinned) tags.push("PIN");
  if (snapshot.profile && snapshot.profile !== "personal") {
    tags.push(snapshot.profile.toUpperCase());
  }
  if (snapshot.agyStatus && snapshot.agyStatus.state === "thinking") {
    tags.push("AGY...");
  } else if (snapshot.agyStatus && snapshot.agyStatus.state === "listening") {
    tags.push("MIC");
  }
  return tags.join(" · ");
}

function applyFadeColor(baseColor, fadeLevel) {
  const level = Math.max(0, Math.min(3, Number(fadeLevel || 0) || 0));
  if (level <= 0) return baseColor;
  if (level === 1) return Math.max(1, baseColor - 2);
  return 1;
}

function compileScene(snapshot) {
  const scene = snapshot.activeScene || { type: "blank", title: "", lines: [], items: [], steps: [] };
  const screenOff = Boolean(snapshot.screenOff);
  const idleFadeLevel = Math.max(0, Math.min(3, Number(snapshot.idleFadeLevel || 0) || 0));
  const idleFaded = Boolean(snapshot.idleFaded || idleFadeLevel >= 3);
  const displayMode = snapshot.displayMode === "compact" ? "compact" : "full";
  const isCompact = displayMode === "compact";

  const activeToast = snapshot.activeToast && Date.now() < snapshot.activeToast.expiresAt ? snapshot.activeToast : null;
  const pendingConfirm =
    snapshot.pendingConfirm && Date.now() < snapshot.pendingConfirm.expiresAt ? snapshot.pendingConfirm : null;

  const callObj = snapshot.call || null;
  const callPaused = Boolean(
    callObj && (callObj.listeningPaused || String(callObj.state || "").toLowerCase() === "paused")
  );
  const src = String((scene && scene.source) || "");
  const isCallOwned =
    src === "boot" ||
    src.startsWith("call:") ||
    src.startsWith("workflow:call") ||
    src === "preset:call-transcript" ||
    src === "channel:pocket-call";
  const isVideoScene = Boolean(
    scene &&
      scene.type !== "list" &&
      scene.source !== "video:list" &&
      (src.startsWith("video:") || scene.channel === "video")
  );
  const videoObj = snapshot.video || null;
  const videoParked = Boolean(videoObj && videoObj.streaming && videoObj.paused);
  const videoVisibleOverride = Boolean(videoObj && videoObj.streaming && videoObj.paused === false);
  const wfActiveCall = !snapshot.workflows || snapshot.workflows.activeId === "call";
  const pauseIndicator = Boolean(
    !screenOff &&
      !pendingConfirm &&
      !(activeToast && (activeToast.priority === "high" || activeToast.priority === "critical")) &&
      (videoParked ||
        (callPaused &&
          !videoVisibleOverride &&
          (!(scene.pinned && !isCallOwned) || isVideoScene) &&
          (isCallOwned || wfActiveCall || isVideoScene)))
  );

  const displayBlanked = screenOff || pauseIndicator || idleFaded;

  let footer = displayBlanked ? "" : scene.footer || "";
  if (displayBlanked) {
    footer = "";
  } else if (pendingConfirm) {
    footer = `CONFIRM: ${pendingConfirm.label}`.slice(0, MAX_LINE_CHARS);
  } else if (activeToast) {
    footer = "";
  } else if (snapshot.agyStatus && snapshot.agyStatus.state === "thinking") {
    footer = `AGY: ${snapshot.agyStatus.detail || "Working…"}`.slice(0, MAX_LINE_CHARS);
  }
  if (footer.length > MAX_LINE_CHARS) {
    footer = footer.slice(0, MAX_LINE_CHARS - 1) + "…";
  }

  const isCustomVisual = Boolean(
    !displayBlanked &&
      !activeToast &&
      scene.type === "visual" &&
      ((Array.isArray(scene.imageData) && scene.imageData.length > 0) ||
        (Array.isArray(scene.imageTiles) && scene.imageTiles.length > 0))
  );
  const isFullscreenVisual = Boolean(
    isCustomVisual && scene.fullscreen && Array.isArray(scene.imageTiles) && scene.imageTiles.length > 0
  );
  const isListScene = Boolean(!displayBlanked && !activeToast && scene.type === "list");
  const isTableScene = Boolean(!displayBlanked && !activeToast && scene.type === "table");
  const isTrueBlank = Boolean(
    !displayBlanked &&
      scene.type === "blank" &&
      !activeToast &&
      !pendingConfirm &&
      (!snapshot.agyStatus || snapshot.agyStatus.state === "idle")
  );
  const isBlank = displayBlanked || isTrueBlank;

  const usesMinimalGraphic = Boolean(!isBlank && !isListScene && !isTableScene && !isCustomVisual);
  const graphicWrapChars = usesMinimalGraphic ? GRAPHIC_LINE_CHARS : MAX_LINE_CHARS;
  const linesPerPage = usesMinimalGraphic
    ? isCompact
      ? 4
      : footer
        ? 5
        : 6
    : isCompact
      ? 4
      : footer
        ? 6
        : LINES_PER_PAGE;
  const listPageSize = isCompact ? 4 : LIST_PAGE_SIZE;

  const statusTag = buildStatusTag(snapshot);
  let header = displayBlanked ? "" : scene.title ? scene.title.slice(0, 32) : "";
  if (!displayBlanked && statusTag) {
    header = header ? `${header} [${statusTag}]` : `[${statusTag}]`;
  }
  if (!displayBlanked && scene.subtitle && scene.type !== "blank") {
    header = header ? `${header} — ${scene.subtitle}` : scene.subtitle;
  }
  if (header.length > graphicWrapChars) {
    header = header.slice(0, graphicWrapChars - 1) + "…";
  }

  let bodyLines = [];
  let listItems = [];
  let page = Math.max(0, Number(scene.page || 0) || 0);
  let totalPages = 1;
  let selectedIndex = Math.max(0, Number(scene.selectedIndex || 0) || 0);

  if (displayBlanked) {
    header = "";
    bodyLines = [];
    listItems = [];
  } else if (activeToast) {
    header = String(activeToast.title || "Alert").slice(0, graphicWrapChars);
    bodyLines = wrapLines([activeToast.body || ""], graphicWrapChars).slice(0, linesPerPage);
  } else if (scene.type === "list") {
    const items = Array.isArray(scene.items) ? scene.items : [];
    const total = items.length;
    totalPages = Math.max(1, Math.ceil(total / listPageSize));
    selectedIndex = total ? Math.max(0, Math.min(total - 1, selectedIndex)) : 0;
    const startIdx = Math.floor(selectedIndex / listPageSize) * listPageSize;
    page = Math.floor(selectedIndex / listPageSize);
    const slice = items.slice(startIdx, startIdx + listPageSize);
    listItems = slice.map((it, offset) => {
      const absIdx = startIdx + offset;
      const prefix = it.action && it.action.type === "check_toggle" ? (it.checked ? "[x] " : "[ ] ") : "";
      const valSuffix = it.value ? ` (${it.value})` : "";
      const text = `${prefix}${it.label}${valSuffix}`;
      return {
        index: absIdx,
        id: it.id,
        selected: absIdx === selectedIndex,
        display: text.length > 34 ? text.slice(0, 33) + "…" : text,
      };
    });
    bodyLines = listItems.map((li) => `${li.selected ? "> " : "  "}${li.display}`);
    if (!bodyLines.length) {
      bodyLines = ["(Empty list)"];
    }
  } else if (scene.type === "stepper") {
    const steps = Array.isArray(scene.steps) ? scene.steps : [];
    totalPages = Math.max(1, steps.length);
    const idx = steps.length ? Math.max(0, Math.min(steps.length - 1, Number(scene.stepIndex || 0) || 0)) : 0;
    page = idx;
    const cur = steps[idx];
    if (cur) {
      const timerNote = cur.timerSec ? ` (${cur.timerSec}s)` : "";
      header = `${idx + 1}/${steps.length} · ${cur.title}${timerNote}`.slice(0, graphicWrapChars);
      bodyLines = wrapLines([cur.text || "(No instructions)"], graphicWrapChars).slice(0, linesPerPage);
    } else {
      bodyLines = ["(No steps)"];
    }
  } else if (scene.type === "table") {
    const allLines = formatTableLines(scene.columns, scene.rows, MAX_LINE_CHARS);
    totalPages = Math.max(1, Math.ceil(allLines.length / linesPerPage));
    page = Math.max(0, Math.min(totalPages - 1, page));
    bodyLines = allLines.slice(page * linesPerPage, (page + 1) * linesPerPage);
  } else if (scene.type === "visual") {
    const allLines = wrapLines(scene.lines, 24);
    totalPages = Math.max(1, Math.ceil(allLines.length / linesPerPage));
    page = Math.max(0, Math.min(totalPages - 1, page));
    bodyLines = allLines.slice(page * linesPerPage, (page + 1) * linesPerPage);
  } else if (scene.type === "blank") {
    if (snapshot.agyStatus && snapshot.agyStatus.state === "thinking") {
      const heard = snapshot.agyStatus.transcript ? `› ${snapshot.agyStatus.transcript}` : "";
      const detail = snapshot.agyStatus.detail || "Thinking…";
      header = "AGY";
      bodyLines = wrapLines([heard, detail].filter(Boolean), graphicWrapChars).slice(0, linesPerPage);
    } else {
      bodyLines = statusTag ? [`Pocket Cloud · ${statusTag}`] : [];
    }
  } else {
    const allLines = wrapLines(scene.lines, graphicWrapChars);
    totalPages = Math.max(1, Math.ceil(allLines.length / linesPerPage));
    page = Math.max(0, Math.min(totalPages - 1, page));
    bodyLines = allLines.slice(page * linesPerPage, (page + 1) * linesPerPage);
  }

  // Build valid @evenrealities/even_hub_sdk container payload (576 x 288) — zero menus, pure floating canvas
  const xPos = isCompact ? 28 : 16;
  const boxW = isCompact ? 520 : 544;
  const headerY = isCompact ? 12 : 8;
  const headerH = isCompact ? 28 : 28;
  const headerColor = applyFadeColor(isCompact ? 3 : 2, idleFadeLevel);
  const bodyY = isCompact ? 44 : 40;
  const bodyH = footer ? (isCompact ? 168 : 206) : isCompact ? 196 : 240;
  const bodyColor = applyFadeColor(isCompact ? 3 : 4, idleFadeLevel);
  const footerY = isCompact ? 218 : 250;
  const footerH = isCompact ? 26 : 28;
  const footerColor = applyFadeColor(isCompact ? 1 : 2, idleFadeLevel);

  let sdkContainer;
  let imageUpdate = null;
  let imageUpdates = null;
  let visual = null;

  if (screenOff) {
    sdkContainer = {
      containerTotalNum: 1,
      textObject: [
        {
          xPosition: 16,
          yPosition: 12,
          width: 544,
          height: 264,
          containerID: 1,
          containerName: "hud-idle",
          content: "",
          textColor: 1,
          isEventCapture: 1,
        },
      ],
    };
  } else if (pauseIndicator) {
    const pauseGraphic = renderHudGraphic({ kind: "pause_dot", width: 24, height: 24, fadeLevel: 0 });
    sdkContainer = {
      containerTotalNum: 2,
      textObject: [
        {
          xPosition: 16,
          yPosition: 12,
          width: 512,
          height: 264,
          containerID: 1,
          containerName: "hud-pause-dot",
          content: "",
          textColor: 1,
          isEventCapture: 1,
        },
      ],
      imageObject: [
        {
          xPosition: 536,
          yPosition: 16,
          width: 24,
          height: 24,
          containerID: 3,
          containerName: "hud-image",
        },
      ],
    };
    imageUpdate = {
      containerID: 3,
      containerName: "hud-image",
      key: pauseGraphic.key,
      width: pauseGraphic.width,
      height: pauseGraphic.height,
      imageData: pauseGraphic.imageData,
    };
    visual = {
      key: pauseGraphic.key,
      kind: pauseGraphic.kind,
      width: pauseGraphic.width,
      height: pauseGraphic.height,
      placement: "corner",
      label: pauseGraphic.label,
      dataUrl: pauseGraphic.dataUrl,
    };
  } else if (isBlank) {
    sdkContainer = {
      containerTotalNum: 1,
      textObject: [
        {
          xPosition: 16,
          yPosition: 12,
          width: 544,
          height: 264,
          containerID: 1,
          containerName: "hud-idle",
          content: "",
          textColor: 1,
          isEventCapture: 1,
        },
      ],
    };
  } else if (isListScene && listItems.length > 0) {
    sdkContainer = {
      containerTotalNum: footer ? 3 : 2,
      textObject: [
        {
          xPosition: xPos,
          yPosition: headerY,
          width: boxW,
          height: headerH,
          containerID: 1,
          containerName: "hud-header",
          content: header || "Pocket Cloud",
          textColor: headerColor,
          isEventCapture: 0,
        },
        ...(footer
          ? [
              {
                xPosition: xPos,
                yPosition: footerY,
                width: boxW,
                height: footerH,
                containerID: 3,
                containerName: "hud-footer",
                content: footer,
                textColor: footerColor,
                isEventCapture: 0,
              },
            ]
          : []),
      ],
      listObject: [
        {
          xPosition: xPos,
          yPosition: bodyY,
          width: boxW,
          height: bodyH,
          containerID: 2,
          containerName: "hud-list",
          itemContainer: {
            itemCount: listItems.length,
            itemName: listItems.map((li) => li.display),
          },
          isEventCapture: 1,
        },
      ],
    };
  } else if (isFullscreenVisual) {
    const tiles = scene.imageTiles.slice(0, 4).map((t, idx) => ({
      containerID: Number(t.containerID) || 3 + idx,
      containerName: String(t.containerName || `hud-image-${idx}`),
      xPosition: Number.isFinite(Number(t.xPosition)) ? Number(t.xPosition) : 88 + (idx % 2) * 200,
      yPosition: Number.isFinite(Number(t.yPosition)) ? Number(t.yPosition) : 44 + Math.floor(idx / 2) * 100,
      width: Math.min(200, Math.max(64, Number(t.width) || 200)),
      height: Math.min(100, Math.max(64, Number(t.height) || 100)),
      key: String(t.key || `${scene.imageKey || "tile"}-${idx}`),
      changed: t.changed !== false,
      imageData: t.imageData,
    }));
    const fullHeader = String(header || "LIVE FULL").slice(0, MAX_LINE_CHARS);
    sdkContainer = {
      containerTotalNum: 1 + tiles.length,
      textObject: [
        {
          xPosition: 16,
          yPosition: 6,
          width: 544,
          height: 28,
          containerID: 1,
          containerName: "hud-header",
          content: fullHeader,
          textColor: headerColor,
          isEventCapture: 1,
        },
      ],
      imageObject: tiles.map((t) => ({
        xPosition: t.xPosition,
        yPosition: t.yPosition,
        width: t.width,
        height: t.height,
        containerID: t.containerID,
        containerName: t.containerName,
      })),
    };
    imageUpdates = tiles.map((t) => ({
      containerID: t.containerID,
      containerName: t.containerName,
      key: t.key,
      width: t.width,
      height: t.height,
      changed: t.changed !== false,
      imageData: t.imageData,
    }));
    imageUpdate = imageUpdates[0] || null;
    visual = {
      key: scene.imageKey || (imageUpdate ? imageUpdate.key : "fullscreen-cam"),
      kind: "camera",
      width: scene.imageWidth || 400,
      height: scene.imageHeight || 200,
      placement: "fullscreen",
      label: fullHeader,
      dataUrl: scene.previewDataUrl || "",
    };
  } else if (isCustomVisual) {
    const imgW = Math.min(isCompact ? 240 : 280, Math.max(64, scene.imageWidth || 200));
    const imgH = Math.min(isCompact ? 160 : 180, Math.max(64, scene.imageHeight || 140));
    sdkContainer = {
      containerTotalNum: 3,
      textObject: [
        {
          xPosition: xPos,
          yPosition: headerY,
          width: boxW,
          height: headerH,
          containerID: 1,
          containerName: "hud-header",
          content: header || "Pocket Cloud",
          textColor: headerColor,
          isEventCapture: 0,
        },
        {
          xPosition: imgW + xPos + 12,
          yPosition: bodyY,
          width: DISPLAY_WIDTH - imgW - xPos - 28,
          height: bodyH,
          containerID: 2,
          containerName: "hud-body",
          content: bodyLines.join("\n") + (footer ? `\n${footer}` : ""),
          textColor: bodyColor,
          isEventCapture: 1,
        },
      ],
      imageObject: [
        {
          xPosition: xPos,
          yPosition: bodyY,
          width: imgW,
          height: imgH,
          containerID: 3,
          containerName: "hud-image",
        },
      ],
    };
    imageUpdate = {
      containerID: 3,
      containerName: "hud-image",
      changed: true,
      imageData: scene.imageData,
      ...(scene.imageKey ? { key: scene.imageKey } : {}),
    };
    imageUpdates = [imageUpdate];
    const dataUrl =
      scene.previewDataUrl ||
      (Array.isArray(scene.imageData) && scene.imageData.length >= 8
        ? `data:image/png;base64,${Buffer.from(scene.imageData).toString("base64")}`
        : "");
    visual = {
      key: scene.imageKey || "visual",
      kind: "camera",
      width: imgW,
      height: imgH,
      placement: "left",
      label: header || "Live Camera",
      dataUrl,
    };
  } else if (usesMinimalGraphic) {
    const spec = inferGraphicSpec(scene, snapshot, { activeToast, pendingConfirm });
    const isGraphicFirst = Boolean(scene.minimal && src.startsWith("call:transcript"));
    const iconSize = isGraphicFirst ? (isCompact ? 120 : 144) : isCompact ? 72 : 88;
    const graphic = renderHudGraphic({
      ...spec,
      width: iconSize,
      height: iconSize,
      fadeLevel: idleFadeLevel,
    });

    const isTranscriptMinimal = Boolean(scene.minimal && src.startsWith("call:transcript"));
    const displayHeader = isTranscriptMinimal ? "" : header;
    if (isTranscriptMinimal) {
      header = "";
    }
    const textLines = [];
    if (displayHeader) {
      textLines.push(displayHeader);
    }
    textLines.push(...(isGraphicFirst ? bodyLines.slice(-2) : bodyLines));
    const textContent = textLines.join("\n") || "Ready";
    const textX = xPos + graphic.width + 14;
    const textW = Math.max(160, DISPLAY_WIDTH - textX - 16);
    const textY = isCompact ? 16 : 18;
    const textH = footer ? (isCompact ? 190 : 220) : isCompact ? 248 : 254;
    const iconY = isCompact ? 20 : 22;

    sdkContainer = {
      containerTotalNum: footer ? 3 : 2,
      textObject: [
        {
          xPosition: textX,
          yPosition: textY,
          width: textW,
          height: textH,
          containerID: 2,
          containerName: "hud-body",
          content: textContent,
          textColor: bodyColor,
          isEventCapture: 1,
        },
        ...(footer
          ? [
              {
                xPosition: xPos,
                yPosition: footerY,
                width: boxW,
                height: footerH,
                containerID: 4,
                containerName: "hud-footer",
                content: footer,
                textColor: footerColor,
                isEventCapture: 0,
              },
            ]
          : []),
      ],
      imageObject: [
        {
          xPosition: xPos,
          yPosition: iconY,
          width: graphic.width,
          height: graphic.height,
          containerID: 3,
          containerName: "hud-image",
        },
      ],
    };

    imageUpdate = {
      containerID: 3,
      containerName: "hud-image",
      key: graphic.key,
      width: graphic.width,
      height: graphic.height,
      imageData: graphic.imageData,
    };
    visual = {
      key: graphic.key,
      kind: graphic.kind,
      width: graphic.width,
      height: graphic.height,
      placement: "left",
      label: graphic.label,
      dataUrl: graphic.dataUrl,
    };
  } else {
    sdkContainer = {
      containerTotalNum: footer ? 3 : 2,
      textObject: [
        {
          xPosition: xPos,
          yPosition: headerY,
          width: boxW,
          height: headerH,
          containerID: 1,
          containerName: "hud-header",
          content: header || "Pocket Cloud",
          textColor: headerColor,
          isEventCapture: 0,
        },
        {
          xPosition: xPos,
          yPosition: bodyY,
          width: boxW,
          height: bodyH,
          containerID: 2,
          containerName: "hud-body",
          content: bodyLines.join("\n") || "Ready",
          textColor: bodyColor,
          isEventCapture: 1,
        },
        ...(footer
          ? [
              {
                xPosition: xPos,
                yPosition: footerY,
                width: boxW,
                height: footerH,
                containerID: 3,
                containerName: "hud-footer",
                content: footer,
                textColor: footerColor,
                isEventCapture: 0,
              },
            ]
          : []),
      ],
    };
  }

  return {
    width: DISPLAY_WIDTH,
    height: DISPLAY_HEIGHT,
    sceneId: scene.id,
    sceneType: scene.type,
    isBlank,
    screenOff,
    pauseIndicator,
    idleFadeLevel,
    idleFaded,
    idleTimeoutSec: Number(snapshot.idleTimeoutSec || 0) || 0,
    displayMode,
    header,
    bodyLines,
    listItems,
    footer,
    page,
    totalPages,
    selectedIndex,
    pinned: Boolean(scene.pinned),
    profile: snapshot.profile || "personal",
    scribeActive: Boolean(snapshot.scribe && snapshot.scribe.active),
    scribeMic: snapshot.scribe ? snapshot.scribe.micSource || "glasses" : "glasses",
    agyState: snapshot.agyStatus ? snapshot.agyStatus.state : "idle",
    agyDetail: snapshot.agyStatus ? snapshot.agyStatus.detail || "" : "",
    agyTranscript: snapshot.agyStatus ? snapshot.agyStatus.transcript || "" : "",
    callPaused,
    callAudioEnabled: Boolean(snapshot.call && snapshot.call.audioEnabled),
    hasToast: Boolean(activeToast),
    pendingConfirm: pendingConfirm ? { actionId: pendingConfirm.actionId, label: pendingConfirm.label } : null,
    fullscreen: isFullscreenVisual,
    visual,
    imageUpdate,
    imageUpdates: imageUpdates || (imageUpdate ? [imageUpdate] : null),
    sdkContainer,
  };
}

module.exports = {
  DISPLAY_WIDTH,
  DISPLAY_HEIGHT,
  MAX_LINE_CHARS,
  GRAPHIC_LINE_CHARS,
  LINES_PER_PAGE,
  LIST_PAGE_SIZE,
  DEFAULT_MENU_ITEMS,
  wrapText,
  wrapLines,
  formatTableLines,
  applyFadeColor,
  compileScene,
};
