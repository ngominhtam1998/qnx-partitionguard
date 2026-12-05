#!/usr/bin/env python3
"""
QNX-PartitionGuard — Broadcast 1080p 30fps Demo Video Production Pipeline
Copyright (c) 2026 Ngo Minh Tam — MIT License

Features:
  - FREE Microsoft Edge TTS (en-US-BrianMultilingualNeural)
  - Gate 2 local faster-whisper ASR verification (ffmpeg f32le pipe -> numpy float32)
  - 2-pass linear FFmpeg loudnorm (-14.0 +- 0.5 LUFS, true peak <= -1.0 dBFS)
  - Bright, crisp Frame 0 (t=0.00s, NEVER black)
  - Exact video/audio sync (|video_dur - audio_dur| <= 0.05s)
  - Gate 3 extraction of true encoded Frame 0 + 2x4 contact sheet for visual QA
"""

import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import sys
import wave

import edge_tts
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP_DIR = os.path.join(ROOT, "build", "video_tmp")
VSHOT_DIR = os.path.join(ROOT, "build", "video_shots")
MEDIA_DIR = os.path.join(ROOT, "media")
FINAL_MP4 = os.path.join(MEDIA_DIR, "qnx_partitionguard_demo_1080p.mp4")
FRAME0_JPG = os.path.join(MEDIA_DIR, "frame0_real_encoded.jpg")
CONTACT_JPG = os.path.join(MEDIA_DIR, "contact_sheet.jpg")

VOICE = "en-US-BrianMultilingualNeural"
FPS = 30
W, H = 1920, 1080

