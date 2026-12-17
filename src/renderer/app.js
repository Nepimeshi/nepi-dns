let appState = null;
let vpnStatus = { status: 'disconnected' };
let isAdmin = false;
let pings = {};
let serverSortMode = 'default';
let appPings = {}; // exeName -> { ms, target }
let runningAppsCache = [];
let latestAppMonitors = [];
let latestConnections = [];
let activeView = 'dashboard';
let historyPeriod = 'daily';
let historyOffset = 0;
let pendingOvpnConnectNodeId = null;

// Bounded circular log buffer (never exceeds MAX_RENDER_LOGS in JS or DOM)
const MAX_RENDER_LOGS = 200;
const logBuffer = [];
let logsDirty = false;

// Live Speed Graph History (45 samples)
const MAX_POINTS = 45;
const dlHistory = new Array(MAX_POINTS).fill(0);
const ulHistory = new Array(MAX_POINTS).fill(0);

const $ = (id) => document.getElementById(id);

document.addEventListener('visibilitychange', () => {
  document.body.classList.toggle('app-hidden', document.hidden);
  if (!document.hidden) {
    if (activeView === 'dashboard') drawSpeedChart();
    if (activeView === 'monitor') {
      renderPerAppMonitor();
      renderActiveConnections();
      if (logsDirty) syncLogsDom();
    }
  }
});

// --- On-Demand Interactive Particle Flutter System (0 FPS & 0 Canvas RAM when idle) ---
const fxCanvas = $('fxCanvas');
const fxCtx = fxCanvas.getContext('2d');
let particles = [];
let fxRafId = null;

function resizeFx() {
  if (particles.length > 0) {
    fxCanvas.width = window.innerWidth;
    fxCanvas.height = window.innerHeight;
  }
}
window.addEventListener('resize', resizeFx);
fxCanvas.width = 0;
fxCanvas.height = 0;

function spawnFlutter(x, y, colors = ['#6366f1', '#10b981', '#06b6d4', '#a5b4fc'], count = 22) {
  if (document.hidden) return;
  if (fxCanvas.width === 0 || fxCanvas.height === 0) {
    fxCanvas.width = window.innerWidth;
    fxCanvas.height = window.innerHeight;
  }
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
    const speed = 1.8 + Math.random() * 4.2;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.2,
      size: 3 + Math.random() * 4,
      color: colors[i % colors.length],
      alpha: 1,
      rot: Math.random() * Math.PI,
      vrot: (Math.random() - 0.5) * 0.25
    });
  }
  if (!fxRafId) {
    fxRafId = requestAnimationFrame(tickFx);
  }
}

function tickFx() {
  fxRafId = null;
  if (particles.length === 0 || document.hidden) {
    particles.length = 0;
    fxCanvas.width = 0;
    fxCanvas.height = 0;
    return;
  }
  fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
  let writeIdx = 0;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.x += p.vx;
    p.y += p.vy;
    p.vy += 0.09;
    p.vx *= 0.98;
    p.alpha -= 0.024;
    p.rot += p.vrot;
    if (p.alpha > 0.03) {
      fxCtx.save();
      fxCtx.globalAlpha = p.alpha;
      fxCtx.translate(p.x, p.y);
      fxCtx.rotate(p.rot);
      fxCtx.fillStyle = p.color;
      fxCtx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
      fxCtx.restore();
      particles[writeIdx++] = p;
    }
  }
  particles.length = writeIdx;
  if (particles.length > 0) {
    fxRafId = requestAnimationFrame(tickFx);
  } else {
    fxCanvas.width = 0;
    fxCanvas.height = 0;
  }
}

