"use strict";

const zlib = require("zlib");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_GRAPHIC_CACHE = 128;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

/**
 * Encode an 8-bit grayscale PNG buffer (colorType = 0) from flat pixel luminance bytes.
 */
function encodeGrayPng(width, height, pixels) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const raw = Buffer.allocUnsafe(h * (w + 1));

  for (let y = 0; y < h; y += 1) {
    const rowOff = y * (w + 1);
    raw[rowOff] = 0x00;
    const srcOff = y * w;
    for (let x = 0; x < w; x += 1) {
      const v = pixels[srcOff + x] || 0;
      raw[rowOff + 1 + x] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 0; // colorType: grayscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Create an anti-aliased grayscale 2D pixel canvas with max-luminance blending.
 */
function createCanvas(width, height) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const pixels = new Uint8Array(w * h);

  function blendPixel(x, y, val) {
    if (x < 0 || y < 0 || x >= w || y >= h || val <= 0) return;
    const idx = y * w + x;
    const clamped = val >= 255 ? 255 : Math.round(val);
    if (clamped > pixels[idx]) {
      pixels[idx] = clamped;
    }
  }

  function fillCircle(cx, cy, r, brightness = 240) {
    if (r <= 0 || brightness <= 0) return;
    const x0 = Math.max(0, Math.floor(cx - r - 1.5));
    const x1 = Math.min(w - 1, Math.ceil(cx + r + 1.5));
    const y0 = Math.max(0, Math.floor(cy - r - 1.5));
    const y1 = Math.min(h - 1, Math.ceil(cy + r + 1.5));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const alpha = clamp01(r + 0.5 - dist);
        if (alpha > 0) blendPixel(x, y, brightness * alpha);
      }
    }
  }

  function strokeCircle(cx, cy, r, thickness = 1.6, brightness = 220) {
    if (r <= 0 || thickness <= 0 || brightness <= 0) return;
    const half = thickness * 0.5;
    const x0 = Math.max(0, Math.floor(cx - r - half - 1.5));
    const x1 = Math.min(w - 1, Math.ceil(cx + r + half + 1.5));
    const y0 = Math.max(0, Math.floor(cy - r - half - 1.5));
    const y1 = Math.min(h - 1, Math.ceil(cy + r + half + 1.5));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dist = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r);
        const alpha = clamp01(half + 0.5 - dist);
        if (alpha > 0) blendPixel(x, y, brightness * alpha);
      }
    }
  }

  function angleInArc(theta, startRad, endRad) {
    const TWO_PI = Math.PI * 2;
    let span = endRad - startRad;
    if (span >= TWO_PI - 1e-6) return true;
    if (span <= 0) return false;
    const norm = (a) => ((a % TWO_PI) + TWO_PI) % TWO_PI;
    const s = norm(startRad);
    const t = norm(theta);
    const rel = norm(t - s);
    return rel <= span;
  }

  function strokeArc(cx, cy, r, startRad, endRad, thickness = 1.8, brightness = 220) {
    if (r <= 0 || thickness <= 0 || brightness <= 0) return;
    const half = thickness * 0.5;
    const x0 = Math.max(0, Math.floor(cx - r - half - 1.5));
    const x1 = Math.min(w - 1, Math.ceil(cx + r + half + 1.5));
    const y0 = Math.max(0, Math.floor(cy - r - half - 1.5));
    const y1 = Math.min(h - 1, Math.ceil(cy + r + half + 1.5));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const dist = Math.abs(Math.hypot(dx, dy) - r);
        if (dist >= half + 0.5) continue;
        const theta = Math.atan2(dy, dx);
        if (!angleInArc(theta, startRad, endRad)) continue;
        const alpha = clamp01(half + 0.5 - dist);
        if (alpha > 0) blendPixel(x, y, brightness * alpha);
      }
    }
  }

  function drawLine(x0, y0, x1, y1, thickness = 1.6, brightness = 220) {
    if (thickness <= 0 || brightness <= 0) return;
    const half = thickness * 0.5;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1.5));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + half + 1.5));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1.5));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + half + 1.5));
    const vx = x1 - x0;
    const vy = y1 - y0;
    const lenSq = vx * vx + vy * vy;

    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const t = lenSq > 0 ? clamp01(((px - x0) * vx + (py - y0) * vy) / lenSq) : 0;
        const dist = Math.hypot(px - (x0 + t * vx), py - (y0 + t * vy));
        const alpha = clamp01(half + 0.5 - dist);
        if (alpha > 0) blendPixel(x, y, brightness * alpha);
      }
    }
  }

  function sdRoundRect(px, py, x, y, rw, rh, radius) {
    const cx = x + rw * 0.5;
    const cy = y + rh * 0.5;
    const r = Math.min(radius, rw * 0.5, rh * 0.5);
    const bx = rw * 0.5 - r;
    const by = rh * 0.5 - r;
    const dx = Math.abs(px - cx) - bx;
    const dy = Math.abs(py - cy) - by;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  }

  function fillRoundRect(x, y, rw, rh, radius = 2, brightness = 220) {
    if (rw <= 0 || rh <= 0 || brightness <= 0) return;
    const minX = Math.max(0, Math.floor(x - 1.5));
    const maxX = Math.min(w - 1, Math.ceil(x + rw + 1.5));
    const minY = Math.max(0, Math.floor(y - 1.5));
    const maxY = Math.min(h - 1, Math.ceil(y + rh + 1.5));
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const d = sdRoundRect(px + 0.5, py + 0.5, x, y, rw, rh, radius);
        const alpha = clamp01(0.5 - d);
        if (alpha > 0) blendPixel(px, py, brightness * alpha);
      }
    }
  }

  function strokeRoundRect(x, y, rw, rh, radius = 2, thickness = 1.5, brightness = 220) {
    if (rw <= 0 || rh <= 0 || thickness <= 0 || brightness <= 0) return;
    const half = thickness * 0.5;
    const minX = Math.max(0, Math.floor(x - half - 1.5));
    const maxX = Math.min(w - 1, Math.ceil(x + rw + half + 1.5));
    const minY = Math.max(0, Math.floor(y - half - 1.5));
    const maxY = Math.min(h - 1, Math.ceil(y + rh + half + 1.5));
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const d = Math.abs(sdRoundRect(px + 0.5, py + 0.5, x, y, rw, rh, radius));
        const alpha = clamp01(half + 0.5 - d);
        if (alpha > 0) blendPixel(px, py, brightness * alpha);
      }
    }
  }

  function applyFadeScale(fadeLevel) {
    const lvl = Math.max(0, Math.min(3, Number(fadeLevel || 0) || 0));
    if (lvl <= 0) return;
    const scale = lvl === 1 ? 0.45 : lvl === 2 ? 0.22 : 0;
    for (let i = 0; i < pixels.length; i += 1) {
      pixels[i] = Math.round(pixels[i] * scale);
    }
  }

  return {
    width: w,
    height: h,
    pixels,
    blendPixel,
    fillCircle,
    strokeCircle,
    strokeArc,
    drawLine,
    fillRoundRect,
    strokeRoundRect,
    applyFadeScale,
  };
}

