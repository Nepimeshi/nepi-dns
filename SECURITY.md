# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `1.1.x` | Yes       |
| `1.0.x` | Security fixes only |

## Privacy & Local-Only Architecture

* **No Telemetry:** Nepi DNS does not collect analytics, usage metrics, crash reports, or personal data.
* **Local Storage Only:** Your subscription URLs, server configs, per-app rules, settings, and traffic history are stored strictly locally in `%APPDATA%\Nepi DNS\nepi-dns-state.json` and `%APPDATA%\Nepi DNS\traffic-history.json`.
* **Sanitized Diagnostics:** Built-in memory diagnostics (`src/main/diagnostics.js`) report only process PIDs, working set, private bytes, JS heap, and Blink DOM metrics—never IPs, domains, credentials, or subscription URLs.
* **Official Open-Source Cores:** Nepi DNS bundles unmodified official releases of [sing-box](https://github.com/SagerNet/sing-box) and [Xray-core](https://github.com/XTLS/Xray-core).
* **Electron Isolation:** Renderer processes run with `contextIsolation: true` and `nodeIntegration: false`, communicating only through explicit `contextBridge` IPC channels.
* **Administrator Privileges:** Admin elevation is used solely for creating the Windows TUN virtual network interface (`NepiDNS-TUN`) and applying optional per-app Windows QoS speed limits (`New-NetQosPolicy`).

## Reporting a Vulnerability

If you discover a security vulnerability (such as a DNS/IP leak, privilege escalation, or config injection issue):

1. **Do not** open a public GitHub issue with sensitive exploit details.
2. Report it privately via GitHub Security Advisories on this repository (`Security` → `Report a vulnerability`), or contact the maintainer directly via GitHub (`@Nepimeshi`).
3. Include steps to reproduce, your Windows version, and Nepi DNS version. We will acknowledge and address valid reports promptly.
