/*
 * QNX-PartitionGuard — Deterministic C99 Microkernel Core Engine
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Strict C99 / C11 portable, zero dynamic memory allocation, O(1) sliding-window
 * APS accounting via circular tick rings. Designed for bit-exact parity between
 * QNX Neutrino 8.0 /dev/pguard, host native C CLI, and the Web Oscilloscope.
 */

#include "pguard_core.h"
#include <string.h>

static const char *const k_default_names[PGUARD_MAX_PARTITIONS] = {
    "safety_ctrl",
    "perception",
    "telemetry_io",
    "rogue_infotain"
};

static const uint32_t k_default_budgets[PGUARD_MAX_PARTITIONS] = {
    45u, 25u, 15u, 15u
};

static const uint32_t k_default_prios[PGUARD_MAX_PARTITIONS] = {
    52u, 34u, 22u, 14u
};

static void pguard_copy_name(char dst[PGUARD_NAME_MAX], const char *src) {
    size_t i = 0u;
    for (; i + 1u < PGUARD_NAME_MAX && src[i] != '\0'; ++i) {
        dst[i] = src[i];
    }
    dst[i] = '\0';
}

uint32_t pguard_clamp_critical_us(uint32_t window_ms, uint32_t requested_us) {
    uint32_t window_us = window_ms * 1000u;
    /* QNX safety bound: critical allowance never exceeds 25% of APS window */
    uint32_t max_crit_us = window_us / 4u;
    if (requested_us > max_crit_us) {
        return max_crit_us;
    }
    return requested_us;
}

static void pguard_reset_rings(pguard_engine_t *eng) {
    uint32_t p = 0u;
    eng->ring_cursor = 0u;
    eng->tick_index = 0u;
    eng->tick_us = 0u;
    eng->wdog_state = (uint32_t)PGUARD_WDOG_NOMINAL;
    eng->wdog_missed_pulses = 0u;
    eng->secpol_denials = 0u;
    eng->pi_boost_count = 0u;
    eng->pi_max_inversion_us = 0u;
    eng->shm_zero_copy_ops = 0u;
    eng->shm_contention_us = 0u;

    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        pguard_part_state_t *ps = &eng->parts[p];
        ps->run_us_window = 0u;
        ps->crit_us_window = 0u;
        ps->preemptions = 0u;
        ps->bankrupt_events = 0u;
        ps->prio_effective = ps->prio_base;
        ps->flags &= ~(PGUARD_PFLAG_BANKRUPT_NOW | PGUARD_PFLAG_THROTTLED | PGUARD_PFLAG_PI_BOOSTED);
        memset(ps->run_ring, 0, sizeof(ps->run_ring));
        memset(ps->crit_ring, 0, sizeof(ps->crit_ring));
    }
}

void pguard_init(pguard_engine_t *eng) {
    uint32_t p = 0u;
    if (eng == NULL) {
        return;
    }
    memset(eng, 0, sizeof(*eng));
    eng->window_ms = PGUARD_DEFAULT_WINDOW_MS;
    eng->window_slots = (eng->window_ms * 1000u) / PGUARD_TICK_STEP_US;
    eng->active_scenario = 1u;
    eng->fault_injected = 0u;
    eng->pi_enabled = 1u;
    eng->aps_enabled = 1u;
    eng->wdog_timeout_us = 2000u;

    /* Initial startup abilities (pguard_init_t) BEFORE secpol_transition_type() */
    eng->cap_mask = PGUARD_CAP_PATHSPACE | PGUARD_CAP_APS_ROOT |
                    PGUARD_CAP_CHANNEL_CREATE | PGUARD_CAP_SHM_HANDLE |
                    PGUARD_CAP_APS_QUERY;
    eng->secpol_dropped = 0u;

    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        pguard_part_state_t *ps = &eng->parts[p];
        ps->id = p;
        pguard_copy_name(ps->name, k_default_names[p]);
        ps->budget_pct = k_default_budgets[p];
        ps->prio_base = k_default_prios[p];
        ps->prio_effective = k_default_prios[p];
        ps->critical_budget_us = (p == PGUARD_PART_SAFETY_CTRL)
            ? pguard_clamp_critical_us(eng->window_ms, 2000u)
            : 0u;
        ps->flags = (p == PGUARD_PART_SAFETY_CTRL) ? PGUARD_PFLAG_CRITICAL_ARMED : 0u;
    }
}

