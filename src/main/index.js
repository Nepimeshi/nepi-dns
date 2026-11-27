const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { Store } = require('./store');
const { SingBoxManager } = require('./singboxManager');
const { parseSubscriptionContent, parseUserInfoHeader } = require('../core/parser');

const APP_ROOT = path.resolve(__dirname, '..', '..');
let mainWindow = null;
let store = null;
let manager = null;

function getSingBoxBinPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin', 'sing-box.exe');
  }
  return path.join(APP_ROOT, 'bin', 'sing-box.exe');
}

function getXrayBinPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin', 'xray.exe');
  }
  return path.join(APP_ROOT, 'bin', 'xray.exe');
}

function createWindow() {
  const iconPath = path.join(APP_ROOT, 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 650,
    frame: false,
    title: 'Nepi DNS',
    icon: iconPath,
    backgroundColor: '#090b12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(APP_ROOT, 'src', 'renderer', 'index.html'));
}

async function fetchSubscriptionUrl(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'v2rayN/6.50 HiddifyNext/2.0 NepiDNS/1.0'
    },
    redirect: 'follow'
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  const text = await res.text();
  const userInfo = parseUserInfoHeader(res.headers.get('subscription-userinfo'));
  const titleHeader = res.headers.get('profile-title');
  let suggestedName = null;
  if (titleHeader) {
    if (titleHeader.startsWith('base64:')) {
      try {
        suggestedName = Buffer.from(titleHeader.slice(7), 'base64').toString('utf8');
      } catch {}
    } else {
      suggestedName = titleHeader;
    }
  }
  return { text, userInfo, suggestedName };
}

async function autoReconnectIfNeeded(reason) {
  const state = store.getState();
  if (!state.settings.autoReconnect) return false;
  if (manager.status !== 'connected' || !manager.activeNode) return false;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vpn:auto-reconnect', { reason, stage: 'start' });
  }
  try {
    await manager.connect(
      manager.activeNode,
      state.settings,
      state.selectedApps,
      state.blockedApps,
      state.appSpeedLimits
    );
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:auto-reconnect', { reason, stage: 'done' });
    }
    return true;
  } catch (err) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:auto-reconnect', { reason, stage: 'error', error: err.message });
    }
    return false;
  }
}

