const crypto = require('crypto');

function makeId(seed) {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12);
}

function decodeBase64(str) {
  if (!str) return '';
  let clean = str.trim().replace(/-/g, '+').replace(/_/g, '/');
  while (clean.length % 4 !== 0) clean += '=';
  return Buffer.from(clean, 'base64').toString('utf8');
}

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(str || '');
  } catch {
    return str || '';
  }
}

function parseBool(val) {
  return val === '1' || val === 'true' || val === true;
}

function isLoopbackHost(host) {
  const normalized = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function evaluateGamingCompat({ protocol, transport, security, host, sni }) {
  const t = (transport || 'tcp').toLowerCase();
  const s = (security || 'none').toLowerCase();
  const p = (protocol || '').toLowerCase();

  if (isLoopbackHost(host)) {
    return {
      score: 'ok',
      label: 'Local Test Profile',
      note: 'Loopback local Xray server (127.0.0.1) — tests local tunnel forwarding only; verify proxied HTTPS before treating as internet-ready.'
    };
  }

  if (p === 'hysteria2' || p === 'tuic') {
    return {
      score: 'great',
      label: 'Gaming Ready (UDP)',
      note: 'Native UDP-based protocol — ideal for online gaming and low-latency voice.'
    };
  }
  if (s === 'reality') {
    return {
      score: 'great',
      label: 'Gaming Ready (Reality)',
      note: 'Direct VLESS/Trojan Reality tunnel — low latency and full port/UDP support.'
    };
  }
  if (t === 'xhttp' || t === 'splithttp') {
    return {
      score: 'good',
      label: 'XHTTP (Xray Native)',
      note: 'Powered natively by Xray-core + Nepi DNS TUN Mode.'
    };
  }
  if (t === 'ws' || t === 'httpupgrade') {
    const looksCDN =
      (sni && host && sni !== host) ||
      /cloudflare|cdn|workers\.dev|pages\.dev/i.test(`${host} ${sni}`);
    if (looksCDN) {
      return {
        score: 'warn',
        label: 'CDN / WS (May drop games)',
        note: 'WebSocket over CDN can drop game connections or cause high jitter. Prefer Reality, Hysteria2, or direct TCP.'
      };
    }
    return {
      score: 'ok',
      label: 'WebSocket (OK)',
      note: 'WebSocket transport works in TUN mode if the server allows game ports & UDP.'
    };
  }
  if (t === 'grpc') {
    return {
      score: 'ok',
      label: 'gRPC (OK)',
      note: 'Generally works in TUN mode; Reality or Hysteria2 is faster for gaming.'
    };
  }
  return {
    score: 'good',
    label: 'Direct TCP (Good)',
    note: 'Direct connection — works well with TUN mode enabled.'
  };
}

function buildTransport(type, params, fallbackHost) {
  const t = (type || 'tcp').toLowerCase();
  if (t === 'ws' || t === 'websocket') {
    let cleanPath = params.path || '/';
    let maxEarlyData = 0;
    const qIdx = cleanPath.indexOf('?');
    if (qIdx !== -1) {
      const basePath = cleanPath.slice(0, qIdx) || '/';
      const search = new URLSearchParams(cleanPath.slice(qIdx + 1));
      const edVal = parseInt(search.get('ed'), 10);
      if (!Number.isNaN(edVal) && edVal > 0) {
        maxEarlyData = edVal;
        search.delete('ed');
      }
      const remaining = search.toString();
      cleanPath = remaining ? `${basePath}?${remaining}` : basePath;
    }

    const transport = {
      type: 'ws',
      path: cleanPath
    };
    if (maxEarlyData > 0) {
      transport.max_early_data = maxEarlyData;
      transport.early_data_header_name = 'Sec-WebSocket-Protocol';
    }
    const hostHeader = params.host || fallbackHost;
    if (hostHeader) {
      transport.headers = { Host: hostHeader };
    }
    return transport;
  }
  if (t === 'grpc') {
    return {
      type: 'grpc',
      service_name: params.serviceName || params.service_name || params.path || ''
    };
  }
  if (t === 'httpupgrade') {
    const transport = {
      type: 'httpupgrade',
      path: params.path || '/'
    };
    if (params.host) transport.host = params.host;
    return transport;
  }
  if (t === 'h2' || t === 'http') {
    const transport = {
      type: 'http',
      path: params.path || '/'
    };
    if (params.host) transport.host = params.host.split(',').map((s) => s.trim()).filter(Boolean);
    return transport;
  }
  return null;
}

function buildTLS(security, params, fallbackSni) {
  const sec = (security || 'none').toLowerCase();
  if (sec !== 'tls' && sec !== 'reality' && sec !== 'xtls') return null;

  const tls = {
    enabled: true,
    server_name: params.sni || params.servername || fallbackSni || undefined,
    insecure: parseBool(params.allowInsecure || params.insecure)
  };

  if (params.alpn) {
    tls.alpn = params.alpn.split(',').map((s) => s.trim()).filter(Boolean);
  }

  const fp = params.fp || params.fingerprint;
  if (fp) {
    tls.utls = { enabled: true, fingerprint: fp };
  } else if (sec === 'reality') {
    tls.utls = { enabled: true, fingerprint: 'chrome' };
  }

  if (sec === 'reality') {
    tls.reality = {
      enabled: true,
      public_key: params.pbk || params.publicKey || '',
      short_id: params.sid || params.shortId || ''
    };
  }

  // Clean undefined keys
  Object.keys(tls).forEach((k) => tls[k] === undefined && delete tls[k]);
  return tls;
}

function buildXrayVlessXhttpConfig({ host, port, uuid, params }) {
  const security = (params.security || 'none').toLowerCase();
  const user = {
    id: uuid,
    encryption: params.encryption || 'none'
  };
  if (params.flow) user.flow = params.flow;

  const xhttpSettings = {
    path: params.path || '/'
  };
  if (params.host) xhttpSettings.host = params.host;
  if (params.mode) xhttpSettings.mode = params.mode;
  if (params.extra) {
    try {
      const parsedExtra = JSON.parse(params.extra);
      if (parsedExtra && typeof parsedExtra === 'object') {
        xhttpSettings.extra = parsedExtra;
      }
    } catch {
      // Ignore malformed extra JSON
    }
  }

  const streamSettings = {
    network: 'xhttp',
    security,
    xhttpSettings
  };

  if (security === 'reality') {
    streamSettings.realitySettings = {
      serverName: params.sni || params.servername || host,
      fingerprint: params.fp || params.fingerprint || 'chrome',
      publicKey: params.pbk || params.publicKey || '',
      shortId: params.sid || params.shortId || ''
    };
    if (params.spx) streamSettings.realitySettings.spiderX = params.spx;
  } else if (security === 'tls') {
    streamSettings.tlsSettings = {
      serverName: params.sni || params.servername || host,
      allowInsecure: parseBool(params.allowInsecure || params.insecure)
    };
    if (params.fp || params.fingerprint) {
      streamSettings.tlsSettings.fingerprint = params.fp || params.fingerprint;
    }
    if (params.alpn) {
      streamSettings.tlsSettings.alpn = params.alpn
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  return {
    outbounds: [
      {
        tag: 'proxy',
        protocol: 'vless',
        settings: {
          vnext: [
            {
              address: host,
              port,
              users: [user]
            }
          ]
        },
        streamSettings
      },
      {
        tag: 'direct',
        protocol: 'freedom'
      }
    ]
  };
}

function parseVless(link, subId) {
  const url = new URL(link);
  const uuid = safeDecodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = parseInt(url.port, 10) || 443;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${host}:${port}`;
  const params = Object.fromEntries(url.searchParams.entries());

  const transportType = params.type || 'tcp';
  const security = params.security || 'none';
  const outbound = {
    type: 'vless',
    tag: 'proxy',
    server: host,
    server_port: port,
    uuid
  };

  if (params.flow) outbound.flow = params.flow;
  const tls = buildTLS(security, params, host);
  if (tls) outbound.tls = tls;
  const transport = buildTransport(transportType, params, params.sni || host);
  if (transport) outbound.transport = transport;

  const gaming = evaluateGamingCompat({
    protocol: 'vless',
    transport: transportType,
    security,
    host,
    sni: params.sni || params.host || ''
  });

  const isXhttp = transportType.toLowerCase() === 'xhttp' || transportType.toLowerCase() === 'splithttp';
  const node = {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'VLESS',
    host,
    port,
    transport: transportType.toUpperCase(),
    security: security.toUpperCase(),
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
  if (isXhttp) {
    node.xrayConfig = buildXrayVlessXhttpConfig({ host, port, uuid, params });
  }
  return node;
}

function parseVmess(link, subId) {
  const raw = link.slice('vmess://'.length).trim();
  const jsonStr = decodeBase64(raw);
  const cfg = JSON.parse(jsonStr);

  const host = cfg.add || cfg.host;
  const port = parseInt(cfg.port, 10) || 443;
  const name = cfg.ps || `${host}:${port}`;
  const transportType = cfg.net || 'tcp';
  const security = cfg.tls === 'tls' ? 'tls' : 'none';

  const outbound = {
    type: 'vmess',
    tag: 'proxy',
    server: host,
    server_port: port,
    uuid: cfg.id,
    security: cfg.scy || 'auto',
    alter_id: parseInt(cfg.aid, 10) || 0
  };

  const tls = buildTLS(
    security,
    {
      sni: cfg.sni || cfg.host,
      alpn: cfg.alpn,
      fp: cfg.fp,
      insecure: cfg.insecure || cfg.allowInsecure
    },
    host
  );
  if (tls) outbound.tls = tls;

  const transport = buildTransport(
    transportType,
    {
      path: cfg.path,
      host: cfg.host,
      serviceName: cfg.path
    },
    cfg.host || host
  );
  if (transport) outbound.transport = transport;

  const gaming = evaluateGamingCompat({
    protocol: 'vmess',
    transport: transportType,
    security,
    host,
    sni: cfg.sni || cfg.host || ''
  });

  return {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'VMess',
    host,
    port,
    transport: transportType.toUpperCase(),
    security: security.toUpperCase(),
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
}

function parseTrojan(link, subId) {
  const url = new URL(link);
  const password = safeDecodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = parseInt(url.port, 10) || 443;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${host}:${port}`;
  const params = Object.fromEntries(url.searchParams.entries());

  const transportType = params.type || 'tcp';
  const security = params.security || 'tls';

  const outbound = {
    type: 'trojan',
    tag: 'proxy',
    server: host,
    server_port: port,
    password
  };

  const tls = buildTLS(security, params, host);
  if (tls) outbound.tls = tls;
  const transport = buildTransport(transportType, params, params.sni || host);
  if (transport) outbound.transport = transport;

  const gaming = evaluateGamingCompat({
    protocol: 'trojan',
    transport: transportType,
    security,
    host,
    sni: params.sni || params.host || ''
  });

  return {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'Trojan',
    host,
    port,
    transport: transportType.toUpperCase(),
    security: security.toUpperCase(),
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
}

function parseShadowsocks(link, subId) {
  let body = link.slice('ss://'.length).trim();
  let name = '';
  const hashIdx = body.indexOf('#');
  if (hashIdx !== -1) {
    name = safeDecodeURIComponent(body.slice(hashIdx + 1));
    body = body.slice(0, hashIdx);
  }
  const qIdx = body.indexOf('?');
  if (qIdx !== -1) {
    body = body.slice(0, qIdx);
  }

  let method, password, host, port;
  if (body.includes('@')) {
    const [userPart, serverPart] = body.split('@');
    const decodedUser = userPart.includes(':') ? safeDecodeURIComponent(userPart) : decodeBase64(userPart);
    const colon = decodedUser.indexOf(':');
    method = decodedUser.slice(0, colon);
    password = decodedUser.slice(colon + 1);
    const lastColon = serverPart.lastIndexOf(':');
    host = serverPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
    port = parseInt(serverPart.slice(lastColon + 1), 10);
  } else {
    const decoded = decodeBase64(body);
    const atIdx = decoded.lastIndexOf('@');
    const userPart = decoded.slice(0, atIdx);
    const serverPart = decoded.slice(atIdx + 1);
    const colon = userPart.indexOf(':');
    method = userPart.slice(0, colon);
    password = userPart.slice(colon + 1);
    const lastColon = serverPart.lastIndexOf(':');
    host = serverPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
    port = parseInt(serverPart.slice(lastColon + 1), 10);
  }

  if (!name) name = `${host}:${port}`;

  const outbound = {
    type: 'shadowsocks',
    tag: 'proxy',
    server: host,
    server_port: port,
    method,
    password
  };

  const gaming = evaluateGamingCompat({
    protocol: 'shadowsocks',
    transport: 'tcp',
    security: 'none',
    host
  });

  return {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'Shadowsocks',
    host,
    port,
    transport: 'TCP/UDP',
    security: method.toUpperCase(),
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
}

function parseHysteria2(link, subId) {
  const normalized = link.replace(/^hy2:\/\//i, 'hysteria2://');
  const url = new URL(normalized);
  const password = safeDecodeURIComponent(url.username);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = parseInt(url.port, 10) || 443;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${host}:${port}`;
  const params = Object.fromEntries(url.searchParams.entries());

  const outbound = {
    type: 'hysteria2',
    tag: 'proxy',
    server: host,
    server_port: port,
    password,
    tls: {
      enabled: true,
      server_name: params.sni || host,
      insecure: parseBool(params.insecure || params.allowInsecure)
    }
  };

  if (params.obfs && params.obfs !== 'none') {
    outbound.obfs = {
      type: params.obfs,
      password: params['obfs-password'] || ''
    };
  }

  const gaming = evaluateGamingCompat({
    protocol: 'hysteria2',
    transport: 'udp',
    security: 'tls',
    host,
    sni: params.sni || host
  });

  return {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'Hysteria2',
    host,
    port,
    transport: 'UDP/QUIC',
    security: 'TLS',
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
}

function parseTuic(link, subId) {
  const url = new URL(link);
  const uuid = safeDecodeURIComponent(url.username);
  const password = safeDecodeURIComponent(url.password);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = parseInt(url.port, 10) || 443;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${host}:${port}`;
  const params = Object.fromEntries(url.searchParams.entries());

  const outbound = {
    type: 'tuic',
    tag: 'proxy',
    server: host,
    server_port: port,
    uuid,
    password,
    congestion_control: params.congestion_control || 'bbr',
    udp_relay_mode: params.udp_relay_mode || 'native',
    tls: {
      enabled: true,
      server_name: params.sni || host,
      insecure: parseBool(params.insecure || params.allowInsecure),
      alpn: params.alpn ? params.alpn.split(',') : ['h3']
    }
  };

  const gaming = evaluateGamingCompat({
    protocol: 'tuic',
    transport: 'udp',
    security: 'tls',
    host,
    sni: params.sni || host
  });

  return {
    id: makeId(link),
    subId: subId || 'manual',
    name,
    protocol: 'TUIC',
    host,
    port,
    transport: 'UDP/QUIC',
    security: 'TLS',
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: link,
    outbound
  };
}

function parseLink(rawLine, subId = 'manual') {
  const line = (rawLine || '').trim();
  if (!line || line.startsWith('#')) return null;

  try {
    if (/^vless:\/\//i.test(line)) return parseVless(line, subId);
    if (/^vmess:\/\//i.test(line)) return parseVmess(line, subId);
    if (/^trojan:\/\//i.test(line)) return parseTrojan(line, subId);
    if (/^ss:\/\//i.test(line)) return parseShadowsocks(line, subId);
    if (/^(hysteria2|hy2):\/\//i.test(line)) return parseHysteria2(line, subId);
    if (/^tuic:\/\//i.test(line)) return parseTuic(line, subId);
  } catch (err) {
    return null;
  }
  return null;
}

function convertXrayStreamSettings(ss, fallbackHost) {
  if (!ss || typeof ss !== 'object') return { tls: null, transport: null, transportType: 'tcp', security: 'none', sni: '' };

  const security = (ss.security || 'none').toLowerCase();
  const network = (ss.network || 'tcp').toLowerCase();
  let tls = null;
  let sni = '';

  if (security === 'tls') {
    const ts = ss.tlsSettings || {};
    sni = ts.serverName || fallbackHost || '';
    tls = {
      enabled: true,
      server_name: sni || undefined,
      insecure: !!ts.allowInsecure
    };
    if (Array.isArray(ts.alpn) && ts.alpn.length > 0) tls.alpn = ts.alpn;
    if (ts.fingerprint) tls.utls = { enabled: true, fingerprint: ts.fingerprint };
    Object.keys(tls).forEach((k) => tls[k] === undefined && delete tls[k]);
  } else if (security === 'reality') {
    const rs = ss.realitySettings || {};
    sni = rs.serverName || fallbackHost || '';
    tls = {
      enabled: true,
      server_name: sni || undefined,
      utls: { enabled: true, fingerprint: rs.fingerprint || 'chrome' },
      reality: {
        enabled: true,
        public_key: rs.publicKey || '',
        short_id: rs.shortId || ''
      }
    };
    Object.keys(tls).forEach((k) => tls[k] === undefined && delete tls[k]);
  }

  let transport = null;
  if (network === 'ws') {
    const ws = ss.wsSettings || {};
    transport = { type: 'ws', path: ws.path || '/' };
    const hostHdr = ws.host || (ws.headers && (ws.headers.Host || ws.headers.host));
    if (hostHdr) transport.headers = { Host: Array.isArray(hostHdr) ? hostHdr[0] : hostHdr };
  } else if (network === 'grpc') {
    const gs = ss.grpcSettings || {};
    transport = { type: 'grpc', service_name: gs.serviceName || '' };
  } else if (network === 'httpupgrade') {
    const hs = ss.httpupgradeSettings || {};
    transport = { type: 'httpupgrade', path: hs.path || '/' };
    if (hs.host) transport.host = hs.host;
  } else if (network === 'xhttp' || network === 'splithttp') {
    const xs = ss.xhttpSettings || ss.splithttpSettings || {};
    transport = { type: 'httpupgrade', path: xs.path || '/' };
    if (xs.host) transport.host = xs.host;
  } else if (network === 'h2' || network === 'http') {
    const hs = ss.httpSettings || {};
    transport = { type: 'http', path: hs.path || '/' };
    if (Array.isArray(hs.host) && hs.host.length) transport.host = hs.host;
  } else if (network === 'tcp' && security === 'none' && ss.tcpSettings?.header?.type === 'http') {
    const req = ss.tcpSettings.header.request || {};
    const paths = req.path || ['/'];
    const hosts = req.headers?.Host || req.headers?.host || [];
    transport = {
      type: 'http',
      path: Array.isArray(paths) ? paths[0] : paths
    };
    if (Array.isArray(hosts) && hosts.length) transport.host = hosts;
    else if (typeof hosts === 'string' && hosts) transport.host = [hosts];
  }

  return { tls, transport, transportType: network, security, sni };
}

function parseXrayConfigItem(item, subId, idx) {
  if (!item || typeof item !== 'object' || !Array.isArray(item.outbounds)) return null;
  const ob = item.outbounds.find(
    (o) => o && o.protocol && !['freedom', 'blackhole', 'dns', 'direct', 'block'].includes(o.protocol.toLowerCase())
  );
  if (!ob) return null;

  const proto = ob.protocol.toLowerCase();
  const ss = ob.streamSettings || {};
  let host = '';
  let port = 443;
  let outbound = null;
  let displayProto = proto.toUpperCase();

  if (proto === 'vless') {
    const vnext = ob.settings?.vnext?.[0];
    const user = vnext?.users?.[0];
    if (!vnext || !user || !vnext.address) return null;
    host = vnext.address;
    port = parseInt(vnext.port, 10) || 443;
    outbound = {
      type: 'vless',
      tag: 'proxy',
      server: host,
      server_port: port,
      uuid: user.id
    };
    if (user.flow) outbound.flow = user.flow;
    displayProto = 'VLESS';
  } else if (proto === 'vmess') {
    const vnext = ob.settings?.vnext?.[0];
    const user = vnext?.users?.[0];
    if (!vnext || !user || !vnext.address) return null;
    host = vnext.address;
    port = parseInt(vnext.port, 10) || 443;
    outbound = {
      type: 'vmess',
      tag: 'proxy',
      server: host,
      server_port: port,
      uuid: user.id,
      security: user.security || 'auto',
      alter_id: parseInt(user.alterId, 10) || 0
    };
    displayProto = 'VMess';
  } else if (proto === 'trojan') {
    const srv = ob.settings?.servers?.[0];
    if (!srv || !srv.address) return null;
    host = srv.address;
    port = parseInt(srv.port, 10) || 443;
    outbound = {
      type: 'trojan',
      tag: 'proxy',
      server: host,
      server_port: port,
      password: srv.password || ''
    };
    displayProto = 'Trojan';
  } else if (proto === 'shadowsocks') {
    const srv = ob.settings?.servers?.[0];
    if (!srv || !srv.address) return null;
    host = srv.address;
    port = parseInt(srv.port, 10) || 8388;
    outbound = {
      type: 'shadowsocks',
      tag: 'proxy',
      server: host,
      server_port: port,
      method: srv.method || 'aes-256-gcm',
      password: srv.password || ''
    };
    displayProto = 'Shadowsocks';
  } else if (proto === 'hysteria' || proto === 'hysteria2') {
    host = ob.settings?.address || ob.settings?.server || '';
    port = parseInt(ob.settings?.port || ob.settings?.server_port, 10) || 443;
    if (!host) return null;
    const auth = ss.hysteriaSettings?.auth || ob.settings?.auth || ob.settings?.password || '';
    const salamander = Array.isArray(ss.finalmask?.udp)
      ? ss.finalmask.udp.find((u) => u && u.type === 'salamander')
      : null;
    outbound = {
      type: 'hysteria2',
      tag: 'proxy',
      server: host,
      server_port: port,
      password: auth,
      tls: {
        enabled: true,
        server_name: ss.tlsSettings?.serverName || host,
        insecure: !!ss.tlsSettings?.allowInsecure
      }
    };
    if (salamander?.settings?.password) {
      outbound.obfs = { type: 'salamander', password: salamander.settings.password };
    }
    displayProto = 'Hysteria2';
  } else {
    // Generic Xray-core v26 fallback (runs natively via xray.exe)
    host =
      ob.settings?.address ||
      ob.settings?.vnext?.[0]?.address ||
      ob.settings?.servers?.[0]?.address ||
      ob.settings?.peers?.[0]?.endpoint?.split(':')?.[0] ||
      'xray-custom';
    port =
      parseInt(
        ob.settings?.port ||
          ob.settings?.vnext?.[0]?.port ||
          ob.settings?.servers?.[0]?.port ||
          ob.settings?.peers?.[0]?.endpoint?.split(':')?.[1],
        10
      ) || 443;
    outbound = { type: 'direct', tag: 'proxy' };
    displayProto = proto.toUpperCase();
  }

  const { tls, transport, transportType, security, sni } = convertXrayStreamSettings(ss, host);
  if (proto !== 'hysteria' && proto !== 'hysteria2') {
    if (tls) outbound.tls = tls;
    if (transport && !(outbound.flow && outbound.flow.includes('vision'))) {
      outbound.transport = transport;
    }
  }

  const name = (item.remarks || ob.tag || `${host}:${port}`).trim();
  const gaming = evaluateGamingCompat({
    protocol: proto === 'hysteria' ? 'hysteria2' : proto,
    transport: proto === 'hysteria' || proto === 'hysteria2' ? 'udp' : transportType,
    security,
    host,
    sni
  });

  return {
    id: makeId(`${subId}:${idx}:${name}:${host}:${port}:${proto}:${transportType}`),
    subId: subId || 'manual',
    name,
    protocol: displayProto,
    host,
    port,
    transport: transportType.toUpperCase(),
    security: security.toUpperCase(),
    gamingScore: gaming.score,
    gamingLabel: gaming.label,
    gamingNote: gaming.note,
    rawLink: '',
    xrayConfig: item,
    outbound
  };
}

function parseJsonSubscription(text, subId) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  const nodes = [];
  const seen = new Set();

  // Case 1: Xray JSON array of full configs (very common with Marzban / PasarGuard / X-UI)
  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      const node = parseXrayConfigItem(item, subId, idx);
      if (node && !seen.has(node.id)) {
        seen.add(node.id);
        nodes.push(node);
      }
    });
    return nodes;
  }

  // Case 2: Single Xray JSON config object
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.outbounds)) {
    // Check if it's sing-box format (outbounds have `type` instead of `protocol`)
    const isSingBox = parsed.outbounds.some((o) => o && typeof o.type === 'string');
    if (isSingBox) {
      const proxyTypes = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'tuic']);
      parsed.outbounds.forEach((ob, idx) => {
        if (!ob || !proxyTypes.has((ob.type || '').toLowerCase()) || !ob.server) return;
        const cleanOb = JSON.parse(JSON.stringify(ob));
        cleanOb.tag = 'proxy';
        const name = ob.tag || `${ob.server}:${ob.server_port}`;
        const gaming = evaluateGamingCompat({
          protocol: ob.type,
          transport: ob.transport?.type || 'tcp',
          security: ob.tls?.reality?.enabled ? 'reality' : ob.tls?.enabled ? 'tls' : 'none',
          host: ob.server,
          sni: ob.tls?.server_name || ''
        });
        const id = makeId(`${subId}:${idx}:${name}:${ob.server}:${ob.server_port}`);
        if (!seen.has(id)) {
          seen.add(id);
          nodes.push({
            id,
            subId: subId || 'manual',
            name,
            protocol: ob.type.toUpperCase(),
            host: ob.server,
            port: ob.server_port || 443,
            transport: (ob.transport?.type || 'tcp').toUpperCase(),
            security: ob.tls?.reality?.enabled ? 'REALITY' : ob.tls?.enabled ? 'TLS' : 'NONE',
            gamingScore: gaming.score,
            gamingLabel: gaming.label,
            gamingNote: gaming.note,
            rawLink: '',
            outbound: cleanOb
          });
        }
      });
      return nodes;
    }

    const single = parseXrayConfigItem(parsed, subId, 0);
    if (single) nodes.push(single);
  }

  return nodes;
}

function isOpenVpnConfig(text) {
  if (!text || typeof text !== 'string') return false;
  const hasRemote = /^\s*remote\s+\S+/im.test(text);
  const hasDirective =
    /^\s*(client|dev\s+(tun|tap)|proto\s+(udp|tcp)|auth-user-pass)\b/im.test(text) ||
    /<(ca|cert|key|tls-auth|tls-crypt)>/i.test(text);
  return hasRemote && hasDirective;
}

function parseOpenVpnConfig(text, subId = 'manual', fallbackName = '') {
  const cleanText = String(text || '').trim();
  const remoteMatch = cleanText.match(/^\s*remote\s+([^\s#;]+)(?:\s+(\d+))?/im);
  const host = remoteMatch ? remoteMatch[1] : 'openvpn';
  const port = remoteMatch && remoteMatch[2] ? parseInt(remoteMatch[2], 10) || 1194 : 1194;
  const protoMatch = cleanText.match(/^\s*proto\s+(udp|tcp)\b/im);
  const proto = protoMatch ? protoMatch[1].toLowerCase() : 'udp';
  const requiresAuth = /^\s*auth-user-pass\s*$/im.test(cleanText);
  const name = fallbackName || `${host}:${port}`;

  return {
    id: makeId(`ovpn:${cleanText}`),
    subId: subId || 'manual',
    name,
    protocol: 'OpenVPN',
    host,
    port,
    transport: proto.toUpperCase(),
    security: 'TLS',
    gamingScore: proto === 'udp' ? 'great' : 'good',
    gamingLabel: proto === 'udp' ? 'Gaming Ready (OpenVPN UDP)' : 'OpenVPN TCP',
    gamingNote: 'Native OpenVPN tunnel (requires openvpn.exe + Admin TUN/Wintun).',
    rawLink: '',
    ovpnConfig: cleanText,
    requiresAuth,
    ovpnAuth: null,
    outbound: { type: 'direct', tag: 'proxy' }
  };
}

function parseSubscriptionContent(content, subId = 'manual') {
  if (!content || typeof content !== 'string') return [];
  let text = content.trim();

  // 0. OpenVPN (.ovpn) config
  if (isOpenVpnConfig(text)) {
    return [parseOpenVpnConfig(text, subId)];
  }

  // 1. Try JSON subscription (Xray JSON array, single Xray JSON, or sing-box JSON)
  if (text.startsWith('[') || text.startsWith('{')) {
    const jsonNodes = parseJsonSubscription(text, subId);
    if (jsonNodes.length > 0) return jsonNodes;
  }

  // 2. If it doesn't contain protocol schemes directly, try base64 decoding
  if (!/(vless|vmess|trojan|ss|hysteria2|hy2|tuic):\/\//i.test(text)) {
    try {
      const decoded = decodeBase64(text).trim();
      if (decoded.startsWith('[') || decoded.startsWith('{')) {
        const jsonNodes = parseJsonSubscription(decoded, subId);
        if (jsonNodes.length > 0) return jsonNodes;
      }
      if (/(vless|vmess|trojan|ss|hysteria2|hy2|tuic):\/\//i.test(decoded)) {
        text = decoded;
      }
    } catch {
      // keep original
    }
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nodes = [];
  const seen = new Set();

  for (const line of lines) {
    const node = parseLink(line, subId);
    if (node && !seen.has(node.id)) {
      seen.add(node.id);
      nodes.push(node);
    }
  }
  return nodes;
}

function parseUserInfoHeader(headerVal) {
  if (!headerVal) return null;
  const info = {};
  for (const part of headerVal.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (k && v && !isNaN(Number(v))) {
      info[k.toLowerCase()] = Number(v);
    }
  }
  return Object.keys(info).length > 0 ? info : null;
}

module.exports = {
  parseLink,
  parseSubscriptionContent,
  parseUserInfoHeader,
  isOpenVpnConfig,
  parseOpenVpnConfig
};
