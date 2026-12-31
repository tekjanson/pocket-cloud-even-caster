#!/usr/bin/env python3
"""Convert any JPEG/PNG/WebP video frame into a compact 4-level grayscale PNG for Even Realities G2."""

import base64
import io
import json
import os
import sys
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageOps

# Precomputed 4-level grayscale lookup table (0, 85, 170, 255) for fast G2 quantization.
LUT_4 = [0 if i < 64 else (85 if i < 128 else (170 if i < 192 else 255)) for i in range(256)]
_MAX_TILE_CACHE = 4


def orient_frame(im: Image.Image, rotate_mode: str = "0") -> Image.Image:
    mode = str(rotate_mode if rotate_mode is not None else os.environ.get("EVEN_VIDEO_ROTATE", "0")).strip().lower()
    if mode in ("90", "180", "270"):
        return im.rotate(int(mode), expand=True)
    if mode == "auto":
        if im.height > im.width:
            return im.rotate(90, expand=True)
        return im.rotate(180, expand=True)
    return im


def _prepare_quantized_image(
    img_bytes: bytes,
    target_width: int,
    target_height: int,
    rotate_mode: str = "0",
    reticle: bool = False,
    dither_mode: str = "none",
    contrast: float = 1.35,
) -> Image.Image:
    dmode = str(dither_mode or os.environ.get("EVEN_G2_DITHER", "none")).strip().lower()
    contrast_val = max(0.5, min(2.5, float(contrast or 1.35)))

    with Image.open(io.BytesIO(img_bytes)) as im:
        oriented = orient_frame(im, rotate_mode)
        gray = oriented.convert("L")
        gray = ImageOps.autocontrast(gray, cutoff=2)
        gray = ImageEnhance.Contrast(gray).enhance(contrast_val)
        fitted = ImageOps.fit(gray, (target_width, target_height), method=Image.Resampling.BILINEAR)

        if dmode == "fs":
            pal = Image.new("P", (1, 1))
            palette_data = []
            for lvl in (0, 85, 170, 255):
                palette_data.extend([lvl, lvl, lvl])
            palette_data.extend([0, 0, 0] * (256 - 4))
            pal.putpalette(palette_data)
            quantized = fitted.convert("RGB").quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG).convert("L")
        else:
            quantized = fitted.point(LUT_4)

        if reticle:
            draw = ImageDraw.Draw(quantized)
            c = 255
            w, h = target_width, target_height
            for x0, y0, dx, dy in (
                (2, 2, 10, 10),
                (w - 3, 2, -10, 10),
                (2, h - 3, 10, -10),
                (w - 3, h - 3, -10, -10),
            ):
                draw.line([(x0, y0), (x0 + dx, y0)], fill=c, width=1)
                draw.line([(x0, y0), (x0, y0 + dy)], fill=c, width=1)
            cx, cy = w // 2, h // 2
            draw.line([(cx - 6, cy), (cx - 2, cy)], fill=c, width=1)
            draw.line([(cx + 2, cy), (cx + 6, cy)], fill=c, width=1)
            draw.line([(cx, cy - 5), (cx, cy - 2)], fill=c, width=1)
            draw.line([(cx, cy + 2), (cx, cy + 5)], fill=c, width=1)

        return quantized


def convert_image_to_g2_png(
    img_bytes: bytes,
    width: int = 200,
    height: int = 100,
    rotate_mode: str = "0",
    reticle: bool = False,
    dither_mode: str = "none",
    contrast: float = 1.35,
) -> bytes:
    w = max(64, min(280, int(width or 200)))
    h = max(64, min(180, int(height or 100)))
    quantized = _prepare_quantized_image(img_bytes, w, h, rotate_mode, reticle, dither_mode, contrast)
    out = io.BytesIO()
    quantized.save(out, format="PNG", compress_level=6)
    return out.getvalue()