function drawCallMicroPips(c, spec) {
  const w = c.width;
  const h = c.height;
  const s = Math.min(w, h) / 88;
  const baseY = h - 7.5 * s;

  if (spec.cam) {
    c.strokeRoundRect(10 * s, baseY - 4 * s, 11 * s, 8 * s, 2 * s, 1.3 * s, 210);
    c.fillCircle(15.5 * s, baseY, 1.8 * s, 240);
  }

  if (spec.audio) {
    const ax = w * 0.46;
    c.fillRoundRect(ax - 4 * s, baseY - 2.5 * s, 3.2 * s, 5 * s, 1 * s, 220);
    c.drawLine(ax - 1.5 * s, baseY, ax + 1.5 * s, baseY - 3.6 * s, 1.3 * s, 220);
    c.drawLine(ax - 1.5 * s, baseY, ax + 1.5 * s, baseY + 3.6 * s, 1.3 * s, 220);
    c.strokeArc(ax + 1.5 * s, baseY, 4.5 * s, -0.8, 0.8, 1.2 * s, 180);
  }

  const running = Math.max(0, Number(spec.running || 0) || 0);
  const pending = Math.max(0, Number(spec.pending || 0) || 0);
  const totalPips = Math.min(4, running + pending);
  for (let i = 0; i < totalPips; i += 1) {
    const px = w - (11 + i * 7.5) * s;
    if (i < running) {
      c.fillCircle(px, baseY, 2.3 * s, 240);
    } else {
      c.strokeCircle(px, baseY, 2.3 * s, 1.2 * s, 215);
    }
  }
}

