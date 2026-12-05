# Devpost Submission Copy — QNX Global Hackathon 2026

> **Target Tracks:**
> - Primary Track: **Best Low-level Software** ($4,000 1st / $2,000 2nd)
> - Bonus Track: **Best Use of QNX-Specific Technologies** ($3,500)
>
> **Distinctness Note:** 100% original, standalone microkernel scheduling & `/dev/pguard` resource manager architecture — completely independent in code, domain, and visual design from `QNX-PULSE`.

---

## Project Name
`QNX-PartitionGuard`

## Tagline (<= 200 chars)
Deterministic QNX Neutrino 8.0 Adaptive Partitioning Scheduler (APS), `/dev/pguard` POSIX Resource Manager, Priority-Inheritance Supervisor & Least-Privilege `.secpol` Workbench.

## Links
- **GitHub Repository (MIT):** `https://github.com/ngominhtam1998/qnx-partitionguard`
- **Try It Out / Live Interactive Workbench:** `https://ngominhtam1998.github.io/qnx-partitionguard/`
- **GitHub Release (`v1.0.0` with 1080p Demo MP4):** `https://github.com/ngominhtam1998/qnx-partitionguard/releases/tag/v1.0.0`
- **Demo Video (YouTube URL):** `[MANAGER_TO_FILL_AFTER_YOUTUBE_UPLOAD]` *(local file ready: `media/qnx_partitionguard_demo_1080p.mp4`)*

## Media Uploads (Local Verified Paths)
- **Thumbnail / Cover (`1200x675`):** `media/cover_1200x675.png`
- **Gallery Shot 1 (`1280x720`):** `media/shot_01_overview.png` — *SC-01: QNX `MsgSend` Priority-Inheritance Rescue (`18 us` bounded vs `840 us` inversion)*
- **Gallery Shot 2 (`1280x720`):** `media/shot_02_aps_storm.png` — *SC-02: Rogue 100% CPU Storm Contained by APS Floor + Critical Bankruptcy Detection*
- **Gallery Shot 3 (`1280x720`):** `media/shot_03_watchdog_devctl.png` — *SC-03: `/dev/pguard` Watchdog Pulse Timeout & Fail-Safe Escalation*
- **Gallery Shot 4 (`1280x720`):** `media/shot_04_secpol_probe.png` — *SC-04: `.secpol` Post-Attach Capability Drop (`pguard_run_t`, 120 `EPERM` Denials)*
- **Gallery Shot 5 (`1280x720`):** `media/shot_05_shmem_ring.png` — *SC-05: Zero-Copy Typed `shm_open_handle()` Ring Contention (`12 us` bounded)*

## Built With (Tags)
`c`, `c99`, `qnx`, `qnx-neutrino-8`, `adaptive-partitioning`, `posix-resource-manager`, `secpol`, `mkifs`, `ipc`, `html5-canvas`, `javascript`, `github-pages`

---

## Story (Copy-Paste into Devpost Markdown Editor)

### Inspiration
Safety-critical automotive ECUs, industrial robots, and avionics subsystems running **QNX Neutrino 8.0** consolidate mixed-criticality workloads onto shared multicore silicon. A single misconfigured IPC channel (`_NTO_CHF_FIXED_PRIORITY`), a 100% CPU storm from an untrusted infotainment partition, a silent heartbeat stall, or leftover `pathspace` / `aps_root` privileges after daemon startup can violate hard real-time deadlines or expand kernel attack surface.

We built **QNX-PartitionGuard** to provide both a **production-grade, zero-allocation C99 QNX 8.0 microkernel supervisor** (`/dev/pguard` + APS + `.secpol` + `mkifs`) and a **bit-exact Hardware Oscilloscope Web Workbench** so engineers and judges can inspect microsecond-level scheduling physics interactively in any browser.