def convert_image_to_g2_tiles(
    img_bytes: bytes,
    cols: int = 2,
    rows: int = 2,
    tile_width: int = 200,
    tile_height: int = 100,
    rotate_mode: str = "0",
    reticle: bool = False,
    dither_mode: str = "none",
    contrast: float = 1.35,
    prev_crops=None,
    prev_pngs=None,
    diff_threshold: float = 0.0,
    include_preview: bool = True,
):
    c = max(1, min(2, int(cols or 2)))
    r = max(1, min(2, int(rows or 2)))
    tw = max(64, min(200, int(tile_width or 200)))
    th = max(64, min(100, int(tile_height or 100)))
    composite = _prepare_quantized_image(img_bytes, c * tw, r * th, rotate_mode, reticle, dither_mode, contrast)
    preview_bytes = b""
    if include_preview:
        prev_out = io.BytesIO()
        composite.save(prev_out, format="PNG", compress_level=1)
        preview_bytes = prev_out.getvalue()

    total_px = float(tw * th)
    thresh = max(0.0, min(1.0, float(diff_threshold or 0.0)))
    tiles = []
    changed_flags = []
    next_crops = []
    idx = 0
    for row in range(r):
        for col in range(c):
            crop = composite.crop((col * tw, row * th, (col + 1) * tw, (row + 1) * th))
            reused = False
            if (
                thresh > 0.0
                and prev_crops is not None
                and prev_pngs is not None
                and idx < len(prev_crops)
                and idx < len(prev_pngs)
                and prev_crops[idx].size == crop.size
            ):
                hist = ImageChops.difference(crop, prev_crops[idx]).histogram()
                changed_ratio = 1.0 - (hist[0] / total_px)
                if changed_ratio < thresh:
                    tiles.append(prev_pngs[idx])
                    changed_flags.append(False)
                    next_crops.append(prev_crops[idx])
                    reused = True
            if not reused:
                t_out = io.BytesIO()
                crop.save(t_out, format="PNG", compress_level=6)
                tiles.append(t_out.getvalue())
                changed_flags.append(True)
                next_crops.append(crop)
            idx += 1
    return tiles, preview_bytes, changed_flags, next_crops


def main() -> int:
    if "--loop" in sys.argv:
        tile_cache = {}
        for line in sys.stdin:
            s = line.strip()
            if not s:
                continue
            try:
                if s.startswith("{"):
                    req = json.loads(s)
                    raw = base64.b64decode(req["b64"])
                    tile_cfg = req.get("tiles")
                    if tile_cfg:
                        cols = tile_cfg.get("cols", 2) if isinstance(tile_cfg, dict) else 2
                        rows = tile_cfg.get("rows", 2) if isinstance(tile_cfg, dict) else 2
                        stream_key = req.get("streamKey")
                        force_all = bool(req.get("forceAll", False))
                        diff_threshold = float(req.get("diffThreshold", 0.0) or 0.0)
                        include_preview = bool(req.get("includePreview", True))
                        cached = None
                        if stream_key and not force_all and diff_threshold > 0.0:
                            cached = tile_cache.get(stream_key)
                        tiles, preview, changed_flags, next_crops = convert_image_to_g2_tiles(
                            raw,
                            cols=cols,
                            rows=rows,
                            tile_width=req.get("width", 200),
                            tile_height=req.get("height", 100),
                            rotate_mode=req.get("rotate", "0"),
                            reticle=bool(req.get("reticle", False)),
                            dither_mode=req.get("dither", "none"),
                            contrast=req.get("contrast", 1.35),
                            prev_crops=cached["crops"] if cached else None,
                            prev_pngs=cached["pngs"] if cached else None,
                            diff_threshold=0.0 if force_all else diff_threshold,
                            include_preview=include_preview,
                        )
                        if stream_key:
                            if stream_key not in tile_cache and len(tile_cache) >= _MAX_TILE_CACHE:
                                oldest_key = next(iter(tile_cache))
                                tile_cache.pop(oldest_key, None)
                            tile_cache[stream_key] = {"crops": next_crops, "pngs": tiles}
                        resp = {
                            "tiles": [base64.b64encode(t).decode("ascii") for t in tiles],
                            "preview": base64.b64encode(preview).decode("ascii") if preview else "",
                            "changed": changed_flags,
                        }
                        sys.stdout.write(json.dumps(resp) + "\n")
                        sys.stdout.flush()
                    else:
                        png = convert_image_to_g2_png(
                            raw,
                            width=req.get("width", 200),
                            height=req.get("height", 100),
                            rotate_mode=req.get("rotate", "0"),
                            reticle=bool(req.get("reticle", False)),
                            dither_mode=req.get("dither", "none"),
                            contrast=req.get("contrast", 1.35),
                        )
                        sys.stdout.write(base64.b64encode(png).decode("ascii") + "\n")
                        sys.stdout.flush()
                else:
                    raw = base64.b64decode(s)
                    png = convert_image_to_g2_png(raw)
                    sys.stdout.write(base64.b64encode(png).decode("ascii") + "\n")
                    sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write("ERR:" + str(exc).replace("\n", " ") + "\n")
                sys.stdout.flush()
        return 0

    raw = sys.stdin.buffer.read()
    png = convert_image_to_g2_png(
        raw,
        width=int(os.environ.get("EVEN_VIDEO_WIDTH", "200")),
        height=int(os.environ.get("EVEN_VIDEO_HEIGHT", "100")),
        rotate_mode=os.environ.get("EVEN_VIDEO_ROTATE", "0"),
        reticle=os.environ.get("EVEN_VIDEO_RETICLE", "0") in ("1", "true", "yes"),
        dither_mode=os.environ.get("EVEN_G2_DITHER", "none"),
    )
    sys.stdout.buffer.write(png)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
