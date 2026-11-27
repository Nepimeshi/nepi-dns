const fs = require('fs');
const path = require('path');

const DEFAULT_STATE = {
  subscriptions: [],
  nodes: [],
  selectedNodeId: null,
  selectedApps: [
    { name: 'Wow.exe', label: 'World of Warcraft', preset: true },
    { name: 'FirestormLauncher.exe', label: 'Firestorm Launcher', preset: true }
  ],
  blockedApps: [], // e.g. ['OneDrive.exe']
  appSpeedLimits: {}, // e.g. { 'chrome.exe': 1024 } in KB/s (0 = unlimited)
  settings: {
    tunMode: true,
    routingMode: 'global', // 'global' | 'per-app-include' | 'per-app-exclude'
    remoteDns: '1.1.1.1',
    directDns: '223.5.5.5',
    mtu: 1400,
    tunStack: 'mixed',
    strictRoute: true,
    sniff: true,
    mixedPort: 10808,
    clashApiPort: 19090,
    setSystemProxyWhenNoTun: true,
    autoReconnect: true
  }
};

class Store {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, 'nepi-dns-state.json');
    this.state = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          ...DEFAULT_STATE,
          ...parsed,
          blockedApps: Array.isArray(parsed.blockedApps) ? parsed.blockedApps : [],
          appSpeedLimits: parsed.appSpeedLimits && typeof parsed.appSpeedLimits === 'object' ? parsed.appSpeedLimits : {},
          settings: {
            ...DEFAULT_STATE.settings,
            ...(parsed.settings || {})
          }
        };
      }
    } catch (err) {
      console.error('Failed to load state:', err);
    }
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to save state:', err);
    }
  }

  getState() {
    return this.state;
  }

  updateSettings(partial) {
    this.state.settings = { ...this.state.settings, ...partial };
    this.save();
    return this.state.settings;
  }

  setSelectedNode(id) {
    this.state.selectedNodeId = id;
    this.save();
  }

  setSelectedApps(apps) {
    this.state.selectedApps = apps;
    this.save();
  }

  setBlockedApps(apps) {
    this.state.blockedApps = Array.from(new Set(apps.map((a) => String(a).trim()).filter(Boolean)));
    this.save();
  }

  setAppSpeedLimit(appName, kbps) {
    const key = String(appName).trim();
    if (!key) return;
    if (!kbps || kbps <= 0) {
      delete this.state.appSpeedLimits[key];
    } else {
      this.state.appSpeedLimits[key] = Number(kbps);
    }
    this.save();
  }
}

module.exports = { Store };
