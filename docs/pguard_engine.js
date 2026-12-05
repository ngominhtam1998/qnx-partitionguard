/**
 * QNX-PartitionGuard — Bit-Exact JS Parity Port of qnx-c/src/pguard_core.c
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * Mirrors every fixed-point integer calculation, circular sliding-window APS
 * accounting rule, critical-time clamping, priority-inheritance ceiling,
 * watchdog pulse FSM, and .secpol capability gate in pguard_core.c.
 */

export const PGUARD_ABI_VERSION = 0x01000001;
export const PGUARD_MAX_PARTITIONS = 4;
export const PGUARD_WINDOW_MIN_MS = 10;
export const PGUARD_WINDOW_MAX_MS = 100;
export const PGUARD_DEFAULT_WINDOW_MS = 20;
export const PGUARD_TICK_STEP_US = 100;
export const PGUARD_RING_SLOTS = 1000;

export const PGUARD_PART_SAFETY_CTRL = 0;
export const PGUARD_PART_PERCEPTION = 1;
export const PGUARD_PART_TELEMETRY_IO = 2;
export const PGUARD_PART_ROGUE_INFOTAIN = 3;

export const PGUARD_PFLAG_BANKRUPT_NOW = 1 << 0;
export const PGUARD_PFLAG_CRITICAL_ARMED = 1 << 1;
export const PGUARD_PFLAG_THROTTLED = 1 << 2;
export const PGUARD_PFLAG_PI_BOOSTED = 1 << 3;

export const PGUARD_CAP_PATHSPACE = 1 << 0;
export const PGUARD_CAP_APS_ROOT = 1 << 1;
export const PGUARD_CAP_CHANNEL_CREATE = 1 << 2;
export const PGUARD_CAP_SHM_HANDLE = 1 << 3;
export const PGUARD_CAP_APS_QUERY = 1 << 4;
export const PGUARD_CAP_MEM_PHYS = 1 << 5;

export const PGUARD_WDOG_NOMINAL = 0;
export const PGUARD_WDOG_WARN = 1;
export const PGUARD_WDOG_ESCALATED = 2;
export const PGUARD_WDOG_FAILSAFE = 3;

export const WDOG_LABELS = ['NOMINAL', 'WARN', 'ESCALATED', 'FAIL-SAFE'];

export const PGUARD_OK = 0;
export const PGUARD_ERR_INVAL = -22;
export const PGUARD_ERR_PERM = -1;
export const PGUARD_ERR_RANGE = -34;

export const DCMD_PGUARD_GET_TELEMETRY = 'DCMD_PGUARD_GET_TELEMETRY';
export const DCMD_PGUARD_SET_BUDGETS = 'DCMD_PGUARD_SET_BUDGETS';
export const DCMD_PGUARD_INJECT_FAULT = 'DCMD_PGUARD_INJECT_FAULT';
export const DCMD_PGUARD_ARM_CRITICAL = 'DCMD_PGUARD_ARM_CRITICAL';
export const DCMD_PGUARD_RESET_STATS = 'DCMD_PGUARD_RESET_STATS';

export const PARTITION_COLORS = [
  '#10B981', // safety_ctrl: Signal Emerald
  '#F59E0B', // perception: Oscilloscope Amber
  '#38BDF8', // telemetry_io: Steel Cyan
  '#EF4444', // rogue_infotain: Fault Crimson
];

const DEFAULT_NAMES = ['safety_ctrl', 'perception', 'telemetry_io', 'rogue_infotain'];
const DEFAULT_BUDGETS = [45, 25, 15, 15];
const DEFAULT_PRIOS = [52, 34, 22, 14];