function drawKindToCanvas(c, kind, spec) {
  const w = c.width;
  const h = c.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const s = Math.min(w, h) / 88;

  if (kind === "pause_dot") {
    const pcx = w * 0.5;
    const pcy = h * 0.5;
    const unit = Math.min(w, h) / 24;
    c.fillCircle(pcx, pcy, 5.2 * unit, 65);
    c.fillCircle(pcx, pcy, 3.8 * unit, 230);
    return;
  }

  if (kind === "call_live") {
    const mcy = cy - 5 * s;
    c.strokeCircle(cx, mcy, 32 * s, 1.3 * s, 72);
    c.strokeArc(cx, mcy, 23 * s, -Math.PI * 0.72, -Math.PI * 0.28, 1.7 * s, 155);
    c.strokeArc(cx, mcy, 23 * s, Math.PI * 0.28, Math.PI * 0.72, 1.7 * s, 155);
    c.fillRoundRect(cx - 5.5 * s, mcy - 12 * s, 11 * s, 18 * s, 5.5 * s, 235);
    c.strokeArc(cx, mcy + 2 * s, 11 * s, 0.12, Math.PI - 0.12, 1.8 * s, 200);
    c.drawLine(cx, mcy + 13 * s, cx, mcy + 19 * s, 1.8 * s, 200);
    c.drawLine(cx - 6 * s, mcy + 19 * s, cx + 6 * s, mcy + 19 * s, 1.8 * s, 190);
    drawCallMicroPips(c, spec);
    return;
  }

  if (kind === "call_speak") {
    const wcy = cy - 4 * s;
    c.strokeCircle(cx, wcy, 32 * s, 1.2 * s, 70);
    const heights = [14, 26, 38, 26, 14];
    const brights = [135, 195, 248, 195, 135];
    const barW = 4.6 * s;
    const gap = 9.5 * s;
    for (let i = 0; i < heights.length; i += 1) {
      const bx = cx + (i - 2) * gap - barW * 0.5;
      const bh = heights[i] * s;
      c.fillRoundRect(bx, wcy - bh * 0.5, barW, bh, barW * 0.5, brights[i]);
    }
    drawCallMicroPips(c, spec);
    return;
  }

  if (kind === "call_think") {
    const tcy = cy - 4 * s;
    c.strokeCircle(cx, tcy, 12 * s, 1.5 * s, 115);
    c.fillCircle(cx, tcy, 3.6 * s, 185);
    c.strokeArc(cx, tcy, 25 * s, -2.5, -0.7, 1.6 * s, 135);
    c.strokeArc(cx, tcy, 25 * s, 0.5, 2.3, 1.6 * s, 135);
    const angles = [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6];
    for (let i = 0; i < angles.length; i += 1) {
      const nx = cx + Math.cos(angles[i]) * 25 * s;
      const ny = tcy + Math.sin(angles[i]) * 25 * s;
      c.drawLine(cx, tcy, nx, ny, 1.2 * s, 90);
      c.fillCircle(nx, ny, 4.4 * s, 238);
    }
    drawCallMicroPips(c, spec);
    return;
  }

  if (kind === "call_stt") {
    const scy = cy - 4 * s;
    c.strokeCircle(cx, scy, 31 * s, 1.2 * s, 70);
    c.strokeCircle(cx, scy, 21 * s, 1.6 * s, 145);
    c.strokeCircle(cx, scy, 12 * s, 1.8 * s, 200);
    c.fillCircle(cx, scy, 5.2 * s, 245);
    drawCallMicroPips(c, spec);
    return;
  }

  if (kind === "call_idle") {
    const icy = cy - 4 * s;
    c.strokeCircle(cx, icy, 25 * s, 1.6 * s, 130);
    c.fillCircle(cx, icy, 4.2 * s, 185);
    drawCallMicroPips(c, spec);
    return;
  }

  if (kind === "workers") {
    const running = Math.max(0, Number(spec.running || 0) || 0);
    const pending = Math.max(0, Number(spec.pending || 0) || 0);
    const done = Math.max(0, Number(spec.done || 0) || 0);
    const failed = Math.max(0, Number(spec.failed || 0) || 0);
    const total = running + pending + done + failed;
    const r = 28 * s;

    c.strokeCircle(cx, cy, r, 1.5 * s, 60);
    if (total === 0) {
      c.fillCircle(cx, cy, 4 * s, 145);
      return;
    }

    const segs = [
      { count: running, thickness: 4.4 * s, brightness: 245, dashed: false },
      { count: pending, thickness: 2.2 * s, brightness: 215, dashed: true },
      { count: done, thickness: 3.2 * s, brightness: 165, dashed: false },
      { count: failed, thickness: 3.0 * s, brightness: 105, dashed: true },
    ];
    let angle = -Math.PI / 2;
    const gapRad = 0.14;
    for (const seg of segs) {
      if (!seg.count) continue;
      const span = (seg.count / total) * (Math.PI * 2);
      const drawSpan = Math.max(0.18, span - (total > seg.count ? gapRad : 0));
      if (seg.dashed) {
        const parts = Math.max(2, Math.round(drawSpan / 0.35));
        const sub = drawSpan / parts;
        for (let i = 0; i < parts; i += 1) {
          c.strokeArc(cx, cy, r, angle + i * sub, angle + i * sub + sub * 0.58, seg.thickness, seg.brightness);
        }
      } else {
        c.strokeArc(cx, cy, r, angle, angle + drawSpan, seg.thickness, seg.brightness);
      }
      angle += span;
    }

    if (running > 0) {
      c.fillCircle(cx, cy, 5.5 * s, 240);
      c.strokeCircle(cx, cy, 11 * s, 1.4 * s, 120);
    } else if (pending > 0) {
      c.strokeCircle(cx, cy, 7 * s, 2.0 * s, 225);
      c.fillCircle(cx, cy, 2.5 * s, 225);
    } else {
      c.drawLine(cx - 7 * s, cy + 1 * s, cx - 2 * s, cy + 6 * s, 2.2 * s, 210);
      c.drawLine(cx - 2 * s, cy + 6 * s, cx + 8 * s, cy - 5 * s, 2.2 * s, 210);
    }
    return;
  }

  if (kind === "logs") {
    const sx = 22 * s;
    c.drawLine(sx, 16 * s, sx, h - 16 * s, 1.6 * s, 110);
    const rows = [
      { y: 20 * s, len: 36 * s, b: 240 },
      { y: 36 * s, len: 28 * s, b: 195 },
      { y: 52 * s, len: 34 * s, b: 155 },
      { y: 68 * s, len: 22 * s, b: 120 },
    ];
    for (const row of rows) {
      c.fillCircle(sx, row.y, 4 * s, row.b);
      c.fillRoundRect(sx + 10 * s, row.y - 2 * s, row.len, 4 * s, 2 * s, row.b);
    }
    return;
  }

  if (kind === "brief") {
    c.strokeRoundRect(18 * s, 14 * s, 52 * s, 60 * s, 6 * s, 1.8 * s, 195);
    c.fillRoundRect(27 * s, 26 * s, 24 * s, 4 * s, 2 * s, 240);
    c.fillRoundRect(27 * s, 38 * s, 34 * s, 3.2 * s, 1.6 * s, 175);
    c.fillRoundRect(27 * s, 48 * s, 28 * s, 3.2 * s, 1.6 * s, 150);
    c.fillRoundRect(27 * s, 58 * s, 20 * s, 3.2 * s, 1.6 * s, 120);
    c.fillCircle(59 * s, 25 * s, 3.5 * s, 235);
    return;
  }

  if (kind === "copilot") {
    const nodes = [
      { x: 24 * s, y: 26 * s, r: 4.5 * s, b: 205 },
      { x: 64 * s, y: 24 * s, r: 4.2 * s, b: 190 },
      { x: 60 * s, y: 62 * s, r: 4.8 * s, b: 215 },
      { x: 22 * s, y: 64 * s, r: 3.6 * s, b: 160 },
    ];
    for (const n of nodes) {
      c.drawLine(cx, cy, n.x, n.y, 1.5 * s, 125);
    }
    c.drawLine(nodes[0].x, nodes[0].y, nodes[1].x, nodes[1].y, 1.1 * s, 80);
    c.drawLine(nodes[1].x, nodes[1].y, nodes[2].x, nodes[2].y, 1.1 * s, 80);
    for (const n of nodes) {
      c.fillCircle(n.x, n.y, n.r, n.b);
    }
    c.strokeCircle(cx, cy, 11 * s, 1.4 * s, 135);
    c.fillCircle(cx, cy, 6.5 * s, 248);
    return;
  }

  if (kind === "cluster_status") {
    const total = Math.max(1, Number(spec.total || 0) || 6);
    const online = Math.max(0, Math.min(total, Number(spec.online !== undefined ? spec.online : total)));
    const satCount = Math.min(8, Math.max(3, total));
    const mcy = cy - 6 * s;
    const radius = 25 * s;

    for (let i = 0; i < satCount; i += 1) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / satCount;
      const sx = cx + Math.cos(a) * radius;
      const sy = mcy + Math.sin(a) * radius;
      const isOnline = i < Math.round((online / total) * satCount);
      c.drawLine(cx, mcy, sx, sy, 1.3 * s, isOnline ? 135 : 55);
      if (isOnline) {
        c.fillCircle(sx, sy, 4 * s, 225);
      } else {
        c.strokeCircle(sx, sy, 4 * s, 1.4 * s, 110);
      }
    }
    c.fillCircle(cx, mcy, 6.5 * s, 245);

    const barW = 56 * s;
    const barX = (w - barW) * 0.5;
    const barY = h - 12 * s;
    const fillRatio = clamp01(online / total);
    c.strokeRoundRect(barX, barY, barW, 5 * s, 2.5 * s, 1.1 * s, 110);
    if (fillRatio > 0) {
      c.fillRoundRect(barX, barY, Math.max(4 * s, barW * fillRatio), 5 * s, 2.5 * s, 230);
    }
    return;
  }

  if (kind === "stepper") {
    const total = Math.max(1, Number(spec.total || 1) || 1);
    const idx = Math.max(0, Math.min(total - 1, Number(spec.stepIndex || 0) || 0));
    const ratio = (idx + 1) / total;
    const r = 27 * s;
    c.strokeCircle(cx, cy, r, 1.6 * s, 70);
    c.strokeArc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2, 4.2 * s, 240);

    const dots = Math.min(8, total);
    for (let i = 0; i < dots; i += 1) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / dots;
      const dx = cx + Math.cos(a) * (r + 8 * s);
      const dy = cy + Math.sin(a) * (r + 8 * s);
      c.fillCircle(dx, dy, i <= idx ? 2.4 * s : 1.5 * s, i <= idx ? 235 : 90);
    }
    c.fillCircle(cx, cy, 6 * s, 220);
    return;
  }

  if (kind === "palace") {
    c.strokeArc(cx, 38 * s, 20 * s, Math.PI, Math.PI * 2, 2.2 * s, 210);
    c.drawLine(cx - 20 * s, 38 * s, cx - 20 * s, 68 * s, 2.2 * s, 200);
    c.drawLine(cx + 20 * s, 38 * s, cx + 20 * s, 68 * s, 2.2 * s, 200);
    c.drawLine(cx - 26 * s, 68 * s, cx + 26 * s, 68 * s, 2.2 * s, 190);
    // Glowing diamond memory glyph inside arch
    const dy = 44 * s;
    c.drawLine(cx, dy - 10 * s, cx + 9 * s, dy, 1.8 * s, 245);
    c.drawLine(cx + 9 * s, dy, cx, dy + 10 * s, 1.8 * s, 245);
    c.drawLine(cx, dy + 10 * s, cx - 9 * s, dy, 1.8 * s, 245);
    c.drawLine(cx - 9 * s, dy, cx, dy - 10 * s, 1.8 * s, 245);
    c.fillCircle(cx, dy, 3 * s, 250);
    return;
  }

  if (kind === "agy") {
    c.drawLine(cx, cy - 24 * s, cx, cy + 24 * s, 2.2 * s, 245);
    c.drawLine(cx - 24 * s, cy, cx + 24 * s, cy, 2.2 * s, 245);
    c.drawLine(cx - 12 * s, cy - 12 * s, cx + 12 * s, cy + 12 * s, 1.5 * s, 155);
    c.drawLine(cx + 12 * s, cy - 12 * s, cx - 12 * s, cy + 12 * s, 1.5 * s, 155);
    c.fillCircle(cx, cy, 6.5 * s, 250);
    c.fillCircle(cx + 22 * s, cy - 20 * s, 3 * s, 200);
    c.fillCircle(cx - 22 * s, cy + 20 * s, 2.5 * s, 160);
    return;
  }

  if (kind === "confirm") {
    c.strokeCircle(cx, cy, 28 * s, 2.0 * s, 165);
    c.strokeCircle(cx, cy, 19 * s, 2.2 * s, 235);
    c.fillCircle(cx, cy, 6 * s, 245);
    return;
  }

  if (kind === "alert") {
    c.drawLine(cx, 16 * s, cx + 28 * s, 68 * s, 2.2 * s, 235);
    c.drawLine(cx + 28 * s, 68 * s, cx - 28 * s, 68 * s, 2.2 * s, 235);
    c.drawLine(cx - 28 * s, 68 * s, cx, 16 * s, 2.2 * s, 235);
    c.fillRoundRect(cx - 2.2 * s, 33 * s, 4.4 * s, 19 * s, 2.2 * s, 245);
    c.fillCircle(cx, 60 * s, 2.8 * s, 245);
    return;
  }

  // Default minimal card: clean corner brackets + calm center core
  const pad = 16 * s;
  const arm = 12 * s;
  c.drawLine(pad, pad, pad + arm, pad, 1.8 * s, 175);
  c.drawLine(pad, pad, pad, pad + arm, 1.8 * s, 175);
  c.drawLine(w - pad, pad, w - pad - arm, pad, 1.8 * s, 175);
  c.drawLine(w - pad, pad, w - pad, pad + arm, 1.8 * s, 175);
  c.drawLine(pad, h - pad, pad + arm, h - pad, 1.8 * s, 175);
  c.drawLine(pad, h - pad, pad, h - pad - arm, 1.8 * s, 175);
  c.drawLine(w - pad, h - pad, w - pad - arm, h - pad, 1.8 * s, 175);
  c.drawLine(w - pad, h - pad, w - pad, h - pad - arm, 1.8 * s, 175);
  c.strokeCircle(cx, cy, 12 * s, 1.5 * s, 145);
  c.fillCircle(cx, cy, 4.2 * s, 235);
}