void pguard_drop_init_caps(pguard_engine_t *eng) {
    if (eng == NULL) {
        return;
    }
    /* Mirrors secpol_transition_type(NULL, "pguard_run_t", 0):
     * Permanently drops PATHSPACE and APS_ROOT after /dev/pguard bind + APS lock.
     */
    eng->cap_mask &= ~(PGUARD_CAP_PATHSPACE | PGUARD_CAP_APS_ROOT | PGUARD_CAP_MEM_PHYS);
    eng->secpol_dropped = 1u;
}

int pguard_check_capability(pguard_engine_t *eng, uint32_t cap_bit) {
    if (eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    if ((eng->cap_mask & cap_bit) == cap_bit && cap_bit != 0u) {
        return PGUARD_OK;
    }
    eng->secpol_denials += 1u;
    return PGUARD_ERR_PERM;
}

int pguard_set_budgets(pguard_engine_t *eng, uint32_t window_ms,
                       const uint32_t budgets_pct[PGUARD_MAX_PARTITIONS]) {
    uint32_t sum = 0u;
    uint32_t p = 0u;

    if (eng == NULL || budgets_pct == NULL) {
        return PGUARD_ERR_INVAL;
    }
    if (window_ms < PGUARD_WINDOW_MIN_MS || window_ms > PGUARD_WINDOW_MAX_MS) {
        return PGUARD_ERR_RANGE;
    }
    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        if (budgets_pct[p] < 1u || budgets_pct[p] > 97u) {
            return PGUARD_ERR_INVAL;
        }
        sum += budgets_pct[p];
    }
    /* QNX APS strict conservation invariant: partition budgets MUST sum to 100% */
    if (sum != 100u) {
        return PGUARD_ERR_INVAL;
    }

    eng->window_ms = window_ms;
    eng->window_slots = (window_ms * 1000u) / PGUARD_TICK_STEP_US;
    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        eng->parts[p].budget_pct = budgets_pct[p];
        eng->parts[p].critical_budget_us =
            pguard_clamp_critical_us(window_ms, eng->parts[p].critical_budget_us);
    }
    pguard_reset_rings(eng);
    return PGUARD_OK;
}

int pguard_arm_critical(pguard_engine_t *eng, uint32_t part_id,
                        uint32_t requested_crit_us, uint32_t armed,
                        uint32_t *out_clamped_us) {
    uint32_t clamped = 0u;
    if (eng == NULL || part_id >= PGUARD_MAX_PARTITIONS) {
        return PGUARD_ERR_INVAL;
    }
    clamped = pguard_clamp_critical_us(eng->window_ms, requested_crit_us);
    eng->parts[part_id].critical_budget_us = clamped;
    if (armed != 0u && clamped > 0u) {
        eng->parts[part_id].flags |= PGUARD_PFLAG_CRITICAL_ARMED;
    } else {
        eng->parts[part_id].flags &= ~PGUARD_PFLAG_CRITICAL_ARMED;
    }
    if (out_clamped_us != NULL) {
        *out_clamped_us = clamped;
    }
    return PGUARD_OK;
}

int pguard_set_scenario(pguard_engine_t *eng, uint32_t scenario_id, uint32_t fault_injected) {
    if (eng == NULL || scenario_id < 1u || scenario_id > 5u) {
        return PGUARD_ERR_INVAL;
    }
    eng->active_scenario = scenario_id;
    eng->fault_injected = (fault_injected != 0u) ? 1u : 0u;
    eng->pi_enabled = (scenario_id == 1u && eng->fault_injected != 0u) ? 0u : 1u;
    eng->aps_enabled = 1u;

    /* Ensure post-init capability drop is active in normal runtime */
    pguard_drop_init_caps(eng);
    pguard_reset_rings(eng);
    return PGUARD_OK;
}

uint32_t pguard_compute_pi_ceiling(uint32_t holder_base_prio,
                                   uint32_t waiter_prio,
                                   uint32_t pi_enabled,
                                   uint32_t *out_boosted) {
    if (out_boosted != NULL) {
        *out_boosted = 0u;
    }
    if (pi_enabled != 0u && waiter_prio > holder_base_prio) {
        if (out_boosted != NULL) {
            *out_boosted = 1u;
        }
        return waiter_prio;
    }
    return holder_base_prio;
}

