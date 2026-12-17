const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { Store } = require('./store');
const { SingBoxManager } = require('./singboxManager');
const { TrafficStore } = require('./trafficStore');
const { ConnectionNotifier } = require('./notifier');
const { collectMainDiagnostics } = require('./diagnostics');
const { parseSubscriptionContent, parseUserInfoHeader } = require('../core/parser');

const APP_ROOT = path.resolve(__dirname, '..', '..');
// Eliminate 400+ MB Chromium Direct3D/ANGLE GPU process overhead for a lightweight desktop utility
app.disableHardwareAcceleration();
if (process.platform === 'win32') {
  app.setAppUserModelId('com.nepidns.desktop');
}

let mainWindow = null;
let store = null;
let manager = null;
let trafficStore = null;
let notifier = null;

function slimStateForRenderer(state) {
  if (!state) return state;
  return {
    ...state,
    nodes: (state.nodes || []).map((n) => ({
      id: n.id,
      subId: n.subId,
      name: n.name,
      protocol: n.protocol,
      host: n.host,
      port: n.port,
      transport: n.transport,
      security: n.security,
      gamingScore: n.gamingScore,
      gamingLabel: n.gamingLabel,
      gamingNote: n.gamingNote,
      requiresAuth: Boolean(n.requiresAuth),
      hasOvpnAuth: Boolean(n.ovpnAuth && n.ovpnAuth.username)
    }))
  };
}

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

function getOpenVpnBinPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin', 'openvpn.exe');
  }
  return path.join(APP_ROOT, 'bin', 'openvpn.exe');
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
  mainWindow.webContents.once('did-finish-load', () => {
    refreshAllSubscriptionsOnStartup();
  });
  mainWindow.on('minimize', () => manager && manager.setWindowVisible(false));
  mainWindow.on('hide', () => manager && manager.setWindowVisible(false));
  mainWindow.on('restore', () => manager && manager.setWindowVisible(true));
  mainWindow.on('show', () => manager && manager.setWindowVisible(true));
}

async function fetchSubscriptionUrl(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'v2rayN/6.50 HiddifyNext/2.0 NepiDNS/1.0'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000)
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

async function refreshSingleSubRecord(sub) {
  const state = store.getState();
  const prevSelected = state.nodes.find((n) => n.id === state.selectedNodeId);
  const { text, userInfo } = await fetchSubscriptionUrl(sub.url);
  const parsedNodes = parseSubscriptionContent(text, sub.id);
  if (parsedNodes.length === 0) {
    throw new Error('Refreshed subscription returned 0 valid nodes.');
  }

  state.nodes = state.nodes.filter((n) => n.subId !== sub.id);
  state.nodes.push(...parsedNodes);
  sub.nodeCount = parsedNodes.length;
  sub.userInfo = userInfo || sub.userInfo;
  sub.updatedAt = Date.now();

  if (prevSelected && prevSelected.subId === sub.id) {
    const keep =
      parsedNodes.find((n) => n.id === prevSelected.id) ||
      parsedNodes.find((n) => n.name === prevSelected.name && n.host === prevSelected.host);
    if (keep) state.selectedNodeId = keep.id;
  }
  if (!state.nodes.find((n) => n.id === state.selectedNodeId)) {
    state.selectedNodeId = state.nodes[0]?.id || null;
  }
  return sub;
}

async function refreshAllSubscriptionsOnStartup() {
  const state = store.getState();
  if (!state.subscriptions || state.subscriptions.length === 0) return { updatedCount: 0, failedCount: 0, state };

  let updatedCount = 0;
  let failedCount = 0;

  await Promise.allSettled(
    state.subscriptions.map(async (sub) => {
      try {
        await refreshSingleSubRecord(sub);
        updatedCount++;
      } catch {
        failedCount++;
      }
    })
  );

  if (updatedCount > 0) {
    store.save();
  }
  const latestState = slimStateForRenderer(store.getState());
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('subs:updated', { state: latestState, updatedCount, failedCount });
  }
  return { updatedCount, failedCount, state: latestState };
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
      state.appSpeedLimits,
      { isAutoApply: true }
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
      state: slimStateForRenderer(store.getState()),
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
    await manager.disconnect(true, true);
    if (trafficStore) trafficStore.flush();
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
    await refreshSingleSubRecord(sub);
    store.save();
    return { sub, state: store.getState() };
  });

  ipcMain.handle('sub:refresh-all', async () => {
    return await refreshAllSubscriptionsOnStartup();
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

  ipcMain.handle('nodes:set-ovpn-auth', async (_, { nodeId, username, password }) => {
    const state = store.getState();
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) throw new Error('Server not found.');
    node.ovpnAuth = { username: String(username || '').trim(), password: String(password || '') };
    store.save();
    return slimStateForRenderer(state);
  });

  ipcMain.handle('nodes:import-json-files', async () => {
    const fs = require('fs');
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Config Files (.json, .ovpn, .npvt, .txt)',
      filters: [{ name: 'VPN Config Files', extensions: ['json', 'ovpn', 'npvt', 'txt'] }],
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, addedCount: 0, state: store.getState() };

    const state = store.getState();
    const existingIds = new Set(state.nodes.map((n) => n.id));
    let addedCount = 0;
    let skippedEncryptedNpvt = false;

    for (const fp of res.filePaths) {
      try {
        const content = fs.readFileSync(fp, 'utf8');
        const parsed = parseSubscriptionContent(content, 'manual');
        if (path.extname(fp).toLowerCase() === '.npvt' && parsed.length === 0) {
          skippedEncryptedNpvt = true;
        }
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
      if (skippedEncryptedNpvt) {
        throw new Error('This .npvt file appears to be encrypted/locked by NapsternetV and cannot be imported.');
      }
      throw new Error('No new valid V2Ray/Xray/sing-box/OpenVPN configs found in the selected file(s).');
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

  ipcMain.handle('app:memory-diagnostics', async () => {
    return await collectMainDiagnostics();
  });

  ipcMain.handle('traffic:query', (_, { period, offset } = {}) => {
    return trafficStore.query(period || 'daily', offset || 0);
  });
}

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  const iconPath = path.join(APP_ROOT, 'assets', 'icon.png');
  store = new Store(userDataDir);
  trafficStore = new TrafficStore(userDataDir);
  notifier = new ConnectionNotifier(iconPath, () => store.getState().settings.connectionNotifications !== false);
  manager = new SingBoxManager(getSingBoxBinPath(), getXrayBinPath(), userDataDir, getOpenVpnBinPath());

  manager.on('status', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:status', payload);
    }
  });
  manager.on('traffic-delta', ({ dDl, dUl, perAppDeltas }) => {
    trafficStore.recordDelta(dDl, dUl, perAppDeltas);
  });
  manager.on('connection-event', (ev) => {
    if (!notifier || !ev) return;
    if (ev.type === 'connected') notifier.onConnected(ev.serverName, { isAutoApply: !!ev.isAutoApply });
    else if (ev.type === 'disconnected') notifier.onIntentionalDisconnect();
    else if (ev.type === 'dropped') notifier.onUnexpectedDrop(ev.serverName);
  });
  manager.on('logs-batch', (batch) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn:logs-batch', batch);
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
  if (trafficStore) trafficStore.flush();
  if (manager && (manager.proc || manager.ovpnProc || manager.systemProxyEnabled)) {
    e.preventDefault();
    await manager.disconnect(true, false);
    if (trafficStore) trafficStore.flush();
    app.exit(0);
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
