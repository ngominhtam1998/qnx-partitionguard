# QNX-PartitionGuard

**Deterministic QNX Neutrino 8.0 Adaptive Partitioning Scheduler (APS), `/dev/pguard` POSIX Resource Manager & Priority-Inheritance Starvation Supervisor**

[![MIT License](https://img.shields.io/badge/License-MIT-10B981.svg)](./LICENSE)
[![QNX Neutrino 8.0](https://img.shields.io/badge/QNX-Neutrino%208.0%20C99-F59E0B.svg)](#qnx-neutrino-80-low-level-c99-suite)
[![Zero Dependencies](https://img.shields.io/badge/Workbench-0%20npm%20deps-38BDF8.svg)](https://ngominhtam1998.github.io/qnx-partitionguard/)
[![Tests](https://img.shields.io/badge/Tests-18%2F18%20PASS-10B981.svg)](#verification--bit-exact-c11-parity)

![QNX-PartitionGuard Cover](./media/cover_1200x675.png)

- **Live Interactive Microkernel Workbench (GitHub Pages):** https://ngominhtam1998.github.io/qnx-partitionguard/
- **Hackathon Tracks:** QNX Global Hackathon 2026 — **Track 3: Best Low-level Software** + Bonus **Best Use of QNX-Specific Technologies**

---

## Why QNX-PartitionGuard?

In mixed-criticality automotive, robotics, and aerospace microkernels running on **QNX Neutrino 8.0**, safety-critical control loops (`safety_ctrl`) share silicon with perception pipelines (`perception`), I/O daemons (`telemetry_io`), and untrusted workloads (`rogue_infotain`). Without strict low-level scheduling and capability discipline, four real failure modes threaten determinism:

1. **Unbounded Priority Inversion:** Misconfigured fixed-priority IPC channels (`_NTO_CHF_FIXED_PRIORITY`) prevent QNX `MsgSend()` priority inheritance, letting medium-priority bursts stall a P52 safety controller for **840 µs** instead of a bounded **18 µs**.
2. **CPU Starvation & Critical-Budget Bankruptcy:** A rogue 100% CPU storm or unchecked critical-time overrun starves safety loops unless the **QNX Adaptive Partitioning Scheduler (APS)** strictly enforces 100%-conserved sliding-window floor budgets and clamps critical allowances.
3. **Silent Heartbeat Stalls:** Without a dedicated fixed-priority private watchdog channel (`ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE)`) paired with monotonic `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, ...)`, failed safety monitors cannot escalate deterministically into fail-safe isolation.
4. **Post-Init Privilege Creep & Shared-Memory Spoofing:** Resource managers that retain `PROCMGR_AID_PATHSPACE` or `PROCMGR_AID_APS_ROOT` after startup—or expose global `/dev/shmem` objects—create avoidable kernel attack surfaces.

**QNX-PartitionGuard** solves all four at the microkernel boundary with a zero-allocation C99 engine, a real QNX 8.0 `/dev/pguard` POSIX resource manager, a two-stage least-privilege `.secpol` policy, dual-architecture `mkifs` bootable IFS buildfiles (`x86_64` & `aarch64le`), and a **bit-exact** Hardware Oscilloscope Web Workbench.

---

## Architecture

```text
+---------------------------------------------------------------------------------+
|                   QNX Neutrino 8.0 Microkernel (procnto-smp-instr)              |
|    [module=aps] Sliding-Window Scheduler  |  secpolpush /etc/system/secpol.bin  |
+----------------------+-----------------------------------+----------------------+
                       | SchedCtl(SCHED_APS_*)             | secpol_transition_type()
                       v                                   v
+--------------------------------------+   +--------------------------------------+
| qnx-c/src/pguard_aps.c               |   | qnx-c/src/pguard_resmgr.c            |
| - SCHED_APS_QUERY_PARMS / LOOKUP     |   | - dispatch_create()                  |
| - SCHED_APS_MODIFY_PARTITION         |<->| - resmgr_attach("/dev/pguard")       |
| - SCHED_APS_ADD_SECURITY (LOCK)      |   | - io_read / io_write / io_devctl     |
| - ChannelCreate(FIXED_PRIO|PRIVATE)  |   | - DCMD_PGUARD_{GET_TELEMETRY,        |
| - MsgSendPulse + TimerTimeout        |   |   SET_BUDGETS,INJECT_FAULT,          |
| - shm_create_handle/shm_open_handle  |   |   ARM_CRITICAL,RESET_STATS}          |
+------------------+-------------------+   | - Drops pguard_init_t -> pguard_run_t|
                   |                       +------------------+-------------------+
                   +--------------------+---------------------+
                                        v
                   +------------------------------------------+
                   | qnx-c/src/pguard_core.c (Pure C99, O(1)) |
                   | - Zero malloc, fixed-point us/cycle math |
                   | - Exact 100% APS budget conservation     |
                   | - 25% max critical-time clamping         |
                   | - Bit-exact parity with docs/pguard_engine.js
                   +------------------------------------------+
```

---

## QNX Neutrino 8.0 Low-Level C99 Suite

| File | Role & QNX 8.0 Kernel APIs Used |
| --- | --- |
| [`qnx-c/include/pguard_devctl.h`](./qnx-c/include/pguard_devctl.h) | Fixed-width binary ABI structs & QNX `__DIOF`/`__DIOT`/`__DIOTF`/`__DION` `DCMD_PGUARD_*` commands for `/dev/pguard`. |
| [`qnx-c/include/pguard_core.h`](./qnx-c/include/pguard_core.h) | Deterministic C99 state machine API (APS circular sliding window, PI ceiling, watchdog FSM, capability bitmask). |
| [`qnx-c/src/pguard_core.c`](./qnx-c/src/pguard_core.c) | Zero-heap-allocation O(1)-per-tick core implementing QNX APS floor gating, critical-time rescue, bankruptcy detection, and PI ceiling math. |
| [`qnx-c/src/pguard_aps.c`](./qnx-c/src/pguard_aps.c) | Direct `<sys/sched_aps.h>` `SchedCtl()` calls (`SCHED_APS_QUERY_PARMS`, `SCHED_APS_LOOKUP`, `SCHED_APS_QUERY_PARTITION`, `SCHED_APS_QUERY_PARTITION_STATS`, `SCHED_APS_MODIFY_PARTITION`, `SCHED_APS_ADD_SECURITY`, `SCHED_APS_OVERALL_STATS`), `ChannelCreate(_NTO_CHF_FIXED_PRIORITY \| _NTO_CHF_PRIVATE)`, `MsgSendPulse`, `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, ...)`, and zero-copy `shm_create_handle()` / `shm_open_handle()`. |
| [`qnx-c/src/pguard_resmgr.c`](./qnx-c/src/pguard_resmgr.c) | Real `/dev/pguard` POSIX resource manager (`dispatch_create`, `resmgr_attach`, `iofunc_attr_init`, `io_read`, `io_write`, `io_devctl`, `PTHREAD_PRIO_INHERIT` mutex, and `secpol_transition_type(NULL, "pguard_run_t", 0)` post-bind capability drop). |
| [`qnx-c/src/pguard_host_cli.c`](./qnx-c/src/pguard_host_cli.c) | Host C99/C11 parity CLI compiling with zero warnings (`/W4 /WX` or `-Wall -Wextra -Werror`) and emitting JSON snapshots across all 5 scenarios × 2 fault states. |
| [`qnx-c/policy/pguard.secpol`](./qnx-c/policy/pguard.secpol) | Two-stage least-privilege QNX security policy (`pguard_init_t` -> `pguard_run_t`), permanently revoking `pathspace`, `aps_root`, and prohibiting `mem_phys`. |
| [`qnx-c/ifs/pguard_x86_64.build`](./qnx-c/ifs/pguard_x86_64.build) & [`pguard_aarch64.build`](./qnx-c/ifs/pguard_aarch64.build) | Bootable QNX 8.0 `mkifs` image buildfiles (`procnto-smp-instr`, `[module=aps]`, `secpolpush`, 4 APS partitions summing to 100%, `on -T pguard_init_t`, `tracelogger`). |

---

## Five Deep QNX 8.0 Interactive Scenarios

| # | Scenario | Live Microkernel Behavior & Verification |
| --- | --- | --- |
| **SC-01** | **Priority Inversion -> QNX `MsgSend` PI Rescue** | Compares `18 µs` bounded QNX priority inheritance (`telemetry_io` boosted `P22 -> P52` across 84 rescues) against an `840 µs` unguarded inversion stall when Fault Injector simulates `_NTO_CHF_FIXED_PRIORITY`. |
| **SC-02** | **Rogue 100% CPU Storm -> APS Containment** | `rogue_infotain` hammers 100% CPU demand; APS enforces `safety_ctrl >= 45.0%` floor + clamped `2000 µs` critical burst. Toggling Fault Injector triggers critical overrun & `SCHED_APS_PSTATS_IS_BANKRUPT_NOW`. |
| **SC-03** | **`/dev/pguard` `io_devctl` Watchdog Timeout** | Private fixed-priority channel monitors `MsgSendPulse` via `TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE)`. Steps deterministically `NOMINAL -> WARN -> ESCALATED -> FAIL-SAFE`, fencing `rogue_infotain`. |
| **SC-04** | **`.secpol` Least-Privilege Escalation Probe** | After `resmgr_attach("/dev/pguard")` and `secpol_transition_type("pguard_run_t")`, capability fuzz probes (`pathspace`, `aps_root`, `mem_phys`) are rejected with `EPERM` (120 denials, zero safety jitter). |
| **SC-05** | **Zero-Copy `shm_open_handle()` Ring Contention** | PID-bound anonymous shared memory transfers sustain 816 zero-copy ops at `12 µs` wait vs `164 µs` contention spike under rogue priority pressure (with automatic PI rescue). |

### Live Workbench Screenshots (`1280×720`)

| Scenario 1 — QNX `MsgSend` PI Rescue (`18 µs`) | Scenario 2 — APS CPU Storm & Critical Bankruptcy |
| --- | --- |
| ![Scenario 1](./media/shot_01_overview.png) | ![Scenario 2](./media/shot_02_aps_storm.png) |

| Scenario 3 — `/dev/pguard` Watchdog Fail-Safe | Scenario 4 — `.secpol` Post-Attach Drop (`EPERM`) |
| --- | --- |
| ![Scenario 3](./media/shot_03_watchdog_devctl.png) | ![Scenario 4](./media/shot_04_secpol_probe.png) |

| Scenario 5 — Zero-Copy `shm_open_handle()` Ring |
| --- |
| ![Scenario 5](./media/shot_05_shmem_ring.png) |

---

## Build & Verification

### 1. Build for QNX Neutrino 8.0 (`qcc`, `secpolcompile`, `mkifs`)
With QNX SDP 8.0 sourced (`source qnxsdp-env.sh`):
```bash
make qnx-ifs-x86_64     # Builds pguard_resmgr (x86_64) + secpol.bin + pguard_x86_64.ifs
make qnx-ifs-aarch64    # Builds pguard_resmgr (aarch64le) + secpol.bin + pguard_aarch64.ifs
```

### 2. Verification & Bit-Exact C11 Parity (Host — Zero External npm Dependencies)
```bash
node --test tests/verify.mjs
```
The automated suite executes **18 deterministic tests**, including:
- Strict APS `100%` sum conservation, window clamping (`10–100 ms`), and `25%` critical-time clamping
- Native C99/C11 compilation with warnings-as-errors (`cl /W4 /WX /std:c11` on Windows or `cc -std=c99 -Wall -Wextra -Werror` on POSIX) and **100% bit-exact parity** across all 10 scenario runs (**2,400 microkernel ticks**) between compiled C and `docs/pguard_engine.js`
- Static integrity audits of QNX 8.0 kernel symbols, `.secpol` post-attach drops, and x86_64/aarch64 `mkifs` IFS buildfiles
- Live local HTTP + Headless Chrome CDP QA verifying **0 console errors**, **0 uncaught exceptions**, **0 horizontal overflow** at both `1440×900` and `1280×720`, painted Canvas pixels, and interactive scenario switching

---

## License

Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Ngo Minh Tam.
