#!/usr/bin/env node
/**
 * QNX-PartitionGuard — Comprehensive Automated Verification Suite
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 *
 * ZERO external npm dependencies. Runs:
 *   - Deterministic APS, Critical-Time, Bankruptcy, PI-Ceiling, Watchdog & devctl() assertions
 *   - Real QNX 8.0 C99 symbol, #ifdef __QNXNTO__, .secpol least-privilege & IFS buildfile audits
 *   - Native compiled C99 binary (MSVC cl /W4 /WX or gcc/clang) bit-exact parity across all 10 runs
 *   - Live local HTTP + Headless Chrome CDP DOM, Canvas, Overflow (1440x900 & 1280x720) & 0-Error QA
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  PGuardEngine,
  clampCriticalUs,
  computePiCeiling,
  PGUARD_OK,
  PGUARD_ERR_INVAL,
  PGUARD_ERR_PERM,
  PGUARD_ERR_RANGE,
  PGUARD_CAP_PATHSPACE,
  PGUARD_CAP_APS_ROOT,
  PGUARD_CAP_APS_QUERY,
  PGUARD_CAP_MEM_PHYS,
  PGUARD_PFLAG_BANKRUPT_NOW,
  PGUARD_WDOG_NOMINAL,
  PGUARD_WDOG_WARN,
  PGUARD_WDOG_ESCALATED,
  PGUARD_WDOG_FAILSAFE,
  DCMD_PGUARD_GET_TELEMETRY,
  DCMD_PGUARD_SET_BUDGETS,
  DCMD_PGUARD_INJECT_FAULT,
  DCMD_PGUARD_ARM_CRITICAL,
  DCMD_PGUARD_RESET_STATS,
} from '../docs/pguard_engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ============================================================================
// 1. Core APS, Critical-Time, PI-Ceiling, Watchdog & devctl() Unit Assertions
// ============================================================================

test('01. APS budget conservation invariant enforces exact 100% sum', () => {
  const eng = new PGuardEngine();
  assert.equal(eng.exportTelemetry().total_budget_pct, 100);
  assert.equal(eng.setBudgets(25, [50, 20, 20, 10]), PGUARD_OK);
  assert.equal(eng.exportTelemetry().total_budget_pct, 100);
  assert.equal(eng.setBudgets(20, [50, 20, 20, 9]), PGUARD_ERR_INVAL);
  assert.equal(eng.setBudgets(20, [50, 20, 20, 11]), PGUARD_ERR_INVAL);
  assert.equal(eng.setBudgets(20, [60, 20, 20, 0]), PGUARD_ERR_INVAL);
});

test('02. APS window bounds strictly reject <10ms or >100ms', () => {
  const eng = new PGuardEngine();
  assert.equal(eng.setBudgets(9, [45, 25, 15, 15]), PGUARD_ERR_RANGE);
  assert.equal(eng.setBudgets(101, [45, 25, 15, 15]), PGUARD_ERR_RANGE);
  assert.equal(eng.setBudgets(10, [45, 25, 15, 15]), PGUARD_OK);
  assert.equal(eng.setBudgets(100, [45, 25, 15, 15]), PGUARD_OK);
});

test('03. Critical-time allowance clamps strictly to <= 25% of APS window', () => {
  assert.equal(clampCriticalUs(20, 99999), 5000);
  assert.equal(clampCriticalUs(40, 25000), 10000);
  assert.equal(clampCriticalUs(20, 2000), 2000);

  const eng = new PGuardEngine();
  const res = eng.handleDevctl(DCMD_PGUARD_ARM_CRITICAL, {
    part_id: 0,
    critical_budget_us: 80000,
    armed: 1,
  });
  assert.equal(res.rc, PGUARD_OK);
  assert.equal(res.clamped_us, 5000);
});

test('04. Priority-Inheritance ceiling boosts low-prio holder to safety waiter priority', () => {
  const boosted = computePiCeiling(22, 52, 1);
  assert.equal(boosted.prio, 52);
  assert.equal(boosted.boosted, 1);

  const unguarded = computePiCeiling(22, 52, 0);
  assert.equal(unguarded.prio, 22);
  assert.equal(unguarded.boosted, 0);
});

test('05. Scenario 1: QNX MsgSend PI bounds latency to 18us vs 840us unguarded inversion', () => {
  const engGuard = new PGuardEngine();
  engGuard.setScenario(1, 0);
  for (let i = 0; i < 240; i++) engGuard.stepTick();
  const telGuard = engGuard.exportTelemetry();
  assert.equal(telGuard.pi_max_inversion_us, 18);
  assert.ok(telGuard.pi_boost_count >= 60);

  const engFault = new PGuardEngine();
  engFault.setScenario(1, 1);
  for (let i = 0; i < 240; i++) engFault.stepTick();
  const telFault = engFault.exportTelemetry();
  assert.equal(telFault.pi_max_inversion_us, 840);
  assert.equal(telFault.pi_boost_count, 0);
});

test('06. Scenario 2: Rogue 100% CPU storm contained — safety_ctrl holds >= 45.0% guaranteed floor', () => {
  const eng = new PGuardEngine();
  eng.setScenario(2, 0);
  for (let i = 0; i < 240; i++) eng.stepTick();
  const tel = eng.exportTelemetry();
  assert.ok(tel.parts[0].util_permille >= 450, `Expected safety_ctrl >= 450 permille, got ${tel.parts[0].util_permille}`);
  assert.equal(tel.parts[0].bankrupt_events, 0);
  assert.ok(tel.parts[3].preemptions > 50, 'Expected rogue_infotain to be throttled by APS');
});

test('07. Scenario 2 fault: Critical overrun deterministically triggers APS bankruptcy detection', () => {
  const eng = new PGuardEngine();
  eng.setScenario(2, 1);
  for (let i = 0; i < 240; i++) eng.stepTick();
  const tel = eng.exportTelemetry();
  assert.ok(tel.parts[0].bankrupt_events > 0);
  assert.ok((tel.parts[0].flags & PGUARD_PFLAG_BANKRUPT_NOW) !== 0);
  assert.equal(tel.parts[0].crit_us, tel.parts[0].crit_budget_us);
});

test('08. Scenario 3: Watchdog pulse timeout FSM steps NOMINAL->WARN->ESCALATED->FAILSAFE->NOMINAL', () => {
  const eng = new PGuardEngine();
  assert.equal(eng.wdog_state, PGUARD_WDOG_NOMINAL);
  eng.wdogPulseEvent(0);
  assert.equal(eng.wdog_state, PGUARD_WDOG_WARN);
  eng.wdogPulseEvent(0);
  assert.equal(eng.wdog_state, PGUARD_WDOG_ESCALATED);
  assert.equal(eng.parts[0].critical_budget_us, 3000);
  eng.wdogPulseEvent(0);
  assert.equal(eng.wdog_state, PGUARD_WDOG_FAILSAFE);
  eng.wdogPulseEvent(1);
  assert.equal(eng.wdog_state, PGUARD_WDOG_NOMINAL);
  assert.equal(eng.wdog_missed_pulses, 0);
});

test('09. Scenario 3 permanent timeout holds FAIL-SAFE and fences rogue_infotain', () => {
  const eng = new PGuardEngine();
  eng.setScenario(3, 1);
  for (let i = 0; i < 240; i++) eng.stepTick();
  const tel = eng.exportTelemetry();
  assert.equal(tel.wdog_state, PGUARD_WDOG_FAILSAFE);
  assert.ok(tel.wdog_missed_pulses >= 3);
  assert.ok(tel.parts[3].util_permille <= 50, 'Expected rogue_infotain fenced in FAIL-SAFE');
});

test('10. Scenario 4: Post-attach capability drop revokes PATHSPACE/APS_ROOT/MEM_PHYS with EPERM', () => {
  const eng = new PGuardEngine();
  assert.equal(eng.checkCapability(PGUARD_CAP_PATHSPACE), PGUARD_OK);
  eng.dropInitCaps();
  assert.equal(eng.secpol_dropped, 1);
  assert.equal(eng.checkCapability(PGUARD_CAP_PATHSPACE), PGUARD_ERR_PERM);
  assert.equal(eng.checkCapability(PGUARD_CAP_APS_ROOT), PGUARD_ERR_PERM);
  assert.equal(eng.checkCapability(PGUARD_CAP_MEM_PHYS), PGUARD_ERR_PERM);
  assert.equal(eng.checkCapability(PGUARD_CAP_APS_QUERY), PGUARD_OK);
  assert.equal(eng.secpol_denials, 3);
});

test('11. Scenario 5: Zero-copy shm_open_handle ring tracks throughput and contention latency', () => {
  const engClean = new PGuardEngine();
  engClean.setScenario(5, 0);
  for (let i = 0; i < 240; i++) engClean.stepTick();
  const tClean = engClean.exportTelemetry();
  assert.equal(tClean.shm_contention_us, 12);
  assert.ok(tClean.shm_zero_copy_ops >= 600);

  const engPress = new PGuardEngine();
  engPress.setScenario(5, 1);
  for (let i = 0; i < 240; i++) engPress.stepTick();
  const tPress = engPress.exportTelemetry();
  assert.equal(tPress.shm_contention_us, 164);
  assert.ok(tPress.pi_boost_count > 0);
});

test('12. /dev/pguard devctl() dispatcher handles all 5 DCMD opcodes & rejects unknown cmds', () => {
  const eng = new PGuardEngine();
  assert.equal(eng.handleDevctl(DCMD_PGUARD_SET_BUDGETS, { window_ms: 40, budgets_pct: [40, 30, 20, 10] }).rc, PGUARD_OK);
  assert.equal(eng.handleDevctl(DCMD_PGUARD_INJECT_FAULT, { fault_kind: 2, enable: 1 }).rc, PGUARD_OK);
  eng.stepTick();
  assert.equal(eng.handleDevctl(DCMD_PGUARD_RESET_STATS).rc, PGUARD_OK);
  const tel = eng.handleDevctl(DCMD_PGUARD_GET_TELEMETRY).data;
  assert.equal(tel.tick_us, 0);
  assert.equal(tel.window_ms, 40);
  assert.equal(eng.handleDevctl('DCMD_UNKNOWN').rc, PGUARD_ERR_INVAL);
});

// ============================================================================
// 2. QNX 8.0 C99, .secpol & IFS Buildfile Static Integrity Audits
// ============================================================================

test('13. QNX 8.0 C99 resource manager & devctl ABI symbol integrity', () => {
  const resmgr = readText('qnx-c/src/pguard_resmgr.c');
  const devctlH = readText('qnx-c/include/pguard_devctl.h');
  const required = [
    '#ifdef __QNXNTO__',
    'dispatch_create',
    'resmgr_attach',
    'PGUARD_DEVICE_PATH',
    '_FTYPE_ANY',
    'iofunc_attr_init',
    'iofunc_func_init',
    'secpol_transition_type',
    'PTHREAD_PRIO_INHERIT',
    'DCMD_PGUARD_GET_TELEMETRY',
    'DCMD_PGUARD_SET_BUDGETS',
    'DCMD_PGUARD_INJECT_FAULT',
    'DCMD_PGUARD_ARM_CRITICAL',
  ];
  for (const sym of required) {
    assert.ok(resmgr.includes(sym) || devctlH.includes(sym), `Missing required QNX resmgr symbol: ${sym}`);
  }
  assert.ok(devctlH.includes('"/dev/pguard"'));
});

test('14. QNX 8.0 APS kernel, pulse watchdog & zero-copy shmem symbol integrity', () => {
  const aps = readText('qnx-c/src/pguard_aps.c');
  const required = [
    '#ifdef __QNXNTO__',
    '<sys/sched_aps.h>',
    'SCHED_APS_QUERY_PARMS',
    'SCHED_APS_QUERY_PARTITION',
    'SCHED_APS_LOOKUP',
    'SCHED_APS_MODIFY_PARTITION',
    'SCHED_APS_ADD_SECURITY',
    'SCHED_APS_OVERALL_STATS',
    'ChannelCreate(_NTO_CHF_FIXED_PRIORITY | _NTO_CHF_PRIVATE)',
    'MsgSendPulse',
    'TimerTimeout(CLOCK_MONOTONIC, _NTO_TIMEOUT_RECEIVE',
    'shm_create_handle',
    'shm_open_handle',
  ];
  for (const sym of required) {
    assert.ok(aps.includes(sym), `Missing required QNX APS/IPC symbol: ${sym}`);
  }
});

test('15. QNX 8.0 .secpol least-privilege policy lint (zero mem_phys, post-attach drop)', () => {
  const secpol = readText('qnx-c/policy/pguard.secpol');
  assert.ok(secpol.includes('type pguard_init_t;'));
  assert.ok(secpol.includes('type pguard_run_t;'));
  assert.ok(secpol.includes('allow_attach pguard_init_t /dev/pguard;'));
  assert.ok(secpol.includes('allow pguard_init_t pguard_run_t:process transition;'));

  const runBlockMatch = secpol.match(/allow pguard_run_t self:ability \{([^}]*)\}/s);
  assert.ok(runBlockMatch, 'Missing pguard_run_t ability block');
  const runAbilities = runBlockMatch[1];
  assert.ok(!runAbilities.includes('pathspace'), 'pguard_run_t MUST drop pathspace');
  assert.ok(!runAbilities.includes('aps_root'), 'pguard_run_t MUST drop aps_root');
  assert.ok(!runAbilities.includes('mem_phys'), 'pguard_run_t MUST NEVER hold mem_phys');
  assert.ok(runAbilities.includes('nonroot'), 'pguard_run_t MUST enforce nonroot');
});

test('16. QNX 8.0 mkifs bootable IFS buildfiles (x86_64 & aarch64) validation', () => {
  for (const rel of ['qnx-c/ifs/pguard_x86_64.build', 'qnx-c/ifs/pguard_aarch64.build']) {
    const ifs = readText(rel);
    assert.ok(ifs.includes('procnto-smp-instr'), `${rel} missing procnto-smp-instr`);
    assert.ok(ifs.includes('[module=aps]'), `${rel} missing [module=aps]`);
    assert.ok(ifs.includes('secpolpush'), `${rel} missing secpolpush`);
    assert.ok(ifs.includes('pguard_resmgr'), `${rel} missing pguard_resmgr`);
    assert.ok(ifs.includes('tracelogger'), `${rel} missing tracelogger`);
    assert.ok(ifs.includes('/dev/pguard'), `${rel} missing /dev/pguard waitfor`);
    // Verify APS create budgets in IFS sum to exactly 100%
    const budgetMatches = [...ifs.matchAll(/aps create -b (\d+)/g)].map((m) => Number(m[1]));
    assert.equal(budgetMatches.length, 4, `${rel} expected 4 APS partitions`);
    assert.equal(
      budgetMatches.reduce((a, b) => a + b, 0),
      100,
      `${rel} APS partition budgets must sum to 100%`
    );
  }
});

// ============================================================================
// 3. Native Compiled C99 Binary Bit-Exact Parity Test (MSVC / gcc / clang)
// ============================================================================

test('17. Native C99 compilation (/W4 /WX) & 100% bit-exact parity vs JS across all 10 runs (2,400 ticks)', () => {
  const buildDir = path.join(ROOT, 'build', 'verify_host');
  fs.mkdirSync(buildDir, { recursive: true });
  const exePath = path.join(buildDir, process.platform === 'win32' ? 'pguard_host_cli.exe' : 'pguard_host_cli');

  const vcvars = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat';
  let cJsonRaw = '';

  if (process.platform === 'win32' && fs.existsSync(vcvars)) {
    const cmd =
      `cmd /c "call "${vcvars}" >nul && cd /d "${ROOT}" && ` +
      `cl /nologo /W4 /WX /std:c11 /D_CRT_SECURE_NO_WARNINGS /Iqnx-c\\include ` +
      `/Fo"${buildDir}\\\\" /Fe"${exePath}" ` +
      `qnx-c\\src\\pguard_core.c qnx-c\\src\\pguard_aps.c qnx-c\\src\\pguard_resmgr.c qnx-c\\src\\pguard_host_cli.c >nul && ` +
      `"${exePath}" --ticks 240"`;
    cJsonRaw = execSync(cmd, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  } else {
    const cmd =
      `cc -std=c99 -Wall -Wextra -Werror -Iqnx-c/include ` +
      `qnx-c/src/pguard_core.c qnx-c/src/pguard_aps.c qnx-c/src/pguard_resmgr.c qnx-c/src/pguard_host_cli.c ` +
      `-o "${exePath}" && "${exePath}" --ticks 240`;
    cJsonRaw = execSync(cmd, { cwd: ROOT, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  }

  const cData = JSON.parse(cJsonRaw);
  assert.equal(cData.resmgr_selftest_ok, 1);
  assert.equal(cData.runs.length, 10);

  for (const cRun of cData.runs) {
    const eng = new PGuardEngine();
    eng.setScenario(cRun.scenario, cRun.fault_injected);
    for (let t = 0; t < cData.ticks_per_run; t++) eng.stepTick();
    const jsTel = eng.exportTelemetry();

    const tag = `SC-${cRun.scenario} fault=${cRun.fault_injected}`;
    assert.equal(jsTel.window_ms, cRun.window_ms, `${tag} window_ms`);
    assert.equal(jsTel.tick_us, cRun.tick_us, `${tag} tick_us`);
    assert.equal(jsTel.total_budget_pct, cRun.total_budget_pct, `${tag} total_budget_pct`);
    assert.equal(jsTel.wdog_state, cRun.wdog_state, `${tag} wdog_state`);
    assert.equal(jsTel.wdog_missed_pulses, cRun.wdog_missed_pulses, `${tag} wdog_missed_pulses`);
    assert.equal(jsTel.secpol_dropped, cRun.secpol_dropped, `${tag} secpol_dropped`);
    assert.equal(jsTel.secpol_denials, cRun.secpol_denials, `${tag} secpol_denials`);
    assert.equal(jsTel.pi_boost_count, cRun.pi_boost_count, `${tag} pi_boost_count`);
    assert.equal(jsTel.pi_max_inversion_us, cRun.pi_max_inversion_us, `${tag} pi_max_inversion_us`);
    assert.equal(jsTel.shm_zero_copy_ops, cRun.shm_zero_copy_ops, `${tag} shm_zero_copy_ops`);
    assert.equal(jsTel.shm_contention_us, cRun.shm_contention_us, `${tag} shm_contention_us`);

    for (let p = 0; p < 4; p++) {
      assert.deepEqual(jsTel.parts[p], cRun.parts[p], `${tag} part[${p}] parity mismatch`);
    }
  }
});

// ============================================================================
// 4. Live HTTP + Headless Chrome CDP Verification (1440x900 & 1280x720)
// ============================================================================

function startStaticServer(dir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.join(dir, safeRel);
      if (!fullPath.startsWith(dir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });
  return {
    send(method, params = {}) {
      const id = seq++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    onEvent(fn) {
      listeners.push(fn);
    },
    close() {
      ws.close();
    },
  };
}

test('18. Live Headless Chrome QA: 0 console/page errors, 0 overflow (1440x900 & 1280x720), Canvas painted & interactive', async () => {
  const chromeExe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  assert.ok(fs.existsSync(chromeExe), 'Chrome binary required for live headless QA');

  const { server, url } = await startStaticServer(path.join(ROOT, 'docs'));
  const port = 9347;
  const userDataDir = path.join(ROOT, 'build', 'chrome_qa_profile');
  fs.mkdirSync(userDataDir, { recursive: true });

  const chrome = spawn(
    chromeExe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  try {
    let targetWs = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const pages = await res.json();
        const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) {
          targetWs = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // wait for Chrome startup
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(targetWs, 'Failed to connect to Headless Chrome CDP');

    const cdp = await createCdpClient(targetWs);
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];

    cdp.onEvent((ev) => {
      if (ev.method === 'Runtime.exceptionThrown') {
        pageErrors.push(ev.params.exceptionDetails?.text || 'Uncaught exception');
      } else if (ev.method === 'Runtime.consoleAPICalled' && ev.params.type === 'error') {
        consoleErrors.push(ev.params.args.map((a) => a.value || a.description).join(' '));
      } else if (ev.method === 'Network.loadingFailed') {
        failedRequests.push(ev.params.errorText || 'Network failure');
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    for (const [w, h] of [
      [1440, 900],
      [1280, 720],
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: w,
        height: h,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.send('Page.navigate', { url });
      await new Promise((r) => setTimeout(r, 650));

      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const c = document.getElementById('scopeCanvas');
          const ctx = c.getContext('2d');
          const px = ctx.getImageData(0, 0, c.width, c.height).data;
          let nonBg = 0;
          for (let i = 0; i < px.length; i += 16) {
            if (px[i] > 20 || px[i+1] > 24 || px[i+2] > 30) nonBg++;
          }
          return {
            title: document.title,
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            nonBg,
            tabs: document.querySelectorAll('.scenario-btn').length,
            sliders: document.querySelectorAll('.part-slider').length
          };
        })()`,
        returnByValue: true,
      });

      const info = evalRes.result.value;
      assert.ok(info.title.includes('QNX-PartitionGuard'));
      assert.ok(info.scrollW <= info.innerW, `Horizontal overflow at ${w}x${h}: scrollW=${info.scrollW} > innerW=${info.innerW}`);
      assert.ok(info.nonBg > 1200, `Canvas appears blank at ${w}x${h}: nonBg=${info.nonBg}`);
      assert.equal(info.tabs, 5);
      assert.equal(info.sliders, 4);
    }

    // Exercise interactive switching across all 5 scenarios + Fault Toggle
    for (let s = 1; s <= 5; s++) {
      const r = await cdp.send('Runtime.evaluate', {
        expression: `window.__PGUARD_APP__.selectScenario(${s}, ${s === 1 ? 1 : 0})`,
        returnByValue: true,
      });
      assert.equal(r.result.value.active_scenario, s);
      assert.equal(r.result.value.total_budget_pct, 100);
    }

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed network requests: ${failedRequests.join('; ')}`);
    cdp.close();
  } finally {
    chrome.kill();
    server.close();
  }
});
