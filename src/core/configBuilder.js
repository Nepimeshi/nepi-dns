function buildXrayConfig(rawXrayConfig, localSocksPort = 10809) {
  const cfg = JSON.parse(JSON.stringify(rawXrayConfig));
  cfg.log = { loglevel: 'warning' };
  delete cfg.metrics;
  delete cfg.stats;
  cfg.inbounds = [
    {
      tag: 'nepi-socks-in',
      listen: '127.0.0.1',
      port: localSocksPort,
      protocol: 'socks',
      settings: {
        auth: 'noauth',
        udp: true
      }
    }
  ];
  // Remove panel/metrics routing rules that reference removed inbounds
  if (cfg.routing && Array.isArray(cfg.routing.rules)) {
    cfg.routing.rules = cfg.routing.rules.filter((r) => {
      if (r.outboundTag === 'metrics_out' || r.outboundTag === 'api') return false;
      if (Array.isArray(r.inboundTag) && r.inboundTag.some((t) => ['api', 'metrics_in', 'socks', 'http'].includes(t))) {
        return false;
      }
      return true;
    });
  }
  return cfg;
}

/**
 * Builds a sing-box 1.14+ compliant configuration for Nepi DNS,
 * optimized for online gaming, Per-App Proxy, and Per-App Internet Blocking.
 */
function buildSingBoxConfig(node, settings = {}) {
  const {
    tunMode = true,
    routingMode = 'global', // 'global' | 'per-app-include' | 'per-app-exclude'
    selectedApps = [],
    blockedApps = [],
    remoteDns = '1.1.1.1',
    directDns = 'local',
    mtu = 1400,
    tunStack = 'mixed',
    mixedPort = 10808,
    clashApiPort = 19090,
    strictRoute = true,
    sniff = true,
    chainSocksPort = null
  } = settings;

  const proxyOutbound = chainSocksPort
    ? {
        type: 'socks',
        tag: 'proxy',
        server: '127.0.0.1',
        server_port: chainSocksPort,
        version: '5'
      }
    : JSON.parse(JSON.stringify(node.outbound));
  proxyOutbound.tag = 'proxy';

  const inbounds = [
    {
      type: 'mixed',
      tag: 'mixed-in',
      listen: '127.0.0.1',
      listen_port: mixedPort
    }
  ];

  if (tunMode) {
    inbounds.push({
      type: 'tun',
      tag: 'tun-in',
      interface_name: 'NepiDNS-TUN',
      address: ['172.19.0.1/30'],
      mtu,
      auto_route: true,
      strict_route: strictRoute,
      stack: tunStack
    });
  }

  const normalizeList = (arr) =>
    Array.from(
      new Set(
        (arr || [])
          .map((a) => (typeof a === 'string' ? a.trim() : a && a.name ? a.name.trim() : ''))
          .filter(Boolean)
      )
    );

  const cleanApps = normalizeList(selectedApps);
  const cleanBlocked = normalizeList(blockedApps);

  const routeRules = [];

  // Prevent Nepi DNS / sing-box / local xray processes from looping or being DNS-hijacked
  routeRules.push({
    process_name: ['sing-box.exe', 'xray.exe', 'Nepi DNS.exe', 'NepiDNS.exe', 'electron.exe'],
    outbound: 'direct'
  });

  if (sniff) {
    routeRules.push({
      action: 'sniff',
      timeout: '300ms'
    });
  }

  routeRules.push({
    protocol: 'dns',
    action: 'hijack-dns'
  });

  // Complete Internet Block for blocked apps (blocks both VPN and direct internet!)
  if (cleanBlocked.length > 0) {
    routeRules.push({
      process_name: cleanBlocked,
      action: 'reject'
    });
  }

  // Always keep LAN / private IPs direct
  routeRules.push({
    ip_is_private: true,
    outbound: 'direct'
  });

  let finalOutbound = 'proxy';

  if (routingMode === 'per-app-include') {
    if (cleanApps.length > 0) {
      routeRules.push({
        process_name: cleanApps,
        outbound: 'proxy'
      });
    }
    finalOutbound = 'direct';
  } else if (routingMode === 'per-app-exclude') {
    if (cleanApps.length > 0) {
      routeRules.push({
        process_name: cleanApps,
        outbound: 'direct'
      });
    }
    finalOutbound = 'proxy';
  } else {
    finalOutbound = 'proxy';
  }

  const useLocalDirectDns = !directDns || directDns === 'local' || directDns === '223.5.5.5';
  const isHostDomain = node.host && !/^(\d{1,3}\.){3}\d{1,3}$/.test(node.host) && !node.host.includes(':');

  const dnsRules = [
    // CRITICAL: Always resolve xray.exe / sing-box.exe / server hostname via local ISP DNS
    // so TUN Mode never creates an infinite DNS loop!
    {
      process_name: ['xray.exe', 'sing-box.exe', 'Nepi DNS.exe', 'NepiDNS.exe', 'electron.exe'],
      server: 'dns-direct'
    }
  ];

  if (isHostDomain) {
    dnsRules.push({
      domain: [node.host],
      server: 'dns-direct'
    });
  }

  if (cleanBlocked.length > 0) {
    dnsRules.push({
      process_name: cleanBlocked,
      action: 'reject'
    });
  }

  if (routingMode === 'per-app-include' && cleanApps.length > 0) {
    dnsRules.push({
      process_name: cleanApps,
      server: 'dns-remote'
    });
  }

  const dns = {
    servers: [
      {
        tag: 'dns-remote',
        type: 'udp',
        server: remoteDns,
        detour: 'proxy'
      },
      useLocalDirectDns
        ? {
            tag: 'dns-direct',
            type: 'local'
          }
        : {
            tag: 'dns-direct',
            type: 'udp',
            server: directDns
          }
    ],
    rules: dnsRules,
    final: routingMode === 'per-app-include' ? 'dns-direct' : 'dns-remote',
    strategy: 'ipv4_only'
  };

  return {
    log: {
      level: 'warn',
      timestamp: true
    },
    dns,
    inbounds,
    outbounds: [
      proxyOutbound,
      {
        type: 'direct',
        tag: 'direct'
      }
    ],
    route: {
      auto_detect_interface: true,
      default_domain_resolver: 'dns-direct',
      rules: routeRules,
      final: finalOutbound
    },
    experimental: {
      clash_api: {
        external_controller: `127.0.0.1:${clashApiPort}`,
        default_mode: 'rule'
      }
    }
  };
}

module.exports = {
  buildSingBoxConfig,
  buildXrayConfig
};
