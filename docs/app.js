/**
 * QNX-PartitionGuard — Interactive Microkernel Gantt & APS Oscilloscope Controller
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 */

import {
  PGuardEngine,
  SCENARIOS,
  PARTITION_COLORS,
  WDOG_LABELS,
  PGUARD_PART_SAFETY_CTRL,
  PGUARD_PFLAG_BANKRUPT_NOW,
  PGUARD_PFLAG_CRITICAL_ARMED,
  PGUARD_PFLAG_PI_BOOSTED,
  PGUARD_WDOG_NOMINAL,
  PGUARD_WDOG_WARN,
  PGUARD_WDOG_ESCALATED,
  PGUARD_WDOG_FAILSAFE,
  DCMD_PGUARD_GET_TELEMETRY,
  clampCriticalUs,
} from './pguard_engine.js';

const HISTORY_LIMIT = 240;

const state = {
  engine: new PGuardEngine(),
  scenarioId: 1,
  faultInjected: 0,
  windowMs: 20,
  budgets: [45, 25, 15, 15],
  critArmed: 1,
  critRequestedUs: 2000,
  playing: true,
  codeTab: 'c',
  samples: [],
  events: [],
  cursorIndex: 239,
  lastFrameTs: 0,
  accumMs: 0,
};

const dom = {
  scenarioTabs: document.getElementById('scenarioTabs'),
  btnFaultToggle: document.getElementById('btnFaultToggle'),
  scenarioTitle: document.getElementById('scenarioTitle'),
  scenarioDesc: document.getElementById('scenarioDesc'),
  scenarioModeBadge: document.getElementById('scenarioModeBadge'),
  scopeCanvas: document.getElementById('scopeCanvas'),
  scopeMeta: document.getElementById('scopeMeta'),
  btnPlayPause: document.getElementById('btnPlayPause'),
  btnStep: document.getElementById('btnStep'),
  btnReset: document.getElementById('btnReset'),
  scrubberRange: document.getElementById('scrubberRange'),
  scrubberVal: document.getElementById('scrubberVal'),
  windowRange: document.getElementById('windowRange'),
  windowVal: document.getElementById('windowVal'),
  pillSecpol: document.getElementById('pillSecpol'),
  pillWdog: document.getElementById('pillWdog'),
  pillSum: document.getElementById('pillSum'),
  clockReadout: document.getElementById('clockReadout'),
  kpiPiLatency: document.getElementById('kpiPiLatency'),
  kpiSafetyFloor: document.getElementById('kpiSafetyFloor'),
  kpiPreemptions: document.getElementById('kpiPreemptions'),
  kpiSecpolDenials: document.getElementById('kpiSecpolDenials'),
  kpiShmOps: document.getElementById('kpiShmOps'),
  tabCodeC: document.getElementById('tabCodeC'),
  tabCodeSecpol: document.getElementById('tabCodeSecpol'),
  codeInspector: document.getElementById('codeInspector'),
  eventLog: document.getElementById('eventLog'),
  eventCountMeta: document.getElementById('eventCountMeta'),
  partList: document.getElementById('partList'),
  budgetSumBadge: document.getElementById('budgetSumBadge'),
  btnResetBudgets: document.getElementById('btnResetBudgets'),
  btnArmCritical: document.getElementById('btnArmCritical'),
  btnExportJson: document.getElementById('btnExportJson'),
  telConservation: document.getElementById('telConservation'),
  telCritClamp: document.getElementById('telCritClamp'),
  telPiRescues: document.getElementById('telPiRescues'),
  telWdogMisses: document.getElementById('telWdogMisses'),
  telCapDrop: document.getElementById('telCapDrop'),
  telShmWait: document.getElementById('telShmWait'),
};

