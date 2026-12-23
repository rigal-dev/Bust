#!/usr/bin/env python3
"""Convert a portrait image into a 12-level (0-b hex) depth ASCII matrix for Bust.

Usage:
    python3 scripts/add_portrait.py <image_path> [--id slug] [--title "Title"] [--out portraits.js] [--preview preview.png]
"""
import argparse
import json
import math
import os
import random
from PIL import Image, ImageOps, ImageFilter, ImageDraw, ImageFont

HEX_DIGITS = "0123456789ab"
CELL_ASPECT = 1.60


def convert_portrait(src_path: str, cols: int = 168) -> dict:
    img = ImageOps.exif_transpose(Image.open(src_path)).convert("L")
    w, h = img.size

    # Exact native aspect ratio preservation
    rows = int(round((cols / CELL_ASPECT) * (h / w)))

    # High-resolution working buffer
    work_w = cols * 4
    work_h = int(round(work_w * (h / w)))
    work = img.resize((work_w, work_h), Image.Resampling.LANCZOS)

    # Crisp micro-contrast for glasses, eyes, eyebrows, and stubble
    sharp = work.filter(ImageFilter.UnsharpMask(radius=2.2, percent=170, threshold=2))

    # Downsample + min-pool blend for thin dark strokes (wire-rim glasses, lashes)
    avg_small = sharp.resize((cols, rows), Image.Resampling.LANCZOS)
    min_small = sharp.filter(ImageFilter.MinFilter(size=3)).resize((cols, rows), Image.Resampling.BOX)

    # Measure median border luminance to gently detect dark studio backdrop
    border_vals = []
    for x in range(cols):
        border_vals.append(avg_small.getpixel((x, 0)))
        border_vals.append(avg_small.getpixel((x, 1)))
    for y in range(int(rows * 0.7)):
        border_vals.append(avg_small.getpixel((0, y)))
        border_vals.append(avg_small.getpixel((cols - 1, y)))
    border_vals.sort()
    dark_bg = border_vals[len(border_vals) // 2] < 40

    grid = []
    for y in range(rows):
        ny = y / max(1, rows - 1)
        row_chars = []
        for x in range(cols):
            nx = x / max(1, cols - 1)
            a = avg_small.getpixel((x, y))
            mn = min_small.getpixel((x, y))
            diff = a - mn

            # Preserve crisp wire-rim glasses & eyes in the upper-middle face band
            in_glasses = (0.33 <= ny <= 0.57) and (0.16 <= nx <= 0.84)
            if in_glasses and diff > 20:
                lum = a * 0.48 + mn * 0.52
            elif diff > 34:
                lum = a * 0.70 + mn * 0.30
            else:
                lum = a

            # Seamless fade of bottom sweater & outer edges into deep ambient dark (lvl 11)
            # so the head floats organically inside the full-viewport dark ASCII field
            if dark_bg:
                fade = 0.0
                if ny > 0.84:
                    t = (ny - 0.84) / 0.16
                    fade = max(fade, t * t)
                if nx < 0.06:
                    t = (0.06 - nx) / 0.06
                    fade = max(fade, t * t)
                elif nx > 0.94:
                    t = (nx - 0.94) / 0.06
                    fade = max(fade, t * t)
                if ny < 0.05:
                    t = (0.05 - ny) / 0.05
                    fade = max(fade, t * t)
                lum = lum * (1.0 - fade)

            # 12-level depth mapping (0 = luminous highlight, 11/'b' = deepest thick black)
            dark = (255.0 - lum) / 255.0
            if dark < 0.12:
                lvl = 0
            else:
                t = (dark - 0.12) / 0.88
                # Slightly steeper S-curve for rich sculptural depth in mid-darks and shadows
                t = pow(t, 0.94)
                lvl = max(1, min(11, int(round(1 + t * 10))))

            row_chars.append(HEX_DIGITS[lvl])
        grid.append("".join(row_chars))

    return {
        "cols": cols,
        "rows": rows,
        "aspect": round(h / w, 4),
        "ambient": 11,
        "data": grid,
    }


def render_preview(portrait: dict, out_png: str):
    """Render a full-viewport 16:10 composition preview with bold/thick depth styling."""
    vp_cols, vp_rows = 190, 74  # ~16:10 desktop viewport aspect with CELL_ASPECT=1.6
    # Center portrait inside viewport, scaling slightly if taller than viewport
    p_cols, p_rows = portrait["cols"], portrait["rows"]
    # Sample portrait into ~64 rows tall so head floats gracefully with rich dark surround
    target_h = 64
    scale = target_h / p_rows
    target_w = int(round(p_cols * scale))
    ox = (vp_cols - target_w) // 2
    oy = (vp_rows - target_h) // 2

    POOLS = [
        [" "],
        [".", "·", ",", "`", "'"],
        [":", ";", ".", "-", "~"],
        ["-", "~", ":", "=", "/"],
        ["=", "+", "!", "i", "r"],
        ["+", "*", "x", "v", "c"],
        ["*", "o", "a", "k", "h"],
        ["#", "H", "X", "K", "N"],
        ["%", "#", "M", "W", "B"],
        ["@", "#", "%", "&", "W"],
        ["@", "W", "M", "#", "B"],
        ["@", "M", "W", "#", "%"],
    ]

    cell_w, cell_h = 8, 13
    im = Image.new("RGB", (vp_cols * cell_w, vp_rows * cell_h), (245, 241, 233))
    draw = ImageDraw.Draw(im)
    try:
        font_reg = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 11)
        font_bold = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 12)
    except Exception:
        font_reg = ImageFont.load_default()
        font_bold = font_reg

    rng = random.Random(7)
    for y in range(vp_rows):
        for x in range(vp_cols):
            if ox <= x < ox + target_w and oy <= y < oy + target_h:
                px = min(p_cols - 1, int((x - ox) / scale))
                py = min(p_rows - 1, int((y - oy) / scale))
                lvl = int(portrait["data"][py][px], 16)
            else:
                lvl = portrait["ambient"]

            if lvl == 0:
                continue
            ch = rng.choice(POOLS[lvl])
            # Progressive thickness & darkness for deep sculptural relief
            alpha = 0.16 + pow(lvl / 11.0, 0.88) * 0.84
            fnt = font_bold if lvl >= 7 else font_reg
            if lvl >= 6 and rng.random() < 0.007:
                ink = (194, 73, 43)
            else:
                ink = (20, 18, 16)
            c = tuple(int(245 * (1 - alpha) + k * alpha) for k in ink)
            draw.text((x * cell_w, y * cell_h), ch, fill=c, font=fnt)

    im.save(out_png)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src", help="Path to source portrait image")
    ap.add_argument("--id", default="01", help="Portrait ID")
    ap.add_argument("--title", default="Portrait 01", help="Portrait title")
    ap.add_argument("--cols", type=int, default=168, help="Matrix column resolution")
    ap.add_argument("--out", help="Optional path to write portraits.js")
    ap.add_argument("--preview", help="Optional path to render preview PNG")
    args = ap.parse_args()

    portrait = convert_portrait(args.src, cols=args.cols)
    entry = {
        "id": args.id,
        "title": args.title,
        **portrait,
    }

    if args.out:
        existing = []
        if os.path.exists(args.out):
            with open(args.out, "r", encoding="utf-8") as f:
                raw = f.read()
            start = raw.find("[")
            end = raw.rfind("]")
            if start != -1 and end != -1:
                try:
                    existing = json.loads(raw[start:end + 1])
                except Exception:
                    existing = []
        existing = [p for p in existing if p.get("id") != args.id]
        existing.append(entry)
        js = "// Curated portrait matrices for Bust (add entries via scripts/add_portrait.py)\nwindow.BUST_PORTRAITS = " + json.dumps(existing, separators=(",", ":")) + ";\n"
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(js)
        print(f"Wrote {len(existing)} portrait(s) to {args.out} ({portrait['cols']}x{portrait['rows']})")

    if args.preview:
        render_preview(portrait, args.preview)
        print(f"Rendered preview to {args.preview}")


if __name__ == "__main__":
    main()
