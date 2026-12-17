const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { buildSingBoxConfig, buildXrayConfig } = require('../core/configBuilder');

class SingBoxManager extends EventEmitter {
  constructor(binPath, xrayBinPath, userDataDir, ovpnBinPath = null) {
    super();
    this.binPath = binPath;
    this.xrayBinPath = xrayBinPath;
    this.ovpnBinPath = ovpnBinPath;
    this.configPath = path.join(userDataDir, 'runtime-config.json');
    this.xrayConfigPath = path.join(userDataDir, 'runtime-xray.json');
    this.ovpnConfigPath = path.join(userDataDir, 'runtime-openvpn.ovpn');
    this.ovpnAuthPath = path.join(userDataDir, 'runtime-openvpn-auth.txt');
    this.proc = null;
    this.xrayProc = null;
    this.ovpnProc = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
    this.activeNode = null;
    this.activeSettings = null;
    this.logs = [];
    this.maxLogs = 200;
    this.pendingLogs = [];
    this.logFlushTimer = null;
    this.statsTimer = null;
    this.statsPollMs = 1000;
    this.isPollingStats = false;
    this.windowVisible = true;
    this.intentionalDisconnect = false;
    this.lastTraffic = { upload: 0, download: 0, time: Date.now() };
    this.systemProxyEnabled = false;

    // Per-app live bandwidth tracking (bounded to prevent unbounded growth)
    this.connPrevBytes = new Map(); // connId -> { dl, ul }
    this.appSessionTotals = new Map(); // exeName -> { totalDl, totalUl, vpnBytes, directBytes, lastSeen }
    this.latestAppTargets = new Map(); // exeName -> [{ host, port }]
    this.maxTrackedApps = 100;
  }

  setWindowVisible(visible) {
    const next = !!visible;
    if (this.windowVisible === next) return;
    this.windowVisible = next;
    // Dynamically throttle polling when minimized/hidden, restore 1s when visible
    if (this.status === 'connected' && this.activeSettings) {
      this.startStatsPolling(this.activeSettings.clashApiPort || 19090);
    }
  }

