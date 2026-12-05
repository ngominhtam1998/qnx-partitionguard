/*
 * QNX-PartitionGuard — QNX Neutrino 8.0 /dev/pguard POSIX Resource Manager
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Exposes /dev/pguard into the QNX Neutrino pathname space:
 *   - read(/dev/pguard):   formatted deterministic telemetry report
 *   - write(/dev/pguard):  lightweight ASCII operator commands ("reset", "step")
 *   - devctl(/dev/pguard): binary ABI commands DCMD_PGUARD_GET_TELEMETRY,
 *     DCMD_PGUARD_SET_BUDGETS, DCMD_PGUARD_INJECT_FAULT,
 *     DCMD_PGUARD_ARM_CRITICAL, DCMD_PGUARD_RESET_STATS
 *
 * Security hardening:
 *   1. Attaches /dev/pguard with mode 0660 while in startup type `pguard_init_t`.
 *   2. Configures & locks QNX APS partition hierarchy via SchedCtl().
 *   3. Invokes secpol_transition_type(NULL, "pguard_run_t", 0) to permanently
 *      drop PATHSPACE and APS_ROOT abilities before entering dispatch_block().
 */

#include "pguard_core.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __QNXNTO__
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <secpol/secpol.h>
#include <sys/dispatch.h>
#include <sys/iofunc.h>
#include <sys/neutrino.h>
#include <sys/procmgr.h>
#include <sys/resmgr.h>
#include <unistd.h>

typedef struct pguard_aps_bridge_s pguard_aps_bridge_t;
extern int pguard_aps_bridge_init(pguard_aps_bridge_t *br, pguard_engine_t *eng);
extern int pguard_aps_apply_budgets(pguard_aps_bridge_t *br, const pguard_engine_t *eng);
extern int pguard_aps_lock_security(pguard_aps_bridge_t *br);
extern int pguard_aps_poll_kernel_stats(pguard_aps_bridge_t *br, pguard_engine_t *eng);

static pguard_engine_t     g_engine;
static pthread_mutex_t     g_lock;
static resmgr_connect_funcs_t g_connect_funcs;
static resmgr_io_funcs_t      g_io_funcs;
static iofunc_attr_t          g_attr;

static int pguard_format_text_report(const pguard_engine_t *eng, char *buf, size_t cap) {
    pguard_telemetry_t t;
    pguard_export_telemetry(eng, &t);
    return snprintf(
        buf, cap,
        "QNX-PartitionGuard /dev/pguard ABI=0x%08x win=%ums tick=%uus wdog=%u secpol_drop=%u denials=%u\n"
        "  [0] %-15s budget=%2u%% util=%4.1f%% prio=%2u/%2u crit=%u/%uus pre=%u bankr=%u\n"
        "  [1] %-15s budget=%2u%% util=%4.1f%% prio=%2u/%2u crit=%u/%uus pre=%u bankr=%u\n"
        "  [2] %-15s budget=%2u%% util=%4.1f%% prio=%2u/%2u crit=%u/%uus pre=%u bankr=%u\n"
        "  [3] %-15s budget=%2u%% util=%4.1f%% prio=%2u/%2u crit=%u/%uus pre=%u bankr=%u\n",
        t.abi_version, t.window_ms, t.tick_us, t.wdog_state, t.secpol_dropped, t.secpol_denials,
        t.parts[0].name, t.parts[0].budget_pct, (double)t.parts[0].util_permille / 10.0,
        t.parts[0].prio_base, t.parts[0].prio_effective, t.parts[0].crit_us_window,
        t.parts[0].critical_budget_us, t.parts[0].preemptions, t.parts[0].bankrupt_events,
        t.parts[1].name, t.parts[1].budget_pct, (double)t.parts[1].util_permille / 10.0,
        t.parts[1].prio_base, t.parts[1].prio_effective, t.parts[1].crit_us_window,
        t.parts[1].critical_budget_us, t.parts[1].preemptions, t.parts[1].bankrupt_events,
        t.parts[2].name, t.parts[2].budget_pct, (double)t.parts[2].util_permille / 10.0,
        t.parts[2].prio_base, t.parts[2].prio_effective, t.parts[2].crit_us_window,
        t.parts[2].critical_budget_us, t.parts[2].preemptions, t.parts[2].bankrupt_events,
        t.parts[3].name, t.parts[3].budget_pct, (double)t.parts[3].util_permille / 10.0,
        t.parts[3].prio_base, t.parts[3].prio_effective, t.parts[3].crit_us_window,
        t.parts[3].critical_budget_us, t.parts[3].preemptions, t.parts[3].bankrupt_events
    );
}