void pguard_wdog_pulse_event(pguard_engine_t *eng, uint32_t pulse_received) {
    if (eng == NULL) {
        return;
    }
    if (pulse_received != 0u) {
        eng->wdog_missed_pulses = 0u;
        eng->wdog_state = (uint32_t)PGUARD_WDOG_NOMINAL;
        return;
    }
    eng->wdog_missed_pulses += 1u;
    if (eng->wdog_missed_pulses == 1u) {
        eng->wdog_state = (uint32_t)PGUARD_WDOG_WARN;
    } else if (eng->wdog_missed_pulses == 2u) {
        eng->wdog_state = (uint32_t)PGUARD_WDOG_ESCALATED;
        /* Arm emergency critical budget on safety_ctrl */
        (void)pguard_arm_critical(eng, PGUARD_PART_SAFETY_CTRL, 3000u, 1u, NULL);
    } else {
        eng->wdog_state = (uint32_t)PGUARD_WDOG_FAILSAFE;
    }
}

static void pguard_build_demands(const pguard_engine_t *eng,
                                 uint32_t tick,
                                 uint32_t demand[PGUARD_MAX_PARTITIONS],
                                 uint32_t *out_pi_contention,
                                 uint32_t *out_crit_request) {
    uint32_t phase = tick % 20u;
    demand[0] = 0u;
    demand[1] = 0u;
    demand[2] = 0u;
    demand[3] = 0u;
    *out_pi_contention = 0u;
    *out_crit_request = 0u;

    switch (eng->active_scenario) {
        case 1u: /* Priority Inversion -> QNX MsgSend PI Rescue */
            /* telemetry_io holds actuator lock during phase 3..11;
             * safety_ctrl blocks waiting on MsgSend; perception runs medium burst */
            demand[PGUARD_PART_SAFETY_CTRL] = (phase < 8u || phase >= 12u) ? 1u : 0u;
            demand[PGUARD_PART_PERCEPTION]  = (phase >= 2u && phase <= 14u) ? 1u : 0u;
            demand[PGUARD_PART_TELEMETRY_IO]= (phase >= 3u && phase <= 11u) ? 1u : 0u;
            demand[PGUARD_PART_ROGUE_INFOTAIN] = (phase >= 15u) ? 1u : 0u;
            if (phase >= 4u && phase <= 10u) {
                *out_pi_contention = 1u;
            }
            break;

        case 2u: /* Rogue Partition 100% CPU Storm -> APS Sliding-Window Containment */
            demand[PGUARD_PART_SAFETY_CTRL]    = (phase < ((eng->fault_injected != 0u) ? 13u : 10u)) ? 1u : 0u;
            demand[PGUARD_PART_PERCEPTION]     = (phase >= 4u && phase < 14u) ? 1u : 0u;
            demand[PGUARD_PART_TELEMETRY_IO]   = (phase >= 10u && phase < 16u) ? 1u : 0u;
            demand[PGUARD_PART_ROGUE_INFOTAIN] = 1u; /* 100% relentless CPU storm */
            if (phase == 8u || phase == 9u || (eng->fault_injected != 0u && phase < 13u)) {
                *out_crit_request = 1u;
            }
            break;

        case 3u: /* /dev/pguard io_devctl Watchdog Pulse Timeout & Fail-Safe Escalation */
            demand[PGUARD_PART_SAFETY_CTRL]    = (phase < 10u) ? 1u : 0u;
            demand[PGUARD_PART_PERCEPTION]     = (phase >= 5u && phase < 13u) ? 1u : 0u;
            demand[PGUARD_PART_TELEMETRY_IO]   = (phase % 4u == 0u) ? 1u : 0u;
            demand[PGUARD_PART_ROGUE_INFOTAIN] = (eng->wdog_state == (uint32_t)PGUARD_WDOG_FAILSAFE) ? 0u : 1u;
            if (eng->wdog_state >= (uint32_t)PGUARD_WDOG_ESCALATED && phase < 12u) {
                *out_crit_request = 1u;
            }
            break;

        case 4u: /* .secpol Least-Privilege Capability Escalation Probe */
            demand[PGUARD_PART_SAFETY_CTRL]    = (phase < 9u) ? 1u : 0u;
            demand[PGUARD_PART_PERCEPTION]     = (phase >= 6u && phase < 13u) ? 1u : 0u;
            demand[PGUARD_PART_TELEMETRY_IO]   = (phase % 3u == 0u) ? 1u : 0u;
            demand[PGUARD_PART_ROGUE_INFOTAIN] = (phase >= 2u) ? 1u : 0u;
            break;

        case 5u: /* Zero-Copy Shared-Memory (shm_open_handle) Ring Contention */
        default:
            demand[PGUARD_PART_SAFETY_CTRL]    = (phase < 9u || phase == 16u) ? 1u : 0u;
            demand[PGUARD_PART_PERCEPTION]     = (phase < 15u) ? 1u : 0u;
            demand[PGUARD_PART_TELEMETRY_IO]   = (phase % 2u == 0u) ? 1u : 0u;
            demand[PGUARD_PART_ROGUE_INFOTAIN] = (eng->fault_injected != 0u) ? 1u : ((phase >= 14u) ? 1u : 0u);
            if (eng->fault_injected != 0u && phase >= 6u && phase <= 11u) {
                *out_pi_contention = 1u;
                *out_crit_request = 1u;
            }
            break;
    }
}