function recordKernelEvents(sample, tel) {
  const tStr = `${String(sample.tick_us).padStart(5, ' ')}us`;
  if (sample.flags & (1 << 1)) {
    state.events.push({
      t: tStr,
      cls: 'evt-tag-pi',
      tag: 'PI-BOOST',
      msg: `telemetry_io boosted P22->P52 (MsgSend rescue, max=${tel.pi_max_inversion_us}us)`,
    });
  }
  if (sample.flags & (1 << 0)) {
    state.events.push({
      t: tStr,
      cls: 'evt-tag-crit',
      tag: 'CRIT-BURST',
      msg: `safety_ctrl critical burst (${tel.parts[0].crit_us}/${tel.parts[0].crit_budget_us}us)`,
    });
  }
  if (sample.flags & (1 << 3)) {
    let msg = 'Fault event detected';
    if (state.scenarioId === 1) {
      msg = 'Unbounded priority inversion stall (840us) — PI disabled';
    } else if (state.scenarioId === 2) {
      msg = `SCHED_APS_PSTATS_IS_BANKRUPT_NOW (safety_ctrl crit=${tel.parts[0].crit_us}us)`;
    } else if (state.scenarioId === 3) {
      msg = `TimerTimeout pulse miss -> WDOG ${WDOG_LABELS[tel.wdog_state]}`;
    } else if (state.scenarioId === 4) {
      msg = `secpol EPERM: probe blocked post-pguard_run_t drop (#${tel.secpol_denials})`;
    } else {
      msg = `SHM ring contention surge (${tel.shm_contention_us}us) under rogue load`;
    }
    state.events.push({ t: tStr, cls: 'evt-tag-fault', tag: 'KERNEL-EVT', msg });
  } else if (sample.flags & (1 << 2) && state.events.length < 40) {
    state.events.push({
      t: tStr,
      cls: 'evt-tag-aps',
      tag: 'APS-CAP',
      msg: `APS sliding-window throttled over-budget partition (win=${tel.window_ms}ms)`,
    });
  }

  if (state.events.length > 60) {
    state.events.splice(0, state.events.length - 60);
  }
}

function stepEngineOnce() {
  const sample = state.engine.stepTick();
  const tel = state.engine.exportTelemetry();
  state.samples.push(sample);
  if (state.samples.length > HISTORY_LIMIT) {
    state.samples.shift();
  }
  recordKernelEvents(sample, tel);
  state.cursorIndex = state.samples.length - 1;
}

function rebuildSimulation(initialTicks = HISTORY_LIMIT) {
  state.engine.init();
  state.engine.setBudgets(state.windowMs, state.budgets);
  state.engine.armCritical(PGUARD_PART_SAFETY_CTRL, state.critRequestedUs, state.critArmed);
  state.engine.setScenario(state.scenarioId, state.faultInjected);
  state.samples = [];
  state.events = [];
  for (let i = 0; i < initialTicks; i++) {
    stepEngineOnce();
  }
  state.cursorIndex = Math.max(0, state.samples.length - 1);
  renderAll();
}

function rebalanceBudgets(changedIdx, rawVal) {
  const clamped = Math.max(1, Math.min(97, Math.trunc(rawVal)));
  const next = state.budgets.slice();
  const oldVal = next[changedIdx];
  let delta = clamped - oldVal;
  if (delta === 0) return;

  next[changedIdx] = clamped;
  // Distribute -delta across sibling partitions starting from lowest-priority rogue_infotain
  const order = [3, 2, 1, 0].filter((i) => i !== changedIdx);
  for (const idx of order) {
    if (delta === 0) break;
    if (delta > 0) {
      const canTake = next[idx] - 1;
      const take = Math.min(canTake, delta);
      next[idx] -= take;
      delta -= take;
    } else {
      const canAdd = 97 - next[idx];
      const add = Math.min(canAdd, -delta);
      next[idx] += add;
      delta += add;
    }
  }
  const sum = next.reduce((a, b) => a + b, 0);
  if (sum === 100) {
    state.budgets = next;
    rebuildSimulation(HISTORY_LIMIT);
  }
}

function renderScenarioTabs() {
  dom.scenarioTabs.innerHTML = '';
  for (const sc of SCENARIOS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `scenario-btn${sc.id === state.scenarioId ? ' active' : ''}`;
    btn.dataset.scenario = String(sc.id);
    btn.innerHTML = `<span class="sc-code">${sc.code}</span><span>${sc.shortName}</span>`;
    btn.addEventListener('click', () => {
      state.scenarioId = sc.id;
      state.faultInjected = 0;
      rebuildSimulation(HISTORY_LIMIT);
    });
    dom.scenarioTabs.appendChild(btn);
  }
}

