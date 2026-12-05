/*
 * QNX-PartitionGuard — QNX Neutrino 8.0 APS Kernel, Pulse Watchdog & Shmem Bridge
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Implements direct QNX Neutrino 8.0 microkernel interfaces:
 *   - <sys/sched_aps.h>: SCHED_APS_QUERY_PARMS, SCHED_APS_LOOKUP,
 *     SCHED_APS_QUERY_PARTITION, SCHED_APS_QUERY_PARTITION_STATS,
 *     SCHED_APS_MODIFY_PARTITION, SCHED_APS_ADD_SECURITY, SCHED_APS_OVERALL_STATS
 *   - <sys/neutrino.h>: ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE),
 *     ConnectAttach, MsgSendPulse, MsgReceivePulse,
 *     TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, ...)
 *   - <sys/mman.h>: shm_create_handle / shm_open_handle zero-copy typed ring
 *
 * Guarded cleanly with #ifdef __QNXNTO__ so host builds link the identical
 * deterministic C99 bridge API without external QNX SDK headers.
 */

#include "pguard_core.h"
#include <stdio.h>
#include <string.h>

#ifdef __QNXNTO__
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sys/mman.h>
#include <sys/neutrino.h>
#include <sys/sched_aps.h>
#include <time.h>
typedef pid_t pguard_pid_t;
#else
typedef int32_t pguard_pid_t;
#endif

#ifndef _PULSE_CODE_MINAVAIL
#define _PULSE_CODE_MINAVAIL 0
#endif
#define PGUARD_PULSE_CODE_HEARTBEAT (_PULSE_CODE_MINAVAIL + 1)
#define PGUARD_SHM_RING_BYTES       4096u

typedef struct pguard_aps_bridge_s {
    int      wdog_chid;
    int      wdog_coid;
    int      shm_fd;
    void    *shm_ring_ptr;
    uint32_t aps_locked;
    uint32_t cycles_per_ms;
    int32_t  qnx_part_ids[PGUARD_MAX_PARTITIONS];
} pguard_aps_bridge_t;

int pguard_aps_bridge_init(pguard_aps_bridge_t *br, pguard_engine_t *eng);
int pguard_aps_apply_budgets(pguard_aps_bridge_t *br, const pguard_engine_t *eng);
int pguard_aps_lock_security(pguard_aps_bridge_t *br);
int pguard_aps_poll_kernel_stats(pguard_aps_bridge_t *br, pguard_engine_t *eng);
int pguard_wdog_send_heartbeat(const pguard_aps_bridge_t *br, uint32_t seq);
int pguard_wdog_wait_pulse(const pguard_aps_bridge_t *br, uint64_t timeout_ns, pguard_engine_t *eng);
int pguard_shm_create_ring(pguard_aps_bridge_t *br, pguard_pid_t consumer_pid, void *out_handle);
int pguard_shm_attach_ring(uint64_t handle, void **out_ptr);

#ifdef __QNXNTO__

int pguard_aps_bridge_init(pguard_aps_bridge_t *br, pguard_engine_t *eng) {
    sched_aps_query_parms_t parms;
    uint32_t i = 0u;

    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    memset(br, 0, sizeof(*br));
    br->wdog_chid = -1;
    br->wdog_coid = -1;
    br->shm_fd = -1;

    /* 1. Query QNX 8.0 APS kernel parameters */
    APS_INIT_DATA(&parms);
    if (SchedCtl(SCHED_APS_QUERY_PARMS, &parms, sizeof(parms)) != EOK) {
        return -errno;
    }
    br->cycles_per_ms = (uint32_t)parms.cycles_per_ms;
    if (parms.windowsize_ms >= PGUARD_WINDOW_MIN_MS &&
        parms.windowsize_ms <= PGUARD_WINDOW_MAX_MS) {
        eng->window_ms = parms.windowsize_ms;
        eng->window_slots = (eng->window_ms * 1000u) / PGUARD_TICK_STEP_US;
    }

    /* 2. Lookup each managed partition by name */
    for (i = 0u; i < PGUARD_MAX_PARTITIONS; ++i) {
        sched_aps_lookup_parms lookup;
        APS_INIT_DATA(&lookup);
        lookup.name = eng->parts[i].name;
        if (SchedCtl(SCHED_APS_LOOKUP, &lookup, sizeof(lookup)) == EOK) {
            br->qnx_part_ids[i] = lookup.id;
        } else {
            br->qnx_part_ids[i] = (int32_t)i;
        }
    }

    /* 3. Create fixed-priority private watchdog channel (immune to client prio drift) */
    br->wdog_chid = ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE);
    if (br->wdog_chid < 0) {
        return -errno;
    }
    br->wdog_coid = ConnectAttach(0, 0, br->wdog_chid, _NTO_SIDE_CHANNEL, 0);
    if (br->wdog_coid < 0) {
        return -errno;
    }
    return PGUARD_OK;
}

