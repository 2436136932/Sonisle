#!/usr/bin/env python3
"""Generate Android launcher icon assets for Sonisle from design/sonisle-icon.png.

The source artwork is a two-tone mark (dark ink on a near-white field). We derive a
transparent, ink-coloured silhouette so it can be layered over an adaptive-icon
background and tinted by the system for themed icons.
"""
from __future__ import annotations

import os
from collections import Counter

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "design", "sonisle-icon.png")
RES = os.path.join(ROOT, "app", "src", "main", "res")
DESIGN = os.path.join(ROOT, "design")

# Adaptive icons: 108dp canvas, 66dp guaranteed-visible safe circle.
ADAPTIVE_DP = 108
SAFE_FRACTION = 0.60  # logo fits inside the 66dp safe circle with a little margin

# density -> scale factor relative to mdpi
DENSITIES = {
    "mdpi": 1.0,
    "hdpi": 1.5,
    "xhdpi": 2.0,
    "xxhdpi": 3.0,
    "xxxhdpi": 4.0,
}

BACKGROUND = (255, 255, 255, 255)


def analyse(src: Image.Image) -> tuple[tuple[int, int, int], float]:
    """Return (ink_rgb, ink_threshold) describing the two-tone artwork."""
    rgb = src.convert("RGB")
    # Corner pixels are the paper colour.
    w, h = rgb.size
    corners = [
        rgb.getpixel((0, 0)),
        rgb.getpixel((w - 1, 0)),
        rgb.getpixel((0, h - 1)),
        rgb.getpixel((w - 1, h - 1)),
    ]
    paper = tuple(sum(c[i] for c in corners) // 4 for i in range(3))

    # The ink colour is the most common colour that is far from the paper colour.
    counts = Counter(rgb.get_flattened_data())
    ink = (0, 0, 0)
    best = -1
    for colour, count in counts.most_common(400):
        dist = sum(abs(colour[i] - paper[i]) for i in range(3))
        if dist > 180 and count > best:
            best, ink = count, colour
    return ink, float(sum(paper) / 3.0)


def build_mask(src: Image.Image, paper_luma: float, supersample: int = 3) -> Image.Image:
    """Alpha mask where ink is opaque and paper is transparent."""
    rgb = src.convert("RGB")
    # Upscale first so the thresholded silhouette keeps smooth edges.
    big = rgb.resize(
        (rgb.width * supersample, rgb.height * supersample), Image.LANCZOS
    )
    grey = big.convert("L")

    def remap(value: int) -> int:
        # Map luminance to ink coverage: paper -> 0, ink -> 255.
        raw = 1.0 - (value / paper_luma if paper_luma else 0.0)
        # Smoothstep between LO and HI so compression noise in the paper field
        # collapses to fully transparent instead of leaving a grey haze, while
        # genuine antialiased stroke edges keep their soft transition.
        lo, hi = 0.30, 0.62
        t = (raw - lo) / (hi - lo)
        t = max(0.0, min(1.0, t))
        t = t * t * (3.0 - 2.0 * t)
        return int(round(t * 255))

    mask = grey.point(remap)
    # Slight blur then re-threshold evens out compression noise in the source.
    mask = mask.filter(ImageFilter.GaussianBlur(radius=supersample * 0.35))
    return mask


def trimmed(mask: Image.Image) -> Image.Image:
    box = mask.getbbox()
    return mask.crop(box) if box else mask


def fit(mask: Image.Image, box_px: int, canvas_px: int) -> Image.Image:
    """Scale mask to fit inside box_px and centre it on a transparent canvas."""
    w, h = mask.size
    scale = min(box_px / w, box_px / h)
    new = (max(1, round(w * scale)), max(1, round(h * scale)))
    scaled = mask.resize(new, Image.LANCZOS)
    canvas = Image.new("L", (canvas_px, canvas_px), 0)
    canvas.paste(scaled, ((canvas_px - new[0]) // 2, (canvas_px - new[1]) // 2))
    return canvas


def tinted(mask: Image.Image, colour: tuple[int, int, int]) -> Image.Image:
    img = Image.new("RGBA", mask.size, colour + (0,))
    img.putalpha(mask)
    return img


def rounded_rect_mask(size: int, radius_ratio: float) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    r = int(size * radius_ratio)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=255)
    return mask


def circle_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse((0, 0, size - 1, size - 1), fill=255)
    return mask


def main() -> None:
    src = Image.open(SRC)
    ink, paper_luma = analyse(src)
    print(f"source={src.size} ink={ink} paper_luma={paper_luma:.1f}")

    mask = trimmed(build_mask(src, paper_luma))
    print(f"trimmed mask={mask.size} aspect={mask.width / mask.height:.3f}")

    # ---- adaptive icon foreground (transparent, ink coloured) ----
    for name, scale in DENSITIES.items():
        canvas_px = round(ADAPTIVE_DP * scale)
        box = round(canvas_px * SAFE_FRACTION)
        layer = tinted(fit(mask, box, canvas_px), ink)
        out_dir = os.path.join(RES, f"mipmap-{name}")
        os.makedirs(out_dir, exist_ok=True)
        layer.save(os.path.join(out_dir, "ic_launcher_foreground.webp"), "WEBP", lossless=True, quality=100)

    # ---- legacy square + round icons ----
    for name, scale in DENSITIES.items():
        for suffix, maskfn in (
            ("ic_launcher", lambda s: rounded_rect_mask(s, 0.22)),
            ("ic_launcher_round", circle_mask),
        ):
            size = round(48 * scale)
            ss = 4
            big = size * ss
            bg = Image.new("RGBA", (big, big), (0, 0, 0, 0))
            bg.paste(Image.new("RGBA", (big, big), BACKGROUND), (0, 0), maskfn(big))
            # legacy icons have no safe-zone crop, so let the mark breathe less
            logo = tinted(fit(mask, round(big * 0.78), big), ink)
            bg = Image.alpha_composite(bg, logo)
            out_dir = os.path.join(RES, f"mipmap-{name}")
            os.makedirs(out_dir, exist_ok=True)
            bg.resize((size, size), Image.LANCZOS).save(
                os.path.join(out_dir, f"{suffix}.webp"), "WEBP", lossless=True, quality=100
            )

    # ---- design / marketing assets ----
    os.makedirs(DESIGN, exist_ok=True)
    for size, fname in ((1024, "sonisle-icon-1024.png"), (512, "sonisle-icon-512.png")):
        big = size * 2
        bg = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        bg.paste(Image.new("RGBA", (big, big), BACKGROUND), (0, 0), rounded_rect_mask(big, 0.22))
        logo = tinted(fit(mask, round(big * 0.78), big), ink)
        bg = Image.alpha_composite(bg, logo)
        bg.resize((size, size), Image.LANCZOS).save(os.path.join(DESIGN, fname))

    # round marketing icon for the README header
    big = 1024 * 2
    bg = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    bg.paste(Image.new("RGBA", (big, big), BACKGROUND), (0, 0), circle_mask(big))
    bg = Image.alpha_composite(bg, tinted(fit(mask, round(big * 0.72), big), ink))
    bg.resize((512, 512), Image.LANCZOS).save(os.path.join(DESIGN, "sonisle-icon-round.png"))

    print("done")


if __name__ == "__main__":
    main()
