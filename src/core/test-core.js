const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { parseSubscriptionContent } = require('./parser');
const { buildSingBoxConfig } = require('./configBuilder');

const sampleLinks = [
  'vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.google.com&fp=chrome&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=123456&type=tcp#Germany-Reality',
  'vmess://' + Buffer.from(JSON.stringify({
    v: '2', ps: 'NL-WS-TLS', add: 'example.com', port: '443', id: '11111111-2222-3333-4444-555555555555',
    aid: '0', scy: 'auto', net: 'ws', type: 'none', host: 'cdn.example.com', path: '/ws', tls: 'tls', sni: 'cdn.example.com'
  })).toString('base64'),
  'trojan://mysecretpass@2.3.4.5:443?security=tls&sni=trojan.example.com&type=tcp#Finland-Trojan',
  'ss://' + Buffer.from('aes-256-gcm:secretpass').toString('base64') + '@3.4.5.6:8388#Direct-SS',
  'hysteria2://hy2pass@4.5.6.7:443?sni=hy2.example.com&insecure=1#Gaming-HY2',
  'tuic://11111111-2222-3333-4444-555555555555:tuicpass@5.6.7.8:443?sni=tuic.example.com&congestion_control=bbr#Gaming-TUIC'
].join('\n');

const base64Sub = Buffer.from(sampleLinks).toString('base64');
const nodes = parseSubscriptionContent(base64Sub, 'test-sub');
console.log(`Parsed ${nodes.length} nodes:`);
for (const n of nodes) {
  console.log(`  - [${n.protocol}] ${n.name} (${n.host}:${n.port}) -> ${n.gamingLabel}`);
}

const singBoxPath = path.join(__dirname, '..', '..', 'bin', 'sing-box.exe');
const tmpFile = path.join(os.tmpdir(), 'vortex-test-config.json');

const modes = [
  { tunMode: true, routingMode: 'global', selectedApps: [] },
  { tunMode: true, routingMode: 'per-app-include', selectedApps: ['Wow.exe', 'FirestormLauncher.exe'] },
  { tunMode: true, routingMode: 'per-app-exclude', selectedApps: ['chrome.exe'] },
  { tunMode: false, routingMode: 'global', selectedApps: [] }
];

let passed = 0;
for (const node of nodes) {
  for (const mode of modes) {
    const cfg = buildSingBoxConfig(node, mode);
    fs.writeFileSync(tmpFile, JSON.stringify(cfg, null, 2), 'utf8');
    try {
      execFileSync(singBoxPath, ['check', '-c', tmpFile], { stdio: 'pipe' });
      passed++;
    } catch (err) {
      console.error(`FAILED for ${node.protocol} (${mode.routingMode}, tun=${mode.tunMode}):`);
      console.error(err.stderr ? err.stderr.toString() : err.message);
      process.exit(1);
    }
  }
}

fs.unlinkSync(tmpFile);
console.log(`\nALL ${passed} sing-box 1.14.5 config validations PASSED!`);