int pguard_aps_apply_budgets(pguard_aps_bridge_t *br, const pguard_engine_t *eng) {
    uint32_t i = 0u;
    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    for (i = 0u; i < PGUARD_MAX_PARTITIONS; ++i) {
        sched_aps_modify_parms mod;
        APS_INIT_DATA(&mod);
        mod.id = br->qnx_part_ids[i];
        mod.new_budget_percent = (int16_t)eng->parts[i].budget_pct;
        mod.new_critical_budget_ms = (int16_t)(eng->parts[i].critical_budget_us / 1000u);
        if (SchedCtl(SCHED_APS_MODIFY_PARTITION, &mod, sizeof(mod)) != EOK) {
            return -errno;
        }
    }
    return PGUARD_OK;
}

int pguard_aps_lock_security(pguard_aps_bridge_t *br) {
    sched_aps_security_parms sec;
    if (br == NULL) {
        return PGUARD_ERR_INVAL;
    }
    /* Lock partition tree and disallow zero-budget starvation attacks before secpol drop */
    APS_INIT_DATA(&sec);
    sec.sec_flags = SCHED_APS_SEC_ROOT0_OVERALL |
                    SCHED_APS_SEC_NONZERO_BUDGETS |
                    SCHED_APS_SEC_PARENT_MODIFIES |
                    SCHED_APS_SEC_LOCK_PARTITIONS;
    if (SchedCtl(SCHED_APS_ADD_SECURITY, &sec, sizeof(sec)) != EOK) {
        return -errno;
    }
    br->aps_locked = 1u;
    return PGUARD_OK;
}

int pguard_aps_poll_kernel_stats(pguard_aps_bridge_t *br, pguard_engine_t *eng) {
    sched_aps_overall_stats overall;
    uint32_t i = 0u;

    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }

    APS_INIT_DATA(&overall);
    if (SchedCtl(SCHED_APS_OVERALL_STATS, &overall, sizeof(overall)) != EOK) {
        return -errno;
    }

    for (i = 0u; i < PGUARD_MAX_PARTITIONS; ++i) {
        sched_aps_partition_info qinfo;
        sched_aps_partition_stats qstats;

        APS_INIT_DATA(&qinfo);
        qinfo.id = br->qnx_part_ids[i];
        if (SchedCtl(SCHED_APS_QUERY_PARTITION, &qinfo, sizeof(qinfo)) == EOK) {
            eng->parts[i].budget_pct = (uint32_t)qinfo.budget_percent;
            eng->parts[i].critical_budget_us = (uint32_t)qinfo.critical_budget_ms * 1000u;
        }

        APS_INIT_DATA(&qstats);
        qstats.id = br->qnx_part_ids[i];
        if (SchedCtl(SCHED_APS_QUERY_PARTITION_STATS, &qstats, sizeof(qstats)) == EOK &&
            br->cycles_per_ms > 0u) {
            uint64_t cycles_per_us = (uint64_t)br->cycles_per_ms / 1000u;
            if (cycles_per_us == 0u) {
                cycles_per_us = 1u;
            }
            eng->parts[i].run_us_window = (uint32_t)(qstats.run_time_cycles / cycles_per_us);
            eng->parts[i].crit_us_window = (uint32_t)(qstats.critical_time_cycles / cycles_per_us);
            if ((qstats.stats_flags & SCHED_APS_PSTATS_IS_BANKRUPT_NOW) != 0u) {
                eng->parts[i].flags |= PGUARD_PFLAG_BANKRUPT_NOW;
                eng->parts[i].bankrupt_events += 1u;
            } else {
                eng->parts[i].flags &= ~PGUARD_PFLAG_BANKRUPT_NOW;
            }
        }
    }
    return PGUARD_OK;
}

int pguard_wdog_send_heartbeat(const pguard_aps_bridge_t *br, uint32_t seq) {
    if (br == NULL || br->wdog_coid < 0) {
        return PGUARD_ERR_INVAL;
    }
    if (MsgSendPulse(br->wdog_coid, -1, PGUARD_PULSE_CODE_HEARTBEAT, (int)seq) != 0) {
        return -errno;
    }
    return PGUARD_OK;
}

int pguard_wdog_wait_pulse(const pguard_aps_bridge_t *br, uint64_t timeout_ns, pguard_engine_t *eng) {
    struct _pulse pulse;
    int rcvid = -1;

    if (br == NULL || eng == NULL || br->wdog_chid < 0) {
        return PGUARD_ERR_INVAL;
    }
    if (TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, NULL, &timeout_ns, NULL) == -1) {
        return -errno;
    }
    rcvid = MsgReceivePulse(br->wdog_chid, &pulse, sizeof(pulse), NULL);
    if (rcvid == 0 && pulse.code == PGUARD_PULSE_CODE_HEARTBEAT) {
        pguard_wdog_pulse_event(eng, 1u);
        return PGUARD_OK;
    }
    /* Timeout or invalid pulse -> deterministic escalation */
    pguard_wdog_pulse_event(eng, 0u);
    return (errno == ETIMEDOUT) ? -ETIMEDOUT : PGUARD_ERR_INVAL;
}