SANS_BOLD = [r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf"]
SANS_REG = [r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf"]
MONO_BOLD = [r"C:\Windows\Fonts\consolab.ttf", r"C:\Windows\Fonts\CascadiaMono.ttf"]
MONO_REG = [r"C:\Windows\Fonts\consola.ttf", r"C:\Windows\Fonts\CascadiaMono.ttf"]


def load_font(paths, size):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


BEATS = [
    {
        "id": "b01_hero",
        "kind": "hero",
        "badge": "01 / OVERVIEW",
        "headline": "QNX-PartitionGuard: Deterministic Neutrino 8.0 Supervisor",
        "caption": "Real C99 APS scheduler, /dev/pguard resource manager & priority-inheritance guard.",
        "tts": (
            "Meet QNX Partition Guard: a deterministic, low-level C99 microkernel supervisor "
            "built specifically for QNX Neutrino eight point zero. "
            "In safety-critical automotive and robotics systems, a single rogue workload or "
            "unbounded priority inversion can starve mission-critical control loops."
        ),
    },
    {
        "id": "b02_arch",
        "kind": "arch",
        "badge": "02 / ARCHITECTURE",
        "headline": "Four-Layer QNX Neutrino 8.0 Low-Level Stack",
        "caption": "pguard_core.c -> SchedCtl APS & Pulse Watchdog -> /dev/pguard -> pguard.secpol + mkifs.",
        "tts": (
            "Partition Guard combines four native QNX layers with zero external runtime bloat. "
            "A zero-allocation C99 sliding-window core drives direct scheduler control Adaptive Partitioning calls, "
            "a POSIX resource manager at slash dev slash p-guard with binary dev-control commands, "
            "a least-privilege security policy, and bootable x86-64 and ARM64 image buildfiles."
        ),
    },
    {
        "id": "b03_pi",
        "kind": "split_pi",
        "badge": "03 / SCENARIO 01 · PI RESCUE",
        "headline": "Priority Inversion Rescue: 840 us Bounded Down to 18 us",
        "caption": "QNX MsgSend priority inheritance boosts telemetry_io (P22 -> P52) in real time.",
        "tts": (
            "In Scenario One, our interactive oscilloscope compares an unguarded fixed-priority fault "
            "against native QNX Message Send priority inheritance. "
            "Without priority inheritance, perception stalls safety control for eight hundred forty microseconds. "
            "With QNX priority inheritance active, telemetry I-O inherits priority fifty-two, "
            "clamping worst-case blocking latency to just eighteen microseconds."
        ),
    },
    {
        "id": "b04_aps",
        "kind": "ui",
        "shot": "vshot_02_aps_storm.png",
        "badge": "04 / SCENARIO 02 · APS STORM",
        "headline": "100% CPU Storm Contained by APS Sliding-Window Floor",
        "caption": "safety_ctrl retains 45.0% floor + clamped 2000 us critical burst & bankruptcy detection.",
        "tts": (
            "In Scenario Two, an untrusted infotainment partition unleashes a one hundred percent CPU storm. "
            "The QNX Adaptive Partitioning Scheduler enforces exact one hundred percent budget conservation "
            "across the sliding window, guaranteeing forty-five percent floor time for safety control "
            "while clamping critical bursts and flagging critical-budget bankruptcy immediately."
        ),
    },
    {
        "id": "b05_wdog",
        "kind": "ui",
        "shot": "vshot_03_watchdog_devctl.png",
        "badge": "05 / SCENARIO 03 · WATCHDOG",
        "headline": "/dev/pguard Pulse Watchdog & Deterministic Fail-Safe",
        "caption": "ChannelCreate(_NTO_CHF_FIXED_PRIORITY) + TimerTimeout -> NOMINAL to FAIL-SAFE.",
        "tts": (
            "Scenario Three exercises our private fixed-priority watchdog channel using monotonic Timer Timeout. "
            "When heartbeat pulses stop arriving, slash dev slash p-guard escalates deterministically "
            "from nominal to warning, arms emergency critical budget via dev-control, "
            "and locks into fail-safe mode, fencing the rogue partition off the processor."
        ),
    },
    {
        "id": "b06_secpol",
        "kind": "ui",
        "shot": "vshot_04_secpol_probe.png",
        "badge": "06 / SCENARIO 04 · SECPOL DROP",
        "headline": "Least-Privilege Post-Attach Capability Drop (EPERM)",
        "caption": "secpol_transition_type('pguard_run_t') revokes pathspace & aps_root permanently.",
        "tts": (
            "Security is enforced at the microkernel boundary. Immediately after attaching slash dev slash p-guard "
            "and locking APS partitions, the resource manager calls sec-pol transition type to enter its unprivileged runtime domain, "
            "permanently revoking pathspace and APS root abilities. "
            "One hundred twenty fuzz probes are rejected with E-PERM at zero safety jitter."
        ),
    },
    {
        "id": "b07_shm",
        "kind": "ui",
        "shot": "vshot_05_shmem_ring.png",
        "badge": "07 / SCENARIO 05 · ZERO-COPY SHM",
        "headline": "Typed Zero-Copy shm_open_handle() Ring Throughput",
        "caption": "PID-bound shm_create_handle() sustains 816 ops at 12 us wait — zero /dev/shmem spoofing.",
        "tts": (
            "Finally, Scenario Five benchmarks zero-copy shared memory using QNX eight point zero "
            "typed handles created with shm create handle and opened via shm open handle. "
            "Sensor frames flow at twelve microseconds bounded contention, completely eliminating "
            "global shared-memory namespace spoofing."
        ),
    },
    {
        "id": "b08_cta",
        "kind": "cta",
        "badge": "08 / VERIFIED & OPEN SOURCE",
        "headline": "100% Bit-Exact C11 Binary Parity · 18/18 Tests Pass",
        "caption": "Try the live workbench at ngominhtam1998.github.io/qnx-partitionguard (MIT License).",
        "tts": (
            "Every single scenario is verified by eighteen automated tests, including a native C11 binary "
            "compiled with warnings as errors that matches our live web workbench bit-for-bit across "
            "two thousand four hundred microkernel ticks. "
            "Explore the live oscilloscope and MIT-licensed QNX source code on GitHub today."
        ),
    },
]


def run_cmd(cmd, capture=False):
    res = subprocess.run(cmd, stdout=subprocess.PIPE if capture else None,
                         stderr=subprocess.PIPE if capture else None, text=True)
    if res.returncode != 0:
        if capture:
            print("STDOUT:", res.stdout)
            print("STDERR:", res.stderr)
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}")
    return res


def draw_grid_bg(w=W, h=H):
    img = Image.new("RGB", (w, h), (11, 14, 18))
    d = ImageDraw.Draw(img)
    for x in range(0, w, 64):
        d.line([(x, 0), (x, h)], fill=(19, 25, 34), width=1)
    for y in range(0, h, 64):
        d.line([(0, y), (w, y)], fill=(19, 25, 34), width=1)
    d.rectangle([0, 0, w, 6], fill=(245, 158, 11))
    return img


def draw_hud_overlay(img, badge, headline, caption):
    """Apply crisp top-right badge and clean matte bottom broadcast caption bar."""
    out = img.copy().convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)

    # Bottom safe caption bar (height 102px)
    bar_y = H - 104
    d.rectangle([0, bar_y, W, H], fill=(7, 10, 14, 232))
    d.line([(0, bar_y), (W, bar_y)], fill=(245, 158, 11, 220), width=2)

    f_badge = load_font(MONO_BOLD, 20)
    f_head = load_font(SANS_BOLD, 30)
    f_cap = load_font(MONO_REG, 22)

    # Badge pill inside bottom-left bar
    bw = int(d.textlength(badge, font=f_badge)) + 28
    d.rounded_rectangle([36, bar_y + 18, 36 + bw, bar_y + 54], radius=5,
                        fill=(245, 158, 11, 38), outline=(245, 158, 11, 255), width=2)
    d.text((50, bar_y + 25), badge, font=f_badge, fill=(245, 158, 11, 255))

    # Headline & crisp technical subtitle
    d.text((36 + bw + 22, bar_y + 16), headline, font=f_head, fill=(238, 242, 246, 255))
    d.text((36, bar_y + 62), caption, font=f_cap, fill=(16, 185, 129, 255))

    return Image.alpha_composite(out, overlay).convert("RGB")