const GRAPHIC_LABELS = {
  pause_dot: "Paused",
  call_live: "Listening",
  call_speak: "Speaking",
  call_think: "Thinking",
  call_stt: "Transcribing",
  call_idle: "Call Idle",
  workers: "Workers",
  logs: "Activity",
  brief: "Brief",
  copilot: "KG Co-Pilot",
  cluster_status: "Cluster",
  stepper: "Stepper",
  palace: "Mental Palace",
  agy: "AGY",
  confirm: "Confirm",
  alert: "Alert",
  card: "HUD",
};

const graphicCache = new Map();

function normalizeGraphicSpec(raw = {}) {
  const kind = String(raw.kind || "card").trim().toLowerCase();
  const isPauseDot = kind === "pause_dot";
  const width = Math.max(20, Math.min(280, Math.round(Number(raw.width || (isPauseDot ? 24 : 88)) || (isPauseDot ? 24 : 88))));
  const height = Math.max(20, Math.min(180, Math.round(Number(raw.height || (isPauseDot ? 24 : 88)) || (isPauseDot ? 24 : 88))));
  const fadeLevel = Math.max(0, Math.min(3, Number(raw.fadeLevel || 0) || 0));
  return {
    kind,
    width,
    height,
    fadeLevel,
    cam: Boolean(raw.cam),
    audio: Boolean(raw.audio),
    running: Math.max(0, Number(raw.running || 0) || 0),
    pending: Math.max(0, Number(raw.pending || 0) || 0),
    done: Math.max(0, Number(raw.done || 0) || 0),
    failed: Math.max(0, Number(raw.failed || 0) || 0),
    total: Math.max(0, Number(raw.total || 0) || 0),
    online: raw.online !== undefined ? Math.max(0, Number(raw.online || 0) || 0) : undefined,
    powerW: raw.powerW !== undefined && raw.powerW !== null ? Number(raw.powerW) : undefined,
    stepIndex: Math.max(0, Number(raw.stepIndex || 0) || 0),
    placement: isPauseDot ? "corner" : raw.placement === "corner" ? "corner" : "left",
    label: String(raw.label || GRAPHIC_LABELS[kind] || "HUD"),
  };
}