void pguard_step_tick(pguard_engine_t *eng, pguard_tick_sample_t *out_sample) {
    uint32_t demand[PGUARD_MAX_PARTITIONS];
    uint32_t pi_contention = 0u;
    uint32_t crit_request = 0u;
    uint32_t window_us = 0u;
    uint32_t p = 0u;
    uint32_t winner = PGUARD_PART_SAFETY_CTRL;
    uint32_t best_prio = 0u;
    uint32_t found_winner = 0u;
    uint32_t used_critical = 0u;
    uint32_t sample_flags = 0u;
    uint32_t slot = 0u;

    if (eng == NULL) {
        return;
    }

    window_us = eng->window_ms * 1000u;
    slot = eng->ring_cursor;

    /* 1. Evict expired slot from circular sliding window in O(1) */
    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        pguard_part_state_t *ps = &eng->parts[p];
        ps->run_us_window -= (uint32_t)ps->run_ring[slot];
        ps->crit_us_window -= (uint32_t)ps->crit_ring[slot];
        ps->run_ring[slot] = 0u;
        ps->crit_ring[slot] = 0u;
        ps->prio_effective = ps->prio_base;
        ps->flags &= ~(PGUARD_PFLAG_THROTTLED | PGUARD_PFLAG_PI_BOOSTED);
    }

    /* 2. Scenario side-effects (watchdog pulses, secpol probes, shm ops) */
    if (eng->active_scenario == 3u && (eng->tick_index % 20u == 19u)) {
        uint32_t pulse_cycle = (eng->tick_index / 20u) % 6u;
        uint32_t pulse_ok = (eng->fault_injected != 0u) ? 0u : ((pulse_cycle == 0u || pulse_cycle == 5u) ? 1u : 0u);
        pguard_wdog_pulse_event(eng, pulse_ok);
        if (pulse_ok == 0u) {
            sample_flags |= (1u << 3);
        }
    }
    if (eng->active_scenario == 4u) {
        uint32_t probe_period = (eng->fault_injected != 0u) ? 2u : 5u;
        if ((eng->tick_index % probe_period) == 0u) {
            uint32_t probe_cap = ((eng->tick_index / probe_period) % 3u == 0u)
                ? PGUARD_CAP_PATHSPACE
                : (((eng->tick_index / probe_period) % 3u == 1u)
                    ? PGUARD_CAP_APS_ROOT
                    : PGUARD_CAP_MEM_PHYS);
            if (pguard_check_capability(eng, probe_cap) != PGUARD_OK) {
                sample_flags |= (1u << 3);
            }
        }
    }

    /* 3. Determine ready partition demands & Priority Inheritance elevation */
    pguard_build_demands(eng, eng->tick_index, demand, &pi_contention, &crit_request);

    if (pi_contention != 0u) {
        uint32_t boosted = 0u;
        uint32_t eff = pguard_compute_pi_ceiling(
            eng->parts[PGUARD_PART_TELEMETRY_IO].prio_base,
            eng->parts[PGUARD_PART_SAFETY_CTRL].prio_base,
            eng->pi_enabled,
            &boosted);
        eng->parts[PGUARD_PART_TELEMETRY_IO].prio_effective = eff;
        if (boosted != 0u) {
            eng->parts[PGUARD_PART_TELEMETRY_IO].flags |= PGUARD_PFLAG_PI_BOOSTED;
            eng->pi_boost_count += 1u;
            if (eng->pi_max_inversion_us < 18u) {
                eng->pi_max_inversion_us = 18u;
            }
            sample_flags |= (1u << 1);
            /* safety_ctrl is MsgSend-blocked waiting on telemetry_io lock release */
            demand[PGUARD_PART_SAFETY_CTRL] = 0u;
        } else {
            /* Priority inversion active: safety_ctrl blocked while perception preempts telemetry_io */
            demand[PGUARD_PART_SAFETY_CTRL] = 0u;
            eng->pi_max_inversion_us = 840u;
            sample_flags |= (1u << 3);
        }
    }

    /* 4. APS Budget-Gated Priority Selection (pass 1: within guaranteed budget OR armed critical thread) */
    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        pguard_part_state_t *ps = &eng->parts[p];
        uint32_t budget_us = (window_us * ps->budget_pct) / 100u;
        uint32_t within_budget = (eng->aps_enabled == 0u || ps->run_us_window < budget_us) ? 1u : 0u;
        uint32_t can_use_crit = 0u;

        if (demand[p] == 0u) {
            continue;
        }
        if (within_budget == 0u && crit_request != 0u && p == PGUARD_PART_SAFETY_CTRL &&
            (ps->flags & PGUARD_PFLAG_CRITICAL_ARMED) != 0u) {
            if (ps->crit_us_window + PGUARD_TICK_STEP_US <= ps->critical_budget_us) {
                can_use_crit = 1u;
            } else {
                /* Critical budget exhausted -> QNX SCHED_APS_PSTATS_IS_BANKRUPT_NOW */
                ps->flags |= PGUARD_PFLAG_BANKRUPT_NOW;
                ps->bankrupt_events += 1u;
                sample_flags |= (1u << 3);
            }
        }

        if (within_budget != 0u || can_use_crit != 0u) {
            if (found_winner == 0u || ps->prio_effective > best_prio) {
                winner = p;
                best_prio = ps->prio_effective;
                found_winner = 1u;
                used_critical = can_use_crit;
            }
        } else {
            ps->flags |= PGUARD_PFLAG_THROTTLED;
            ps->preemptions += 1u;
            sample_flags |= (1u << 2);
        }
    }
    if (used_critical != 0u) {
        sample_flags |= (1u << 0);
    }

    /* 5. Pass 2: APS free-time redistribution (work-conserving when no under-budget thread ready) */
    if (found_winner == 0u) {
        for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
            pguard_part_state_t *ps = &eng->parts[p];
            if (demand[p] != 0u && (found_winner == 0u || ps->prio_effective > best_prio)) {
                winner = p;
                best_prio = ps->prio_effective;
                found_winner = 1u;
            }
        }
    }

    /* 7. Charge execution tick to winning partition */
    if (found_winner != 0u) {
        pguard_part_state_t *win = &eng->parts[winner];
        win->run_ring[slot] = (uint16_t)PGUARD_TICK_STEP_US;
        win->run_us_window += PGUARD_TICK_STEP_US;
        if (used_critical != 0u) {
            win->crit_ring[slot] = (uint16_t)PGUARD_TICK_STEP_US;
            win->crit_us_window += PGUARD_TICK_STEP_US;
        }
        /* Clear transient bankruptcy flag once critical window recovers */
        if (win->crit_us_window < win->critical_budget_us) {
            win->flags &= ~PGUARD_PFLAG_BANKRUPT_NOW;
        }
    }

    /* 8. Scenario 5 zero-copy shm_open_handle ring throughput & contention accounting */
    if (eng->active_scenario == 5u) {
        if (winner == PGUARD_PART_PERCEPTION || winner == PGUARD_PART_SAFETY_CTRL ||
            winner == PGUARD_PART_TELEMETRY_IO) {
            eng->shm_zero_copy_ops += (eng->fault_injected != 0u) ? 2u : 4u;
        }
        eng->shm_contention_us = (eng->fault_injected != 0u) ? 164u : 12u;
    }

    /* 9. Advance ring cursor and microsecond clock */
    eng->ring_cursor = (eng->ring_cursor + 1u) % eng->window_slots;
    eng->tick_index += 1u;
    eng->tick_us = eng->tick_index * PGUARD_TICK_STEP_US;

    if (out_sample != NULL) {
        out_sample->tick_us = eng->tick_us;
        out_sample->winner_part = winner;
        out_sample->prio_effective = eng->parts[winner].prio_effective;
        out_sample->flags = sample_flags;
        for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
            out_sample->util_permille[p] = (eng->parts[p].run_us_window * 1000u) / window_us;
        }
    }
}