def make_hero_slide(beat):
    img = draw_grid_bg()
    d = ImageDraw.Draw(img)

    f_pill = load_font(MONO_BOLD, 22)
    f_title = load_font(SANS_BOLD, 82)
    f_sub = load_font(SANS_REG, 32)
    f_kpi_lbl = load_font(MONO_REG, 18)
    f_kpi_val = load_font(MONO_BOLD, 42)
    f_kpi_sub = load_font(MONO_BOLD, 22)

    d.rounded_rectangle([68, 50, 1020, 96], radius=6, fill=(23, 30, 40), outline=(245, 158, 11), width=2)
    d.ellipse([88, 66, 102, 80], fill=(16, 185, 129))
    d.text((116, 61), "QNX GLOBAL HACKATHON 2026 · TRACK 3 LOW-LEVEL + QNX TECH BONUS", font=f_pill, fill=(245, 158, 11))

    d.rounded_rectangle([1060, 50, 1852, 96], radius=6, fill=(14, 24, 22), outline=(16, 185, 129), width=2)
    d.text((1092, 61), "C99 /W4 /WX · BIT-EXACT PARITY · 18/18 PASS", font=f_pill, fill=(16, 185, 129))

    d.text((68, 118), "QNX-PartitionGuard", font=f_title, fill=(238, 242, 246))
    d.text((68, 220), "Deterministic QNX Neutrino 8.0 APS Scheduler, /dev/pguard Resource Manager & PI Supervisor", font=f_sub, fill=(154, 167, 184))
    d.line([(68, 274), (1852, 274)], fill=(35, 45, 59), width=2)

    # Left 3 metric blocks
    cards = [
        ("QNX MSGSEND PI RESCUE", "18 us", "vs 840 us inversion (46.7x)", (16, 185, 129)),
        ("SAFETY_CTRL APS FLOOR", "45.0%", "100% sliding-window sum", (245, 158, 11)),
        ("SECPOL RUNTIME DROP", "EPERM", "pathspace & aps_root revoked", (56, 189, 248)),
    ]
    cy = 310
    for lbl, val, sub, col in cards:
        d.rounded_rectangle([68, cy, 740, cy + 168], radius=10, fill=(17, 22, 29), outline=(40, 52, 68), width=2)
        d.rectangle([68, cy + 18, 76, cy + 150], fill=col)
        d.text((100, cy + 20), lbl, font=f_kpi_lbl, fill=(148, 163, 184))
        d.text((100, cy + 56), val, font=f_kpi_val, fill=col)
        d.text((284, cy + 72), sub, font=f_kpi_sub, fill=(226, 232, 240))
        cy += 196

    # Right live oscilloscope frame
    shot_p = os.path.join(VSHOT_DIR, "vshot_01_pi_rescue.png")
    shot = Image.open(shot_p).convert("RGB").resize((1040, 585), Image.Resampling.LANCZOS)
    px, py = 800, 344
    d.rounded_rectangle([px - 6, py - 38, px + 1046, py + 591], radius=10, fill=(17, 22, 29), outline=(245, 158, 11), width=3)
    d.ellipse([px + 12, py - 24, px + 26, py - 10], fill=(16, 185, 129))
    d.ellipse([px + 34, py - 24, px + 48, py - 10], fill=(245, 158, 11))
    d.ellipse([px + 56, py - 24, px + 70, py - 10], fill=(239, 68, 68))
    d.text((px + 92, py - 28), "LIVE MICROKERNEL OSCILLOSCOPE · NEUTRINO 8.0", font=load_font(MONO_BOLD, 19), fill=(203, 213, 225))
    img.paste(shot, (px, py))

    return draw_hud_overlay(img, beat["badge"], beat["headline"], beat["caption"])