function renderScenarioBrief() {
  const sc = SCENARIOS.find((x) => x.id === state.scenarioId) || SCENARIOS[0];
  dom.scenarioTitle.textContent = `${sc.code}: ${sc.title}`;
  dom.scenarioDesc.textContent = sc.summary;

  dom.btnFaultToggle.className = state.faultInjected ? 'btn btn-fault-on' : 'btn btn-fault-off';
  dom.btnFaultToggle.setAttribute('aria-pressed', state.faultInjected ? 'true' : 'false');
  dom.btnFaultToggle.textContent = state.faultInjected
    ? `FAULT ACTIVE · Clear (${sc.faultLabel})`
    : `GUARD ACTIVE · ${sc.faultLabel}`;

  dom.scenarioModeBadge.className = state.faultInjected ? 'pill fault' : 'pill ok';
  dom.scenarioModeBadge.textContent = state.faultInjected ? 'FAULT STRESS' : sc.guardLabel;

  dom.codeInspector.textContent = state.codeTab === 'c' ? sc.cSnippet : sc.secpolSnippet;
}

function renderPartitionCards(tel) {
  dom.partList.innerHTML = '';
  for (let i = 0; i < tel.parts.length; i++) {
    const p = tel.parts[i];
    const color = PARTITION_COLORS[i];
    const utilPct = (p.util_permille / 10).toFixed(1);
    const boosted = (p.flags & PGUARD_PFLAG_PI_BOOSTED) !== 0 || (state.scenarioId === 1 && !state.faultInjected && i === 2);
    const critArmed = (p.flags & PGUARD_PFLAG_CRITICAL_ARMED) !== 0;
    const bankrupt = (p.flags & PGUARD_PFLAG_BANKRUPT_NOW) !== 0 || p.bankrupt_events > 0;

    const card = document.createElement('div');
    card.className = 'part-card';
    card.innerHTML = `
      <div class="part-top">
        <div class="part-id">
          <span class="part-led" style="background:${color}"></span>
          <span>${p.name}</span>
        </div>
        <div class="part-badges">
          <span class="mini-badge${boosted ? ' boost' : ''}">P${p.prio_base}${boosted ? '→P52' : ''}</span>
          ${critArmed ? `<span class="mini-badge crit">CRIT ${p.crit_us}/${p.crit_budget_us}us</span>` : ''}
          ${bankrupt ? `<span class="mini-badge bankrupt">BANKRUPT ×${p.bankrupt_events}</span>` : ''}
        </div>
      </div>
      <div class="part-bar-track" title="Actual utilization ${utilPct}% vs guaranteed floor ${p.budget_pct}%">
        <div class="part-bar-fill" style="width:${Math.min(100, p.util_permille / 10)}%;background:${color}"></div>
        <div class="part-bar-floor" style="left:${p.budget_pct}%"></div>
      </div>
      <div class="part-controls">
        <span>Floor <strong>${p.budget_pct}%</strong></span>
        <input class="part-slider" type="range" min="5" max="75" value="${p.budget_pct}" data-part="${i}" aria-label="${p.name} APS budget percent" />
        <span>Util <strong style="color:${color}">${utilPct}%</strong></span>
      </div>
    `;
    const slider = card.querySelector('.part-slider');
    slider.addEventListener('input', (ev) => {
      rebalanceBudgets(i, Number(ev.target.value));
    });
    dom.partList.appendChild(card);
  }
  dom.budgetSumBadge.textContent = `SUM ${tel.total_budget_pct}%`;
  const clamped = clampCriticalUs(state.windowMs, state.critRequestedUs);
  dom.btnArmCritical.textContent = state.critArmed
    ? `Crit Armed: ${clamped} us`
    : 'Crit Disarmed (Enable)';
}

