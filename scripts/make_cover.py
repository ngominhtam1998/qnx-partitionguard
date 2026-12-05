#!/usr/bin/env python3
"""Generate crisp 1200x675 engineering cover graphic for QNX-PartitionGuard."""

import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "media", "cover_1200x675.png")
SHOT_PATH = os.path.join(ROOT, "media", "shot_01_overview.png")

W, H = 1200, 675


def load_font(candidates, size):
    for p in candidates:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


SANS_BOLD = [r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf"]
SANS_REG = [r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf"]
MONO_BOLD = [r"C:\Windows\Fonts\consolab.ttf", r"C:\Windows\Fonts\CascadiaMono.ttf"]
MONO_REG = [r"C:\Windows\Fonts\consola.ttf", r"C:\Windows\Fonts\CascadiaMono.ttf"]


def main():
    img = Image.new("RGB", (W, H), (11, 14, 18))
    draw = ImageDraw.Draw(img)

    # Subtle oscilloscope graticule grid
    for x in range(0, W, 48):
        draw.line([(x, 0), (x, H)], fill=(19, 25, 34), width=1)
    for y in range(0, H, 48):
        draw.line([(0, y), (W, y)], fill=(19, 25, 34), width=1)

    # Top hardware amber accent bar
    draw.rectangle([0, 0, W, 5], fill=(245, 158, 11))

    f_badge = load_font(MONO_BOLD, 15)
    f_title = load_font(SANS_BOLD, 54)
    f_sub = load_font(SANS_REG, 21)
    f_mono = load_font(MONO_BOLD, 16)
    f_kpi_lbl = load_font(MONO_REG, 12)
    f_kpi_val = load_font(MONO_BOLD, 28)
    f_tag = load_font(MONO_BOLD, 13)

    # Top pill bar (left: hackathon track, right: MIT + 0 deps)
    draw.rounded_rectangle([48, 28, 718, 60], radius=4, fill=(23, 30, 40), outline=(245, 158, 11), width=1)
    draw.ellipse([62, 39, 72, 49], fill=(16, 185, 129))
    draw.text((82, 36), "QNX GLOBAL HACKATHON 2026 · TRACK 3 LOW-LEVEL + QNX TECH BONUS", font=f_badge, fill=(245, 158, 11))

    draw.rounded_rectangle([740, 28, 1152, 60], radius=4, fill=(14, 24, 22), outline=(16, 185, 129), width=1)
    draw.text((756, 36), "C99 /W4 /WX · 18/18 PASS · 0 NPM DEPS", font=f_badge, fill=(16, 185, 129))

    # Full-width hero title & subtitle (zero overlap!)
    draw.text((48, 72), "QNX-PartitionGuard", font=f_title, fill=(238, 242, 246))
    draw.text(
        (48, 140),
        "Deterministic QNX Neutrino 8.0 APS Scheduler, /dev/pguard Resource Manager & Priority-Inheritance Supervisor",
        font=f_sub,
        fill=(154, 167, 184),
    )

    # Thin divider rule
    draw.line([(48, 178), (1152, 178)], fill=(35, 45, 59), width=1)

    # Left column: 3 crisp hardware KPI cards (x=48..452)
    metrics = [
        ("QNX MSGSEND PI RESCUE", "18 us", "vs 840 us inversion", (16, 185, 129)),
        ("SAFETY_CTRL APS FLOOR", "45.0%", "100% sum conserved", (245, 158, 11)),
        ("SECPOL POST-ATTACH DROP", "EPERM", "pguard_run_t enforced", (56, 189, 248)),
    ]
    my = 200
    for lbl, val, sub, col in metrics:
        draw.rounded_rectangle([48, my, 454, my + 90], radius=6, fill=(17, 22, 29), outline=(35, 45, 59), width=1)
        draw.rectangle([48, my + 12, 53, my + 78], fill=col)
        draw.text((68, my + 13), lbl, font=f_kpi_lbl, fill=(148, 163, 184))
        draw.text((68, my + 38), val, font=f_kpi_val, fill=col)
        draw.text((196, my + 47), sub, font=f_mono, fill=(203, 213, 225))
        my += 104

    # Left bottom tags (y=516..594)
    tags = ["SchedCtl APS", "io_devctl()", "pguard.secpol", "shm_open_handle", "mkifs x86_64", "mkifs aarch64"]
    tx, ty = 48, 520
    for t in tags:
        tw = int(draw.textlength(t, font=f_tag)) + 18
        if tx + tw > 456:
            tx = 48
            ty += 34
        draw.rounded_rectangle([tx, ty, tx + tw, ty + 26], radius=4, fill=(14, 19, 26), outline=(50, 64, 84), width=1)
        draw.text((tx + 9, ty + 6), t, font=f_tag, fill=(226, 232, 240))
        tx += tw + 8

    # Right column: Framed 16:9 Live Oscilloscope Preview (x=484..1152, y=224..600)
    if os.path.exists(SHOT_PATH):
        shot = Image.open(SHOT_PATH).convert("RGB")
        pw, ph = 668, 376
        shot_resized = shot.resize((pw, ph), Image.Resampling.LANCZOS)
        px, py = 484, 226

        draw.rounded_rectangle([px - 4, py - 28, px + pw + 4, py + ph + 4], radius=7, fill=(17, 22, 29), outline=(245, 158, 11), width=2)
        draw.ellipse([px + 8, py - 18, px + 18, py - 8], fill=(16, 185, 129))
        draw.ellipse([px + 24, py - 18, px + 34, py - 8], fill=(245, 158, 11))
        draw.ellipse([px + 40, py - 18, px + 50, py - 8], fill=(239, 68, 68))
        draw.text((px + 64, py - 20), "LIVE MICROKERNEL OSCILLOSCOPE · BIT-EXACT C99 PARITY", font=load_font(MONO_BOLD, 13), fill=(203, 213, 225))
        img.paste(shot_resized, (px, py))

    # Bottom footer bar
    draw.rectangle([0, H - 46, W, H], fill=(8, 11, 15))
    draw.line([(0, H - 46), (W, H - 46)], fill=(35, 45, 59), width=1)
    draw.text((48, H - 32), "LIVE LAB: ngominhtam1998.github.io/qnx-partitionguard", font=load_font(MONO_BOLD, 16), fill=(16, 185, 129))
    draw.text((712, H - 32), "github.com/ngominhtam1998/qnx-partitionguard · MIT", font=load_font(MONO_REG, 15), fill=(154, 167, 184))

    img.save(OUT_PATH, "PNG")
    print(f"Generated clean cover: {OUT_PATH} ({img.size[0]}x{img.size[1]})")


if __name__ == "__main__":
    main()
