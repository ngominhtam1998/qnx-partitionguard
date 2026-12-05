/*
 * QNX-PartitionGuard — Deterministic Microkernel APS & Supervisor Core API
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Pure C99 deterministic engine (zero malloc, O(1) per tick) modeling:
 *   1. QNX 8.0 Adaptive Partitioning Scheduler (APS) sliding-window accounting
 *   2. Critical-time allowance clamping & bankruptcy state detection
 *   3. QNX MsgSend / PTHREAD_PRIO_INHERIT priority-inheritance ceiling propagation
 *   4. /dev/pguard watchdog pulse timeout & fail-safe state transitions
 *   5. .secpol post-resmgr_attach capability drop enforcement
 *   6. Zero-copy shm_open_handle ring-buffer contention under priority pressure
 */

#ifndef PGUARD_CORE_H
#define PGUARD_CORE_H

#include <stdint.h>
#include <stddef.h>
#include "pguard_devctl.h"

#define PGUARD_ABI_VERSION          0x01000001u
#define PGUARD_WINDOW_MIN_MS        10u
#define PGUARD_WINDOW_MAX_MS        100u
#define PGUARD_DEFAULT_WINDOW_MS    20u
#define PGUARD_TICK_STEP_US         100u
#define PGUARD_RING_SLOTS           1000u /* Supports up to 100ms window at 100us ticks */

/* Default 4 QNX 8.0 Adaptive Partitions (sum == 100%) */
#define PGUARD_PART_SAFETY_CTRL     0u /* 45% floor, base prio 52, critical armed */
#define PGUARD_PART_PERCEPTION      1u /* 25% floor, base prio 34 */
#define PGUARD_PART_TELEMETRY_IO    2u /* 15% floor, base prio 22 (/dev/pguard + shm) */
#define PGUARD_PART_ROGUE_INFOTAIN  3u /* 15% floor, base prio 14 (untrusted workload) */

/* Capability bitmask for .secpol least-privilege verification */
#define PGUARD_CAP_PATHSPACE        (1u << 0)
#define PGUARD_CAP_APS_ROOT         (1u << 1)
#define PGUARD_CAP_CHANNEL_CREATE   (1u << 2)
#define PGUARD_CAP_SHM_HANDLE       (1u << 3)
#define PGUARD_CAP_APS_QUERY        (1u << 4)
#define PGUARD_CAP_MEM_PHYS         (1u << 5) /* NEVER granted */

/* Return codes (POSIX errno compatible) */
#define PGUARD_OK                   0
#define PGUARD_ERR_INVAL            (-22) /* EINVAL */
#define PGUARD_ERR_PERM             (-1)  /* EPERM */
#define PGUARD_ERR_RANGE            (-34) /* ERANGE */

typedef struct pguard_tick_sample_s {
    uint32_t tick_us;
    uint32_t winner_part;
    uint32_t prio_effective;
    uint32_t flags;          /* Bit 0: critical_used, Bit 1: pi_rescued, Bit 2: aps_throttled, Bit 3: fault_event */
    uint32_t util_permille[PGUARD_MAX_PARTITIONS];
} pguard_tick_sample_t;

typedef struct pguard_part_state_s {
    uint32_t id;
    char     name[PGUARD_NAME_MAX];
    uint32_t budget_pct;
    uint32_t critical_budget_us;
    uint32_t prio_base;
    uint32_t prio_effective;
    uint32_t run_us_window;
    uint32_t crit_us_window;
    uint32_t preemptions;
    uint32_t bankrupt_events;
    uint32_t flags;
    uint16_t run_ring[PGUARD_RING_SLOTS];
    uint16_t crit_ring[PGUARD_RING_SLOTS];
} pguard_part_state_t;

typedef struct pguard_engine_s {
    uint32_t            window_ms;
    uint32_t            window_slots; /* window_ms * 1000 / PGUARD_TICK_STEP_US */
    uint32_t            ring_cursor;
    uint32_t            tick_index;
    uint32_t            tick_us;
    uint32_t            active_scenario; /* 1..5 */
    uint32_t            fault_injected;  /* 1 = active fault stress, 0 = clean baseline / guard active */
    uint32_t            pi_enabled;      /* 1 = QNX MsgSend PI active, 0 = unguarded inversion baseline */
    uint32_t            aps_enabled;     /* 1 = APS floor enforcement active */
    uint32_t            wdog_state;      /* pguard_wdog_state_t */
    uint32_t            wdog_missed_pulses;
    uint32_t            wdog_timeout_us;
    uint32_t            cap_mask;        /* Current process capability mask */
    uint32_t            secpol_dropped;  /* 1 after secpol_transition_type(pguard_run_t) */
    uint32_t            secpol_denials;
    uint32_t            pi_boost_count;
    uint32_t            pi_max_inversion_us;
    uint32_t            shm_zero_copy_ops;
    uint32_t            shm_contention_us;
    pguard_part_state_t parts[PGUARD_MAX_PARTITIONS];
} pguard_engine_t;

/* Core Lifecycle & Validation */
void     pguard_init(pguard_engine_t *eng);
int      pguard_set_budgets(pguard_engine_t *eng, uint32_t window_ms,
                            const uint32_t budgets_pct[PGUARD_MAX_PARTITIONS]);
int      pguard_arm_critical(pguard_engine_t *eng, uint32_t part_id,
                             uint32_t requested_crit_us, uint32_t armed,
                             uint32_t *out_clamped_us);
int      pguard_set_scenario(pguard_engine_t *eng, uint32_t scenario_id, uint32_t fault_injected);

/* Privilege & Security Policy Gate */
void     pguard_drop_init_caps(pguard_engine_t *eng);
int      pguard_check_capability(pguard_engine_t *eng, uint32_t cap_bit);

/* Priority-Inheritance Ceiling Calculation */
uint32_t pguard_compute_pi_ceiling(uint32_t holder_base_prio,
                                   uint32_t waiter_prio,
                                   uint32_t pi_enabled,
                                   uint32_t *out_boosted);

/* Deterministic 100us Microkernel Scheduler Step */
void     pguard_step_tick(pguard_engine_t *eng, pguard_tick_sample_t *out_sample);

/* Watchdog Pulse Processing */
void     pguard_wdog_pulse_event(pguard_engine_t *eng, uint32_t pulse_received);

/* Telemetry & devctl() Dispatcher */
void     pguard_export_telemetry(const pguard_engine_t *eng, pguard_telemetry_t *out);
int      pguard_handle_devctl(pguard_engine_t *eng, uint32_t dcmd, void *data, size_t nbytes);

/* Utility: Critical budget clamp ceiling = 25% of APS window (in us) */
uint32_t pguard_clamp_critical_us(uint32_t window_ms, uint32_t requested_us);

#endif /* PGUARD_CORE_H */