function renderTelemetryAndKpis(tel) {
  dom.clockReadout.textContent = `t = ${tel.tick_us.toLocaleString('en-US')} us`;
  dom.scopeMeta.textContent = `100 us/tick · ${tel.window_ms} ms APS Window · 4 Partitions`;

  dom.pillSecpol.className = tel.secpol_dropped ? 'pill ok' : 'pill warn';
  dom.pillSecpol.innerHTML = `<span class="pill-dot"></span><span>SECPOL: ${tel.secpol_dropped ? 'pguard_run_t' : 'pguard_init_t'}</span>`;

  const wdogCls =
    tel.wdog_state === PGUARD_WDOG_NOMINAL
      ? 'pill ok'
      : tel.wdog_state === PGUARD_WDOG_WARN
      ? 'pill warn'
      : 'pill fault';
  dom.pillWdog.className = wdogCls;
  dom.pillWdog.innerHTML = `<span class="pill-dot"></span><span>WDOG: ${WDOG_LABELS[tel.wdog_state]}</span>`;

  dom.pillSum.className = tel.total_budget_pct === 100 ? 'pill ok' : 'pill fault';
  dom.pillSum.innerHTML = `<span class="pill-dot"></span><span>APS SUM: ${tel.total_budget_pct}%</span>`;

  // KPI strip
  const piLat = tel.pi_max_inversion_us;
  dom.kpiPiLatency.textContent = piLat > 0 ? `${piLat} us` : '0 us';
  dom.kpiPiLatency.className = `kpi-val ${piLat > 100 ? 'crimson' : 'emerald'}`;

  const safetyUtil = (tel.parts[0].util_permille / 10).toFixed(1);
  dom.kpiSafetyFloor.textContent = `${safetyUtil}%`;
  dom.kpiSafetyFloor.className = `kpi-val ${tel.parts[0].util_permille >= tel.parts[0].budget_pct * 10 - 20 ? 'emerald' : 'amber'}`;

  const totalPre = tel.parts.reduce((acc, p) => acc + p.preemptions, 0);
  dom.kpiPreemptions.textContent = String(totalPre);

  dom.kpiSecpolDenials.textContent = String(tel.secpol_denials);
  dom.kpiSecpolDenials.className = `kpi-val ${tel.secpol_denials > 0 ? 'emerald' : 'cyan'}`;

  dom.kpiShmOps.textContent = String(tel.shm_zero_copy_ops);

  // Telemetry panel
  dom.telConservation.textContent = tel.total_budget_pct === 100 ? '100% PASS' : `${tel.total_budget_pct}% FAIL`;
  dom.telCritClamp.textContent = `${Math.trunc((tel.window_ms * 1000) / 4)} us (25%)`;
  dom.telPiRescues.textContent = String(tel.pi_boost_count);
  dom.telWdogMisses.textContent = String(tel.wdog_missed_pulses);
  dom.telCapDrop.textContent = tel.secpol_dropped ? 'PATHSPACE/APS DROPPED' : 'INIT PRIVILEGED';
  dom.telShmWait.textContent = `${tel.shm_contention_us || 12} us`;
  dom.telShmWait.style.color = tel.shm_contention_us > 50 ? 'var(--crimson)' : 'var(--emerald)';

  // Scrubber & window controls
  const maxIdx = Math.max(0, state.samples.length - 1);
  dom.scrubberRange.max = String(maxIdx);
  dom.scrubberRange.value = String(Math.min(state.cursorIndex, maxIdx));
  const curSample = state.samples[Math.min(state.cursorIndex, maxIdx)];
  dom.scrubberVal.textContent = curSample ? `${(curSample.tick_us / 1000).toFixed(1)} ms` : '0.0 ms';
  dom.windowRange.value = String(state.windowMs);
  dom.windowVal.textContent = `${state.windowMs} ms`;
}

function renderEventLog() {
  dom.eventCountMeta.textContent = `${state.events.length} events`;
  const recent = state.events.slice(-18).reverse();
  if (recent.length === 0) {
    dom.eventLog.innerHTML =
      '<div class="evt-row"><span class="evt-t">00000us</span><span class="evt-tag-aps">[NOMINAL]</span><span class="evt-msg">All 4 QNX 8.0 APS partitions within guaranteed floor</span></div>';
    return;
  }
  dom.eventLog.innerHTML = recent
    .map(
      (e) =>
        `<div class="evt-row"><span class="evt-t">${e.t}</span><span class="${e.cls}">[${e.tag}]</span><span class="evt-msg">${e.msg}</span></div>`
    )
    .join('');
}