export const SCENARIOS = [
  {
    id: 1,
    code: 'SC-01',
    shortName: 'PI Rescue',
    title: 'Priority Inversion -> QNX MsgSend Priority-Inheritance Rescue',
    summary:
      'safety_ctrl (P52) blocks on MsgSend() waiting on telemetry_io (P22) while medium-priority perception (P34) bursts. QNX PI boosts telemetry_io to P52 (18 us bound) vs 840 us unguarded inversion when Fault Injector disables PI.',
    faultLabel: 'Disable QNX PI (_NTO_CHF_FIXED_PRIORITY)',
    guardLabel: 'QNX MsgSend PI Ceiling Active (18 us)',
    cSnippet: `/* QNX Neutrino 8.0 — Priority-Inheriting Mutex & MsgSend Server */
pthread_mutexattr_t mattr;
pthread_mutexattr_init(&mattr);
pthread_mutexattr_setprotocol(&mattr, PTHREAD_PRIO_INHERIT);
pthread_mutex_init(&g_lock, &mattr);

/* Default QNX channel (WITHOUT _NTO_CHF_FIXED_PRIORITY) propagates
 * client priority (P52 safety_ctrl) -> server thread (P22 telemetry_io),
 * preempting P34 perception and bounding blocking latency to 18 us. */
int chid = ChannelCreate(_NTO_CHF_PRIVATE | _NTO_CHF_DISCONNECT);
pguard_telemetry_t tel;
devctl(fd, DCMD_PGUARD_GET_TELEMETRY, &tel, sizeof(tel), NULL);`,
    secpolSnippet: `# Scenario 1 — Bounded Safety Priority Ceiling (qnx-c/policy/pguard.secpol)
allow pguard_run_t self:ability {
    channel_create
    priority:1-56
    nonroot
};
allow pguard_client_safety_t pguard_run_t:channel connect;
allow pguard_client_safety_t /dev/pguard:file { read write ioctl };`,
  },
  {
    id: 2,
    code: 'SC-02',
    shortName: 'APS CPU Storm',
    title: 'Rogue Partition 100% CPU Storm -> APS Sliding-Window Containment',
    summary:
      'rogue_infotain launches a relentless 100% CPU storm. QNX APS enforces the 45.0% guaranteed floor for safety_ctrl + critical-time burst clamping; enabling Fault Injector triggers critical overrun & SCHED_APS_PSTATS_IS_BANKRUPT_NOW detection.',
    faultLabel: 'Inject Critical-Budget Overrun Storm',
    guardLabel: 'APS 45.0% Floor + Clean Critical Burst',
    cSnippet: `/* QNX 8.0 <sys/sched_aps.h> — Lock APS Security & Poll Window Stats */
sched_aps_security_parms sec;
APS_INIT_DATA(&sec);
sec.sec_flags = SCHED_APS_SEC_ROOT0_OVERALL |
                SCHED_APS_SEC_NONZERO_BUDGETS |
                SCHED_APS_SEC_LOCK_PARTITIONS;
SchedCtl(SCHED_APS_ADD_SECURITY, &sec, sizeof(sec));

sched_aps_partition_stats qstats;
APS_INIT_DATA(&qstats);
qstats.id = safety_part_id;
SchedCtl(SCHED_APS_QUERY_PARTITION_STATS, &qstats, sizeof(qstats));
if (qstats.stats_flags & SCHED_APS_PSTATS_IS_BANKRUPT_NOW) { /* clamp */ }`,
    secpolSnippet: `# Scenario 2 — APS Partition Budgets in Bootable IFS (pguard_x86_64.build)
aps modify -w 20
aps create -b 45 -B 2 safety_ctrl
aps create -b 25 perception
aps create -b 15 telemetry_io
aps create -b 15 rogue_infotain
# Sum == 100% conserved; critical budget <= 25% of sliding window`,
  },
  {
    id: 3,
    code: 'SC-03',
    shortName: 'Watchdog devctl',
    title: '/dev/pguard io_devctl Watchdog Pulse Timeout & Fail-Safe Escalation',
    summary:
      'Private fixed-priority channel monitors MsgSendPulse heartbeats via TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE). Missed pulses step deterministically: NOMINAL -> WARN -> ESCALATED (arm critical) -> FAIL-SAFE (fence rogue_infotain).',
    faultLabel: 'Hold Permanent Heartbeat Loss (FAIL-SAFE)',
    guardLabel: 'Periodic Timeout + Deterministic Recovery',
    cSnippet: `/* QNX 8.0 Native Pulse Watchdog & /dev/pguard DCMD_PGUARD_ARM_CRITICAL */
uint64_t timeout_ns = 2000000ULL; /* 2.0 ms monotonic deadline */
TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE, NULL, &timeout_ns, NULL);
if (MsgReceivePulse(wdog_chid, &pulse, sizeof(pulse), NULL) < 0) {
    pguard_critical_cmd_t cmd = {
        .part_id = PGUARD_PART_SAFETY_CTRL,
        .critical_budget_us = 3000u, .armed = 1u
    };
    devctl(fd, DCMD_PGUARD_ARM_CRITICAL, &cmd, sizeof(cmd), NULL);
}`,
    secpolSnippet: `# Scenario 3 — Fixed-Priority Watchdog Channel & Runtime Isolation
# ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE)
# prevents client priority manipulation from delaying watchdog timeouts.
allow pguard_run_t self:ability {
    channel_create
    priority:1-56
    nonroot
};`,
  },
  {
    id: 4,
    code: 'SC-04',
    shortName: 'secpol Drop',
    title: '.secpol Least-Privilege Capability Escalation Probe (Post-Attach Drop)',
    summary:
      'Immediately after resmgr_attach("/dev/pguard") and APS lock, pguard_resmgr calls secpol_transition_type(NULL, "pguard_run_t", 0), dropping PATHSPACE & APS_ROOT. All unauthorized capability probes fail closed with EPERM at zero safety jitter.',
    faultLabel: 'High-Rate Capability Fuzz Burst',
    guardLabel: 'Post-Attach pguard_run_t Drop Active',
    cSnippet: `/* QNX 8.0 /dev/pguard — One-Way Least-Privilege Type Transition */
int id = resmgr_attach(dpp, &resmgr_attr, "/dev/pguard",
                       _FTYPE_ANY, 0, &connect_funcs, &io_funcs, &attr);
if (id != -1) {
    /* Permanently revoke PROCMGR_AID_PATHSPACE & PROCMGR_AID_APS_ROOT */
    secpol_transition_type(NULL, "pguard_run_t", 0);
    pguard_drop_init_caps(&g_engine);
}
/* Any runtime DCMD_PGUARD_SET_BUDGETS / mem_phys probe -> EPERM */`,
    secpolSnippet: `# Scenario 4 — Two-Stage Transition in qnx-c/policy/pguard.secpol
allow pguard_init_t self:ability { pathspace aps_root channel_create nonroot };
allow_attach pguard_init_t /dev/pguard;
allow pguard_init_t pguard_run_t:process transition;

# Post-transition: pathspace, aps_root, mem_phys permanently REVOKED
allow pguard_run_t self:ability { channel_create priority:1-56 nonroot };`,
  },
  {
    id: 5,
    code: 'SC-05',
    shortName: 'Zero-Copy SHM',
    title: 'Zero-Copy Shared-Memory (shm_open_handle) Ring Contention',
    summary:
      'perception streams sensor frames over an anonymous QNX 8.0 shm_create_handle() / shm_open_handle() ring consumed by safety_ctrl. Normal ops sustain 12 us bounded wait; Fault Injector spikes rogue pressure (164 us) triggering PI boost.',
    faultLabel: 'Inject Ring Contention + Rogue Pressure',
    guardLabel: 'Zero-Copy Typed Handle Ring (12 us)',
    cSnippet: `/* QNX 8.0 Typed Zero-Copy Shared Memory (Immune to /dev/shmem Spoofing) */
shm_handle_t handle = 0;
int fd = shm_open(SHM_ANON, O_RDWR | O_CREAT, 0600);
ftruncate(fd, 4096);
shm_create_handle(fd, safety_ctrl_pid, O_RDWR, &handle, 0);

/* Consumer attaches strictly via kernel-verified PID-bound handle: */
int cfd = shm_open_handle(handle, O_RDWR);
void *ring = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, cfd, 0);`,
    secpolSnippet: `# Scenario 5 — Typed SHM Access Grants (Zero Global /dev/shmem Exposure)
allow pguard_run_t pguard_client_safety_t:shmem { read write };
allow pguard_run_t pguard_client_telemetry_t:shmem { read };
# pguard_untrusted_t has ZERO shmem grant -> kernel rejects handle reuse`,
  },
];