function buildGraphicKey(spec) {
  return [
    spec.kind,
    spec.width,
    spec.height,
    spec.fadeLevel,
    spec.cam ? 1 : 0,
    spec.audio ? 1 : 0,
    spec.running,
    spec.pending,
    spec.done,
    spec.failed,
    spec.total,
    spec.online !== undefined ? spec.online : "",
    spec.stepIndex,
  ].join(":");
}

function renderHudGraphic(rawSpec = {}) {
  const spec = normalizeGraphicSpec(rawSpec);
  const key = buildGraphicKey(spec);
  if (graphicCache.has(key)) {
    const hit = graphicCache.get(key);
    graphicCache.delete(key);
    graphicCache.set(key, hit);
    return hit;
  }

  const canvas = createCanvas(spec.width, spec.height);
  drawKindToCanvas(canvas, spec.kind, spec);
  canvas.applyFadeScale(spec.fadeLevel);
  const pngBuf = encodeGrayPng(spec.width, spec.height, canvas.pixels);
  const result = {
    key,
    kind: spec.kind,
    width: spec.width,
    height: spec.height,
    placement: spec.placement,
    label: spec.label,
    imageData: Array.from(pngBuf),
    dataUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
  };

  graphicCache.set(key, result);
  if (graphicCache.size > MAX_GRAPHIC_CACHE) {
    const oldestKey = graphicCache.keys().next().value;
    if (oldestKey !== undefined) graphicCache.delete(oldestKey);
  }
  return result;
}