// --- Live Speed Sparkline Canvas ---
function drawSpeedChart() {
  const canvas = $('speedChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const maxVal = Math.max(1024 * 64, ...dlHistory, ...ulHistory);

  const drawSeries = (arr, stroke, fillTop) => {
    ctx.beginPath();
    arr.forEach((v, idx) => {
      const x = (idx / (MAX_POINTS - 1)) * w;
      const y = h - 4 - (v / maxVal) * (h - 10);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, fillTop);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fill();
  };

  drawSeries(ulHistory, '#818cf8', 'rgba(129, 140, 248, 0.25)');
  drawSeries(dlHistory, '#34d399', 'rgba(52, 211, 153, 0.28)');
}

function toast(message, type = 'info') {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

function formatExpiry(expireUnix) {
  if (!expireUnix || expireUnix <= 0) return { label: 'Permanent', urgent: false };
  const msLeft = expireUnix * 1000 - Date.now();
  if (msLeft <= 0) return { label: 'Expired', urgent: true };
  const days = Math.ceil(msLeft / (1000 * 60 * 60 * 24));
  if (days > 3650) return { label: 'Permanent', urgent: false };
  return { label: `${days}d left`, urgent: days <= 5 };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function switchView(viewName) {
  activeView = viewName;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${viewName}`);
  });
  if (viewName === 'dashboard') {
    drawSpeedChart();
  } else if (viewName === 'monitor') {
    renderPerAppMonitor();
    renderActiveConnections();
    if (logsDirty) syncLogsDom();
  } else if (viewName === 'history') {
    loadTrafficHistory();
  } else if (viewName === 'apps' && runningAppsCache.length === 0) {
    scanRunningApps();
  }
}

function renderAdminState() {
  const badge = $('adminBadge');
  const banner = $('adminBanner');
  if (isAdmin) {
    badge.textContent = 'Admin • TUN Ready';
    badge.className = 'admin-badge ok';
    banner.classList.add('hidden');
  } else {
    badge.textContent = 'Not Admin';
    badge.className = 'admin-badge warn';
    if (appState?.settings?.tunMode) banner.classList.remove('hidden');
    else banner.classList.add('hidden');
  }
}

function getActiveSubscription() {
  if (!appState || !appState.subscriptions.length) return null;
  const selNode = appState.nodes.find((n) => n.id === appState.selectedNodeId);
  if (selNode) {
    const match = appState.subscriptions.find((s) => s.id === selNode.subId);
    if (match) return match;
  }
  return appState.subscriptions[0];
}

function renderSubscriptionQuota() {
  const sub = getActiveSubscription();
  const sideTitle = $('quotaSubTitle');
  const sideExpire = $('quotaExpireTag');
  const sideBar = $('quotaBarFill');
  const sideText = $('quotaSubText');

  const dashName = $('dashQuotaName');
  const dashDetail = $('dashQuotaDetail');
  const dashExpiry = $('dashQuotaExpiry');
  const dashFill = $('dashQuotaFill');

  if (!sub) {
    sideTitle.textContent = 'No Subscription';
    sideExpire.textContent = 'Custom';
    sideBar.style.width = '0%';
    sideBar.className = 'quota-fill';
    sideText.textContent = 'Add a sub to track limits';

    dashName.textContent = 'Subscription Data Limit';
    dashDetail.textContent = 'No subscription added yet — add a V2Ray subscription in Servers & Subs to track data & expiry.';
    dashExpiry.textContent = 'No Active Sub';
    dashFill.style.width = '0%';
    dashFill.className = 'quota-fill shimmer';
    return;
  }

  const ui = sub.userInfo || {};
  const used = (ui.upload || 0) + (ui.download || 0);
  const total = ui.total || 0;
  const exp = formatExpiry(ui.expire);

  sideTitle.textContent = sub.name;
  sideExpire.textContent = exp.label;
  dashName.textContent = `${sub.name} — Data & Plan Status`;
  dashExpiry.textContent = exp.label;
  dashExpiry.className = `badge ${exp.urgent ? 'badge-ping-bad' : 'badge-vpn'}`;

  if (total > 0) {
    const pct = Math.min(100, Math.round((used / total) * 100));
    const remaining = Math.max(0, total - used);
    const barClass = pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : '';

    sideBar.style.width = `${pct}%`;
    sideBar.className = `quota-fill ${barClass}`;
    sideText.textContent = `${formatBytes(used)} / ${formatBytes(total)} (${pct}%)`;

    dashFill.style.width = `${pct}%`;
    dashFill.className = `quota-fill shimmer ${barClass}`;
    dashDetail.textContent = `Used ${formatBytes(used)} of ${formatBytes(total)} • ${formatBytes(remaining)} remaining (${pct}% used)`;
  } else {
    sideBar.style.width = '100%';
    sideBar.className = 'quota-fill';
    sideText.textContent = used > 0 ? `Used: ${formatBytes(used)} • Unlimited` : 'Unlimited Data';

    dashFill.style.width = '100%';
    dashFill.className = 'quota-fill shimmer';
    dashDetail.textContent = used > 0 ? `Used ${formatBytes(used)} • Unlimited data plan` : 'Unlimited data plan (provider reported no cap)';
  }
}

function renderDashboard() {
  if (!appState) return;
  const selectedNode = appState.nodes.find((n) => n.id === appState.selectedNodeId);
  const s = appState.settings;

  const btn = $('btnPower');
  btn.className = `power-btn ${vpnStatus.status}`;
  const statusMap = { disconnected: 'Disconnected', connecting: 'Connecting...', connected: 'Connected' };
  $('heroStatusLabel').textContent = statusMap[vpnStatus.status] || 'Disconnected';
  $('heroServerName').textContent = selectedNode
    ? `${selectedNode.name} (${selectedNode.protocol} • ${selectedNode.host}:${selectedNode.port})`
    : 'No server selected — add one in Servers & Subs';

  const gBadge = $('heroGamingBadge');
  if (selectedNode) {
    gBadge.textContent = selectedNode.gamingLabel;
    gBadge.title = selectedNode.gamingNote;
    gBadge.className = `gaming-pill ${selectedNode.gamingScore}`;
  } else {
    gBadge.className = 'gaming-pill hidden';
  }

  const bBadge = $('heroBlockedCount');
  if (appState.blockedApps.length > 0) {
    bBadge.textContent = `${appState.blockedApps.length} App(s) Blocked`;
    bBadge.classList.remove('hidden');
  } else {
    bBadge.classList.add('hidden');
  }

  const dot = $('sidebarDot');
  dot.className = `status-dot ${vpnStatus.status === 'connected' ? 'online' : vpnStatus.status === 'connecting' ? 'connecting' : 'offline'}`;
  $('sidebarStatusText').textContent = statusMap[vpnStatus.status] || 'Disconnected';
  const modeLabels = {
    global: 'Global',
    'per-app-include': `Only ${appState.selectedApps.length} Apps`,
    'per-app-exclude': `Bypass ${appState.selectedApps.length} Apps`
  };
  $('sidebarModeText').textContent = `${s.tunMode ? 'TUN' : 'Proxy'} • ${modeLabels[s.routingMode] || 'Global'}`;
  $('statTunBadge').textContent = s.tunMode ? 'TUN Mode ON' : 'System Proxy';
  $('navNodeCount').textContent = appState.nodes.length;
  $('navAppCount').textContent = appState.selectedApps.length;

  $('dashTunToggle').checked = !!s.tunMode;
  document.querySelectorAll('#dashRoutingSegment .seg-btn, #appsRoutingSegment .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === s.routingMode);
  });

  const hint = $('dashAppSummary');
  if (s.routingMode === 'global') {
    hint.innerHTML = 'All apps &amp; online games on your PC route through Nepi DNS.';
  } else if (s.routingMode === 'per-app-include') {
    const names = appState.selectedApps.map((a) => `<code>${escapeHtml(a.name)}</code>`).join(', ') || '<em>None selected</em>';
    hint.innerHTML = `<strong>Split Tunnel:</strong> ONLY ${names} use Nepi DNS. Everything else stays direct.`;
  } else {
    const names = appState.selectedApps.map((a) => `<code>${escapeHtml(a.name)}</code>`).join(', ') || '<em>None selected</em>';
    hint.innerHTML = `<strong>Bypass Mode:</strong> Everything uses Nepi DNS EXCEPT ${names}.`;
  }

  const quick = $('dashServerList');
  if (appState.nodes.length === 0) {
    quick.innerHTML = '<div class="empty-state">No servers yet. Add a subscription or paste a V2Ray link in <strong>Servers &amp; Subs</strong>.</div>';
  } else {
    quick.innerHTML = getSortedNodes(appState.nodes)
      .slice(0, 12)
      .map((n) => {
        const isSel = n.id === appState.selectedNodeId;
        const isConn = vpnStatus.status === 'connected' && vpnStatus.activeNodeId === n.id;
        const ms = pings[n.id];
        const pingHtml =
          ms === undefined
            ? ''
            : ms > 0
            ? `<span class="badge ${ms < 120 ? 'badge-ping-good' : ms < 250 ? 'badge-ping-mid' : 'badge-ping-bad'}">${ms} ms</span>`
            : '<span class="badge badge-ping-bad">Timeout</span>';
        return `
          <div class="quick-server-item ${isConn ? 'connected-glow' : isSel ? 'selected' : ''}" data-select-node="${n.id}">
            <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <strong>${escapeHtml(n.name)}</strong>
              <span class="muted" style="margin-left:6px;">${escapeHtml(n.protocol)}</span>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
              ${isConn ? '<span class="badge badge-vpn">&#9679; Connected</span>' : `<span class="gaming-pill ${n.gamingScore}">${escapeHtml(n.gamingLabel.split(' ')[0])}</span>`}
              ${pingHtml}
            </div>
          </div>
        `;
      })
      .join('');
  }

  renderSubscriptionQuota();
  drawSpeedChart();
}

function renderPerAppMonitor() {
  if (!appState) return;
  const listEl = $('perAppMonitorList');
  const q = ($('monAppFilter').value || '').toLowerCase().trim();
  const blockedSet = new Set(appState.blockedApps.map((a) => a.toLowerCase()));
  const limits = appState.appSpeedLimits || {};

  // Merge live monitored apps with any manually blocked or speed-limited apps so they always appear
  const mergedMap = new Map();
  for (const m of latestAppMonitors) {
    mergedMap.set(m.name.toLowerCase(), m);
  }
  for (const b of appState.blockedApps) {
    if (!mergedMap.has(b.toLowerCase())) {
      mergedMap.set(b.toLowerCase(), {
        name: b, dlSpeed: 0, ulSpeed: 0, totalSpeed: 0, totalDl: 0, totalUl: 0, totalBytes: 0, vpnBytes: 0, directBytes: 0, activeConns: 0, routeType: 'blocked'
      });
    }
  }
  for (const [k, v] of Object.entries(limits)) {
    if (v > 0 && !mergedMap.has(k.toLowerCase())) {
      mergedMap.set(k.toLowerCase(), {
        name: k, dlSpeed: 0, ulSpeed: 0, totalSpeed: 0, totalDl: 0, totalUl: 0, totalBytes: 0, vpnBytes: 0, directBytes: 0, activeConns: 0, routeType: 'idle'
      });
    }
  }

  const items = Array.from(mergedMap.values()).filter((m) => !q || m.name.toLowerCase().includes(q));
  const maxSpeed = Math.max(1024 * 32, ...items.map((i) => i.totalSpeed));

  $('monBlockedApps').textContent = appState.blockedApps.length;
  $('monVpnApps').textContent = items.filter((i) => i.routeType === 'vpn' || i.routeType === 'mixed').length;
  $('navMonitorCount').textContent = latestAppMonitors.filter((m) => m.activeConns > 0).length;

  if (items.length === 0) {
    listEl.innerHTML = '<div class="empty-state">Connect to a server and open your games or apps to monitor live per-app VPN bandwidth, ping, and speed limits!</div>';
    return;
  }

  const limitOptions = [
    { val: 0, label: 'Unlimited' },
    { val: 50, label: '50 KB/s' },
    { val: 250, label: '250 KB/s' },
    { val: 512, label: '512 KB/s' },
    { val: 1024, label: '1 MB/s' },
    { val: 5120, label: '5 MB/s' }
  ];

  listEl.innerHTML = items
    .map((m) => {
      const isBlocked = blockedSet.has(m.name.toLowerCase());
      const curLimit = limits[m.name] || 0;
      const pct = Math.min(100, Math.round((m.totalSpeed / maxSpeed) * 100));
      const routeBadge = isBlocked
        ? '<span class="badge badge-blocked">BLOCKED</span>'
        : m.routeType === 'vpn'
        ? '<span class="badge badge-vpn">VPN</span>'
        : m.routeType === 'mixed'
        ? '<span class="badge badge-ping-mid">VPN + DIRECT</span>'
        : '<span class="badge badge-direct">DIRECT</span>';

      const pingInfo = appPings[m.name];
      const pingText = pingInfo
        ? pingInfo.ms > 0
          ? `${pingInfo.ms} ms`
          : 'Timeout'
        : 'Ping';
      const pingTitle = pingInfo ? `Target: ${pingInfo.target}` : 'Click to measure real ping for this app';

      const optsHtml = limitOptions
        .map((o) => `<option value="${o.val}" ${curLimit === o.val ? 'selected' : ''}>${o.label}</option>`)
        .join('');

      return `
        <div class="mon-app-row ${isBlocked ? 'is-blocked' : ''}">
          <div class="mon-app-left">
            <div class="mon-app-top">
              <span class="mon-app-name">${escapeHtml(m.name)}</span>
              ${routeBadge}
              ${curLimit > 0 ? `<span class="badge badge-ping-mid">Cap: ${curLimit >= 1024 ? (curLimit / 1024) + ' MB/s' : curLimit + ' KB/s'}</span>` : ''}
            </div>
            <div class="mon-app-meta">
              <span class="emerald">&#8595; ${formatBytes(m.dlSpeed)}/s</span>
              <span class="indigo">&#8593; ${formatBytes(m.ulSpeed)}/s</span>
              <span>Total: <strong>${formatBytes(m.totalBytes)}</strong></span>
              <span>VPN: <strong>${formatBytes(m.vpnBytes)}</strong></span>
            </div>
            <div class="mon-speed-bar">
              <div class="mon-speed-fill" style="width: ${pct}%"></div>
            </div>
          </div>

          <div class="mon-app-controls">
            <button class="ping-icon-btn flutter-btn" data-ping-app="${escapeHtml(m.name)}" title="${escapeHtml(pingTitle)}">
              <span>&#128225;</span>
              <span>${pingText}</span>
            </button>
            <select class="input select-xs" data-limit-app="${escapeHtml(m.name)}" title="Set speed limit for ${escapeHtml(m.name)}">
              ${optsHtml}
            </select>
            <button class="btn ${isBlocked ? 'btn-success' : 'btn-danger'} btn-xs flutter-btn" data-block-app="${escapeHtml(m.name)}">
              ${isBlocked ? 'Unblock' : 'Block Net'}
            </button>
          </div>
        </div>
      `;
    })
    .join('');
}

function getSortedNodes(nodes) {
  const arr = [...nodes];
  if (serverSortMode === 'ping') {
    const pingRank = (id) => {
      const ms = pings[id];
      if (typeof ms === 'number' && ms > 0) return ms;
      if (ms === undefined) return 999998; // untested
      return 999999; // timeout (-1)
    };
    arr.sort((a, b) => pingRank(a.id) - pingRank(b.id));
  } else if (serverSortMode === 'gaming') {
    const scoreRank = { great: 0, good: 1, ok: 2, warn: 3 };
    arr.sort((a, b) => (scoreRank[a.gamingScore] ?? 9) - (scoreRank[b.gamingScore] ?? 9));
  } else if (serverSortMode === 'name') {
    arr.sort((a, b) => a.name.localeCompare(b.name));
  }
  return arr;
}

function renderServersView() {
  if (!appState) return;
  const subsEl = $('subsContainer');
  if (appState.subscriptions.length === 0) {
    subsEl.innerHTML = '';
  } else {
    subsEl.innerHTML = appState.subscriptions
      .map((sub) => {
        const ui = sub.userInfo || {};
        const used = (ui.upload || 0) + (ui.download || 0);
        const total = ui.total || 0;
        const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 100;
        const barClass = total > 0 ? (pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : '') : '';
        const exp = formatExpiry(ui.expire);
        const usageText = total > 0 ? `${formatBytes(used)} / ${formatBytes(total)} (${pct}%)` : 'Unlimited Data';

        return `
          <div class="sub-card hover-lift">
            <div class="sub-top">
              <div class="sub-name" title="${escapeHtml(sub.url)}">${escapeHtml(sub.name)}</div>
              <span class="badge ${exp.urgent ? 'badge-ping-bad' : 'badge-vpn'}">${exp.label}</span>
            </div>
            <div class="sub-meta">${sub.nodeCount} servers • ${usageText}</div>
            <div class="quota-track">
              <div class="quota-fill ${barClass}" style="width: ${pct}%"></div>
            </div>
            <div class="sub-actions">
              <button class="btn btn-secondary btn-sm flutter-btn" data-refresh-sub="${sub.id}">Refresh</button>
              <button class="btn btn-danger btn-sm flutter-btn" data-delete-sub="${sub.id}">Delete</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const q = ($('serverSearch').value || '').toLowerCase().trim();
  const filtered = getSortedNodes(
    appState.nodes.filter(
      (n) => !q || n.name.toLowerCase().includes(q) || n.protocol.toLowerCase().includes(q) || n.host.toLowerCase().includes(q)
    )
  );

  const listEl = $('serversList');
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="card empty-state">No servers found. Click <strong>+ Add Subscription</strong> or <strong>+ Paste Links</strong> above.</div>';
    return;
  }

  listEl.innerHTML = filtered
    .map((n) => {
      const isSel = n.id === appState.selectedNodeId;
      const isConn = vpnStatus.status === 'connected' && vpnStatus.activeNodeId === n.id;
      const isConnecting = vpnStatus.status === 'connecting' && vpnStatus.activeNodeId === n.id;
      const ms = pings[n.id];
      const pingBadge =
        ms === undefined
          ? '<span class="badge">-- ms</span>'
          : ms > 0
          ? `<span class="badge ${ms < 120 ? 'badge-ping-good' : ms < 250 ? 'badge-ping-mid' : 'badge-ping-bad'}">${ms} ms</span>`
          : '<span class="badge badge-ping-bad">Timeout</span>';
      const actionBtn = isConn
        ? `<button class="btn btn-connected btn-sm flutter-btn" data-disconnect-node="${n.id}" title="Click to disconnect">&#9679; Connected</button>`
        : isConnecting
        ? `<button class="btn btn-warning btn-sm" disabled>Connecting...</button>`
        : `<button class="btn btn-primary btn-sm flutter-btn" data-connect-node="${n.id}">Connect</button>`;
      return `
        <div class="server-row ${isConn ? 'connected-glow' : isSel ? 'selected' : ''}" data-select-node="${n.id}">
          <div class="server-info">
            <div class="server-title-row">
              <span class="badge badge-proto">${escapeHtml(n.protocol)}</span>
              <span class="server-name">${escapeHtml(n.name)}</span>
              ${isConn ? '<span class="badge badge-vpn">&#9679; Active</span>' : ''}
              <span class="gaming-pill ${n.gamingScore}" title="${escapeHtml(n.gamingNote)}">${escapeHtml(n.gamingLabel)}</span>
            </div>
            <div class="server-sub">${escapeHtml(n.host)}:${n.port} • ${escapeHtml(n.transport)} • ${escapeHtml(n.security)}</div>
          </div>
          <div class="server-actions">
            ${pingBadge}
            <button class="btn btn-secondary btn-sm flutter-btn" data-ping-node="${n.id}">Ping</button>
            ${actionBtn}
            <button class="btn btn-ghost btn-sm" data-delete-node="${n.id}" title="Delete">&times;</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderSelectedApps() {
  if (!appState) return;
  const el = $('selectedAppsList');
  if (appState.selectedApps.length === 0) {
    el.innerHTML = '<div class="empty-state">No apps selected. Click <strong>+ Gaming Launchers Preset</strong> or <strong>+ Browse .exe File</strong>.</div>';
    return;
  }
  el.innerHTML = appState.selectedApps
    .map(
      (app, idx) => `
      <div class="app-row">
        <div>
          <div class="app-name">${escapeHtml(app.name)}</div>
          <div class="app-sub">${escapeHtml(app.label || app.path || 'Process match')}</div>
        </div>
        <button class="btn btn-danger btn-sm flutter-btn" data-remove-app="${idx}">Remove</button>
      </div>
    `
    )
    .join('');
}

function renderRunningApps() {
  const el = $('runningAppsList');
  const q = ($('runningAppSearch').value || '').toLowerCase().trim();
  const selectedNames = new Set((appState?.selectedApps || []).map((a) => a.name.toLowerCase()));
  const filtered = runningAppsCache.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.title || '').toLowerCase().includes(q));

  if (filtered.length === 0) {
    el.innerHTML = '<div class="empty-state">No matching running apps found.</div>';
    return;
  }

  el.innerHTML = filtered
    .slice(0, 60)
    .map((p) => {
      const added = selectedNames.has(p.name.toLowerCase());
      return `
        <div class="app-row">
          <div style="min-width:0;overflow:hidden;">
            <div class="app-name">${escapeHtml(p.name)}</div>
            <div class="app-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.title || p.path)}</div>
          </div>
          <button class="btn ${added ? 'btn-ghost' : 'btn-secondary'} btn-sm flutter-btn" data-add-running="${escapeHtml(p.name)}" ${added ? 'disabled' : ''}>
            ${added ? 'Added' : '+ Add'}
          </button>
        </div>
      `;
    })
    .join('');
}

function renderSettings() {
  if (!appState) return;
  const s = appState.settings;
  $('setConnectionNotifications').checked = s.connectionNotifications !== false;
  $('setAutoReconnect').checked = s.autoReconnect !== false;
  $('setTunMode').checked = !!s.tunMode;
  $('setStrictRoute').checked = !!s.strictRoute;
  $('setSniff').checked = !!s.sniff;
  $('setTunStack').value = s.tunStack || 'mixed';
  $('setRemoteDns').value = s.remoteDns || '1.1.1.1';
  $('setDirectDns').value = s.directDns || '223.5.5.5';
  $('setMtu').value = s.mtu || 1400;
  $('setMixedPort').value = s.mixedPort || 10808;
}

function createLogElement(entry) {
  const div = document.createElement('div');
  div.className = `log-line log-${entry.level || 'info'}`;
  const timeSpan = document.createElement('span');
  timeSpan.className = 'log-time';
  timeSpan.textContent = `[${entry.time || ''}]`;
  div.appendChild(timeSpan);
  div.appendChild(document.createTextNode(entry.message || ''));
  return div;
}

function syncLogsDom() {
  const box = $('logsContainer');
  if (!box) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < logBuffer.length; i++) {
    frag.appendChild(createLogElement(logBuffer[i]));
  }
  box.textContent = '';
  box.appendChild(frag);
  box.scrollTop = box.scrollHeight;
  logsDirty = false;
}

function appendLogBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  for (let i = 0; i < entries.length; i++) {
    logBuffer.push(entries[i]);
  }
  if (logBuffer.length > MAX_RENDER_LOGS) {
    logBuffer.splice(0, logBuffer.length - MAX_RENDER_LOGS);
  }
  if (activeView !== 'monitor' || document.hidden) {
    logsDirty = true;
    return;
  }
  if (logsDirty) {
    syncLogsDom();
    return;
  }
  const box = $('logsContainer');
  const frag = document.createDocumentFragment();
  const sliceStart = Math.max(0, entries.length - MAX_RENDER_LOGS);
  for (let i = sliceStart; i < entries.length; i++) {
    frag.appendChild(createLogElement(entries[i]));
  }
  box.appendChild(frag);
  while (box.childElementCount > MAX_RENDER_LOGS) {
    box.firstElementChild.remove();
  }
  box.scrollTop = box.scrollHeight;
}

function appendLog(entry) {
  appendLogBatch([entry]);
}

function drawHistoryChart(series) {
  const canvas = $('historyChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!series || series.length === 0) return;

  const padLeft = 58;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 30;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  const maxVal = Math.max(1024, ...series.map((s) => Math.max(s.dl || 0, s.ul || 0)));

  // Horizontal grid lines + Y-axis labels
  ctx.strokeStyle = 'rgba(139, 154, 184, 0.14)';
  ctx.fillStyle = '#8b9ab8';
  ctx.font = '11px Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 3; i++) {
    const frac = i / 3;
    const y = padTop + plotH - frac * plotH;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(w - padRight, y);
    ctx.stroke();
    ctx.fillText(formatBytes(maxVal * frac), padLeft - 8, y + 4);
  }

  const slotW = plotW / series.length;
  const barW = Math.max(2, Math.min(14, (slotW - 4) / 2));
  const labelEvery = series.length > 20 ? 3 : series.length > 10 ? 2 : 1;

  ctx.textAlign = 'center';
  series.forEach((pt, i) => {
    const cx = padLeft + i * slotW + slotW / 2;
    const dlH = ((pt.dl || 0) / maxVal) * plotH;
    const ulH = ((pt.ul || 0) / maxVal) * plotH;

    if (dlH > 0.5) {
      ctx.fillStyle = '#10b981';
      ctx.fillRect(cx - barW - 1, padTop + plotH - dlH, barW, dlH);
    }
    if (ulH > 0.5) {
      ctx.fillStyle = '#818cf8';
      ctx.fillRect(cx + 1, padTop + plotH - ulH, barW, ulH);
    }

    if (i % labelEvery === 0 || i === series.length - 1) {
      ctx.fillStyle = '#8b9ab8';
      ctx.fillText(pt.label, cx, h - 10);
    }
  });
}

async function loadTrafficHistory() {
  if (!window.nepi || typeof window.nepi.getTrafficHistory !== 'function') return;
  try {
    const data = await window.nepi.getTrafficHistory(historyPeriod, historyOffset);
    $('histRangeLabel').textContent = data.rangeLabel;
    $('btnHistNext').disabled = historyOffset >= 0;

    $('histPeriodDl').textContent = formatBytes(data.periodDl);
    $('histPeriodUl').textContent = formatBytes(data.periodUl);
    $('histDailySummary').textContent = `Today: ${formatBytes(data.summaries.daily.dl + data.summaries.daily.ul)}`;
    $('histWeeklySummary').textContent = `7d: ${formatBytes(data.summaries.weekly.dl + data.summaries.weekly.ul)}`;
    $('histMonthTotal').textContent = formatBytes(data.summaries.monthly.dl + data.summaries.monthly.ul);
    $('histMonthSplit').innerHTML = `&#8595; ${formatBytes(data.summaries.monthly.dl)} &bull; &#8593; ${formatBytes(data.summaries.monthly.ul)}`;
    $('histAllTime').textContent = formatBytes(data.allTimeDl + data.allTimeUl);
    $('histAllTimeSplit').innerHTML = `&#8595; ${formatBytes(data.allTimeDl)} &bull; &#8593; ${formatBytes(data.allTimeUl)}`;

    document.querySelectorAll('#historyPeriodSegment .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.period === historyPeriod);
    });

    drawHistoryChart(data.series);

    const appsEl = $('histAppsList');
    const apps = data.apps || [];
    $('histAppCount').textContent = `${apps.length} app${apps.length === 1 ? '' : 's'}`;

    if (apps.length === 0) {
      appsEl.innerHTML = '<div class="empty-state">No recorded traffic for this time period yet.</div>';
    } else {
      const maxTotal = Math.max(1, apps[0].total);
      appsEl.innerHTML = apps
        .map((a) => {
          const pct = Math.max(2, Math.round((a.total / maxTotal) * 100));
          return `
            <div class="mon-app-row">
              <div class="mon-app-left">
                <div class="mon-app-top">
                  <span class="mon-app-name">${escapeHtml(a.name)}</span>
                  <span class="badge">${formatBytes(a.total)}</span>
                </div>
                <div class="mon-app-meta">
                  <span class="emerald">&#8595; ${formatBytes(a.dl)}</span>
                  <span class="indigo">&#8593; ${formatBytes(a.ul)}</span>
                </div>
                <div class="mon-speed-bar">
                  <div class="mon-speed-fill" style="width: ${pct}%"></div>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    }
  } catch (err) {
    toast(err.message || 'Failed to load traffic history', 'error');
  }
}

function renderActiveConnections() {
  const tbody = $('activeConnsBody');
  if (!tbody) return;
  if (vpnStatus.status !== 'connected') {
    tbody.innerHTML = '<tr><td colspan="3" class="muted center">Disconnected</td></tr>';
    return;
  }
  if (!latestConnections || latestConnections.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="muted center">No active connections yet...</td></tr>';
    return;
  }
  tbody.innerHTML = latestConnections
    .map((c) => {
      const route = (c.chains || []).join(' → ') || 'direct';
      const isProxy = route.toLowerCase().includes('proxy');
      return `
        <tr>
          <td><strong>${escapeHtml(c.process)}</strong></td>
          <td>${escapeHtml(c.host)}:${escapeHtml(c.port)}</td>
          <td><span class="badge ${isProxy ? 'badge-vpn' : 'badge-direct'}">${escapeHtml(route)}</span></td>
        </tr>
      `;
    })
    .join('');
}

async function scanRunningApps() {
  $('runningAppsList').innerHTML = '<div class="empty-state">Scanning running Windows apps...</div>';
  runningAppsCache = await window.nepi.getRunningApps();
  renderRunningApps();
}

async function handleToggleConnect(forceNodeId = null, clickEvent = null) {
  if (vpnStatus.status === 'connected' && !forceNodeId) {
    await window.nepi.disconnect();
    toast('Disconnected from Nepi DNS', 'info');
    return;
  }
  const targetId = forceNodeId || appState?.selectedNodeId;
  const targetNode = (appState?.nodes || []).find((n) => n.id === targetId);
  if (targetNode && targetNode.protocol === 'OpenVPN' && targetNode.requiresAuth && !targetNode.hasOvpnAuth) {
    pendingOvpnConnectNodeId = targetId;
    $('ovpnUserInput').value = '';
    $('ovpnPassInput').value = '';
    $('modalOvpnAuth').classList.remove('hidden');
    $('ovpnUserInput').focus();
    return;
  }
  try {
    await window.nepi.connect(forceNodeId);
    const rect = $('btnPower').getBoundingClientRect();
    spawnFlutter(
      clickEvent ? clickEvent.clientX : rect.left + rect.width / 2,
      clickEvent ? clickEvent.clientY : rect.top + rect.height / 2,
      ['#10b981', '#06b6d4', '#6366f1', '#34d399'],
      30
    );
    toast('Connected to Nepi DNS!', 'success');
  } catch (err) {
    const msg = err.message || String(err);
    if (msg.includes('ADMIN_REQUIRED')) {
      toast('TUN Mode requires Administrator rights. Click "Relaunch as Admin" at the top!', 'error');
    } else {
      toast(`Connection failed: ${msg}`, 'error');
    }
  }
}

async function setRoutingMode(mode) {
  appState.settings = await window.nepi.updateSettings({ routingMode: mode });
  renderAll();
}

async function addAppsToSelected(newApps) {
  const existing = new Set(appState.selectedApps.map((a) => a.name.toLowerCase()));
  let added = 0;
  for (const a of newApps) {
    if (a.name && !existing.has(a.name.toLowerCase())) {
      appState.selectedApps.push(a);
      existing.add(a.name.toLowerCase());
      added++;
    }
  }
  if (added > 0) {
    appState = await window.nepi.saveSelectedApps(appState.selectedApps);
    renderAll();
    renderRunningApps();
    toast(`Added ${added} app(s) to Per-App list`, 'success');
  }
}

function renderAll() {
  renderAdminState();
  renderDashboard();
  renderPerAppMonitor();
  renderServersView();
  renderSelectedApps();
  renderSettings();
}

function bindEvents() {
  $('btnMin').onclick = () => window.nepi.minimize();
  $('btnMax').onclick = () => window.nepi.maximize();
  $('btnClose').onclick = () => window.nepi.close();
  $('btnRelaunchAdmin').onclick = () => window.nepi.relaunchAsAdmin();

  $('brandLogoBtn').onclick = (e) => spawnFlutter(e.clientX, e.clientY, ['#6366f1', '#06b6d4', '#10b981', '#fbbf24'], 24);

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.onclick = () => switchView(btn.dataset.view);
  });
  $('btnOpenDonateModal').onclick = () => $('modalDonate').classList.remove('hidden');

  $('btnGoServers').onclick = () => switchView('servers');
  $('btnPower').onclick = (e) => handleToggleConnect(null, e);

  $('dashTunToggle').onchange = async (e) => {
    appState.settings = await window.nepi.updateSettings({ tunMode: e.target.checked });
    renderAll();
  };

  document.querySelectorAll('#dashRoutingSegment .seg-btn, #appsRoutingSegment .seg-btn').forEach((b) => {
    b.onclick = () => setRoutingMode(b.dataset.mode);
  });

  // Modals
  $('btnImportJsonFile').onclick = async (e) => {
    try {
      const res = await window.nepi.importJsonFiles();
      if (res.canceled) return;
      appState = res.state;
      renderAll();
      spawnFlutter(e.clientX, e.clientY);
      toast(`Imported ${res.addedCount} server(s) from config file!`, 'success');
    } catch (err) {
      toast(err.message || 'Failed to import JSON file', 'error');
    }
  };
  $('btnOpenSubModal').onclick = () => $('modalSub').classList.remove('hidden');
  $('btnOpenImportModal').onclick = () => $('modalImport').classList.remove('hidden');
  document.querySelectorAll('[data-close-modal]').forEach((b) => {
    b.onclick = () => $(b.dataset.closeModal).classList.add('hidden');
  });

  $('btnConfirmSub').onclick = async (e) => {
    const name = $('subNameInput').value;
    const url = $('subUrlInput').value;
    if (!url.trim()) return toast('Enter a subscription URL', 'error');
    $('btnConfirmSub').textContent = 'Fetching...';
    $('btnConfirmSub').disabled = true;
    try {
      const res = await window.nepi.addSubscription(name, url);
      appState = res.state;
      $('subNameInput').value = '';
      $('subUrlInput').value = '';
      $('modalSub').classList.add('hidden');
      renderAll();
      spawnFlutter(e.clientX, e.clientY);
      toast(`Added "${res.sub.name}" (${res.sub.nodeCount} servers)!`, 'success');
    } catch (err) {
      toast(err.message || 'Failed to fetch subscription', 'error');
    } finally {
      $('btnConfirmSub').textContent = 'Fetch & Add';
      $('btnConfirmSub').disabled = false;
    }
  };

  $('btnConfirmImport').onclick = async (e) => {
    const text = $('importLinksInput').value;
    if (!text.trim()) return toast('Paste at least one link', 'error');
    try {
      const res = await window.nepi.importLinks(text);
      appState = res.state;
      $('importLinksInput').value = '';
      $('modalImport').classList.add('hidden');
      renderAll();
      spawnFlutter(e.clientX, e.clientY);
      toast(`Imported ${res.addedCount} server(s)!`, 'success');
    } catch (err) {
      toast(err.message || 'Invalid links', 'error');
    }
  };

  $('btnConfirmOvpnAuth').onclick = async (e) => {
    const username = $('ovpnUserInput').value.trim();
    const password = $('ovpnPassInput').value;
    if (!username) return toast('Enter your OpenVPN username', 'error');
    if (!pendingOvpnConnectNodeId) return $('modalOvpnAuth').classList.add('hidden');
    try {
      appState = await window.nepi.setOvpnAuth(pendingOvpnConnectNodeId, username, password);
      $('modalOvpnAuth').classList.add('hidden');
      const nid = pendingOvpnConnectNodeId;
      pendingOvpnConnectNodeId = null;
      await handleToggleConnect(nid, e);
    } catch (err) {
      toast(err.message || 'Failed to save OpenVPN credentials', 'error');
    }
  };

  $('serverSearch').oninput = () => renderServersView();
  $('serverSort').onchange = (e) => {
    serverSortMode = e.target.value;
    renderDashboard();
    renderServersView();
  };
  $('monAppFilter').oninput = () => renderPerAppMonitor();

  $('btnPingAll').onclick = async () => {
    $('btnPingAll').textContent = 'Testing...';
    $('btnPingAll').disabled = true;
    try {
      const res = await window.nepi.pingAllNodes();
      pings = { ...pings, ...res };
      renderDashboard();
      renderServersView();
      toast('Finished ping test for all servers', 'success');
    } finally {
      $('btnPingAll').textContent = 'Test All Pings';
      $('btnPingAll').disabled = false;
    }
  };

  // Monitor Quick Block & Limit
  $('btnMonBlockApp').onclick = async () => {
    let name = $('monManualAppInput').value.trim();
    if (!name) return toast('Enter an app .exe name first', 'error');
    if (!name.toLowerCase().endsWith('.exe')) name += '.exe';
    $('monManualAppInput').value = '';
    const res = await window.nepi.toggleBlockApp(name);
    appState = res.state;
    renderAll();
    toast(res.blocked ? `Blocked all internet for ${name}` : `Unblocked ${name}`, res.blocked ? 'info' : 'success');
  };

  $('btnMonApplyLimit').onclick = async () => {
    let name = $('monManualAppInput').value.trim();
    if (!name) return toast('Enter an app .exe name first', 'error');
    if (!name.toLowerCase().endsWith('.exe')) name += '.exe';
    const kbps = Number($('monManualLimitSelect').value);
    const res = await window.nepi.setAppSpeedLimit(name, kbps);
    appState = res.state;
    renderAll();
    toast(kbps > 0 ? `Set ${kbps} KB/s limit on ${name}` : `Removed speed limit on ${name}`, 'success');
  };

  // Delegated changes (speed limit dropdown inside monitor)
  document.addEventListener('change', async (e) => {
    const limitSel = e.target.closest('[data-limit-app]');
    if (limitSel) {
      const appName = limitSel.dataset.limitApp;
      const kbps = Number(limitSel.value);
      const res = await window.nepi.setAppSpeedLimit(appName, kbps);
      appState = res.state;
      renderPerAppMonitor();
      toast(kbps > 0 ? `Speed limit ${kbps} KB/s applied to ${appName}` : `Speed limit removed for ${appName}`, 'success');
    }
  });

  // Delegated clicks
  document.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-addr]');
    if (copyBtn) {
      const addr = copyBtn.dataset.copyAddr;
      const label = copyBtn.dataset.copyLabel;
      try {
        await navigator.clipboard.writeText(addr);
        copyBtn.textContent = 'Copied!';
        spawnFlutter(e.clientX, e.clientY, ['#f472b6', '#fbbf24', '#10b981', '#6366f1'], 18);
        toast(`Copied ${label} address! Thank you for supporting Nepi DNS.`, 'success');
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1800);
      } catch {
        toast('Could not access clipboard — you can select & copy the address manually.', 'error');
      }
      return;
    }

    const pingAppBtn = e.target.closest('[data-ping-app]');
    if (pingAppBtn) {
      const appName = pingAppBtn.dataset.pingApp;
      pingAppBtn.classList.add('pinging');
      const res = await window.nepi.pingApp(appName);
      appPings[appName] = res;
      renderPerAppMonitor();
      toast(res.ms > 0 ? `${appName} ping: ${res.ms} ms (${res.target})` : `Could not ping ${appName} (${res.target})`, res.ms > 0 ? 'success' : 'error');
      return;
    }

    const blockAppBtn = e.target.closest('[data-block-app]');
    if (blockAppBtn) {
      const appName = blockAppBtn.dataset.blockApp;
      const res = await window.nepi.toggleBlockApp(appName);
      appState = res.state;
      renderAll();
      toast(res.blocked ? `Blocked internet completely for ${appName}` : `Unblocked internet for ${appName}`, 'info');
      return;
    }

    const pingBtn = e.target.closest('[data-ping-node]');
    if (pingBtn) {
      e.stopPropagation();
      const id = pingBtn.dataset.pingNode;
      pingBtn.textContent = '...';
      pings[id] = await window.nepi.pingNode(id);
      renderDashboard();
      renderServersView();
      return;
    }

    const discBtn = e.target.closest('[data-disconnect-node]');
    if (discBtn) {
      e.stopPropagation();
      await window.nepi.disconnect();
      toast('Disconnected from Nepi DNS', 'info');
      return;
    }

    const connBtn = e.target.closest('[data-connect-node]');
    if (connBtn) {
      e.stopPropagation();
      await handleToggleConnect(connBtn.dataset.connectNode, e);
      return;
    }

    const delNodeBtn = e.target.closest('[data-delete-node]');
    if (delNodeBtn) {
      e.stopPropagation();
      appState = await window.nepi.deleteNode(delNodeBtn.dataset.deleteNode);
      renderAll();
      return;
    }

    const selRow = e.target.closest('[data-select-node]');
    if (selRow) {
      appState = await window.nepi.selectNode(selRow.dataset.selectNode);
      renderDashboard();
      renderServersView();
      return;
    }

    const refSub = e.target.closest('[data-refresh-sub]');
    if (refSub) {
      refSub.textContent = 'Updating...';
      try {
        const res = await window.nepi.refreshSubscription(refSub.dataset.refreshSub);
        appState = res.state;
        renderAll();
        toast(`Updated "${res.sub.name}" (${res.sub.nodeCount} servers)`, 'success');
      } catch (err) {
        toast(err.message || 'Refresh failed', 'error');
        renderServersView();
      }
      return;
    }

    const delSub = e.target.closest('[data-delete-sub]');
    if (delSub) {
      appState = await window.nepi.deleteSubscription(delSub.dataset.deleteSub);
      renderAll();
      toast('Subscription removed', 'info');
      return;
    }

    const remApp = e.target.closest('[data-remove-app]');
    if (remApp) {
      const idx = Number(remApp.dataset.removeApp);
      appState.selectedApps.splice(idx, 1);
      appState = await window.nepi.saveSelectedApps(appState.selectedApps);
      renderAll();
      renderRunningApps();
      return;
    }

    const addRun = e.target.closest('[data-add-running]');
    if (addRun) {
      await addAppsToSelected([{ name: addRun.dataset.addRunning, label: 'Running App' }]);
      return;
    }
  });

  // Per-App controls
  $('btnPickExe').onclick = async () => {
    const picked = await window.nepi.pickExeFile();
    if (picked.length) await addAppsToSelected(picked);
  };

  $('btnAddManualExe').onclick = async () => {
    let val = $('manualExeInput').value.trim();
    if (!val) return;
    if (!val.toLowerCase().endsWith('.exe')) val += '.exe';
    $('manualExeInput').value = '';
    await addAppsToSelected([{ name: val, label: 'Custom App' }]);
  };

  $('btnAddGamingPreset').onclick = async (e) => {
    spawnFlutter(e.clientX, e.clientY, ['#f59e0b', '#6366f1', '#10b981'], 18);
    await addAppsToSelected([
      { name: 'steam.exe', label: 'Steam' },
      { name: 'EpicGamesLauncher.exe', label: 'Epic Games Launcher' },
      { name: 'Discord.exe', label: 'Discord' },
      { name: 'RiotClientServices.exe', label: 'Riot Client' }
    ]);
  };

  $('btnScanApps').onclick = () => scanRunningApps();
  $('runningAppSearch').oninput = () => renderRunningApps();

  $('btnClearLogs').onclick = async () => {
    await window.nepi.clearLogs();
    logBuffer.length = 0;
    logsDirty = false;
    $('logsContainer').textContent = '';
  };

  // Traffic History controls
  document.querySelectorAll('#historyPeriodSegment .seg-btn').forEach((b) => {
    b.onclick = () => {
      historyPeriod = b.dataset.period;
      historyOffset = 0;
      loadTrafficHistory();
    };
  });
  $('btnHistPrev').onclick = () => {
    historyOffset -= 1;
    loadTrafficHistory();
  };
  $('btnHistNext').onclick = () => {
    if (historyOffset < 0) {
      historyOffset += 1;
      loadTrafficHistory();
    }
  };
  $('btnHistToday').onclick = () => {
    historyOffset = 0;
    loadTrafficHistory();
  };

  // Settings
  const saveSettingFromUI = async () => {
    appState.settings = await window.nepi.updateSettings({
      connectionNotifications: $('setConnectionNotifications').checked,
      autoReconnect: $('setAutoReconnect').checked,
      tunMode: $('setTunMode').checked,
      strictRoute: $('setStrictRoute').checked,
      sniff: $('setSniff').checked,
      tunStack: $('setTunStack').value,
      remoteDns: $('setRemoteDns').value.trim() || '1.1.1.1',
      directDns: $('setDirectDns').value.trim() || '223.5.5.5',
      mtu: parseInt($('setMtu').value, 10) || 1400,
      mixedPort: parseInt($('setMixedPort').value, 10) || 10808
    });
    renderAll();
    toast('Settings saved', 'success');
  };

  ['setConnectionNotifications', 'setAutoReconnect', 'setTunMode', 'setStrictRoute', 'setSniff', 'setTunStack', 'setRemoteDns', 'setDirectDns', 'setMtu', 'setMixedPort'].forEach(
    (id) => {
      $(id).onchange = saveSettingFromUI;
    }
  );

  $('btnResetDefaults').onclick = async () => {
    appState.settings = await window.nepi.updateSettings({
      autoReconnect: true,
      tunMode: true,
      routingMode: 'global',
      remoteDns: '1.1.1.1',
      directDns: '223.5.5.5',
      mtu: 1400,
      tunStack: 'mixed',
      strictRoute: true,
      sniff: true,
      mixedPort: 10808
    });
    renderAll();
    toast('Reset to Gaming defaults', 'success');
  };
}

// Live IPC listeners
window.nepi.onStatus((status) => {
  vpnStatus = status;
  if (status.status !== 'connected') {
    $('statDlSpeed').textContent = '0 KB/s';
    $('statUlSpeed').textContent = '0 KB/s';
    $('statConnCount').textContent = '0';
    $('monTotalSpeed').textContent = '0 KB/s';
    $('connLiveBadge').textContent = 'Disconnected';
    $('connLiveBadge').className = 'badge';
    $('activeConnsBody').innerHTML = '<tr><td colspan="3" class="muted center">Disconnected</td></tr>';
  } else {
    $('connLiveBadge').textContent = 'Live';
    $('connLiveBadge').className = 'badge badge-vpn';
  }
  renderDashboard();
  renderServersView();
});

window.nepi.onAutoReconnect((ev) => {
  const pill = $('autoReconnectPill');
  const txt = $('autoReconnectText');
  if (ev.stage === 'start') {
    txt.textContent = `Reconnecting: ${ev.reason}...`;
    pill.classList.remove('hidden');
  } else if (ev.stage === 'done') {
    pill.classList.add('hidden');
    toast(`Auto-reconnected (${ev.reason})`, 'success');
  } else if (ev.stage === 'error') {
    pill.classList.add('hidden');
    toast(`Auto-reconnect failed: ${ev.error}`, 'error');
  }
});

window.nepi.onLog((entry) => appendLog(entry));
window.nepi.onLogsBatch((batch) => appendLogBatch(batch));

window.nepi.onSubsUpdated(({ state, updatedCount }) => {
  if (state) {
    appState = state;
    renderAll();
  }
  if (updatedCount > 0) {
    toast(`Synced ${updatedCount} subscription(s) — data & expiry updated`, 'success');
  }
});

window.nepi.onStats((stats) => {
  dlHistory.push(stats.dlSpeed);
  dlHistory.shift();
  ulHistory.push(stats.ulSpeed);
  ulHistory.shift();

  latestAppMonitors = stats.appMonitors || [];
  latestConnections = stats.connections || [];

  const activeAppCount = latestAppMonitors.filter((a) => a.activeConns > 0).length;
  $('navMonitorCount').textContent = activeAppCount;

  if (document.hidden) return;

  if (activeView === 'dashboard') {
    $('statDlSpeed').textContent = `${formatBytes(stats.dlSpeed)}/s`;
    $('statUlSpeed').textContent = `${formatBytes(stats.ulSpeed)}/s`;
    $('statDlTotal').textContent = `Total: ${formatBytes(stats.dlTotal)}`;
    $('statUlTotal').textContent = `Total: ${formatBytes(stats.ulTotal)}`;
    $('statConnCount').textContent = activeAppCount;
    drawSpeedChart();
  } else if (activeView === 'monitor') {
    $('monTotalSpeed').textContent = `${formatBytes(stats.dlSpeed + stats.ulSpeed)}/s`;
    $('monTotalData').textContent = formatBytes(stats.dlTotal + stats.ulTotal);
    renderPerAppMonitor();
    renderActiveConnections();
  }
});

async function init() {
  bindEvents();
  const data = await window.nepi.getInitData();
  isAdmin = data.isAdmin;
  appState = data.state;
  vpnStatus = data.vpnStatus;
  if (data.logs && data.logs.length > 0) {
    appendLogBatch(data.logs);
  }
  renderAll();
}

init();
