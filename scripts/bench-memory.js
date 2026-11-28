/**
 * Controlled Electron Memory Benchmark Harness for Nepi DNS.
 * Runs completely offline (does NOT touch VPN / TUN / sing-box / xray).
 * Simulates realistic log + stats + view-switching workloads and reports
 * exact per-process working set, private bytes, JS heap, Blink DOM, and DOM node count.
 */
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { collectMainDiagnostics } = require('../src/main/diagnostics');

const APP_ROOT = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();
const outLines = [];
function logLine(s) {
  outLines.push(s);
  console.log(s);
}

function formatDiag(label, diag, domInfo) {
  logLine(`\n========== ${label} ==========`);
  logLine(`Total Working Set: ${diag.totalWorkingSetMB} MB | Total Private: ${diag.totalPrivateMB} MB`);
  for (const p of diag.processes) {
    logLine(
      `  [${p.type.padEnd(10)}] PID=${String(p.pid).padEnd(6)} WS=${String(p.workingSetMB).padStart(7)} MB | Priv=${String(p.privateMB).padStart(7)} MB | Peak=${String(p.peakWorkingSetMB).padStart(7)} MB`
    );
  }
  if (diag.mainProcess?.heap) {
    logLine(`  Main JS Heap: ${diag.mainProcess.heap.usedHeapMB} MB / ${diag.mainProcess.heap.totalHeapMB} MB`);
  }
  if (domInfo) {
    logLine(
      `  Renderer: JS Heap=${domInfo.heapMB} MB | Blink=${domInfo.blinkMB} MB | Total DOM Nodes=${domInfo.domNodes} | Log Nodes=${domInfo.logNodes}`
    );
  }
}

