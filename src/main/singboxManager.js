const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { buildSingBoxConfig, buildXrayConfig } = require('../core/configBuilder');

class SingBoxManager extends EventEmitter {
  constructor(binPath, xrayBinPath, userDataDir) {
    super();
    this.binPath = binPath;
    this.xrayBinPath = xrayBinPath;
    this.configPath = path.join(userDataDir, 'runtime-config.json');
    this.xrayConfigPath = path.join(userDataDir, 'runtime-xray.json');
    this.proc = null;
    this.xrayProc = null;
    this.status = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
    this.activeNode = null;
    this.activeSettings = null;
    this.logs = [];
    this.statsTimer = null;
    this.lastTraffic = { upload: 0, download: 0, time: Date.now() };
    this.systemProxyEnabled = false;

    // Per-app live bandwidth tracking
    this.connPrevBytes = new Map(); // connId -> { dl, ul }
    this.appSessionTotals = new Map(); // exeName -> { totalDl, totalUl, vpnBytes, directBytes, lastTargets }
    this.latestAppTargets = new Map(); // exeName -> [{ host, port }]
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
    if (this.logs.length > 350) this.logs.shift();
    this.emit('log', entry);
  }

  getLogs() {
    return this.logs;
  }

  clearLogs() {
    this.logs = [];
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

  async connect(node, settings, selectedApps, blockedApps = [], appSpeedLimits = {}) {
    if (this.proc) {
      await this.disconnect(false);
    }

    if (!fs.existsSync(this.binPath)) {
      throw new Error(`sing-box.exe not found at ${this.binPath}`);
    }

    const isAdmin = await this.checkIsAdmin();
    if (settings.tunMode && !isAdmin) {
      throw new Error('ADMIN_REQUIRED');
    }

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
        this.cleanupProcessState();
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
          resolve(this.getStatusPayload());
        }
      }, 2400);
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
    this.proc = null;
    this.status = 'disconnected';
    this.emit('status', this.getStatusPayload());
  }

  async disconnect(clearQos = true) {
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
    if (!this.proc) {
      this.status = 'disconnected';
      this.emit('status', this.getStatusPayload());
      return;
    }

    const proc = this.proc;
    this.proc = null;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        this.status = 'disconnected';
        this.emit('status', this.getStatusPayload());
        resolve();
      }, 1400);

      proc.once('exit', () => {
        clearTimeout(timer);
        this.status = 'disconnected';
        this.emit('status', this.getStatusPayload());
        resolve();
      });

      try {
        proc.kill();
      } catch {
        clearTimeout(timer);
        this.status = 'disconnected';
        this.emit('status', this.getStatusPayload());
        resolve();
      }
    });
  }

  startStatsPolling(apiPort) {
    this.stopStatsPolling();
    this.lastTraffic = { upload: 0, download: 0, time: Date.now() };

    this.statsTimer = setInterval(async () => {
      if (this.status !== 'connected') return;
      try {
        const res = await fetch(`http://127.0.0.1:${apiPort}/connections`);
        if (!res.ok) return;
        const data = await res.json();
        const now = Date.now();
        const dt = Math.max((now - this.lastTraffic.time) / 1000, 0.5);
        const dlTotal = data.downloadTotal || 0;
        const ulTotal = data.uploadTotal || 0;
        const dlSpeed = Math.max(0, Math.round((dlTotal - this.lastTraffic.download) / dt));
        const ulSpeed = Math.max(0, Math.round((ulTotal - this.lastTraffic.upload) / dt));
        this.lastTraffic = { upload: ulTotal, download: dlTotal, time: now };

        const rawConns = data.connections || [];
        const activeIds = new Set();
        const perAppTick = new Map();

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

          // Update session totals per app
          if (!this.appSessionTotals.has(procName)) {
            this.appSessionTotals.set(procName, {
              totalDl: 0,
              totalUl: 0,
              vpnBytes: 0,
              directBytes: 0
            });
          }
          const sess = this.appSessionTotals.get(procName);
          sess.totalDl += dDl;
          sess.totalUl += dUl;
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

        // Build unified per-app monitor array (combining active + session apps)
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
            routeType,
            targets: this.latestAppTargets.get(name) || []
          });
        }

        // Sort: fastest active apps first, then by total bytes used
        appMonitors.sort((a, b) => b.totalSpeed - a.totalSpeed || b.totalBytes - a.totalBytes);

        const connections = rawConns.slice(0, 60).map((c) => ({
          id: c.id,
          process: c.metadata?.processPath ? path.basename(c.metadata.processPath) : c.metadata?.process || 'System',
          host: c.metadata?.host || c.metadata?.destinationIP || '',
          port: c.metadata?.destinationPort || '',
          network: (c.metadata?.network || 'tcp').toUpperCase(),
          chains: c.chains || [],
          upload: c.upload || 0,
          download: c.download || 0
        }));

        this.emit('stats', {
          dlSpeed,
          ulSpeed,
          dlTotal,
          ulTotal,
          connectionCount: rawConns.length,
          connections,
          appMonitors
        });
      } catch {
        // ignore transient errors
      }
    }, 1000);
  }

  stopStatsPolling() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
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
    return new Promise((resolve) => {
      const start = Date.now();
      const socket = new net.Socket();
      let done = false;

      const finish = (ms) => {
        if (done) return;
        done = true;
        socket.destroy();
        resolve(ms);
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(Date.now() - start));
      socket.once('timeout', () => finish(-1));
      socket.once('error', () => finish(-1));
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