void pguard_export_telemetry(const pguard_engine_t *eng, pguard_telemetry_t *out) {
    uint32_t p = 0u;
    uint32_t total_pct = 0u;
    uint32_t window_us = 0u;

    if (eng == NULL || out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    window_us = eng->window_ms * 1000u;

    out->abi_version = PGUARD_ABI_VERSION;
    out->window_ms = eng->window_ms;
    out->tick_us = eng->tick_us;
    out->active_scenario = eng->active_scenario;
    out->wdog_state = eng->wdog_state;
    out->secpol_dropped = eng->secpol_dropped;
    out->secpol_denials = eng->secpol_denials;
    out->pi_boost_count = eng->pi_boost_count;
    out->pi_max_inversion_us = eng->pi_max_inversion_us;
    out->wdog_missed_pulses = eng->wdog_missed_pulses;
    out->shm_zero_copy_ops = eng->shm_zero_copy_ops;
    out->shm_contention_us = eng->shm_contention_us;
    out->partition_count = PGUARD_MAX_PARTITIONS;

    for (p = 0u; p < PGUARD_MAX_PARTITIONS; ++p) {
        const pguard_part_state_t *src = &eng->parts[p];
        pguard_part_telemetry_t *dst = &out->parts[p];
        dst->id = src->id;
        pguard_copy_name(dst->name, src->name);
        dst->budget_pct = src->budget_pct;
        dst->critical_budget_us = src->critical_budget_us;
        dst->run_us_window = src->run_us_window;
        dst->crit_us_window = src->crit_us_window;
        dst->util_permille = (window_us > 0u) ? ((src->run_us_window * 1000u) / window_us) : 0u;
        dst->prio_base = src->prio_base;
        dst->prio_effective = src->prio_effective;
        dst->preemptions = src->preemptions;
        dst->bankrupt_events = src->bankrupt_events;
        dst->flags = src->flags;
        total_pct += src->budget_pct;
    }
    out->total_budget_pct = total_pct;
}

int pguard_handle_devctl(pguard_engine_t *eng, uint32_t dcmd, void *data, size_t nbytes) {
    if (eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    switch (dcmd) {
        case DCMD_PGUARD_GET_TELEMETRY: {
            if (data == NULL || nbytes < sizeof(pguard_telemetry_t)) {
                return PGUARD_ERR_INVAL;
            }
            pguard_export_telemetry(eng, (pguard_telemetry_t *)data);
            return PGUARD_OK;
        }
        case DCMD_PGUARD_SET_BUDGETS: {
            const pguard_budget_cmd_t *cmd = (const pguard_budget_cmd_t *)data;
            if (cmd == NULL || nbytes < sizeof(pguard_budget_cmd_t)) {
                return PGUARD_ERR_INVAL;
            }
            return pguard_set_budgets(eng, cmd->window_ms, cmd->budgets_pct);
        }
        case DCMD_PGUARD_INJECT_FAULT: {
            const pguard_fault_cmd_t *cmd = (const pguard_fault_cmd_t *)data;
            if (cmd == NULL || nbytes < sizeof(pguard_fault_cmd_t)) {
                return PGUARD_ERR_INVAL;
            }
            if (cmd->fault_kind >= 1u && cmd->fault_kind <= 5u) {
                return pguard_set_scenario(eng, cmd->fault_kind, cmd->enable);
            }
            eng->fault_injected = (cmd->enable != 0u) ? 1u : 0u;
            return PGUARD_OK;
        }
        case DCMD_PGUARD_ARM_CRITICAL: {
            pguard_critical_cmd_t *cmd = (pguard_critical_cmd_t *)data;
            if (cmd == NULL || nbytes < sizeof(pguard_critical_cmd_t)) {
                return PGUARD_ERR_INVAL;
            }
            return pguard_arm_critical(eng, cmd->part_id, cmd->critical_budget_us,
                                       cmd->armed, &cmd->clamped_us);
        }
        case DCMD_PGUARD_RESET_STATS: {
            pguard_reset_rings(eng);
            return PGUARD_OK;
        }
        default:
            return PGUARD_ERR_INVAL;
    }
}