### What it does
1. **Real QNX Neutrino 8.0 Low-Level C99 Suite (`1,546` lines of strict `/W4 /WX` C99/C11):**
   - **Zero-Allocation Deterministic Core (`qnx-c/src/pguard_core.c`):** O(1)-per-tick circular sliding-window APS accounting (`10–100 ms`), exact `100%` partition budget conservation invariant, `<= 25%` critical-time clamping, critical-budget bankruptcy detection (`SCHED_APS_PSTATS_IS_BANKRUPT_NOW`), priority-inheritance ceiling math, and watchdog escalation state machine.
   - **QNX 8.0 APS, Pulse Watchdog & Zero-Copy SHM Bridge (`qnx-c/src/pguard_aps.c`):** Direct `<sys/sched_aps.h>` `SchedCtl()` operations (`SCHED_APS_QUERY_PARMS`, `SCHED_APS_LOOKUP`, `SCHED_APS_QUERY_PARTITION`, `SCHED_APS_QUERY_PARTITION_STATS`, `SCHED_APS_MODIFY_PARTITION`, `SCHED_APS_ADD_SECURITY`, `SCHED_APS_OVERALL_STATS`), private fixed-priority watchdog channels (`ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE)`, `MsgSendPulse`, `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, ...)`), and PID-bound zero-copy shared memory (`shm_create_handle()` / `shm_open_handle()`).
   - **`/dev/pguard` POSIX Resource Manager (`qnx-c/src/pguard_resmgr.c`):** Full `dispatch_create()`, `resmgr_attach("/dev/pguard", _FTYPE_ANY, ...)`, `iofunc_attr_init()`, `io_read`, `io_write`, `PTHREAD_PRIO_INHERIT` mutex locking, five binary `io_devctl()` opcodes (`DCMD_PGUARD_GET_TELEMETRY`, `DCMD_PGUARD_SET_BUDGETS`, `DCMD_PGUARD_INJECT_FAULT`, `DCMD_PGUARD_ARM_CRITICAL`, `DCMD_PGUARD_RESET_STATS`), and immediate post-bind privilege drop via `secpol_transition_type(NULL, "pguard_run_t", 0)`.
   - **Two-Stage Least-Privilege Security Policy (`qnx-c/policy/pguard.secpol`):** Transitions cleanly from `pguard_init_t` to `pguard_run_t`, permanently revoking `pathspace` and `aps_root` while forbidding `mem_phys`.
   - **Dual-Architecture Bootable IFS Buildfiles (`qnx-c/ifs/pguard_x86_64.build` & `pguard_aarch64.build`):** Ready for `mkifs` with `procnto-smp-instr`, `[module=aps]`, `secpolpush`, 100%-conserved APS partitions, `on -T pguard_init_t`, and `tracelogger`.

2. **Live Interactive Hardware Oscilloscope Workbench (`docs/`, 0 npm dependencies):**
   - Multi-lane HTML5 Canvas **Microkernel Gantt & APS Sliding-Window Oscilloscope** with microsecond scrubbing, APS window tuning (`10–100 ms`), 4-partition `100%`-conserved budget sliders, Fault Injector toggle, C99 `devctl()` & `.secpol` live code viewer, and downloadable JSON microkernel audit reports.
   - Five deep QNX 8.0 scenarios:
     1. *Priority Inversion -> QNX `MsgSend` PI Rescue* (`840 µs` inversion bounded down to `18 µs`)
     2. *Rogue Partition 100% CPU Storm -> APS Sliding-Window Containment* (`safety_ctrl` preserves `45.0%` floor + critical burst clamping & bankruptcy detection)
     3. *`/dev/pguard` `io_devctl` Watchdog Pulse Timeout & Fail-Safe Escalation* (`NOMINAL -> WARN -> ESCALATED -> FAIL-SAFE`)
     4. *`.secpol` Least-Privilege Capability Escalation Probe* (120 fuzz probes rejected with `EPERM` post-attach)
     5. *Zero-Copy Shared-Memory (`shm_open_handle`) Ring Contention Under Priority Pressure* (`12 µs` bounded wait, immune to `/dev/shmem` spoofing)

### How we built it
We designed the fixed-point C99 engine first so every single timing window, circular ring eviction, critical-time clamp, and priority-inheritance promotion runs in deterministic integer arithmetic without heap allocations. We then built the QNX 8.0 kernel bridge (`#ifdef __QNXNTO__`), `/dev/pguard` resource manager, `.secpol` policy, and `mkifs` buildfiles alongside a zero-dependency ES module port (`docs/pguard_engine.js`) powering the interactive oscilloscope UI.

### Challenges we ran into
- Modeling true QNX Neutrino 8.0 APS critical-time semantics: critical threads (`SCHED_APS_MARK_CRITICAL`) must preempt lower-priority normal-budget partitions even when their own partition exceeds its normal window floor, until `critical_budget_us` is exhausted and `SCHED_APS_PSTATS_IS_BANKRUPT_NOW` trips.
- Enforcing strict **bit-exact parity** between native compiled C (`cl /W4 /WX /std:c11` / `cc -std=c99 -Wall -Wextra -Werror`) and the live browser workbench across 2,400 deterministic ticks without any floating-point drift.

### Accomplishments that we're proud of
- **18/18 automated verification tests passing**, including real native C11 compilation with zero warnings and **100% bit-exact parity** across all 10 scenario runs (2,400 ticks).
- **Zero external npm dependencies**, **0 console errors**, **0 page errors**, and **0 horizontal overflow** verified live via Headless Chrome CDP at both `1440×900` and `1280×720`.
- Complete, realistic QNX 8.0 artifacts ready to build with QNX SDP 8.0 (`make qnx-ifs-x86_64` / `make qnx-ifs-aarch64`).

### What we learned
Combining QNX APS sliding-window guarantees, default `MsgSend` priority inheritance, fixed-priority private watchdog channels, PID-bound `shm_open_handle()` rings, and post-`resmgr_attach()` `secpol_transition_type()` privilege drops yields defense-in-depth determinism at microkernel speed.

### What's next for QNX-PartitionGuard
- Streaming real `.kev` traces captured by `tracelogger` directly into the `/dev/pguard` oscilloscope overlay.
- Multi-core SMP CPU affinity masks (`ThreadCtl(_NTO_TCTL_RUNMASK, ...)`) and per-core APS window telemetry.