export function clampCriticalUs(windowMs, requestedUs) {
  const windowUs = (windowMs * 1000) | 0;
  const maxCritUs = Math.trunc(windowUs / 4);
  return requestedUs > maxCritUs ? maxCritUs : requestedUs;
}

export function computePiCeiling(holderBasePrio, waiterPrio, piEnabled) {
  if (piEnabled && waiterPrio > holderBasePrio) {
    return { prio: waiterPrio, boosted: 1 };
  }
  return { prio: holderBasePrio, boosted: 0 };
}

export class PGuardEngine {
  constructor() {
    this.init();
  }

  init() {
    this.window_ms = PGUARD_DEFAULT_WINDOW_MS;
    this.window_slots = Math.trunc((this.window_ms * 1000) / PGUARD_TICK_STEP_US);
    this.ring_cursor = 0;
    this.tick_index = 0;
    this.tick_us = 0;
    this.active_scenario = 1;
    this.fault_injected = 0;
    this.pi_enabled = 1;
    this.aps_enabled = 1;
    this.wdog_state = PGUARD_WDOG_NOMINAL;
    this.wdog_missed_pulses = 0;
    this.wdog_timeout_us = 2000;
    this.cap_mask =
      PGUARD_CAP_PATHSPACE |
      PGUARD_CAP_APS_ROOT |
      PGUARD_CAP_CHANNEL_CREATE |
      PGUARD_CAP_SHM_HANDLE |
      PGUARD_CAP_APS_QUERY;
    this.secpol_dropped = 0;
    this.secpol_denials = 0;
    this.pi_boost_count = 0;
    this.pi_max_inversion_us = 0;
    this.shm_zero_copy_ops = 0;
    this.shm_contention_us = 0;

    this.parts = DEFAULT_NAMES.map((name, i) => ({
      id: i,
      name,
      budget_pct: DEFAULT_BUDGETS[i],
      critical_budget_us: i === PGUARD_PART_SAFETY_CTRL ? clampCriticalUs(this.window_ms, 2000) : 0,
      prio_base: DEFAULT_PRIOS[i],
      prio_effective: DEFAULT_PRIOS[i],
      run_us_window: 0,
      crit_us_window: 0,
      preemptions: 0,
      bankrupt_events: 0,
      flags: i === PGUARD_PART_SAFETY_CTRL ? PGUARD_PFLAG_CRITICAL_ARMED : 0,
      run_ring: new Uint16Array(PGUARD_RING_SLOTS),
      crit_ring: new Uint16Array(PGUARD_RING_SLOTS),
    }));
  }