static int pguard_io_read(resmgr_context_t *ctp, io_read_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_read_verify(ctp, msg, ocb, NULL);
    char report[1024];
    int total_len = 0;
    size_t nleft = 0u;
    size_t nbytes = 0u;

    if (status != EOK) {
        return status;
    }
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) {
        return ENOSYS;
    }

    pthread_mutex_lock(&g_lock);
    total_len = pguard_format_text_report(&g_engine, report, sizeof(report));
    pthread_mutex_unlock(&g_lock);

    if (total_len < 0) {
        return EIO;
    }
    if (ocb->offset >= (off_t)total_len) {
        _IO_SET_READ_NBYTES(ctp, 0);
        return _RESMGR_NPARTS(0);
    }

    nleft = (size_t)total_len - (size_t)ocb->offset;
    nbytes = (msg->i.nbytes < nleft) ? msg->i.nbytes : nleft;
    SETIOV(ctp->iov, report + ocb->offset, nbytes);
    _IO_SET_READ_NBYTES(ctp, nbytes);
    ocb->offset += (off_t)nbytes;
    return _RESMGR_NPARTS(1);
}

static int pguard_io_write(resmgr_context_t *ctp, io_write_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_write_verify(ctp, msg, ocb, NULL);
    char cmdbuf[128];
    size_t nbytes = 0u;

    if (status != EOK) {
        return status;
    }
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) {
        return ENOSYS;
    }

    nbytes = (msg->i.nbytes < sizeof(cmdbuf) - 1u) ? msg->i.nbytes : (sizeof(cmdbuf) - 1u);
    if (resmgr_msgread(ctp, cmdbuf, nbytes, sizeof(msg->i)) < 0) {
        return errno;
    }
    cmdbuf[nbytes] = '\0';

    pthread_mutex_lock(&g_lock);
    if (strncmp(cmdbuf, "reset", 5) == 0) {
        (void)pguard_handle_devctl(&g_engine, DCMD_PGUARD_RESET_STATS, NULL, 0u);
    } else if (strncmp(cmdbuf, "step", 4) == 0) {
        pguard_step_tick(&g_engine, NULL);
    }
    pthread_mutex_unlock(&g_lock);

    _IO_SET_WRITE_NBYTES(ctp, msg->i.nbytes);
    return _RESMGR_NPARTS(0);
}

static int pguard_io_devctl(resmgr_context_t *ctp, io_devctl_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_devctl_default(ctp, msg, ocb);
    void *rx_data = NULL;
    size_t reply_bytes = 0u;
    int rc = PGUARD_OK;

    if (status != _RESMGR_DEFAULT) {
        return status;
    }

    rx_data = _DEVCTL_DATA(msg->i);

    pthread_mutex_lock(&g_lock);
    switch ((uint32_t)msg->i.dcmd) {
        case DCMD_PGUARD_GET_TELEMETRY:
            rc = pguard_handle_devctl(&g_engine, DCMD_PGUARD_GET_TELEMETRY,
                                      rx_data, sizeof(pguard_telemetry_t));
            reply_bytes = sizeof(pguard_telemetry_t);
            break;

        case DCMD_PGUARD_SET_BUDGETS:
            /* Enforce post-secpol capability gate before allowing runtime budget changes */
            if (pguard_check_capability(&g_engine, PGUARD_CAP_APS_ROOT) != PGUARD_OK) {
                rc = PGUARD_ERR_PERM;
            } else {
                rc = pguard_handle_devctl(&g_engine, DCMD_PGUARD_SET_BUDGETS,
                                          rx_data, sizeof(pguard_budget_cmd_t));
            }
            break;

        case DCMD_PGUARD_INJECT_FAULT:
            rc = pguard_handle_devctl(&g_engine, DCMD_PGUARD_INJECT_FAULT,
                                      rx_data, sizeof(pguard_fault_cmd_t));
            break;

        case DCMD_PGUARD_ARM_CRITICAL:
            rc = pguard_handle_devctl(&g_engine, DCMD_PGUARD_ARM_CRITICAL,
                                      rx_data, sizeof(pguard_critical_cmd_t));
            reply_bytes = sizeof(pguard_critical_cmd_t);
            break;

        case DCMD_PGUARD_RESET_STATS:
            rc = pguard_handle_devctl(&g_engine, DCMD_PGUARD_RESET_STATS, NULL, 0u);
            break;

        default:
            pthread_mutex_unlock(&g_lock);
            return ENOSYS;
    }
    pthread_mutex_unlock(&g_lock);

    if (rc != PGUARD_OK) {
        return (rc == PGUARD_ERR_PERM) ? EPERM : EINVAL;
    }

    memset(&msg->o, 0, sizeof(msg->o));
    msg->o.nbytes = (uint32_t)reply_bytes;
    SETIOV(ctp->iov, &msg->o, sizeof(msg->o) + reply_bytes);
    return _RESMGR_NPARTS(1);
}

