/*
 * QNX-PartitionGuard — /dev/pguard POSIX Resource Manager devctl() ABI
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Fixed-width C99 ABI structs shared between QNX Neutrino 8.0 /dev/pguard
 * resource manager, client callers via devctl(fd, DCMD_PGUARD_*, ...),
 * and the deterministic host parity harness.
 */

#ifndef PGUARD_DEVCTL_H
#define PGUARD_DEVCTL_H

#include <stdint.h>

#ifdef __QNXNTO__
#include <devctl.h>
#else
/* Host-portable encoding mirroring QNX Neutrino <devctl.h> bit layout */
#define _DCMD_MISC 0x05u
#define PGUARD_DEVCTL_ENCODE(dir, cls, num, sz) \
    (((uint32_t)(dir) << 30) | (((uint32_t)(sz) & 0x3FFFu) << 16) | \
     (((uint32_t)(cls) & 0xFFu) << 8) | ((uint32_t)(num) & 0xFFu))
#define __DION(cls, num)       PGUARD_DEVCTL_ENCODE(0u, (cls), (num), 0u)
#define __DIOF(cls, num, type) PGUARD_DEVCTL_ENCODE(1u, (cls), (num), sizeof(type))
#define __DIOT(cls, num, type) PGUARD_DEVCTL_ENCODE(2u, (cls), (num), sizeof(type))
#define __DIOTF(cls, num, type) PGUARD_DEVCTL_ENCODE(3u, (cls), (num), sizeof(type))
#endif

#define PGUARD_DEVICE_PATH          "/dev/pguard"
#define PGUARD_MAX_PARTITIONS       4u
#define PGUARD_NAME_MAX             24u
#define PGUARD_SECPOL_INIT_TYPE     "pguard_init_t"
#define PGUARD_SECPOL_RUN_TYPE      "pguard_run_t"

/* Watchdog and Fault Codes */
typedef enum pguard_wdog_state_e {
    PGUARD_WDOG_NOMINAL   = 0,
    PGUARD_WDOG_WARN      = 1,
    PGUARD_WDOG_ESCALATED = 2,
    PGUARD_WDOG_FAILSAFE  = 3
} pguard_wdog_state_t;

typedef enum pguard_fault_kind_e {
    PGUARD_FAULT_NONE              = 0,
    PGUARD_FAULT_PI_INVERSION      = 1,
    PGUARD_FAULT_ROGUE_CPU_STORM   = 2,
    PGUARD_FAULT_WDOG_TIMEOUT      = 3,
    PGUARD_FAULT_SECPOL_ESCALATION = 4,
    PGUARD_FAULT_SHMEM_CONTENTION  = 5
} pguard_fault_kind_t;

typedef enum pguard_cap_result_e {
    PGUARD_CAP_ALLOWED = 0,
    PGUARD_CAP_DENIED_EPERM = 1
} pguard_cap_result_t;

/* Per-partition deterministic telemetry snapshot (fixed-width ABI) */
typedef struct pguard_part_telemetry_s {
    uint32_t id;
    char     name[PGUARD_NAME_MAX];
    uint32_t budget_pct;           /* Guaranteed APS floor percentage [1..97], sum == 100 */
    uint32_t critical_budget_us;   /* Clamped critical time allowance per window (us) */
    uint32_t run_us_window;        /* Consumed CPU time in active sliding window (us) */
    uint32_t crit_us_window;       /* Consumed critical time in active sliding window (us) */
    uint32_t util_permille;        /* Utilization in 0.1% units (0..1000) */
    uint32_t prio_base;            /* Base QNX thread priority [1..63] */
    uint32_t prio_effective;       /* Effective priority after QNX MsgSend PI boost */
    uint32_t preemptions;          /* Times throttled by APS budget gate */
    uint32_t bankrupt_events;      /* Critical budget bankruptcy count */
    uint32_t flags;                /* Bit 0: IS_BANKRUPT_NOW, Bit 1: CRITICAL_ARMED, Bit 2: THROTTLED */
} pguard_part_telemetry_t;

#define PGUARD_PFLAG_BANKRUPT_NOW   (1u << 0)
#define PGUARD_PFLAG_CRITICAL_ARMED (1u << 1)
#define PGUARD_PFLAG_THROTTLED      (1u << 2)
#define PGUARD_PFLAG_PI_BOOSTED     (1u << 3)

/* DCMD_PGUARD_GET_TELEMETRY payload */
typedef struct pguard_telemetry_s {
    uint32_t                abi_version;
    uint32_t                window_ms;
    uint32_t                tick_us;
    uint32_t                active_scenario;
    uint32_t                wdog_state;          /* pguard_wdog_state_t */
    uint32_t                secpol_dropped;      /* 1 after secpol_transition_type(pguard_run_t) */
    uint32_t                secpol_denials;      /* Count of blocked capability escalation probes */
    uint32_t                pi_boost_count;      /* Count of QNX MsgSend priority-inheritance rescues */
    uint32_t                pi_max_inversion_us; /* Max observed blocking latency (us) */
    uint32_t                wdog_missed_pulses;  /* Consecutive TimerTimeout misses */
    uint32_t                shm_zero_copy_ops;   /* Successful shm_open_handle ring transfers */
    uint32_t                shm_contention_us;   /* Ring lock wait latency (us) */
    uint32_t                total_budget_pct;    /* Invariant: MUST equal 100 */
    uint32_t                partition_count;
    pguard_part_telemetry_t parts[PGUARD_MAX_PARTITIONS];
} pguard_telemetry_t;

/* DCMD_PGUARD_SET_BUDGETS payload */
typedef struct pguard_budget_cmd_s {
    uint32_t window_ms;                         /* Clamped [10..100] ms */
    uint32_t budgets_pct[PGUARD_MAX_PARTITIONS];/* Must sum to exactly 100, each >= 1 */
} pguard_budget_cmd_t;

/* DCMD_PGUARD_INJECT_FAULT payload */
typedef struct pguard_fault_cmd_s {
    uint32_t fault_kind;    /* pguard_fault_kind_t */
    uint32_t target_part;   /* Partition index [0..3] */
    uint32_t enable;        /* 1 = inject fault, 0 = clear fault */
    uint32_t severity_us;   /* Optional duration/load parameter in microseconds */
} pguard_fault_cmd_t;

/* DCMD_PGUARD_ARM_CRITICAL payload (bidirectional) */
typedef struct pguard_critical_cmd_s {
    uint32_t part_id;
    uint32_t critical_budget_us; /* Requested critical allowance (clamped to <= window*25%) */
    uint32_t armed;              /* 1 = arm critical thread tagging */
    uint32_t clamped_us;         /* Output: actual kernel-accepted critical budget (us) */
} pguard_critical_cmd_t;

/* QNX 8.0 /dev/pguard io_devctl command codes */
#define DCMD_PGUARD_GET_TELEMETRY __DIOF (_DCMD_MISC, 0x41u, pguard_telemetry_t)
#define DCMD_PGUARD_SET_BUDGETS   __DIOT (_DCMD_MISC, 0x42u, pguard_budget_cmd_t)
#define DCMD_PGUARD_INJECT_FAULT  __DIOT (_DCMD_MISC, 0x43u, pguard_fault_cmd_t)
#define DCMD_PGUARD_ARM_CRITICAL  __DIOTF(_DCMD_MISC, 0x44u, pguard_critical_cmd_t)
#define DCMD_PGUARD_RESET_STATS   __DION (_DCMD_MISC, 0x45u)

#endif /* PGUARD_DEVCTL_H */
