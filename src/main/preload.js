const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nepi', {
  // Window controls
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),

  // System & Admin
  getInitData: () => ipcRenderer.invoke('app:init'),
  relaunchAsAdmin: () => ipcRenderer.invoke('app:relaunch-admin'),

  // Connection
  connect: (nodeId) => ipcRenderer.invoke('vpn:connect', nodeId),
  disconnect: () => ipcRenderer.invoke('vpn:disconnect'),

  // Subscriptions & Nodes
  addSubscription: (name, url) => ipcRenderer.invoke('sub:add', { name, url }),
  refreshSubscription: (subId) => ipcRenderer.invoke('sub:refresh', subId),
  refreshAllSubscriptions: () => ipcRenderer.invoke('sub:refresh-all'),
  deleteSubscription: (subId) => ipcRenderer.invoke('sub:delete', subId),
  importLinks: (text) => ipcRenderer.invoke('nodes:import', text),
  importJsonFiles: () => ipcRenderer.invoke('nodes:import-json-files'),
  setOvpnAuth: (nodeId, username, password) => ipcRenderer.invoke('nodes:set-ovpn-auth', { nodeId, username, password }),
  deleteNode: (nodeId) => ipcRenderer.invoke('nodes:delete', nodeId),
  selectNode: (nodeId) => ipcRenderer.invoke('nodes:select', nodeId),
  pingNode: (nodeId) => ipcRenderer.invoke('nodes:ping', nodeId),
  pingAllNodes: () => ipcRenderer.invoke('nodes:ping-all'),

  // Per-App Proxy, Monitor, Blocking & Speed Limits
  getRunningApps: () => ipcRenderer.invoke('apps:running'),
  pickExeFile: () => ipcRenderer.invoke('apps:pick-exe'),
  saveSelectedApps: (apps) => ipcRenderer.invoke('apps:save', apps),
  toggleBlockApp: (appName) => ipcRenderer.invoke('apps:toggle-block', appName),
  setAppSpeedLimit: (appName, kbps) => ipcRenderer.invoke('apps:speed-limit', { appName, kbps }),
  pingApp: (appName) => ipcRenderer.invoke('apps:ping', appName),

  // Traffic History
  getTrafficHistory: (period, offset) => ipcRenderer.invoke('traffic:query', { period, offset }),

  // Settings & Logs
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),

  // Diagnostics (sanitized memory metrics only)
  getMemoryDiagnostics: async () => {
    const mainDiag = await ipcRenderer.invoke('app:memory-diagnostics');
    let rendererMemory = null;
    let rendererHeap = null;
    let blinkMemory = null;
    try {
      const m = await process.getProcessMemoryInfo();
      rendererMemory = {
        privateMB: Number(((m.private || 0) / 1024).toFixed(2)),
        residentSetMB: Number(((m.residentSet || 0) / 1024).toFixed(2)),
        sharedMB: Number(((m.shared || 0) / 1024).toFixed(2))
      };
    } catch {}
    try {
      const h = process.getHeapStatistics();
      rendererHeap = {
        usedHeapMB: Number(((h.usedHeapSize || 0) / 1024).toFixed(2)),
        totalHeapMB: Number(((h.totalHeapSize || 0) / 1024).toFixed(2)),
        heapLimitMB: Number(((h.heapSizeLimit || 0) / 1024).toFixed(2))
      };
    } catch {}
    try {
      if (typeof process.getBlinkMemoryInfo === 'function') {
        const b = process.getBlinkMemoryInfo();
        blinkMemory = {
          allocatedMB: Number(((b.allocated || 0) / 1024).toFixed(2)),
          markedMB: Number(((b.marked || 0) / 1024).toFixed(2)),
          totalMB: Number(((b.total || 0) / 1024).toFixed(2))
        };
      }
    } catch {}
    return {
      ...mainDiag,
      rendererProcess: {
        pid: process.pid,
        memory: rendererMemory,
        heap: rendererHeap,
        blink: blinkMemory
      }
    };
  },

  // Event Listeners
  onStatus: (cb) => ipcRenderer.on('vpn:status', (_, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('vpn:log', (_, data) => cb(data)),
  onLogsBatch: (cb) => ipcRenderer.on('vpn:logs-batch', (_, data) => cb(data)),
  onStats: (cb) => ipcRenderer.on('vpn:stats', (_, data) => cb(data)),
  onAutoReconnect: (cb) => ipcRenderer.on('vpn:auto-reconnect', (_, data) => cb(data)),
  onSubsUpdated: (cb) => ipcRenderer.on('subs:updated', (_, data) => cb(data))
});
