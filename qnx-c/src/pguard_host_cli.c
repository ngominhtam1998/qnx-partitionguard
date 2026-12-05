/*
 * QNX-PartitionGuard — Deterministic Host C99 CLI & Parity Harness
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Compiles natively on Windows (MSVC cl), Linux/macOS (gcc/clang), or QNX (qcc)
 * to execute all 5 QNX 8.0 microkernel scenarios, exercise the /dev/pguard
 * devctl() ABI, and emit deterministic JSON snapshots for cross-runtime parity.
 */

#include "pguard_core.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef __QNXNTO__
extern int pguard_resmgr_host_selftest(pguard_engine_t *eng);
#endif

static void print_telemetry_json(const pguard_telemetry_t *t, uint32_t fault_injected, int is_last) {
    uint32_t i = 0u;
    printf("    {\n");
    printf("      \"scenario\": %u,\n", t->active_scenario);
    printf("      \"fault_injected\": %u,\n", fault_injected);
    printf("      \"window_ms\": %u,\n", t->window_ms);
    printf("      \"tick_us\": %u,\n", t->tick_us);
    printf("      \"total_budget_pct\": %u,\n", t->total_budget_pct);
    printf("      \"wdog_state\": %u,\n", t->wdog_state);
    printf("      \"wdog_missed_pulses\": %u,\n", t->wdog_missed_pulses);
    printf("      \"secpol_dropped\": %u,\n", t->secpol_dropped);
    printf("      \"secpol_denials\": %u,\n", t->secpol_denials);
    printf("      \"pi_boost_count\": %u,\n", t->pi_boost_count);
    printf("      \"pi_max_inversion_us\": %u,\n", t->pi_max_inversion_us);
    printf("      \"shm_zero_copy_ops\": %u,\n", t->shm_zero_copy_ops);
    printf("      \"shm_contention_us\": %u,\n", t->shm_contention_us);
    printf("      \"parts\": [\n");
    for (i = 0u; i < PGUARD_MAX_PARTITIONS; ++i) {
        const pguard_part_telemetry_t *p = &t->parts[i];
        printf("        {\"id\":%u,\"name\":\"%s\",\"budget_pct\":%u,\"crit_budget_us\":%u,"
               "\"run_us\":%u,\"crit_us\":%u,\"util_permille\":%u,\"prio_base\":%u,"
               "\"prio_eff\":%u,\"preemptions\":%u,\"bankrupt_events\":%u,\"flags\":%u}%s\n",
               p->id, p->name, p->budget_pct, p->critical_budget_us,
               p->run_us_window, p->crit_us_window, p->util_permille, p->prio_base,
               p->prio_effective, p->preemptions, p->bankrupt_events, p->flags,
               (i + 1u < PGUARD_MAX_PARTITIONS) ? "," : "");
    }
    printf("      ]\n");
    printf("    }%s\n", is_last ? "" : ",");
}

int main(int argc, char **argv) {
    pguard_engine_t eng;
    pguard_telemetry_t tel;
    uint32_t ticks = 240u;
    uint32_t s = 0u;
    uint32_t f = 0u;
    uint32_t t = 0u;
    int selftest_rc = PGUARD_OK;

    if (argc >= 2 && strcmp(argv[1], "--ticks") == 0 && argc >= 3) {
        unsigned long parsed = strtoul(argv[2], NULL, 10);
        if (parsed >= 20ul && parsed <= 2000ul) {
            ticks = (uint32_t)parsed;
        }
    }

    pguard_init(&eng);
#ifndef __QNXNTO__
    selftest_rc = pguard_resmgr_host_selftest(&eng);
    if (selftest_rc != PGUARD_OK) {
        fprintf(stderr, "FAIL: pguard_resmgr_host_selftest returned %d\n", selftest_rc);
        return EXIT_FAILURE;
    }
#endif

    printf("{\n");
    printf("  \"abi_version\": %u,\n", PGUARD_ABI_VERSION);
    printf("  \"ticks_per_run\": %u,\n", ticks);
    printf("  \"resmgr_selftest_ok\": %d,\n", (selftest_rc == PGUARD_OK) ? 1 : 0);
    printf("  \"runs\": [\n");

    for (s = 1u; s <= 5u; ++s) {
        for (f = 0u; f <= 1u; ++f) {
            pguard_init(&eng);
            if (pguard_set_scenario(&eng, s, f) != PGUARD_OK) {
                fprintf(stderr, "FAIL: pguard_set_scenario(%u,%u)\n", s, f);
                return EXIT_FAILURE;
            }
            for (t = 0u; t < ticks; ++t) {
                pguard_step_tick(&eng, NULL);
            }
            pguard_export_telemetry(&eng, &tel);
            print_telemetry_json(&tel, f, (s == 5u && f == 1u));
        }
    }

    printf("  ]\n");
    printf("}\n");
    return EXIT_SUCCESS;
}