function drawOscilloscope(tel) {
  const canvas = dom.scopeCanvas;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 880;
  const cssH = canvas.clientHeight || 318;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Obsidian CRT scope background
  ctx.fillStyle = '#070A0E';
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 112;
  const padR = 14;
  const padT = 18;
  const splitY = Math.round(cssH * 0.56);
  const padB = 20;
  const plotW = Math.max(200, cssW - padL - padR);
  const ganttH = splitY - padT - 10;
  const waveT = splitY + 18;
  const waveH = cssH - waveT - padB;

  // Vertical graticule divisions
  ctx.strokeStyle = 'rgba(50, 64, 84, 0.45)';
  ctx.lineWidth = 1;
  const vDivs = 12;
  for (let i = 0; i <= vDivs; i++) {
    const x = Math.round(padL + (plotW * i) / vDivs) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, cssH - padB);
    ctx.stroke();
  }

  // Pane titles
  ctx.font = '600 10px Cascadia Mono, Consolas, monospace';
  ctx.fillStyle = '#9AA7B8';
  ctx.fillText('LANE / PRIO', 8, padT - 5);
  ctx.fillStyle = '#F59E0B';
  ctx.fillText('MULTI-LANE MICROKERNEL DISPATCH GANTT (100 us/TICK)', padL, padT - 5);

  // Divider line between Gantt & APS Oscilloscope
  ctx.strokeStyle = '#2A3647';
  ctx.beginPath();
  ctx.moveTo(0, splitY);
  ctx.lineTo(cssW, splitY);
  ctx.stroke();

  ctx.fillStyle = '#10B981';
  ctx.fillText('APS SLIDING-WINDOW UTILIZATION (%) VS GUARANTEED FLOOR', padL, splitY + 12);
  ctx.fillStyle = '#9AA7B8';
  ctx.fillText('0..70% SCALE', 8, splitY + 12);

  // 4 Gantt lanes
  const laneH = ganttH / 4;
  for (let p = 0; p < 4; p++) {
    const y = padT + p * laneH;
    ctx.fillStyle = p % 2 === 0 ? 'rgba(17, 22, 29, 0.72)' : 'rgba(11, 14, 18, 0.55)';
    ctx.fillRect(padL, y + 1, plotW, laneH - 2);

    ctx.strokeStyle = 'rgba(35, 45, 59, 0.7)';
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y + laneH) + 0.5);
    ctx.lineTo(cssW, Math.round(y + laneH) + 0.5);
    ctx.stroke();

    // Lane label
    ctx.fillStyle = PARTITION_COLORS[p];
    ctx.fillRect(8, y + laneH * 0.32, 4, laneH * 0.36);
    ctx.font = '600 10.5px Cascadia Mono, Consolas, monospace';
    ctx.fillStyle = '#E2E8F0';
    ctx.fillText(tel.parts[p].name, 16, y + laneH * 0.56);
    ctx.fillStyle = '#64748B';
    ctx.font = '500 9.5px Cascadia Mono, Consolas, monospace';
    ctx.fillText(`P${tel.parts[p].prio_base} · ${tel.parts[p].budget_pct}%`, 16, y + laneH * 0.84);
  }

  // Draw Gantt blocks
  const n = state.samples.length;
  if (n > 0) {
    const stepX = plotW / HISTORY_LIMIT;
    for (let i = 0; i < n; i++) {
      const s = state.samples[i];
      const x = padL + i * stepX;
      const w = Math.max(1.6, stepX - 0.5);
      const y = padT + s.winner_part * laneH + 4;
      const h = laneH - 8;

      ctx.fillStyle = PARTITION_COLORS[s.winner_part];
      ctx.fillRect(x, y, w, h);

      // PI boost highlight stripe (amber halo on telemetry_io)
      if (s.flags & (1 << 1)) {
        ctx.fillStyle = '#F59E0B';
        ctx.fillRect(x, padT + 2 * laneH + 1, w, 3);
      }
      // Critical burst white/emerald crest on safety_ctrl
      if (s.flags & (1 << 0)) {
        ctx.fillStyle = '#ECFDF5';
        ctx.fillRect(x, padT + 1, w, 3);
      }
      // Fault / Denial / Bankruptcy crimson top marker
      if (s.flags & (1 << 3)) {
        ctx.fillStyle = '#EF4444';
        ctx.fillRect(x, padT + ganttH - 3, Math.max(2, w), 3);
      }
    }

    // Horizontal scale lines for APS waveform (0%, 25%, 45%, 70%)
    const maxPct = 70;
    const refs = [
      { pct: 0, label: '0%', col: 'rgba(100,116,139,0.4)' },
      { pct: 15, label: '15%', col: 'rgba(56,189,248,0.22)' },
      { pct: 25, label: '25%', col: 'rgba(245,158,11,0.25)' },
      { pct: tel.parts[0].budget_pct, label: `${tel.parts[0].budget_pct}% FLOOR`, col: 'rgba(16,185,129,0.65)' },
      { pct: 70, label: '70%', col: 'rgba(100,116,139,0.35)' },
    ];
    ctx.font = '600 9.5px Cascadia Mono, Consolas, monospace';
    for (const r of refs) {
      const ry = waveT + waveH - (Math.min(maxPct, r.pct) / maxPct) * waveH;
      ctx.save();
      ctx.strokeStyle = r.col;
      if (r.label.includes('FLOOR')) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(ry) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(ry) + 0.5);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = r.label.includes('FLOOR') ? '#10B981' : '#64748B';
      ctx.fillText(r.label, 8, ry + 3);
    }

    // Plot 4 APS sliding-window waveforms
    for (let p = 3; p >= 0; p--) {
      ctx.strokeStyle = PARTITION_COLORS[p];
      ctx.lineWidth = p === 0 ? 2.1 : 1.45;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const pct = Math.min(maxPct, state.samples[i].util_permille[p] / 10);
        const x = padL + i * stepX + stepX * 0.5;
        const y = waveT + waveH - (pct / maxPct) * waveH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Active microsecond cursor hairline
    const cIdx = Math.min(state.cursorIndex, n - 1);
    const cx = Math.round(padL + cIdx * stepX + stepX * 0.5) + 0.5;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, cssH - padB);
    ctx.stroke();

    // Time axis footer ticks
    const firstUs = state.samples[0].tick_us;
    const lastUs = state.samples[n - 1].tick_us;
    ctx.fillStyle = '#64748B';
    ctx.font = '500 9.5px Cascadia Mono, Consolas, monospace';
    ctx.fillText(`${(firstUs / 1000).toFixed(1)} ms`, padL, cssH - 5);
    ctx.fillText(`${(((firstUs + lastUs) / 2) / 1000).toFixed(1)} ms`, padL + plotW * 0.46, cssH - 5);
    ctx.fillText(`${(lastUs / 1000).toFixed(1)} ms`, padL + plotW - 42, cssH - 5);
  }
}