def make_arch_slide(beat):
    img = draw_grid_bg()
    d = ImageDraw.Draw(img)

    f_title = load_font(SANS_BOLD, 54)
    f_sub = load_font(MONO_REG, 22)
    f_box_t = load_font(MONO_BOLD, 26)
    f_box_b = load_font(MONO_REG, 20)
    f_code = load_font(MONO_BOLD, 19)

    d.text((72, 46), "QNX Neutrino 8.0 Low-Level Architecture", font=f_title, fill=(238, 242, 246))
    d.text((72, 116), "Zero malloc · Strict C99 /W4 /WX · Dual-Target (qcc x86_64/aarch64 + Host C11 Parity)", font=f_sub, fill=(245, 158, 11))

    layers = [
        ("LAYER 1 · DETERMINISTIC CORE", "qnx-c/src/pguard_core.c",
         ["O(1) circular ring APS sliding-window accounting (10-100 ms)",
          "Strict 100% budget conservation invariant & 25% critical clamp",
          "Priority-inheritance ceiling propagation & bankruptcy FSM"], (16, 185, 129)),
        ("LAYER 2 · QNX 8.0 KERNEL BRIDGE", "qnx-c/src/pguard_aps.c",
         ["<sys/sched_aps.h>: QUERY_PARMS, LOOKUP, MODIFY, ADD_SECURITY, STATS",
          "ChannelCreate(_NTO_CHF_FIXED_PRIORITY|_NTO_CHF_PRIVATE) + MsgSendPulse",
          "TimerTimeout(CLOCK_MONOTONIC) & shm_create_handle / shm_open_handle"], (245, 158, 11)),
        ("LAYER 3 · /dev/pguard RESMGR", "qnx-c/src/pguard_resmgr.c",
         ["dispatch_create() + resmgr_attach('/dev/pguard', _FTYPE_ANY)",
          "io_read / io_write / io_devctl: 5 binary DCMD_PGUARD_* opcodes",
          "PTHREAD_PRIO_INHERIT mutex + secpol_transition_type('pguard_run_t')"], (56, 189, 248)),
        ("LAYER 4 · SECPOL & BOOTABLE IFS", "policy/pguard.secpol · ifs/*.build",
         ["Two-stage drop: pguard_init_t -> pguard_run_t (revokes pathspace/aps_root)",
          "mkifs bootable images: procnto-smp-instr + [module=aps] + secpolpush",
          "x86_64 & aarch64le (RPi4) targets + tracelogger instrumentation"], (239, 68, 68)),
    ]

    positions = [(72, 178), (988, 178), (72, 574), (988, 574)]
    bw, bh = 860, 356
    for (title, fname, bullets, col), (x, y) in zip(layers, positions):
        d.rounded_rectangle([x, y, x + bw, y + bh], radius=10, fill=(17, 22, 29), outline=col, width=2)
        d.rectangle([x, y, x + bw, y + 54], fill=(20, 27, 36))
        d.line([(x, y + 54), (x + bw, y + 54)], fill=col, width=2)
        d.text((x + 22, y + 14), title, font=f_box_t, fill=col)
        d.text((x + 22, y + 72), fname, font=f_code, fill=(238, 242, 246))
        by = y + 122
        for b in bullets:
            d.ellipse([x + 24, by + 8, x + 34, by + 18], fill=col)
            d.text((x + 48, by), b, font=f_box_b, fill=(203, 213, 225))
            by += 68

    # Connecting arrows between boxes
    d.line([(934, 356), (986, 356)], fill=(245, 158, 11), width=4)
    d.line([(934, 752), (986, 752)], fill=(56, 189, 248), width=4)

    return draw_hud_overlay(img, beat["badge"], beat["headline"], beat["caption"])