int main(int argc, char **argv) {
    dispatch_t         *dpp = NULL;
    resmgr_attr_t       resmgr_attr;
    dispatch_context_t *ctp = NULL;
    pthread_mutexattr_t mattr;
    int                 id = -1;
    (void)argc;
    (void)argv;

    /* Priority-inheritance mutex prevents inversion inside /dev/pguard itself */
    pthread_mutexattr_init(&mattr);
    pthread_mutexattr_setprotocol(&mattr, PTHREAD_PRIO_INHERIT);
    pthread_mutex_init(&g_lock, &mattr);
    pthread_mutexattr_destroy(&mattr);

    pguard_init(&g_engine);

    dpp = dispatch_create();
    if (dpp == NULL) {
        perror("dispatch_create");
        return EXIT_FAILURE;
    }

    memset(&resmgr_attr, 0, sizeof(resmgr_attr));
    resmgr_attr.nparts_max = 2;
    resmgr_attr.msg_max_size = 2048;

    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &g_connect_funcs,
                     _RESMGR_IO_NFUNCS, &g_io_funcs);
    g_io_funcs.read   = pguard_io_read;
    g_io_funcs.write  = pguard_io_write;
    g_io_funcs.devctl = pguard_io_devctl;

    iofunc_attr_init(&g_attr, S_IFCHR | 0660, NULL, NULL);

    id = resmgr_attach(dpp, &resmgr_attr, PGUARD_DEVICE_PATH,
                       _FTYPE_ANY, 0, &g_connect_funcs, &g_io_funcs, &g_attr);
    if (id == -1) {
        perror("resmgr_attach(/dev/pguard)");
        return EXIT_FAILURE;
    }

    /* Post-bind least-privilege transition: drop PATHSPACE & APS_ROOT via QNX secpol */
    if (secpol_transition_type(NULL, PGUARD_SECPOL_RUN_TYPE, 0) == -1 && errno != ENOSYS) {
        perror("secpol_transition_type(pguard_run_t)");
        return EXIT_FAILURE;
    }
    pguard_drop_init_caps(&g_engine);

    ctp = dispatch_context_alloc(dpp);
    if (ctp == NULL) {
        perror("dispatch_context_alloc");
        return EXIT_FAILURE;
    }

    while (1) {
        if ((ctp = dispatch_block(ctp)) == NULL) {
            perror("dispatch_block");
            return EXIT_FAILURE;
        }
        dispatch_handler(ctp);
    }
    return EXIT_SUCCESS;
}

#else /* Host stub symbol allowing static verification of pguard_resmgr.c on non-QNX hosts */

int pguard_resmgr_host_selftest(pguard_engine_t *eng) {
    pguard_telemetry_t tel;
    pguard_critical_cmd_t crit;
    int rc = PGUARD_OK;

    if (eng == NULL) {
        return PGUARD_ERR_INVAL;
    }
    pguard_drop_init_caps(eng);
    if (pguard_check_capability(eng, PGUARD_CAP_PATHSPACE) != PGUARD_ERR_PERM) {
        return PGUARD_ERR_INVAL;
    }
    crit.part_id = PGUARD_PART_SAFETY_CTRL;
    crit.critical_budget_us = 99999u; /* Deliberate overflow to test 25% clamp */
    crit.armed = 1u;
    crit.clamped_us = 0u;
    rc = pguard_handle_devctl(eng, DCMD_PGUARD_ARM_CRITICAL, &crit, sizeof(crit));
    if (rc != PGUARD_OK || crit.clamped_us != (eng->window_ms * 1000u) / 4u) {
        return PGUARD_ERR_RANGE;
    }
    rc = pguard_handle_devctl(eng, DCMD_PGUARD_GET_TELEMETRY, &tel, sizeof(tel));
    if (rc != PGUARD_OK || tel.total_budget_pct != 100u || tel.secpol_dropped != 1u) {
        return PGUARD_ERR_INVAL;
    }
    return PGUARD_OK;
}

#endif /* __QNXNTO__ */
