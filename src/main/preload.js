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
  deleteSubscription: (subId) => ipcRenderer.invoke('sub:delete', subId),
  importLinks: (text) => ipcRenderer.invoke('nodes:import', text),
  importJsonFiles: () => ipcRenderer.invoke('nodes:import-json-files'),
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

  // Settings & Logs
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),

  // Event Listeners
  onStatus: (cb) => ipcRenderer.on('vpn:status', (_, data) => cb(data)),
  onLog: (cb) => ipcRenderer.on('vpn:log', (_, data) => cb(data)),
  onStats: (cb) => ipcRenderer.on('vpn:stats', (_, data) => cb(data)),
  onAutoReconnect: (cb) => ipcRenderer.on('vpn:auto-reconnect', (_, data) => cb(data))
});