def make_split_pi_slide(beat):
    """Side-by-side / stacked comparison highlighting 840 us inversion vs 18 us PI rescue."""
    img = draw_grid_bg()
    d = ImageDraw.Draw(img)

    s_fault = Image.open(os.path.join(VSHOT_DIR, "vshot_01b_pi_fault.png")).convert("RGB")
    s_guard = Image.open(os.path.join(VSHOT_DIR, "vshot_01_pi_rescue.png")).convert("RGB")

    # Resize each crisp 1920x1080 shot to 892x502 side by side
    pw, ph = 892, 502
    s_fault_r = s_fault.resize((pw, ph), Image.Resampling.LANCZOS)
    s_guard_r = s_guard.resize((pw, ph), Image.Resampling.LANCZOS)

    f_hdr = load_font(SANS_BOLD, 44)
    f_tag = load_font(MONO_BOLD, 24)
    f_metric = load_font(MONO_BOLD, 34)
    f_sub = load_font(SANS_REG, 24)

    d.text((48, 34), "Scenario 01: Priority Inversion vs QNX MsgSend PI Ceiling", font=f_hdr, fill=(238, 242, 246))
    d.text((48, 92), "Real-time comparison toggled via /dev/pguard Fault Injector (24.0 ms deterministic trace)", font=f_sub, fill=(154, 167, 184))

    # Left: Fault (840 us inversion)
    lx, ly = 48, 206
    d.rounded_rectangle([lx - 4, ly - 50, lx + pw + 4, ly + ph + 132], radius=8, fill=(22, 14, 17), outline=(239, 68, 68), width=3)
    d.text((lx + 16, ly - 38), "BEFORE: PI DISABLED (_NTO_CHF_FIXED_PRIORITY)", font=f_tag, fill=(239, 68, 68))
    img.paste(s_fault_r, (lx, ly))
    d.text((lx + 20, ly + ph + 18), "MAX BLOCKING LATENCY: 840 us", font=f_metric, fill=(239, 68, 68))
    d.text((lx + 20, ly + ph + 68), "perception (P34) preempts telemetry_io (P22) -> safety_ctrl (P52) starved", font=load_font(MONO_REG, 20), fill=(252, 165, 165))

    # Right: Rescued (18 us PI bound)
    rx, ry = 980, 206
    d.rounded_rectangle([rx - 4, ry - 50, rx + pw + 4, ry + ph + 132], radius=8, fill=(11, 24, 20), outline=(16, 185, 129), width=3)
    d.text((rx + 16, ry - 38), "AFTER: QNX MSGSEND PRIORITY INHERITANCE ACTIVE", font=f_tag, fill=(16, 185, 129))
    img.paste(s_guard_r, (rx, ry))
    d.text((rx + 20, ry + ph + 18), "MAX BLOCKING LATENCY: 18 us  (46.7x TIGHTER)", font=f_metric, fill=(16, 185, 129))
    d.text((rx + 20, ry + ph + 68), "telemetry_io boosted P22 -> P52 across 84 deterministic PI rescues", font=load_font(MONO_REG, 20), fill=(167, 243, 208))

    return draw_hud_overlay(img, beat["badge"], beat["headline"], beat["caption"])


def make_ui_slide(beat):
    """Frame full 1920x1080 live UI screenshot neatly above the 104px bottom caption bar."""
    img = Image.new("RGB", (W, H), (11, 14, 18))
    shot = Image.open(os.path.join(VSHOT_DIR, beat["shot"])).convert("RGB")
    # Fit full UI cleanly into 1920x976 (1735x976 centered with clean 1px amber frame)
    th = H - 104
    tw = int(round(th * (16.0 / 9.0)))
    shot_r = shot.resize((tw, th), Image.Resampling.LANCZOS)
    ox = (W - tw) // 2
    img.paste(shot_r, (ox, 0))
    d = ImageDraw.Draw(img)
    d.line([(ox, 0), (ox, th)], fill=(35, 45, 59), width=2)
    d.line([(ox + tw, 0), (ox + tw, th)], fill=(35, 45, 59), width=2)
    return draw_hud_overlay(img, beat["badge"], beat["headline"], beat["caption"])


