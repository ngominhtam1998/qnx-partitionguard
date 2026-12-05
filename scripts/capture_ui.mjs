#!/usr/bin/env node
/**
 * QNX-PartitionGuard — Live Headless Chrome CDP Screenshot & Visual QA Capture
 * Copyright (c) 2026 Ngo Minh Tam — MIT License
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const MEDIA_DIR = path.join(ROOT, 'media');
const VSHOT_DIR = path.join(ROOT, 'build', 'video_shots');

fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(VSHOT_DIR, { recursive: true });

function startServer(dir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
  };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.join(dir, safeRel);
      if (!fullPath.startsWith(dir) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(fullPath)] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function createCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let seq = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    }
  });
  return {
    send(method, params = {}) {
      const id = seq++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((res, rej) => pending.set(id, { res, rej }));
    },
    close() {
      ws.close();
    },
  };
}

const SHOTS = [
  { file: 'shot_01_overview.png', vfile: 'vshot_01_pi_rescue.png', scenario: 1, fault: 0, tab: 'c' },
  { file: null, vfile: 'vshot_01b_pi_fault.png', scenario: 1, fault: 1, tab: 'c' },
  { file: 'shot_02_aps_storm.png', vfile: 'vshot_02_aps_storm.png', scenario: 2, fault: 1, tab: 'secpol' },
  { file: 'shot_03_watchdog_devctl.png', vfile: 'vshot_03_watchdog_devctl.png', scenario: 3, fault: 1, tab: 'c' },
  { file: 'shot_04_secpol_probe.png', vfile: 'vshot_04_secpol_probe.png', scenario: 4, fault: 1, tab: 'secpol' },
  { file: 'shot_05_shmem_ring.png', vfile: 'vshot_05_shmem_ring.png', scenario: 5, fault: 0, tab: 'c' },
];

async function main() {
  const chromeExe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const { server, url } = await startServer(DOCS_DIR);
  const port = 9348;
  const profileDir = path.join(ROOT, 'build', 'chrome_shot_profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const chrome = spawn(
    chromeExe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,720',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  try {
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = list.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!wsUrl) throw new Error('Could not connect to Chrome CDP');

    const cdp = await createCdp(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    // Pass 1: 1280x720 screenshots for media/
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 600));

    for (const s of SHOTS) {
      if (!s.file) continue;
      await cdp.send('Runtime.evaluate', {
        expression: `window.__PGUARD_APP__.selectScenario(${s.scenario}, ${s.fault}); window.__PGUARD_APP__.setCodeTab('${s.tab}');`,
      });
      await new Promise((r) => setTimeout(r, 220));
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const outPath = path.join(MEDIA_DIR, s.file);
      fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
      console.log(`Captured 1280x720: ${s.file}`);
    }

    // Pass 2: Crisp native 1920x1080 (1280x720 CSS @ 1.5x DPR) screenshots for 1080p Demo Video
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1.5,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 600));

    for (const s of SHOTS) {
      await cdp.send('Runtime.evaluate', {
        expression: `window.__PGUARD_APP__.selectScenario(${s.scenario}, ${s.fault}); window.__PGUARD_APP__.setCodeTab('${s.tab}');`,
      });
      await new Promise((r) => setTimeout(r, 220));
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const outPath = path.join(VSHOT_DIR, s.vfile);
      fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
      console.log(`Captured 1920x1080: ${s.vfile}`);
    }

    cdp.close();
  } finally {
    chrome.kill();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
