# Nepi DNS

![Platform](https://img.shields.io/badge/platform-Windows%20x64-6366f1?style=flat-square)
![Core](https://img.shields.io/badge/core-sing--box%20%2B%20Xray--core-10b981?style=flat-square)
![License](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0%20(Non--Commercial)-f59e0b?style=flat-square)

**Nepi DNS** is a modern, free, open-source Windows V2Ray / Xray / sing-box desktop client engineered for **low-latency online gaming**, **per-app split tunneling**, **live per-app network monitoring**, **bandwidth limiting**, and **app-level internet blocking**.

> **Non-Commercial Notice:** Nepi DNS is free for personal, non-commercial use. **Selling, reselling, or bundling this software into paid products is strictly prohibited.** See [LICENSE](LICENSE).

---

## Features

* **Dual-Core Gaming Engine (`sing-box 1.14` + `Xray-core v26` + OpenVPN):**
  * Runs **TUN Mode** (`NepiDNS-TUN`) via `sing-box` so online games and launchers that ignore Windows System Proxy route seamlessly with full TCP + UDP support and loop-free DNS.
  * Automatically chains **native `xray.exe`** for Xray v26 JSON configs and `vless://` **XHTTP + Reality** links—supporting **XHTTP** (with `xmux` / `extra`), **ML-DSA-65 Reality**, **Hysteria 2 (`finalmask` / `salamander`)**, **VLESS**, **VMess**, **Trojan**, **Shadowsocks**, and **TUIC**.
  * Supports **OpenVPN (`.ovpn`)** profiles via `openvpn.exe` + Wintun, including an in-app `auth-user-pass` credentials prompt.
* **Custom Subscriptions, File Import & Ping Sorting:**
  * Supports Base64/plain share-link subscriptions, **Xray JSON array** subscriptions, **sing-box JSON**, and local **`.json`, `.ovpn`, unencrypted `.npvt`, and `.txt` file import**.
  * **Sort servers by Lowest Ping, Gaming Ready status, or Name**, with accurate remote RTT TCP ping testing even while connected in TUN Mode.
  * Tracks **subscription data limits** (Used / Total GB progress bar) and **expiration countdown** directly on the Dashboard and sidebar.
* **Per-App Proxy (Split Tunneling):**
  * Route **Global (All Apps)**, **Only Selected Apps**, or **Bypass Selected Apps**.
  * Includes a **Running Apps Scanner**, native `.exe` file browser, and 1-click **Gaming Launchers Preset**.
* **Live Network Monitor & Bandwidth Control:**
  * Real-time **per-app Download/Upload speed** and total VPN vs. Direct data usage, plus a live throughput waveform graph.
  * **Real Per-App Ping (`📡`):** Click to measure live latency to an app's active remote server.
  * **Per-App Speed Limits** (Windows QoS policies) and **Complete Internet Block** (`action: "reject"`).
* **Traffic History & Analytics:**
  * Persistent local download/upload history with **Daily (24h)**, **Weekly (7d)**, and **Monthly** views, time-period navigation, bandwidth charts, and per-application traffic breakdown.
* **Native Desktop Connection Notifications:**
  * Native OS notifications (Windows & Linux) for connect, disconnect, unexpected connection drop, and reconnect events—toggleable in Settings.
* **Low-Memory Architecture:**
  * Optimized Electron memory footprint (~140–160 MB total private RAM, −73% reduction vs. v1.0.1) with bounded 200-entry circular logs, batched IPC, view-aware rendering, and zero idle canvas/GPU overhead.
* **Auto-Reconnect on Critical Changes:**
  * Changing TUN mode, routing rules, blocked apps, DNS, or switching servers while connected automatically applies changes and reconnects.
* **Windows Setup Wizard (`Nepi DNS Setup.exe`):**
  * Self-contained graphical installer with Desktop & Start Menu shortcuts (pre-configured for Admin/TUN mode) and Windows Installed Apps uninstaller.

---

## Download & Install (Windows x64)

1. Download **`Nepi DNS Setup.exe`** from the [Releases](https://github.com/Nepimeshi/nepi-dns/releases) page.
2. Run the setup wizard and click **Install Now**.
3. Launch **Nepi DNS** from your Desktop or Start Menu.

---

## Building from Source

### Prerequisites
* Windows 10/11 (x64)
* [Node.js](https://nodejs.org/) 20+
* [Go](https://go.dev/) 1.21+ (for compiling the Setup Wizard `.exe`)

### Steps
```powershell
# 1. Install Electron
npm install

# 2. Download sing-box + Xray-core, package Nepi DNS.exe, and build Nepi DNS Setup.exe
powershell -ExecutionPolicy Bypass -File scripts/build-all.ps1

# Or run in development mode
npm start
```

---

## Project Structure

```text
├── assets/                 # App icon (PNG & ICO)
├── installer/              # Go + WinForms Windows Setup Wizard source
├── scripts/                # Icon generator & full Windows build script
└── src/
    ├── core/               # Protocol/subscription/JSON parser & sing-box/Xray config builder
    ├── main/               # Electron main process, IPC, TUN/Xray manager, QoS & store
    └── renderer/           # Animated UI (Dashboard, Network Monitor, Servers, Per-App, Settings)
```

---

## Security & Privacy

* All subscriptions, configs, and logs stay **100% local** on your PC (`%APPDATA%\Nepi DNS\`).
* Nepi DNS contains **no telemetry, analytics, or remote tracking**.
* See [SECURITY.md](SECURITY.md) for vulnerability reporting and security architecture details.

---

## Support & Donations

Nepi DNS is 100% free and non-commercial. If you'd like to support ongoing development, you can donate via cryptocurrency:

| Cryptocurrency | Network | Receiving Address |
| :--- | :--- | :--- |
| **BTC** | Bitcoin | `bc1q94hhvl2el957z5z5y0tuh2umra5gze2p2uyz07` |
| **BNB** | BNB Smart Chain (BEP20) | `0xcef301F37CBE1a97C8c9130d8401AE24da1072A2` |
| **ETH** | Ethereum Mainnet (ERC20) | `0xcef301F37CBE1a97C8c9130d8401AE24da1072A2` |
| **USDT** | Ethereum Mainnet (ERC20) | `0xcef301F37CBE1a97C8c9130d8401AE24da1072A2` |
| **USDT** | TRON (TRC20) | `TUUsKYeifSGDW8LUXhm1CabfxGSYbmjLvR` |

---

## Contributing & License

* Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
* Licensed under **CC BY-NC-SA 4.0 (Non-Commercial)** — see [LICENSE](LICENSE). No commercial use or reselling is permitted.