function renderAll() {
  const tel = state.engine.handleDevctl(DCMD_PGUARD_GET_TELEMETRY).data;
  renderScenarioTabs();
  renderScenarioBrief();
  renderTelemetryAndKpis(tel);
  renderPartitionCards(tel);
  renderEventLog();
  drawOscilloscope(tel);
  dom.btnPlayPause.textContent = state.playing ? 'Pause' : 'Play';
}

function downloadAuditReport() {
  const tel = state.engine.handleDevctl(DCMD_PGUARD_GET_TELEMETRY).data;
  const sc = SCENARIOS.find((x) => x.id === state.scenarioId) || SCENARIOS[0];
  const report = {
    tool: 'QNX-PartitionGuard',
    target: 'QNX Neutrino 8.0 (APS + /dev/pguard + secpol)',
    generated_utc: new Date().toISOString(),
    scenario: { id: sc.id, code: sc.code, title: sc.title, fault_injected: Boolean(state.faultInjected) },
    invariants: {
      aps_budget_sum_100: tel.total_budget_pct === 100,
      secpol_post_attach_dropped: tel.secpol_dropped === 1,
      critical_budget_clamped: tel.parts[0].crit_budget_us <= Math.trunc((tel.window_ms * 1000) / 4),
    },
    telemetry: tel,
    recent_events: state.events.slice(-25),
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `qnx_partitionguard_audit_sc0${sc.id}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Event Wiring
dom.btnFaultToggle.addEventListener('click', () => {
  state.faultInjected = state.faultInjected ? 0 : 1;
  rebuildSimulation(HISTORY_LIMIT);
});

dom.btnPlayPause.addEventListener('click', () => {
  state.playing = !state.playing;
  dom.btnPlayPause.textContent = state.playing ? 'Pause' : 'Play';
});

dom.btnStep.addEventListener('click', () => {
  state.playing = false;
  stepEngineOnce();
  renderAll();
});

dom.btnReset.addEventListener('click', () => {
  rebuildSimulation(HISTORY_LIMIT);
});

dom.scrubberRange.addEventListener('input', (ev) => {
  state.playing = false;
  state.cursorIndex = Number(ev.target.value);
  renderAll();
});

dom.windowRange.addEventListener('input', (ev) => {
  state.windowMs = Number(ev.target.value);
  rebuildSimulation(HISTORY_LIMIT);
});

dom.tabCodeC.addEventListener('click', () => {
  state.codeTab = 'c';
  dom.tabCodeC.classList.add('active');
  dom.tabCodeSecpol.classList.remove('active');
  renderScenarioBrief();
});

dom.tabCodeSecpol.addEventListener('click', () => {
  state.codeTab = 'secpol';
  dom.tabCodeSecpol.classList.add('active');
  dom.tabCodeC.classList.remove('active');
  renderScenarioBrief();
});

dom.btnResetBudgets.addEventListener('click', () => {
  state.budgets = [45, 25, 15, 15];
  state.windowMs = 20;
  rebuildSimulation(HISTORY_LIMIT);
});

dom.btnArmCritical.addEventListener('click', () => {
  state.critArmed = state.critArmed ? 0 : 1;
  rebuildSimulation(HISTORY_LIMIT);
});

dom.btnExportJson.addEventListener('click', downloadAuditReport);

dom.scopeCanvas.addEventListener('click', (ev) => {
  const rect = dom.scopeCanvas.getBoundingClientRect();
  const relX = ev.clientX - rect.left - 112;
  const plotW = Math.max(200, rect.width - 126);
  if (relX >= 0 && relX <= plotW && state.samples.length > 0) {
    state.playing = false;
    state.cursorIndex = Math.max(
      0,
      Math.min(state.samples.length - 1, Math.round((relX / plotW) * (state.samples.length - 1)))
    );
    renderAll();
  }
});

window.addEventListener('resize', () => {
  const tel = state.engine.handleDevctl(DCMD_PGUARD_GET_TELEMETRY).data;
  drawOscilloscope(tel);
});

function animationLoop(ts) {
  if (!state.lastFrameTs) state.lastFrameTs = ts;
  const dt = Math.min(120, ts - state.lastFrameTs);
  state.lastFrameTs = ts;
  if (state.playing) {
    state.accumMs += dt;
    if (state.accumMs >= 85) {
      state.accumMs = 0;
      stepEngineOnce();
      const tel = state.engine.handleDevctl(DCMD_PGUARD_GET_TELEMETRY).data;
      renderTelemetryAndKpis(tel);
      renderEventLog();
      drawOscilloscope(tel);
      // Keep partition utilization bars updated without rebuilding DOM inputs while dragging
      const bars = dom.partList.querySelectorAll('.part-bar-fill');
      const utils = dom.partList.querySelectorAll('.part-controls strong:last-of-type');
      for (let i = 0; i < tel.parts.length; i++) {
        if (bars[i]) bars[i].style.width = `${Math.min(100, tel.parts[i].util_permille / 10)}%`;
        if (utils[i]) utils[i].textContent = `${(tel.parts[i].util_permille / 10).toFixed(1)}%`;
      }
    }
  }
  requestAnimationFrame(animationLoop);
}

// Expose deterministic inspection hook for automated QA verification
window.__PGUARD_APP__ = {
  selectScenario(id, fault = 0) {
    state.scenarioId = id;
    state.faultInjected = fault ? 1 : 0;
    state.playing = false;
    rebuildSimulation(HISTORY_LIMIT);
    return state.engine.exportTelemetry();
  },
  setCodeTab(tab) {
    state.codeTab = tab === 'secpol' ? 'secpol' : 'c';
    dom.tabCodeC.classList.toggle('active', state.codeTab === 'c');
    dom.tabCodeSecpol.classList.toggle('active', state.codeTab === 'secpol');
    renderScenarioBrief();
  },
  getTelemetry() {
    return state.engine.exportTelemetry();
  },
};

rebuildSimulation(HISTORY_LIMIT);
requestAnimationFrame(animationLoop);