function registerIPC() {
  ipcMain.on('win:minimize', () => mainWindow && mainWindow.minimize());
  ipcMain.on('win:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('win:close', () => mainWindow && mainWindow.close());

  ipcMain.handle('app:init', async () => {
    const isAdmin = await manager.checkIsAdmin();
    return {
      isAdmin,
      state: store.getState(),
      vpnStatus: manager.getStatusPayload(),
      logs: manager.getLogs()
    };
  });

  ipcMain.handle('app:relaunch-admin', async () => {
    await manager.disconnect();
    const exePath = process.execPath;
    const args = app.isPackaged ? '' : process.argv.slice(1).map((a) => `"${a}"`).join(' ');
    const psArgs = args ? `-ArgumentList '${args}'` : '';
    const cmd = `Start-Process -FilePath '${exePath}' ${psArgs} -Verb RunAs`;
    execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, () => {
      app.quit();
    });
    return { ok: true };
  });

  ipcMain.handle('vpn:connect', async (_, nodeId) => {
    const state = store.getState();
    const targetId = nodeId || state.selectedNodeId;
    let node = state.nodes.find((n) => n.id === targetId);
    if (!node) throw new Error('Please select a server first.');

    // Auto-upgrade legacy cached subscription nodes that are missing native xrayConfig
    if (!node.xrayConfig && node.subId && node.subId !== 'manual') {
      const sub = state.subscriptions.find((s) => s.id === node.subId);
      if (sub) {
        try {
          const { text, userInfo } = await fetchSubscriptionUrl(sub.url);
          const refreshed = parseSubscriptionContent(text, sub.id);
          if (refreshed.length > 0) {
            state.nodes = state.nodes.filter((n) => n.subId !== sub.id);
            state.nodes.push(...refreshed);
            sub.nodeCount = refreshed.length;
            sub.userInfo = userInfo || sub.userInfo;
            sub.updatedAt = Date.now();
            const matched = refreshed.find((n) => n.name === node.name && n.host === node.host) || refreshed.find((n) => n.id === node.id) || refreshed[0];
            node = matched;
            store.save();
          }
        } catch {}
      }
    }

    store.setSelectedNode(node.id);
    return await manager.connect(
      node,
      state.settings,
      state.selectedApps,
      state.blockedApps,
      state.appSpeedLimits
    );
  });

  ipcMain.handle('vpn:disconnect', async () => {
    await manager.disconnect();
    return manager.getStatusPayload();
  });

  ipcMain.handle('sub:add', async (_, { name, url }) => {
    const cleanUrl = (url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('Subscription URL must start with http:// or https://');
    }
    const { text, userInfo, suggestedName } = await fetchSubscriptionUrl(cleanUrl);
    const subId = 'sub_' + crypto.randomBytes(5).toString('hex');
    const parsedNodes = parseSubscriptionContent(text, subId);
    if (parsedNodes.length === 0) {
      throw new Error('No valid V2Ray links found in this subscription.');
    }

    const sub = {
      id: subId,
      name: (name || '').trim() || suggestedName || new URL(cleanUrl).hostname,
      url: cleanUrl,
      nodeCount: parsedNodes.length,
      userInfo,
      updatedAt: Date.now()
    };

    const state = store.getState();
    state.subscriptions.push(sub);
    state.nodes.push(...parsedNodes);
    if (!state.selectedNodeId && parsedNodes.length > 0) {
      state.selectedNodeId = parsedNodes[0].id;
    }
    store.save();
    return { sub, nodes: parsedNodes, state };
  });

  ipcMain.handle('sub:refresh', async (_, subId) => {
    const state = store.getState();
    const sub = state.subscriptions.find((s) => s.id === subId);
    if (!sub) throw new Error('Subscription not found');

    const { text, userInfo } = await fetchSubscriptionUrl(sub.url);
    const parsedNodes = parseSubscriptionContent(text, subId);
    if (parsedNodes.length === 0) {
      throw new Error('Refreshed subscription returned 0 valid nodes.');
    }

    state.nodes = state.nodes.filter((n) => n.subId !== subId);
    state.nodes.push(...parsedNodes);
    sub.nodeCount = parsedNodes.length;
    sub.userInfo = userInfo || sub.userInfo;
    sub.updatedAt = Date.now();
    if (!state.nodes.find((n) => n.id === state.selectedNodeId)) {
      state.selectedNodeId = state.nodes[0]?.id || null;
    }
    store.save();
    return { sub, state };
  });

  ipcMain.handle('sub:delete', async (_, subId) => {
    const state = store.getState();
    state.subscriptions = state.subscriptions.filter((s) => s.id !== subId);
    state.nodes = state.nodes.filter((n) => n.subId !== subId);
    if (!state.nodes.find((n) => n.id === state.selectedNodeId)) {
      state.selectedNodeId = state.nodes[0]?.id || null;
    }
    store.save();
    return state;
  });

  ipcMain.handle('nodes:import', async (_, text) => {
    const parsedNodes = parseSubscriptionContent(text, 'manual');
    if (parsedNodes.length === 0) {
      throw new Error('No valid V2Ray links or JSON configs found.');
    }
    const state = store.getState();
    const existingIds = new Set(state.nodes.map((n) => n.id));
    const added = parsedNodes.filter((n) => !existingIds.has(n.id));
    state.nodes.push(...added);
    if (!state.selectedNodeId && state.nodes.length > 0) {
      state.selectedNodeId = state.nodes[0].id;
    }
    store.save();
    return { addedCount: added.length, state };
  });

  ipcMain.handle('nodes:import-json-files', async () => {
    const fs = require('fs');
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import V2Ray / Xray / sing-box JSON Config Files',
      filters: [{ name: 'JSON Config Files', extensions: ['json', 'txt'] }],
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, addedCount: 0, state: store.getState() };

    const state = store.getState();
    const existingIds = new Set(state.nodes.map((n) => n.id));
    let addedCount = 0;

    for (const fp of res.filePaths) {
      try {
        const content = fs.readFileSync(fp, 'utf8');
        const parsed = parseSubscriptionContent(content, 'manual');
        for (const n of parsed) {
          if (!n.name || n.name === `${n.host}:${n.port}`) {
            n.name = path.basename(fp, path.extname(fp));
          }
          if (!existingIds.has(n.id)) {
            existingIds.add(n.id);
            state.nodes.push(n);
            addedCount++;
          }
        }
      } catch {}
    }

    if (addedCount === 0) {
      throw new Error('No new valid V2Ray/Xray/sing-box configs found in the selected file(s).');
    }
    if (!state.selectedNodeId && state.nodes.length > 0) {
      state.selectedNodeId = state.nodes[0].id;
    }
    store.save();
    return { canceled: false, addedCount, state };
  });

  ipcMain.handle('nodes:delete', async (_, nodeId) => {
    const state = store.getState();
    state.nodes = state.nodes.filter((n) => n.id !== nodeId);
    if (state.selectedNodeId === nodeId) {
      state.selectedNodeId = state.nodes[0]?.id || null;
    }
    store.save();
    return state;
  });

  ipcMain.handle('nodes:select', async (_, nodeId) => {
    const prevId = store.getState().selectedNodeId;
    store.setSelectedNode(nodeId);
    if (prevId !== nodeId && manager.status === 'connected') {
      const node = store.getState().nodes.find((n) => n.id === nodeId);
      if (node) {
        manager.activeNode = node;
        await autoReconnectIfNeeded(`Switched server to ${node.name}`);
      }
    }
    return store.getState();
  });

  ipcMain.handle('nodes:ping', async (_, nodeId) => {
    const node = store.getState().nodes.find((n) => n.id === nodeId);
    if (!node) return -1;
    return await manager.testTcpPing(node.host, node.port, 3000);
  });

  ipcMain.handle('nodes:ping-all', async () => {
    const nodes = store.getState().nodes;
    const results = {};
    const batchSize = 8;
    for (let i = 0; i < nodes.length; i += batchSize) {
      const batch = nodes.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (n) => {
          results[n.id] = await manager.testTcpPing(n.host, n.port, 2500);
        })
      );
    }
    return results;
  });

  ipcMain.handle('apps:running', async () => {
    return await manager.listRunningApps();
  });

  ipcMain.handle('apps:pick-exe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Application (.exe) to Route',
      filters: [{ name: 'Windows Executables', extensions: ['exe'] }],
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || !res.filePaths.length) return [];
    return res.filePaths.map((fp) => ({
      name: path.basename(fp),
      label: path.basename(fp, '.exe'),
      path: fp
    }));
  });

  ipcMain.handle('apps:save', async (_, apps) => {
    store.setSelectedApps(apps);
    await autoReconnectIfNeeded('Per-App Proxy list updated');
    return store.getState();
  });

  ipcMain.handle('apps:toggle-block', async (_, appName) => {
    const state = store.getState();
    const exists = state.blockedApps.some((a) => a.toLowerCase() === appName.toLowerCase());
    if (exists) {
      store.setBlockedApps(state.blockedApps.filter((a) => a.toLowerCase() !== appName.toLowerCase()));
    } else {
      store.setBlockedApps([...state.blockedApps, appName]);
    }
    await autoReconnectIfNeeded(exists ? `Unblocked internet for ${appName}` : `Blocked internet for ${appName}`);
    return { blocked: !exists, state: store.getState() };
  });

  ipcMain.handle('apps:speed-limit', async (_, { appName, kbps }) => {
    store.setAppSpeedLimit(appName, kbps);
    const res = await manager.applyAppSpeedLimit(appName, kbps);
    return { ...res, state: store.getState() };
  });

  ipcMain.handle('apps:ping', async (_, appName) => {
    return await manager.pingAppTarget(appName);
  });

  ipcMain.handle('settings:update', async (_, partial) => {
    const criticalKeys = ['tunMode', 'routingMode', 'remoteDns', 'directDns', 'mtu', 'tunStack', 'strictRoute', 'sniff', 'mixedPort'];
    const isCritical = Object.keys(partial).some((k) => criticalKeys.includes(k));
    const updated = store.updateSettings(partial);
    if (isCritical) {
      await autoReconnectIfNeeded('Network settings updated');
    }
    return updated;
  });

  ipcMain.handle('logs:clear', () => {
    manager.clearLogs();
    return true;
  });
}

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  store = new Store(userDataDir);
  manager = new SingBoxManager(getSingBoxBinPath(), getXrayBinPath(), userDataDir);

  manager.on('status', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:status', payload);
    }
  });
  manager.on('log', (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:log', entry);
    }
  });
  manager.on('stats', (stats) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:stats', stats);
    }
  });

  registerIPC();
  createWindow();
});

app.on('before-quit', async (e) => {
  if (manager && (manager.proc || manager.systemProxyEnabled)) {
    e.preventDefault();
    await manager.disconnect(true);
    app.exit(0);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