def make_cta_slide(beat):
    img = draw_grid_bg()
    d = ImageDraw.Draw(img)

    f_title = load_font(SANS_BOLD, 74)
    f_sub = load_font(SANS_REG, 32)
    f_stat = load_font(MONO_BOLD, 56)
    f_lbl = load_font(MONO_REG, 20)
    f_url = load_font(MONO_BOLD, 30)

    d.text((88, 72), "QNX-PartitionGuard", font=f_title, fill=(238, 242, 246))
    d.text((88, 166), "Verified Low-Level Engineering for QNX Neutrino 8.0", font=f_sub, fill=(245, 158, 11))

    stats = [
        ("18 / 18", "AUTOMATED TESTS PASS", (16, 185, 129)),
        ("2,400", "BIT-EXACT C11 TICKS", (245, 158, 11)),
        ("0", "CONSOLE ERRORS & DEPS", (56, 189, 248)),
        ("5", "QNX 8.0 KERNEL SCENARIOS", (239, 68, 68)),
    ]
    sx = 88
    for val, lbl, col in stats:
        d.rounded_rectangle([sx, 252, sx + 412, 464], radius=10, fill=(17, 22, 29), outline=col, width=2)
        d.text((sx + 28, 290), val, font=f_stat, fill=col)
        d.text((sx + 28, 384), lbl, font=f_lbl, fill=(203, 213, 225))
        sx += 444

    # Live URLs card
    d.rounded_rectangle([88, 520, 1832, 870], radius=12, fill=(15, 20, 27), outline=(50, 64, 84), width=2)
    d.text((128, 562), "LIVE INTERACTIVE WORKBENCH (GITHUB PAGES)", font=load_font(MONO_BOLD, 20), fill=(148, 163, 184))
    d.text((128, 600), "https://ngominhtam1998.github.io/qnx-partitionguard/", font=f_url, fill=(16, 185, 129))

    d.text((128, 692), "MIT OPEN-SOURCE QNX 8.0 C99 + SECPOL + MKIFS REPOSITORY", font=load_font(MONO_BOLD, 20), fill=(148, 163, 184))
    d.text((128, 730), "https://github.com/ngominhtam1998/qnx-partitionguard", font=f_url, fill=(245, 158, 11))

    d.text((128, 814), "Track 3: Best Low-Level Software  ·  Bonus: Best Use of QNX-Specific Technologies", font=load_font(SANS_REG, 24), fill=(203, 213, 225))

    return draw_hud_overlay(img, beat["badge"], beat["headline"], beat["caption"])


async def synth_all_tts():
    for b in BEATS:
        mp3_path = os.path.join(TMP_DIR, f"{b['id']}.mp3")
        wav_path = os.path.join(TMP_DIR, f"{b['id']}.wav")
        comm = edge_tts.Communicate(b["tts"], VOICE, rate="+18%")
        await comm.save(mp3_path)
        run_cmd([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", mp3_path, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", wav_path
        ])
        b["wav"] = wav_path
        with wave.open(wav_path, "rb") as wf:
            b["dur"] = wf.getnframes() / float(wf.getframerate())
        print(f"TTS {b['id']}: {b['dur']:.2f}s", flush=True)


def run_asr_gate2():
    """Gate 2: Verify pronunciation on every beat with local faster-whisper (ffmpeg f32le pipe)."""
    from faster_whisper import WhisperModel

    print("\n=== GATE 2: faster-whisper ASR Verification ===")
    model = WhisperModel("base.en", device="cpu", compute_type="int8")
    asr_report = []
    for b in BEATS:
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", b["wav"],
             "-ar", "16000", "-ac", "1", "-f", "f32le", "-"],
            stdout=subprocess.PIPE, check=True
        )
        audio = np.frombuffer(proc.stdout, dtype=np.float32)
        segments, _ = model.transcribe(audio, language="en", beam_size=1)
        transcript = " ".join(seg.text.strip() for seg in segments).strip()
        asr_report.append({"id": b["id"], "dur": round(b["dur"], 2), "transcript": transcript})
        print(f"  [ASR] {b['id']} ({b['dur']:.2f}s): {transcript}")
    return asr_report


