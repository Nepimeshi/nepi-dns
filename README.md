# Nepi DNS

**Nepi DNS** is a modern Windows V2Ray / Xray / sing-box desktop client built for low-latency gaming (World of Warcraft, Firestorm, Battle.net, Steam), per-app split tunneling, live per-app network monitoring, bandwidth limiting, and app-level internet blocking.

---

## Features

* **Dual-Core Gaming Engine (`sing-box 1.14` + `Xray-core v26`):**
  * Runs **TUN Mode** (`NepiDNS-TUN`) via `sing-box` so games that ignore Windows System Proxy work out of the box with full TCP + UDP routing and clean DNS (no broken FakeIP, zero DNS loops).
  * Automatically chains **native `xray.exe`** for Xray v26 JSON configs—supporting **XHTTP**, **ML-DSA-65 Reality**, **Hysteria 2 (`finalmask` / `salamander`)**, **VLESS**, **VMess**, **Trojan**, **Shadowsocks**, and **TUIC**.
* **Custom Subscriptions & JSON Import:**
  * Supports Base64/plain share-link subscriptions, **Xray JSON array** subscriptions, **sing-box JSON**, and local **`.json` file import** (`+ Import JSON File`).
  * Tracks **subscription data limits** (Used / Total GB progress bar) and **expiration countdown** directly in the Dashboard and sidebar.
* **Per-App Proxy (Split Tunneling):**
  * Route **Global (All Apps)**, **Only Selected Apps**, or **Bypass Selected Apps**.
  * Includes a **Running Apps Scanner**, native `.exe` file browser, and 1-click **WoW / Firestorm Preset**.
* **Live Network Monitor & Bandwidth Control:**
  * Real-time **per-app Download/Upload speed** and total VPN vs. Direct data usage, plus a live throughput waveform graph.
  * **Real Per-App Ping (`📡`):** Click to measure live latency to an app's active remote server.
  * **Per-App Speed Limits** (Windows QoS policies) and **Complete Internet Block** (`action: "reject"`).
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

## License

[MIT](LICENSE)