app.whenReady().then(async () => {
  // Minimal mock IPC so renderer boots cleanly offline
  ipcMain.handle('app:init', async () => ({
    isAdmin: true,
    state: {
      subscriptions: [],
      nodes: Array.from({ length: 25 }, (_, i) => ({
        id: `n_${i}`,
        subId: 'sub_1',
        name: `Server-${i + 1}`,
        protocol: 'VLESS',
        host: `node${i}.example.invalid`,
        port: 443,
        transport: 'TCP',
        security: 'REALITY',
        gamingScore: 'great',
        gamingLabel: 'Gaming Ready (Reality)',
        gamingNote: 'Test'
      })),
      selectedNodeId: 'n_0',
      selectedApps: [],
      blockedApps: [],
      appSpeedLimits: {},
      settings: { tunMode: true, routingMode: 'global', autoReconnect: true }
    },
    vpnStatus: { status: 'connected', activeNodeId: 'n_0', activeNodeName: 'Server-1' },
    logs: []
  }));
  ipcMain.handle('app:memory-diagnostics', async () => await collectMainDiagnostics());
  ipcMain.handle('apps:running', async () => []);
  ipcMain.handle('traffic:query', async (_, { period, offset } = {}) => ({
    period: period || 'daily',
    offset: offset || 0,
    rangeLabel: 'Benchmark Period',
    periodDl: 52428800,
    periodUl: 10485760,
    allTimeDl: 524288000,
    allTimeUl: 104857600,
    summaries: {
      daily: { dl: 52428800, ul: 10485760 },
      weekly: { dl: 209715200, ul: 41943040 },
      monthly: { dl: 524288000, ul: 104857600 }
    },
    series: Array.from({ length: 24 }, (_, h) => ({ label: `${String(h).padStart(2, '0')}:00`, dl: 2000000, ul: 400000 })),
    apps: [{ name: 'steam.exe', dl: 30000000, ul: 5000000, total: 35000000 }]
  }));

  const win = new BrowserWindow({
    width: 1180,
    height: 780,
    show: false,
    webPreferences: {
      preload: path.join(APP_ROOT, 'src', 'main', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  await win.loadFile(path.join(APP_ROOT, 'src', 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 1500));

  const getRendererInfo = async () =>
    await win.webContents.executeJavaScript(`(async () => {
      const d = await window.nepi.getMemoryDiagnostics();
      return {
        heapMB: d.rendererProcess?.heap?.usedHeapMB ?? 0,
        blinkMB: d.rendererProcess?.blink?.allocatedMB ?? 0,
        domNodes: document.getElementsByTagName('*').length,
        logNodes: document.getElementById('logsContainer')?.children.length ?? 0
      };
    })()`);

  // 1. Startup Baseline
  formatDiag('1. STARTUP BASELINE', await collectMainDiagnostics(), await getRendererInfo());

  // 2. Simulate prolonged workload: 12,000 log lines + 60 stats updates + view switching
  const sampleApps = ['opera.exe', 'Telegram.exe', 'steam.exe', 'Discord.exe', 'chrome.exe', 'svchost.exe'];
  const sampleConns = Array.from({ length: 45 }, (_, i) => ({
    id: `c_${i}`,
    process: sampleApps[i % sampleApps.length],
    host: `srv-${i}.example.invalid`,
    port: 443,
    network: 'TCP',
    chains: ['proxy'],
    upload: 1024 * (i + 1),
    download: 4096 * (i + 1)
  }));
  const sampleMonitors = sampleApps.map((name, i) => ({
    name,
    dlSpeed: 50000 * (i + 1),
    ulSpeed: 8000 * (i + 1),
    totalSpeed: 58000 * (i + 1),
    totalDl: 1024 * 1024 * (i + 5),
    totalUl: 1024 * 512 * (i + 2),
    totalBytes: 1024 * 1024 * (i + 6),
    vpnBytes: 1024 * 1024 * (i + 6),
    directBytes: 0,
    activeConns: 8,
    routeType: 'vpn',
    targets: []
  }));

  const LOG_COUNT = 12000;
  for (let i = 0; i < LOG_COUNT; i++) {
    win.webContents.send('vpn:log', {
      time: '12:00:00',
      level: i % 10 === 0 ? 'warn' : 'info',
      message: `+0330 2026-11-28 21:00:00 INFO [${1000000 + i} 0ms] inbound/tun[tun-in]: inbound connection to host-${i % 50}.example.invalid:443`
    });
    if (i % 200 === 0) {
      win.webContents.send('vpn:stats', {
        dlSpeed: 240000 + (i % 50000),
        ulSpeed: 42000 + (i % 10000),
        dlTotal: i * 8192,
        ulTotal: i * 1024,
        connectionCount: sampleConns.length,
        connections: sampleConns,
        appMonitors: sampleMonitors
      });
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  // Repeated view navigation (including Traffic History)
  const views = ['monitor', 'history', 'servers', 'apps', 'settings', 'dashboard'];
  for (let round = 0; round < 6; round++) {
    for (const v of views) {
      await win.webContents.executeJavaScript(`document.querySelector('.nav-item[data-view="${v}"]')?.click()`);
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  await new Promise((r) => setTimeout(r, 1000));
  formatDiag(`2. AFTER WORKLOAD (${LOG_COUNT} logs + 60 stats + 30 view switches)`, await collectMainDiagnostics(), await getRendererInfo());

  // 3. Second prolonged wave (another 12,000 logs + 60 stats + 30 view switches) to verify zero growth
  for (let i = 0; i < LOG_COUNT; i++) {
    win.webContents.send('vpn:log', {
      time: '12:15:00',
      level: i % 10 === 0 ? 'warn' : 'info',
      message: `+0330 2026-11-28 21:15:00 INFO [${2000000 + i} 0ms] inbound/tun[tun-in]: inbound connection to host-${i % 50}.example.invalid:443`
    });
    if (i % 200 === 0) {
      win.webContents.send('vpn:stats', {
        dlSpeed: 310000 + (i % 50000),
        ulSpeed: 55000 + (i % 10000),
        dlTotal: (LOG_COUNT + i) * 8192,
        ulTotal: (LOG_COUNT + i) * 1024,
        connectionCount: sampleConns.length,
        connections: sampleConns,
        appMonitors: sampleMonitors
      });
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  for (let round = 0; round < 6; round++) {
    for (const v of views) {
      await win.webContents.executeJavaScript(`document.querySelector('.nav-item[data-view="${v}"]')?.click()`);
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  await new Promise((r) => setTimeout(r, 1000));
  formatDiag(`3. AFTER 2ND WAVE (24,000 total logs + 120 stats + 60 view switches)`, await collectMainDiagnostics(), await getRendererInfo());

  // 4. Wait 4s to check stabilization after GC
  await new Promise((r) => setTimeout(r, 4000));
  formatDiag('4. AFTER 4s IDLE / GC', await collectMainDiagnostics(), await getRendererInfo());

  if (process.env.BENCH_OUT) {
    fs.writeFileSync(process.env.BENCH_OUT, outLines.join('\n'), 'utf8');
  }
  app.quit();
});