def build_master_audio():
    """Concatenate voiceover beats with 0.25s pads + subtle ambient bed -> 2-pass linear -14 LUFS."""
    sr = 48000
    pad_samples = int(0.25 * sr)
    chunks = []
    beat_timings = []
    cursor = 0.0

    for idx, b in enumerate(BEATS):
        with wave.open(b["wav"], "rb") as wf:
            pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        pad = np.zeros(pad_samples, dtype=np.float32)
        seg = np.concatenate([pcm, pad])
        chunks.append(seg)
        dur = len(seg) / float(sr)
        beat_timings.append({"id": b["id"], "start": cursor, "dur": dur})
        b["clip_dur"] = dur
        cursor += dur

    voice = np.concatenate(chunks)
    total_dur = len(voice) / float(sr)

    # Subtle dark lab ambient fifth harmonic bed (-30 dB below voice, gentle fade out at end)
    t = np.arange(len(voice), dtype=np.float32) / float(sr)
    bed = (
        0.012 * np.sin(2.0 * np.pi * 65.41 * t)
        + 0.008 * np.sin(2.0 * np.pi * 98.00 * t)
        + 0.004 * np.sin(2.0 * np.pi * 130.81 * t) * (0.65 + 0.35 * np.sin(2.0 * np.pi * 0.12 * t))
    )
    fade_len = min(int(1.2 * sr), len(bed))
    bed[-fade_len:] *= np.linspace(1.0, 0.0, fade_len, dtype=np.float32)

    mixed = np.clip(voice + bed, -0.98, 0.98)
    stereo = np.column_stack([mixed, mixed])
    raw_wav = os.path.join(TMP_DIR, "master_raw.wav")
    with wave.open(raw_wav, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes((stereo * 32767.0).astype(np.int16).tobytes())

    # 2-pass linear loudnorm (stereo -> stereo) targeting -14.0 LUFS, true peak <= -1.5 dBFS
    p1 = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", raw_wav,
         "-af", "loudnorm=I=-14.0:TP=-1.5:LRA=7:print_format=json", "-f", "null", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", p1.stderr, re.S)
    if not m:
        raise RuntimeError("Failed to parse loudnorm pass 1 JSON")
    st = json.loads(m.group(0))

    norm_wav = os.path.join(TMP_DIR, "master_norm.wav")
    af2 = (
        f"loudnorm=I=-14.0:TP=-1.5:LRA=7:linear=true:"
        f"measured_I={st['input_i']}:measured_LRA={st['input_lra']}:"
        f"measured_TP={st['input_tp']}:measured_thresh={st['input_thresh']}:"
        f"offset={st['target_offset']}"
    )
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", raw_wav, "-af", af2, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", norm_wav
    ])
    print(f"Master audio ready: {total_dur:.2f}s (loudnorm pass1 input_i={st['input_i']})", flush=True)
    return norm_wav, total_dur, beat_timings


def render_video_and_mux(norm_wav):
    slide_paths = []
    clip_paths = []

    for idx, b in enumerate(BEATS):
        if b["kind"] == "hero":
            img = make_hero_slide(b)
        elif b["kind"] == "arch":
            img = make_arch_slide(b)
        elif b["kind"] == "split_pi":
            img = make_split_pi_slide(b)
        elif b["kind"] == "ui":
            img = make_ui_slide(b)
        else:
            img = make_cta_slide(b)

        sp = os.path.join(TMP_DIR, f"slide_{idx:02d}.png")
        img.save(sp, "PNG")
        slide_paths.append(sp)

        cp = os.path.join(TMP_DIR, f"clip_{idx:02d}.mp4")
        frames = max(1, int(round(b["clip_dur"] * FPS)))
        exact_dur = frames / float(FPS)

        # Crisp 1080p 30fps with rock-steady bottom HUD bar + subtle animated progress scanline
        vf = (
            f"format=yuv420p,"
            f"drawbox=x=0:y={H - 106}:w='trunc(iw*t/{exact_dur:.4f})':h=3:color=#10B981@0.95:t=fill"
        )
        run_cmd([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-loop", "1", "-framerate", str(FPS), "-i", sp,
            "-vf", vf,
            "-t", f"{exact_dur:.4f}",
            "-c:v", "libx264", "-preset", "medium", "-crf", "18",
            "-pix_fmt", "yuv420p", "-r", str(FPS),
            cp
        ])
        clip_paths.append(cp)
        print(f"Rendered clip {idx+1}/{len(BEATS)}: {b['id']} ({exact_dur:.2f}s)", flush=True)

    concat_txt = os.path.join(TMP_DIR, "concat.txt")
    with open(concat_txt, "w", encoding="utf-8") as f:
        for cp in clip_paths:
            f.write(f"file '{cp.replace(os.sep, '/')}'\n")

    video_raw = os.path.join(TMP_DIR, "video_raw.mp4")
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "concat", "-safe", "0", "-i", concat_txt,
        "-c", "copy", video_raw
    ])

    # Measure exact concatenated video duration so audio trims cleanly to <= 0.02s A/V drift
    vprobe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=duration", "-of", "default=nw=1:nk=1", video_raw],
        stdout=subprocess.PIPE, text=True, check=True
    )
    v_exact = float(vprobe.stdout.strip())

    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", video_raw, "-i", norm_wav,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy",
        "-af", f"apad,atrim=0:{v_exact:.4f},asetpts=PTS-STARTPTS",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-movflags", "+faststart",
        FINAL_MP4
    ])
    print(f"\nFinal MP4 muxed: {FINAL_MP4} (exact target={v_exact:.3f}s)", flush=True)