  resetRings() {
    this.ring_cursor = 0;
    this.tick_index = 0;
    this.tick_us = 0;
    this.wdog_state = PGUARD_WDOG_NOMINAL;
    this.wdog_missed_pulses = 0;
    this.secpol_denials = 0;
    this.pi_boost_count = 0;
    this.pi_max_inversion_us = 0;
    this.shm_zero_copy_ops = 0;
    this.shm_contention_us = 0;

    for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
      const ps = this.parts[p];
      ps.run_us_window = 0;
      ps.crit_us_window = 0;
      ps.preemptions = 0;
      ps.bankrupt_events = 0;
      ps.prio_effective = ps.prio_base;
      ps.flags &= ~(PGUARD_PFLAG_BANKRUPT_NOW | PGUARD_PFLAG_THROTTLED | PGUARD_PFLAG_PI_BOOSTED);
      ps.run_ring.fill(0);
      ps.crit_ring.fill(0);
    }
  }

  dropInitCaps() {
    this.cap_mask &= ~(PGUARD_CAP_PATHSPACE | PGUARD_CAP_APS_ROOT | PGUARD_CAP_MEM_PHYS);
    this.secpol_dropped = 1;
  }

  checkCapability(capBit) {
    if (capBit !== 0 && (this.cap_mask & capBit) === capBit) {
      return PGUARD_OK;
    }
    this.secpol_denials += 1;
    return PGUARD_ERR_PERM;
  }

  setBudgets(windowMs, budgetsPct) {
    if (!Array.isArray(budgetsPct) || budgetsPct.length !== PGUARD_MAX_PARTITIONS) {
      return PGUARD_ERR_INVAL;
    }
    if (windowMs < PGUARD_WINDOW_MIN_MS || windowMs > PGUARD_WINDOW_MAX_MS) {
      return PGUARD_ERR_RANGE;
    }
    let sum = 0;
    for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
      const b = Math.trunc(budgetsPct[p]);
      if (b < 1 || b > 97) return PGUARD_ERR_INVAL;
      sum += b;
    }
    if (sum !== 100) return PGUARD_ERR_INVAL;

    this.window_ms = Math.trunc(windowMs);
    this.window_slots = Math.trunc((this.window_ms * 1000) / PGUARD_TICK_STEP_US);
    for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
      this.parts[p].budget_pct = Math.trunc(budgetsPct[p]);
      this.parts[p].critical_budget_us = clampCriticalUs(this.window_ms, this.parts[p].critical_budget_us);
    }
    this.resetRings();
    return PGUARD_OK;
  }

  armCritical(partId, requestedCritUs, armed) {
    if (partId < 0 || partId >= PGUARD_MAX_PARTITIONS) {
      return { rc: PGUARD_ERR_INVAL, clamped_us: 0 };
    }
    const clamped = clampCriticalUs(this.window_ms, Math.trunc(requestedCritUs));
    this.parts[partId].critical_budget_us = clamped;
    if (armed && clamped > 0) {
      this.parts[partId].flags |= PGUARD_PFLAG_CRITICAL_ARMED;
    } else {
      this.parts[partId].flags &= ~PGUARD_PFLAG_CRITICAL_ARMED;
    }
    return { rc: PGUARD_OK, clamped_us: clamped };
  }

  setScenario(scenarioId, faultInjected) {
    if (scenarioId < 1 || scenarioId > 5) return PGUARD_ERR_INVAL;
    this.active_scenario = Math.trunc(scenarioId);
    this.fault_injected = faultInjected ? 1 : 0;
    this.pi_enabled = this.active_scenario === 1 && this.fault_injected !== 0 ? 0 : 1;
    this.aps_enabled = 1;
    this.dropInitCaps();
    this.resetRings();
    return PGUARD_OK;
  }

  wdogPulseEvent(pulseReceived) {
    if (pulseReceived) {
      this.wdog_missed_pulses = 0;
      this.wdog_state = PGUARD_WDOG_NOMINAL;
      return;
    }
    this.wdog_missed_pulses += 1;
    if (this.wdog_missed_pulses === 1) {
      this.wdog_state = PGUARD_WDOG_WARN;
    } else if (this.wdog_missed_pulses === 2) {
      this.wdog_state = PGUARD_WDOG_ESCALATED;
      this.armCritical(PGUARD_PART_SAFETY_CTRL, 3000, 1);
    } else {
      this.wdog_state = PGUARD_WDOG_FAILSAFE;
    }
  }

  _buildDemands(tick) {
    const phase = tick % 20;
    const demand = [0, 0, 0, 0];
    let piContention = 0;
    let critRequest = 0;

    switch (this.active_scenario) {
      case 1:
        demand[PGUARD_PART_SAFETY_CTRL] = phase < 8 || phase >= 12 ? 1 : 0;
        demand[PGUARD_PART_PERCEPTION] = phase >= 2 && phase <= 14 ? 1 : 0;
        demand[PGUARD_PART_TELEMETRY_IO] = phase >= 3 && phase <= 11 ? 1 : 0;
        demand[PGUARD_PART_ROGUE_INFOTAIN] = phase >= 15 ? 1 : 0;
        if (phase >= 4 && phase <= 10) piContention = 1;
        break;

      case 2:
        demand[PGUARD_PART_SAFETY_CTRL] = phase < (this.fault_injected ? 13 : 10) ? 1 : 0;
        demand[PGUARD_PART_PERCEPTION] = phase >= 4 && phase < 14 ? 1 : 0;
        demand[PGUARD_PART_TELEMETRY_IO] = phase >= 10 && phase < 16 ? 1 : 0;
        demand[PGUARD_PART_ROGUE_INFOTAIN] = 1;
        if (phase === 8 || phase === 9 || (this.fault_injected && phase < 13)) {
          critRequest = 1;
        }
        break;

      case 3:
        demand[PGUARD_PART_SAFETY_CTRL] = phase < 10 ? 1 : 0;
        demand[PGUARD_PART_PERCEPTION] = phase >= 5 && phase < 13 ? 1 : 0;
        demand[PGUARD_PART_TELEMETRY_IO] = phase % 4 === 0 ? 1 : 0;
        demand[PGUARD_PART_ROGUE_INFOTAIN] = this.wdog_state === PGUARD_WDOG_FAILSAFE ? 0 : 1;
        if (this.wdog_state >= PGUARD_WDOG_ESCALATED && phase < 12) critRequest = 1;
        break;

      case 4:
        demand[PGUARD_PART_SAFETY_CTRL] = phase < 9 ? 1 : 0;
        demand[PGUARD_PART_PERCEPTION] = phase >= 6 && phase < 13 ? 1 : 0;
        demand[PGUARD_PART_TELEMETRY_IO] = phase % 3 === 0 ? 1 : 0;
        demand[PGUARD_PART_ROGUE_INFOTAIN] = phase >= 2 ? 1 : 0;
        break;

      case 5:
      default:
        demand[PGUARD_PART_SAFETY_CTRL] = phase < 9 || phase === 16 ? 1 : 0;
        demand[PGUARD_PART_PERCEPTION] = phase < 15 ? 1 : 0;
        demand[PGUARD_PART_TELEMETRY_IO] = phase % 2 === 0 ? 1 : 0;
        demand[PGUARD_PART_ROGUE_INFOTAIN] = this.fault_injected ? 1 : phase >= 14 ? 1 : 0;
        if (this.fault_injected && phase >= 6 && phase <= 11) {
          piContention = 1;
          critRequest = 1;
        }
        break;
    }
    return { demand, piContention, critRequest };
  }

  stepTick() {
    const windowUs = this.window_ms * 1000;
    const slot = this.ring_cursor;
    let winner = PGUARD_PART_SAFETY_CTRL;
    let bestPrio = 0;
    let foundWinner = 0;
    let usedCritical = 0;
    let sampleFlags = 0;

    // 1. Evict expired circular window slot in O(1)
    for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
      const ps = this.parts[p];
      ps.run_us_window -= ps.run_ring[slot];
      ps.crit_us_window -= ps.crit_ring[slot];
      ps.run_ring[slot] = 0;
      ps.crit_ring[slot] = 0;
      ps.prio_effective = ps.prio_base;
      ps.flags &= ~(PGUARD_PFLAG_THROTTLED | PGUARD_PFLAG_PI_BOOSTED);
    }

    // 2. Scenario side-effects
    if (this.active_scenario === 3 && this.tick_index % 20 === 19) {
      const pulseCycle = Math.trunc(this.tick_index / 20) % 6;
      const pulseOk = this.fault_injected ? 0 : pulseCycle === 0 || pulseCycle === 5 ? 1 : 0;
      this.wdogPulseEvent(pulseOk);
      if (!pulseOk) sampleFlags |= 1 << 3;
    }
    if (this.active_scenario === 4) {
      const probePeriod = this.fault_injected ? 2 : 5;
      if (this.tick_index % probePeriod === 0) {
        const idx = Math.trunc(this.tick_index / probePeriod) % 3;
        const probeCap =
          idx === 0 ? PGUARD_CAP_PATHSPACE : idx === 1 ? PGUARD_CAP_APS_ROOT : PGUARD_CAP_MEM_PHYS;
        if (this.checkCapability(probeCap) !== PGUARD_OK) {
          sampleFlags |= 1 << 3;
        }
      }
    }

    // 3. Demands & QNX MsgSend Priority Inheritance
    const { demand, piContention, critRequest } = this._buildDemands(this.tick_index);

    if (piContention) {
      const pi = computePiCeiling(
        this.parts[PGUARD_PART_TELEMETRY_IO].prio_base,
        this.parts[PGUARD_PART_SAFETY_CTRL].prio_base,
        this.pi_enabled
      );
      this.parts[PGUARD_PART_TELEMETRY_IO].prio_effective = pi.prio;
      if (pi.boosted) {
        this.parts[PGUARD_PART_TELEMETRY_IO].flags |= PGUARD_PFLAG_PI_BOOSTED;
        this.pi_boost_count += 1;
        if (this.pi_max_inversion_us < 18) this.pi_max_inversion_us = 18;
        sampleFlags |= 1 << 1;
        demand[PGUARD_PART_SAFETY_CTRL] = 0;
      } else {
        demand[PGUARD_PART_SAFETY_CTRL] = 0;
        this.pi_max_inversion_us = 840;
        sampleFlags |= 1 << 3;
      }
    }

    // 4. Pass 1: APS budget-gated + critical-time selection
    for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
      const ps = this.parts[p];
      const budgetUs = Math.trunc((windowUs * ps.budget_pct) / 100);
      const withinBudget = !this.aps_enabled || ps.run_us_window < budgetUs ? 1 : 0;
      let canUseCrit = 0;

      if (!demand[p]) continue;

      if (
        !withinBudget &&
        critRequest &&
        p === PGUARD_PART_SAFETY_CTRL &&
        (ps.flags & PGUARD_PFLAG_CRITICAL_ARMED) !== 0
      ) {
        if (ps.crit_us_window + PGUARD_TICK_STEP_US <= ps.critical_budget_us) {
          canUseCrit = 1;
        } else {
          ps.flags |= PGUARD_PFLAG_BANKRUPT_NOW;
          ps.bankrupt_events += 1;
          sampleFlags |= 1 << 3;
        }
      }

      if (withinBudget || canUseCrit) {
        if (!foundWinner || ps.prio_effective > bestPrio) {
          winner = p;
          bestPrio = ps.prio_effective;
          foundWinner = 1;
          usedCritical = canUseCrit;
        }
      } else {
        ps.flags |= PGUARD_PFLAG_THROTTLED;
        ps.preemptions += 1;
        sampleFlags |= 1 << 2;
      }
    }
    if (usedCritical) sampleFlags |= 1 << 0;

    // 5. Pass 2: Work-conserving free-time redistribution
    if (!foundWinner) {
      for (let p = 0; p < PGUARD_MAX_PARTITIONS; p++) {
        const ps = this.parts[p];
        if (demand[p] && (!foundWinner || ps.prio_effective > bestPrio)) {
          winner = p;
          bestPrio = ps.prio_effective;
          foundWinner = 1;
        }
      }
    }

    // 6. Charge execution tick
    if (foundWinner) {
      const win = this.parts[winner];
      win.run_ring[slot] = PGUARD_TICK_STEP_US;
      win.run_us_window += PGUARD_TICK_STEP_US;
      if (usedCritical) {
        win.crit_ring[slot] = PGUARD_TICK_STEP_US;
        win.crit_us_window += PGUARD_TICK_STEP_US;
      }
      if (win.crit_us_window < win.critical_budget_us) {
        win.flags &= ~PGUARD_PFLAG_BANKRUPT_NOW;
      }
    }

    // 7. Scenario 5 zero-copy shm_open_handle accounting
    if (this.active_scenario === 5) {
      if (
        winner === PGUARD_PART_PERCEPTION ||
        winner === PGUARD_PART_SAFETY_CTRL ||
        winner === PGUARD_PART_TELEMETRY_IO
      ) {
        this.shm_zero_copy_ops += this.fault_injected ? 2 : 4;
      }
      this.shm_contention_us = this.fault_injected ? 164 : 12;
    }

    // 8. Advance cursor and clock
    this.ring_cursor = (this.ring_cursor + 1) % this.window_slots;
    this.tick_index += 1;
    this.tick_us = this.tick_index * PGUARD_TICK_STEP_US;

    return {
      tick_us: this.tick_us,
      winner_part: winner,
      prio_effective: this.parts[winner].prio_effective,
      flags: sampleFlags,
      wdog_state: this.wdog_state,
      util_permille: this.parts.map((ps) => Math.trunc((ps.run_us_window * 1000) / windowUs)),
    };
  }

  exportTelemetry() {
    const windowUs = this.window_ms * 1000;
    const totalBudgetPct = this.parts.reduce((acc, ps) => acc + ps.budget_pct, 0);
    return {
      abi_version: PGUARD_ABI_VERSION,
      window_ms: this.window_ms,
      tick_us: this.tick_us,
      active_scenario: this.active_scenario,
      fault_injected: this.fault_injected,
      wdog_state: this.wdog_state,
      wdog_missed_pulses: this.wdog_missed_pulses,
      secpol_dropped: this.secpol_dropped,
      secpol_denials: this.secpol_denials,
      pi_boost_count: this.pi_boost_count,
      pi_max_inversion_us: this.pi_max_inversion_us,
      shm_zero_copy_ops: this.shm_zero_copy_ops,
      shm_contention_us: this.shm_contention_us,
      total_budget_pct: totalBudgetPct,
      partition_count: PGUARD_MAX_PARTITIONS,
      parts: this.parts.map((ps) => ({
        id: ps.id,
        name: ps.name,
        budget_pct: ps.budget_pct,
        crit_budget_us: ps.critical_budget_us,
        run_us: ps.run_us_window,
        crit_us: ps.crit_us_window,
        util_permille: windowUs > 0 ? Math.trunc((ps.run_us_window * 1000) / windowUs) : 0,
        prio_base: ps.prio_base,
        prio_eff: ps.prio_effective,
        preemptions: ps.preemptions,
        bankrupt_events: ps.bankrupt_events,
        flags: ps.flags,
      })),
    };
  }

  handleDevctl(dcmd, payload = null) {
    switch (dcmd) {
      case DCMD_PGUARD_GET_TELEMETRY:
        return { rc: PGUARD_OK, data: this.exportTelemetry() };
      case DCMD_PGUARD_SET_BUDGETS:
        if (!payload) return { rc: PGUARD_ERR_INVAL };
        return { rc: this.setBudgets(payload.window_ms, payload.budgets_pct) };
      case DCMD_PGUARD_INJECT_FAULT:
        if (!payload) return { rc: PGUARD_ERR_INVAL };
        if (payload.fault_kind >= 1 && payload.fault_kind <= 5) {
          return { rc: this.setScenario(payload.fault_kind, payload.enable) };
        }
        this.fault_injected = payload.enable ? 1 : 0;
        return { rc: PGUARD_OK };
      case DCMD_PGUARD_ARM_CRITICAL:
        if (!payload) return { rc: PGUARD_ERR_INVAL };
        return this.armCritical(payload.part_id, payload.critical_budget_us, payload.armed);
      case DCMD_PGUARD_RESET_STATS:
        this.resetRings();
        return { rc: PGUARD_OK };
      default:
        return { rc: PGUARD_ERR_INVAL };
    }
  }
}