int pguard_shm_create_ring(pguard_aps_bridge_t *br, pguard_pid_t consumer_pid, void *out_handle) {
    shm_handle_t handle = 0;
    if (br == NULL || out_handle == NULL) {
        return PGUARD_ERR_INVAL;
    }
    br->shm_fd = shm_open(SHM_ANON, O_RDWR | O_CREAT, 0600);
    if (br->shm_fd < 0) {
        return -errno;
    }
    if (ftruncate(br->shm_fd, (off_t)PGUARD_SHM_RING_BYTES) != 0) {
        return -errno;
    }
    br->shm_ring_ptr = mmap(NULL, PGUARD_SHM_RING_BYTES,
                            PROT_READ | PROT_WRITE, MAP_SHARED, br->shm_fd, 0);
    if (br->shm_ring_ptr == MAP_FAILED) {
        br->shm_ring_ptr = NULL;
        return -errno;
    }
    /* QNX 8.0 typed zero-copy shared memory handle (immune to /dev/shmem spoofing) */
    if (shm_create_handle(br->shm_fd, consumer_pid, O_RDWR, &handle, 0) != 0) {
        return -errno;
    }
    memcpy(out_handle, &handle, sizeof(handle));
    return PGUARD_OK;
}

int pguard_shm_attach_ring(uint64_t handle, void **out_ptr) {
    int cfd = -1;
    void *ptr = NULL;
    if (out_ptr == NULL) {
        return PGUARD_ERR_INVAL;
    }
    cfd = shm_open_handle((shm_handle_t)handle, O_RDWR);
    if (cfd < 0) {
        return -errno;
    }
    ptr = mmap(NULL, PGUARD_SHM_RING_BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, cfd, 0);
    close(cfd);
    if (ptr == MAP_FAILED) {
        return -errno;
    }
    *out_ptr = ptr;
    return PGUARD_OK;
}

#else /* Deterministic Host Bridge (non-QNX host build for verification & CI) */

int pguard_aps_bridge_init(pguard_aps_bridge_t *br, pguard_engine_t *eng) {
    uint32_t i = 0u;
    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    memset(br, 0, sizeof(*br));
    br->wdog_chid = 1;
    br->wdog_coid = 1;
    br->shm_fd = 3;
    br->cycles_per_ms = 2400000u;
    for (i = 0u; i < PGUARD_MAX_PARTITIONS; ++i) {
        br->qnx_part_ids[i] = (int32_t)i;
    }
    return PGUARD_OK;
}

int pguard_aps_apply_budgets(pguard_aps_bridge_t *br, const pguard_engine_t *eng) {
    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    return (br->aps_locked != 0u) ? PGUARD_ERR_PERM : PGUARD_OK;
}

int pguard_aps_lock_security(pguard_aps_bridge_t *br) {
    if (br == NULL) {
        return PGUARD_ERR_INVAL;
    }
    br->aps_locked = 1u;
    return PGUARD_OK;
}

int pguard_aps_poll_kernel_stats(pguard_aps_bridge_t *br, pguard_engine_t *eng) {
    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    pguard_step_tick(eng, NULL);
    return PGUARD_OK;
}

int pguard_wdog_send_heartbeat(const pguard_aps_bridge_t *br, uint32_t seq) {
    (void)seq;
    return (br != NULL && br->wdog_coid >= 0) ? PGUARD_OK : PGUARD_ERR_INVAL;
}

int pguard_wdog_wait_pulse(const pguard_aps_bridge_t *br, uint64_t timeout_ns, pguard_engine_t *eng) {
    (void)timeout_ns;
    if (br == NULL || eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    pguard_wdog_pulse_event(eng, 1u);
    return PGUARD_OK;
}

int pguard_shm_create_ring(pguard_aps_bridge_t *br, pguard_pid_t consumer_pid, void *out_handle) {
    uint64_t synthetic_handle = 0x514E583800000000ULL | (uint32_t)consumer_pid;
    if (br == NULL || out_handle == NULL) {
        return PGUARD_ERR_INVAL;
    }
    memcpy(out_handle, &synthetic_handle, sizeof(synthetic_handle));
    return PGUARD_OK;
}

int pguard_shm_attach_ring(uint64_t handle, void **out_ptr) {
    if (out_ptr == NULL || handle == 0u) {
        return PGUARD_ERR_INVAL;
    }
    *out_ptr = (void *)(uintptr_t)handle;
    return PGUARD_OK;
}

#endif /* __QNXNTO__ */