function countCallWorkloads(call) {
  const list = call && Array.isArray(call.workloads) ? call.workloads : [];
  let running = 0;
  let pending = 0;
  let done = 0;
  let failed = 0;
  for (const w of list) {
    if (!w || w.status === "dismissed") continue;
    if (w.status === "running") running += 1;
    else if (w.status === "pending_approval") pending += 1;
    else if (w.status === "completed") done += 1;
    else if (w.status === "failed") failed += 1;
  }
  return { running, pending, done, failed, total: running + pending + done + failed };
}

function inferGraphicSpec(scene = {}, snapshot = {}, { activeToast = null, pendingConfirm = null } = {}) {
  if (pendingConfirm) {
    return { kind: "confirm" };
  }
  if (activeToast) {
    return { kind: "alert" };
  }

  const src = String(scene.source || "").toLowerCase();
  const title = String(scene.title || "").toLowerCase();
  const call = snapshot.call || null;
  const counts = countCallWorkloads(call);

  if (src === "call:transcript" && call) {
    const callState = String(call.state || "idle").toLowerCase();
    let kind = "call_idle";
    if (callState === "speaking") kind = "call_speak";
    else if (callState === "thinking") kind = "call_think";
    else if (callState === "transcribing") kind = "call_stt";
    else if (callState === "listening" || call.connected) kind = "call_live";
    return {
      kind,
      cam: Boolean(call.vision && call.vision.cameraActive),
      audio: Boolean(call.audioEnabled),
      running: counts.running,
      pending: counts.pending,
    };
  }

  if (scene.visual && typeof scene.visual === "object" && scene.visual.kind) {
    return { ...scene.visual };
  }

  if (scene.type === "stepper") {
    const steps = Array.isArray(scene.steps) ? scene.steps : [];
    return {
      kind: "stepper",
      stepIndex: Number(scene.stepIndex || 0) || 0,
      total: Math.max(1, steps.length),
    };
  }

  if (src === "call:workers" || title.includes("worker")) {
    return { kind: "workers", ...counts };
  }
  if (src === "call:logs" || title.includes("activity") || title.includes("log")) {
    return { kind: "logs" };
  }
  if (src === "call:brief" || title.includes("brief")) {
    return { kind: "brief" };
  }
  if (src.startsWith("workflow:copilot") || title.includes("co-pilot") || title.includes("copilot")) {
    return { kind: "copilot" };
  }
  if (src === "preset:status" || src === "telemetry:status") {
    return { kind: "cluster_status", online: 1, total: 1 };
  }
  if (src.startsWith("palace:") || src === "preset:recap" || title.includes("palace") || title.includes("recap")) {
    return { kind: "palace" };
  }
  if (src.startsWith("agy:") || src.startsWith("comms:") || (snapshot.agyStatus && snapshot.agyStatus.state === "thinking")) {
    return { kind: "agy" };
  }
  if (src.startsWith("call:") || src.startsWith("workflow:call") || src === "channel:pocket-call" || src === "preset:call-transcript") {
    const callState = String((call && call.state) || "idle").toLowerCase();
    let kind = "call_idle";
    if (callState === "speaking") kind = "call_speak";
    else if (callState === "thinking") kind = "call_think";
    else if (callState === "transcribing") kind = "call_stt";
    else if (callState === "listening" || (call && call.connected)) kind = "call_live";
    return {
      kind,
      cam: Boolean(call && call.vision && call.vision.cameraActive),
      audio: Boolean(call && call.audioEnabled),
      running: counts.running,
      pending: counts.pending,
    };
  }

  return { kind: "card" };
}

module.exports = {
  encodeGrayPng,
  createCanvas,
  renderHudGraphic,
  inferGraphicSpec,
};