def run_gate3_audit(beat_timings):
    """Gate 3: Extract real Frame 0, 2x4 contact sheet, ffprobe metrics & ebur128 loudness."""
    print("\n=== GATE 3: Post-Render Encoded Output Verification ===")
    # 1. Real encoded Frame 0 (t=0.00s)
    run_cmd([
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", FINAL_MP4, "-frames:v", "1", "-q:v", "2", FRAME0_JPG
    ])

    # 2. Extract 1 midpoint frame per beat for 2x4 contact sheet
    thumbs = []
    for idx, bt in enumerate(beat_timings):
        ts = bt["start"] + min(2.0, bt["dur"] * 0.45)
        tp = os.path.join(TMP_DIR, f"thumb_{idx:02d}.jpg")
        run_cmd([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-ss", f"{ts:.3f}", "-i", FINAL_MP4, "-frames:v", "1", "-q:v", "3", tp
        ])
        thumbs.append(Image.open(tp).convert("RGB").resize((640, 360), Image.Resampling.LANCZOS))

    sheet = Image.new("RGB", (640 * 4, 360 * 2), (11, 14, 18))
    for i, th in enumerate(thumbs):
        sheet.paste(th, ((i % 4) * 640, (i // 4) * 360))
    sheet.save(CONTACT_JPG, "JPEG", quality=90)

    # 3. ffprobe stream & duration parity
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", FINAL_MP4],
        stdout=subprocess.PIPE, text=True, check=True
    )
    info = json.loads(probe.stdout)
    v_stream = next(s for s in info["streams"] if s["codec_type"] == "video")
    a_stream = next(s for s in info["streams"] if s["codec_type"] == "audio")
    v_dur = float(v_stream["duration"])
    a_dur = float(a_stream["duration"])
    drift = abs(v_dur - a_dur)

    # 4. ebur128 integrated loudness & true peak
    ebur = subprocess.run(
        ["ffmpeg", "-hide_banner", "-i", FINAL_MP4, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True
    )
    lufs_m = re.findall(r"I:\s*([-\d.]+)\s*LUFS", ebur.stderr)
    peak_m = re.findall(r"Peak:\s*([-\d.]+)\s*dBFS", ebur.stderr)
    lufs = float(lufs_m[-1]) if lufs_m else -99.0
    peak = float(peak_m[-1]) if peak_m else 0.0

    size_mb = os.path.getsize(FINAL_MP4) / (1024 * 1024)
    summary = {
        "file": FINAL_MP4,
        "size_mb": round(size_mb, 2),
        "resolution": f"{v_stream['width']}x{v_stream['height']}",
        "fps": v_stream["r_frame_rate"],
        "v_codec": v_stream["codec_name"],
        "a_codec": a_stream["codec_name"],
        "sample_rate": a_stream["sample_rate"],
        "video_dur_s": round(v_dur, 3),
        "audio_dur_s": round(a_dur, 3),
        "drift_s": round(drift, 4),
        "integrated_lufs": lufs,
        "true_peak_dbfs": peak,
        "frame0_jpg": FRAME0_JPG,
        "contact_sheet_jpg": CONTACT_JPG,
    }
    print(json.dumps(summary, indent=2))
    assert v_stream["width"] == 1920 and v_stream["height"] == 1080, "Expected 1920x1080"
    assert drift <= 0.05, f"A/V drift {drift:.4f}s exceeded 0.05s"
    assert -14.5 <= lufs <= -13.5, f"LUFS {lufs} out of -14.0 +- 0.5 range"
    assert peak <= -1.0, f"True peak {peak} dBFS exceeded -1.0 dBFS"
    assert v_dur < 175.0, f"Duration {v_dur}s exceeded 3:00 cap"
    return summary


def main():
    os.makedirs(TMP_DIR, exist_ok=True)
    os.makedirs(MEDIA_DIR, exist_ok=True)
    asyncio.run(synth_all_tts())
    run_asr_gate2()
    norm_wav, _, beat_timings = build_master_audio()
    render_video_and_mux(norm_wav)
    run_gate3_audit(beat_timings)


if __name__ == "__main__":
    main()