  pushLog(level, message) {
    const clean = String(message).replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!clean) return;
    const entry = {
      time: new Date().toLocaleTimeString(),
      level,
      message: clean
    };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.splice(0, this.logs.length - this.maxLogs);
    }
    this.pendingLogs.push(entry);
    if (this.pendingLogs.length > this.maxLogs) {
      this.pendingLogs.splice(0, this.pendingLogs.length - this.maxLogs);
    }
    if (!this.logFlushTimer) {
      this.logFlushTimer = setTimeout(() => {
        this.logFlushTimer = null;
        if (this.pendingLogs.length > 0) {
          const batch = this.pendingLogs;
          this.pendingLogs = [];
          this.emit('logs-batch', batch);
        }
      }, 250);
    }
  }

  getLogs() {
    return this.logs;
  }

  clearLogs() {
    this.logs = [];
    this.pendingLogs = [];
  }

  checkIsAdmin() {
    return new Promise((resolve) => {
      execFile('net', ['session'], { windowsHide: true }, (err) => {
        resolve(!err);
      });
    });
  }

  // Apply or clear Windows QoS bandwidth limit for an app (requires Admin)
  applyAppSpeedLimit(exeName, kbps) {
    return new Promise((resolve) => {
      const safeName = 'NepiDNS_Limit_' + exeName.replace(/[^a-zA-Z0-9_]/g, '_');
      const bps = Math.round(Number(kbps) * 1024 * 8);
      const script =
        !kbps || kbps <= 0
          ? `Remove-NetQosPolicy -Name '${safeName}' -Confirm:$false -ErrorAction SilentlyContinue`
          : `Remove-NetQosPolicy -Name '${safeName}' -Confirm:$false -ErrorAction SilentlyContinue; New-NetQosPolicy -Name '${safeName}' -AppPathNameMatchCondition '${exeName}' -ThrottleRateActionBitsPerSecond ${bps} -ErrorAction Stop`;

      execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true }, (err) => {
        if (err) {
          this.pushLog('warn', `Speed limit for ${exeName}: OS QoS skipped (${err.message.split('\n')[0]})`);
          resolve({ ok: false, qosApplied: false });
        } else {
          this.pushLog(
            'info',
            kbps > 0 ? `Applied ${kbps} KB/s Windows QoS limit on ${exeName}` : `Removed speed limit on ${exeName}`
          );
          resolve({ ok: true, qosApplied: true });
        }
      });
    });
  }

  clearAllSpeedLimits() {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', `Get-NetQosPolicy -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'NepiDNS_Limit_*' } | Remove-NetQosPolicy -Confirm:$false -ErrorAction SilentlyContinue`],
        { windowsHide: true },
        () => resolve()
      );
    });
  }

  setWindowsSystemProxy(enable, port = 10808) {
    return new Promise((resolve) => {
      const regPath = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
      if (enable) {
        execFile('reg', ['add', regPath, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'], { windowsHide: true }, () => {
          execFile('reg', ['add', regPath, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `127.0.0.1:${port}`, '/f'], { windowsHide: true }, () => {
            this.systemProxyEnabled = true;
            this.pushLog('info', `Windows System Proxy enabled (127.0.0.1:${port})`);
            resolve();
          });
        });
      } else {
        execFile('reg', ['add', regPath, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f'], { windowsHide: true }, () => {
          this.systemProxyEnabled = false;
          resolve();
        });
      }
    });
  }

  resolveOpenVpnBinPath() {
    const candidates = [
      this.ovpnBinPath,
      'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe',
      'C:\\Program Files (x86)\\OpenVPN\\bin\\openvpn.exe'
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
    const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of pathEntries) {
      const full = path.join(dir, 'openvpn.exe');
      if (fs.existsSync(full)) return full;
    }
    return null;
  }

  async connect(node, settings, selectedApps, blockedApps = [], appSpeedLimits = {}, { isAutoApply = false } = {}) {
    if (this.proc || this.ovpnProc) {
      await this.disconnect(false, false);
    }

    const isAdmin = await this.checkIsAdmin();

    if (node.ovpnConfig || node.protocol === 'OpenVPN') {
      if (!isAdmin) {
        throw new Error('ADMIN_REQUIRED');
      }
      return await this.connectOpenVpn(node, settings, appSpeedLimits, { isAutoApply });
    }

    if (!fs.existsSync(this.binPath)) {
      throw new Error(`sing-box.exe not found at ${this.binPath}`);
    }

    if (settings.tunMode && !isAdmin) {
      throw new Error('ADMIN_REQUIRED');
    }

    this.intentionalDisconnect = false;
    this.status = 'connecting';
    this.activeNode = node;
    this.activeSettings = settings;
    this.connPrevBytes.clear();
    this.emit('status', this.getStatusPayload());

    let chainSocksPort = null;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });

    // Dual-Core Mode: If node came from an Xray JSON subscription (XHTTP, ML-DSA-65 Reality, etc.),
    // run native xray.exe on local SOCKS5 10809 and chain sing-box TUN -> xray.exe!
    if (node.xrayConfig && this.xrayBinPath && fs.existsSync(this.xrayBinPath)) {
      chainSocksPort = 10809;
      const xrayCfg = buildXrayConfig(node.xrayConfig, chainSocksPort);
      fs.writeFileSync(this.xrayConfigPath, JSON.stringify(xrayCfg, null, 2), 'utf8');
      this.pushLog('info', `Starting Xray-core (native ${node.transport} / ${node.security}) on 127.0.0.1:${chainSocksPort}`);
      this.xrayProc = spawn(this.xrayBinPath, ['run', '-c', this.xrayConfigPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const onXrayOut = (d) => {
        for (const l of d.toString('utf8').split(/\r?\n/)) {
          if (l.trim()) this.pushLog(/error|failed/i.test(l) ? 'error' : 'info', `[xray] ${l}`);
        }
      };
      this.xrayProc.stdout.on('data', onXrayOut);
      this.xrayProc.stderr.on('data', onXrayOut);
      this.xrayProc.on('exit', (code) => {
        this.pushLog('warn', `xray-core exited (code ${code})`);
        this.xrayProc = null;
      });
      await new Promise((r) => setTimeout(r, 350));
    }

    const config = buildSingBoxConfig(node, {
      ...settings,
      selectedApps,
      blockedApps,
      chainSocksPort
    });

    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf8');

    // Re-apply saved speed limits if Admin
    if (isAdmin && appSpeedLimits) {
      for (const [exe, kbps] of Object.entries(appSpeedLimits)) {
        if (kbps > 0) this.applyAppSpeedLimit(exe, kbps);
      }
    }

    this.pushLog(
      'info',
      `Starting Nepi DNS (${settings.tunMode ? 'TUN Mode' : 'Proxy Mode'} | ${settings.routingMode}) -> ${node.name}`
    );

    return new Promise((resolve, reject) => {
      let settled = false;
      const proc = spawn(this.binPath, ['run', '-c', this.configPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.proc = proc;

      const onOutput = (data) => {
        const text = data.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const level = /ERROR|FATAL/i.test(line) ? 'error' : /WARN/i.test(line) ? 'warn' : 'info';
          this.pushLog(level, line);
          if (!settled && /sing-box started/i.test(line)) {
            settled = true;
            this.status = 'connected';
            if (!settings.tunMode && settings.setSystemProxyWhenNoTun) {
              this.setWindowsSystemProxy(true, settings.mixedPort || 10808);
            }
            this.startStatsPolling(settings.clashApiPort || 19090);
            this.emit('status', this.getStatusPayload());
            this.emit('connection-event', { type: 'connected', serverName: node.name, isAutoApply });
            resolve(this.getStatusPayload());
          }
        }
      };

      proc.stdout.on('data', onOutput);
      proc.stderr.on('data', onOutput);

      proc.on('error', (err) => {
        this.pushLog('error', `Failed to start sing-box: ${err.message}`);
        this.cleanupProcessState();
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      proc.on('exit', (code) => {
        this.pushLog('warn', `sing-box exited (code ${code})`);
        const wasConnecting = this.status === 'connecting';
        const wasConnected = this.status === 'connected';
        const droppedServer = this.activeNode?.name || 'server';
        const wasIntentional = this.intentionalDisconnect;
        this.cleanupProcessState();
        if (wasConnected && !wasIntentional) {
          this.emit('connection-event', { type: 'dropped', serverName: droppedServer });
        }
        if (!settled && wasConnecting) {
          settled = true;
          reject(new Error(`sing-box exited early (code ${code}). Check Live Monitor logs.`));
        }
      });

      setTimeout(() => {
        if (!settled && this.proc && !this.proc.killed) {
          settled = true;
          this.status = 'connected';
          if (!settings.tunMode && settings.setSystemProxyWhenNoTun) {
            this.setWindowsSystemProxy(true, settings.mixedPort || 10808);
          }
          this.startStatsPolling(settings.clashApiPort || 19090);
          this.emit('status', this.getStatusPayload());
          this.emit('connection-event', { type: 'connected', serverName: node.name, isAutoApply });
          resolve(this.getStatusPayload());
        }
      }, 2400);
    });
  }

  async connectOpenVpn(node, settings, appSpeedLimits = {}, { isAutoApply = false } = {}) {
    const ovpnBin = this.resolveOpenVpnBinPath();
    if (!ovpnBin) {
      throw new Error('OpenVPN binary (openvpn.exe) not found. Install OpenVPN Community or place openvpn.exe in bin/.');
    }

    this.intentionalDisconnect = false;
    this.status = 'connecting';
    this.activeNode = node;
    this.activeSettings = settings;
    this.connPrevBytes.clear();
    this.emit('status', this.getStatusPayload());

    fs.mkdirSync(path.dirname(this.ovpnConfigPath), { recursive: true });
    fs.writeFileSync(this.ovpnConfigPath, node.ovpnConfig, 'utf8');

    const args = ['--config', this.ovpnConfigPath, '--windows-driver', 'wintun'];
    if (node.ovpnAuth && node.ovpnAuth.username) {
      fs.writeFileSync(
        this.ovpnAuthPath,
        `${node.ovpnAuth.username}\n${node.ovpnAuth.password || ''}\n`,
        'utf8'
      );
      args.push('--auth-user-pass', this.ovpnAuthPath);
    }

    if (appSpeedLimits) {
      for (const [exe, kbps] of Object.entries(appSpeedLimits)) {
        if (kbps > 0) this.applyAppSpeedLimit(exe, kbps);
      }
    }

    this.pushLog('info', `Starting Nepi DNS (OpenVPN Wintun) -> ${node.name}`);

    return new Promise((resolve, reject) => {
      let settled = false;
      const proc = spawn(ovpnBin, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      this.ovpnProc = proc;

      const onOutput = (data) => {
        const text = data.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          const level = /ERROR|FATAL|AUTH_FAILED/i.test(line) ? 'error' : /WARN/i.test(line) ? 'warn' : 'info';
          this.pushLog(level, `[openvpn] ${line}`);
          if (!settled && /AUTH_FAILED/i.test(line)) {
            settled = true;
            this.cleanupProcessState();
            reject(new Error('OpenVPN authentication failed (AUTH_FAILED).'));
            return;
          }
          if (!settled && /Initialization Sequence Completed/i.test(line)) {
            settled = true;
            this.status = 'connected';
            this.emit('status', this.getStatusPayload());
            this.emit('connection-event', { type: 'connected', serverName: node.name, isAutoApply });
            resolve(this.getStatusPayload());
          }
        }
      };

      proc.stdout.on('data', onOutput);
      proc.stderr.on('data', onOutput);

      proc.on('error', (err) => {
        this.pushLog('error', `Failed to start openvpn.exe: ${err.message}`);
        this.cleanupProcessState();
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      proc.on('exit', (code) => {
        this.pushLog('warn', `openvpn.exe exited (code ${code})`);
        const wasConnecting = this.status === 'connecting';
        const wasConnected = this.status === 'connected';
        const droppedServer = this.activeNode?.name || 'server';
        const wasIntentional = this.intentionalDisconnect;
        this.cleanupProcessState();
        if (wasConnected && !wasIntentional) {
          this.emit('connection-event', { type: 'dropped', serverName: droppedServer });
        }
        if (!settled && wasConnecting) {
          settled = true;
          reject(new Error(`openvpn.exe exited early (code ${code}). Check Live Monitor logs.`));
        }
      });
    });
  }

  cleanupProcessState() {
    this.stopStatsPolling();
    if (this.systemProxyEnabled) {
      this.setWindowsSystemProxy(false);
    }
    if (this.xrayProc) {
      try {
        this.xrayProc.kill();
      } catch {}
      this.xrayProc = null;
    }
    if (this.ovpnProc) {
      try {
        this.ovpnProc.kill();
      } catch {}
      this.ovpnProc = null;
    }
    try {
      if (fs.existsSync(this.ovpnAuthPath)) fs.unlinkSync(this.ovpnAuthPath);
    } catch {}
    this.proc = null;
    this.status = 'disconnected';
    this.emit('status', this.getStatusPayload());
  }

  async disconnect(clearQos = true, notifyUser = true) {
    const wasConnected = this.status === 'connected';
    this.intentionalDisconnect = true;
    this.stopStatsPolling();
    if (this.systemProxyEnabled) {
      await this.setWindowsSystemProxy(false);
    }
    if (clearQos) {
      await this.clearAllSpeedLimits();
    }
    if (this.xrayProc) {
      try {
        this.xrayProc.kill();
      } catch {}
      this.xrayProc = null;
    }
    try {
      if (fs.existsSync(this.ovpnAuthPath)) fs.unlinkSync(this.ovpnAuthPath);
    } catch {}

    const activeProc = this.proc || this.ovpnProc;
    this.proc = null;
    this.ovpnProc = null;
    if (!activeProc) {
      this.status = 'disconnected';
      this.emit('status', this.getStatusPayload());
      if (wasConnected && notifyUser) {
        this.emit('connection-event', { type: 'disconnected' });
      }
      return;
    }

    return new Promise((resolve) => {
      const finish = () => {
        this.status = 'disconnected';
        this.emit('status', this.getStatusPayload());
        if (wasConnected && notifyUser) {
          this.emit('connection-event', { type: 'disconnected' });
        }
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          activeProc.kill('SIGKILL');
        } catch {}
        finish();
      }, 1400);

      activeProc.once('exit', () => {
        clearTimeout(timer);
        finish();
      });

      try {
        activeProc.kill();
      } catch {
        clearTimeout(timer);
        finish();
      }
    });
  }

  startStatsPolling(apiPort) {
    this.stopStatsPolling();
    this.lastTraffic = { upload: 0, download: 0, time: Date.now() };
    this.statsPollMs = this.windowVisible ? 1000 : 5000;

    this.statsTimer = setInterval(async () => {
      if (this.status !== 'connected' || this.isPollingStats) return;
      this.isPollingStats = true;
      try {
        const res = await fetch(`http://127.0.0.1:${apiPort}/connections`, {
          signal: AbortSignal.timeout(3000)
        });
        if (!res.ok) return;
        const data = await res.json();
        const now = Date.now();
        const dt = Math.max((now - this.lastTraffic.time) / 1000, 0.5);
        const dlTotal = data.downloadTotal || 0;
        const ulTotal = data.uploadTotal || 0;
        const totalDeltaDl = Math.max(0, dlTotal - this.lastTraffic.download);
        const totalDeltaUl = Math.max(0, ulTotal - this.lastTraffic.upload);
        const dlSpeed = Math.max(0, Math.round(totalDeltaDl / dt));
        const ulSpeed = Math.max(0, Math.round(totalDeltaUl / dt));
        this.lastTraffic = { upload: ulTotal, download: dlTotal, time: now };

        const rawConns = data.connections || [];
        const activeIds = new Set();
        const perAppTick = new Map();
        const perAppDeltasMap = new Map();

        for (const c of rawConns) {
          activeIds.add(c.id);
          const procName = c.metadata?.processPath
            ? path.basename(c.metadata.processPath)
            : c.metadata?.process || 'System';
          const chains = c.chains || [];
          const isVpn = chains.some((ch) => ch.toLowerCase().includes('proxy'));
          const dl = c.download || 0;
          const ul = c.upload || 0;

          const prev = this.connPrevBytes.get(c.id) || { dl: 0, ul: 0 };
          const dDl = Math.max(0, dl - prev.dl);
          const dUl = Math.max(0, ul - prev.ul);
          this.connPrevBytes.set(c.id, { dl, ul });

          if (dDl > 0 || dUl > 0) {
            const ad = perAppDeltasMap.get(procName) || { name: procName, dDl: 0, dUl: 0 };
            ad.dDl += dDl;
            ad.dUl += dUl;
            perAppDeltasMap.set(procName, ad);
          }

          // Update session totals per app
          if (!this.appSessionTotals.has(procName)) {
            this.appSessionTotals.set(procName, {
              totalDl: 0,
              totalUl: 0,
              vpnBytes: 0,
              directBytes: 0,
              lastSeen: now
            });
          }
          const sess = this.appSessionTotals.get(procName);
          sess.totalDl += dDl;
          sess.totalUl += dUl;
          sess.lastSeen = now;
          if (isVpn) sess.vpnBytes += dDl + dUl;
          else sess.directBytes += dDl + dUl;

          // Update current tick per app
          if (!perAppTick.has(procName)) {
            perAppTick.set(procName, {
              name: procName,
              dlSpeed: 0,
              ulSpeed: 0,
              activeConns: 0,
              vpnConns: 0,
              directConns: 0,
              targets: []
            });
          }
          const entry = perAppTick.get(procName);
          entry.dlSpeed += Math.round(dDl / dt);
          entry.ulSpeed += Math.round(dUl / dt);
          entry.activeConns += 1;
          if (isVpn) entry.vpnConns += 1;
          else entry.directConns += 1;

          const host = c.metadata?.host || c.metadata?.destinationIP || '';
          const port = parseInt(c.metadata?.destinationPort, 10) || 443;
          if (host && entry.targets.length < 3 && !entry.targets.some((t) => t.host === host && t.port === port)) {
            entry.targets.push({ host, port });
          }
        }

        // Prune closed connections from prev map
        for (const id of this.connPrevBytes.keys()) {
          if (!activeIds.has(id)) this.connPrevBytes.delete(id);
        }

        // Prune oldest idle apps if tracked map exceeds maxTrackedApps
        if (this.appSessionTotals.size > this.maxTrackedApps) {
          const entries = Array.from(this.appSessionTotals.entries())
            .filter(([name]) => !perAppTick.has(name))
            .sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0));
          const toRemove = this.appSessionTotals.size - this.maxTrackedApps;
          for (let i = 0; i < Math.min(toRemove, entries.length); i++) {
            this.appSessionTotals.delete(entries[i][0]);
            this.latestAppTargets.delete(entries[i][0]);
          }
        }

        // Record persistent traffic history even when minimized (zero extra polling!)
        if (totalDeltaDl > 0 || totalDeltaUl > 0 || perAppDeltasMap.size > 0) {
          this.emit('traffic-delta', {
            dDl: totalDeltaDl,
            dUl: totalDeltaUl,
            perAppDeltas: Array.from(perAppDeltasMap.values())
          });
        }

        // Skip sending heavy renderer payloads when window is minimized/hidden
        if (!this.windowVisible) return;

        // Build unified per-app monitor array (capped to top 50 for UI)
        const appMonitors = [];
        const allAppNames = new Set([...this.appSessionTotals.keys(), ...perAppTick.keys()]);
        for (const name of allAppNames) {
          const tick = perAppTick.get(name) || {
            dlSpeed: 0,
            ulSpeed: 0,
            activeConns: 0,
            vpnConns: 0,
            directConns: 0,
            targets: []
          };
          const sess = this.appSessionTotals.get(name) || {
            totalDl: 0,
            totalUl: 0,
            vpnBytes: 0,
            directBytes: 0
          };
          if (tick.targets.length > 0) {
            this.latestAppTargets.set(name, tick.targets);
          }

          let routeType = 'idle';
          if (tick.vpnConns > 0 && tick.directConns > 0) routeType = 'mixed';
          else if (tick.vpnConns > 0) routeType = 'vpn';
          else if (tick.directConns > 0) routeType = 'direct';
          else if (sess.vpnBytes > sess.directBytes) routeType = 'vpn';
          else if (sess.directBytes > 0) routeType = 'direct';

          appMonitors.push({
            name,
            dlSpeed: tick.dlSpeed,
            ulSpeed: tick.ulSpeed,
            totalSpeed: tick.dlSpeed + tick.ulSpeed,
            totalDl: sess.totalDl,
            totalUl: sess.totalUl,
            totalBytes: sess.totalDl + sess.totalUl,
            vpnBytes: sess.vpnBytes,
            directBytes: sess.directBytes,
            activeConns: tick.activeConns,
            routeType
          });
        }

        appMonitors.sort((a, b) => b.totalSpeed - a.totalSpeed || b.totalBytes - a.totalBytes);

        const connections = rawConns.slice(0, 50).map((c) => ({
          process: c.metadata?.processPath ? path.basename(c.metadata.processPath) : c.metadata?.process || 'System',
          host: c.metadata?.host || c.metadata?.destinationIP || '',
          port: c.metadata?.destinationPort || '',
          chains: c.chains || []
        }));

        this.emit('stats', {
          dlSpeed,
          ulSpeed,
          dlTotal,
          ulTotal,
          connectionCount: rawConns.length,
          connections,
          appMonitors: appMonitors.slice(0, 50)
        });
      } catch {
        // ignore transient errors
      } finally {
        this.isPollingStats = false;
      }
    }, this.statsPollMs);
  }

  stopStatsPolling() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.isPollingStats = false;
  }

  getStatusPayload() {
    return {
      status: this.status,
      activeNodeId: this.activeNode ? this.activeNode.id : null,
      activeNodeName: this.activeNode ? this.activeNode.name : null,
      tunMode: this.activeSettings ? this.activeSettings.tunMode : true,
      routingMode: this.activeSettings ? this.activeSettings.routingMode : 'global'
    };
  }

  testTcpPing(host, port, timeoutMs = 3000) {
    const measureRemoteRtt = this.status === 'connected' && Boolean(this.activeSettings?.tunMode);
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = new net.Socket();
      let done = false;
      let connected = false;

      const finish = (ms) => {
        if (done) return;
        done = true;
        socket.destroy();
        resolve(ms);
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => {
        if (!measureRemoteRtt) {
          finish(Date.now() - start);
          return;
        }
        connected = true;
        try {
          socket.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        } catch {
          finish(-1);
        }
      });

      if (measureRemoteRtt) {
        const finishIfConnected = () => finish(connected ? Math.max(1, Date.now() - start) : -1);
        socket.once('data', finishIfConnected);
        socket.once('end', finishIfConnected);
        socket.once('close', finishIfConnected);
        socket.once('error', finishIfConnected);
      } else {
        socket.once('error', () => finish(-1));
      }

      socket.once('timeout', () => finish(-1));
      try {
        socket.connect(port, host);
      } catch {
        finish(-1);
      }
    });
  }

  async pingAppTarget(appName) {
    const targets = this.latestAppTargets.get(appName) || [];
    for (const t of targets) {
      const ms = await this.testTcpPing(t.host, t.port, 2500);
      if (ms > 0) {
        return { ms, target: `${t.host}:${t.port}` };
      }
    }
    // Fallback to active VPN node if app has no reachable TCP endpoint
    if (this.activeNode) {
      const ms = await this.testTcpPing(this.activeNode.host, this.activeNode.port, 2500);
      return { ms, target: `VPN (${this.activeNode.host}:${this.activeNode.port})` };
    }
    return { ms: -1, target: 'No active target' };
  }

  listRunningApps() {
    return new Promise((resolve) => {
      const psScript = `
        Get-Process | Where-Object { $_.Path } |
        Select-Object -Property @{N='name';E={[System.IO.Path]::GetFileName($_.Path)}}, Path, MainWindowTitle |
        Sort-Object -Property name -Unique |
        ConvertTo-Json -Compress
      `;
      execFile('powershell.exe', ['-NoProfile', '-Command', psScript], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err || !stdout.trim()) return resolve([]);
        try {
          const parsed = JSON.parse(stdout);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          const filtered = arr
            .filter(
              (p) =>
                p &&
                p.name &&
                !/^(svchost|conhost|csrss|lsass|services|smss|wininit|winlogon|dwm|fontdrvhost|sihost|taskhostw|ctfmon|RuntimeBroker|SearchHost|ShellExperienceHost|StartMenuExperienceHost|SystemSettings|sing-box|electron|Nepi DNS)\.exe$/i.test(
                  p.name
                )
            )
            .map((p) => ({
              name: p.name,
              path: p.Path || '',
              title: p.MainWindowTitle || ''
            }))
            .sort((a, b) => (b.title ? 1 : 0) - (a.title ? 1 : 0) || a.name.localeCompare(b.name));
          resolve(filtered);
        } catch {
          resolve([]);
        }
      });
    });
  }
}

module.exports = { SingBoxManager };
