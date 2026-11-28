# Changelog

## [1.1.0] - 2026-11-28
### Major Memory & Performance Bugfix (−73% RAM)
* **Fixed 1+ GB Electron RAM Consumption:** Eliminated 408 MB GPU process overhead (disabled unnecessary hardware acceleration, replaced GPU `filter: blur(90px)` & `backdrop-filter` surfaces with pure CSS gradients, and converted `fxCanvas` to on-demand 0 FPS idle rendering).
* **Fixed Unbounded DOM Log Leak:** Replaced unbounded log DOM appending with a bounded 200-entry circular log buffer, batched `250ms` IPC log delivery, and view-aware rendering (hidden tabs perform zero DOM/canvas work).
* **Bounded Monitoring & Slim IPC:** Added in-flight polling guards, adaptive 5s background polling when minimized, bounded tracked app maps, and stripped heavy `xrayConfig`/`outbound` blobs from renderer IPC payloads.
* **Added Memory Diagnostics:** Integrated sanitized Electron memory diagnostics (`app.getAppMetrics`, `getProcessMemoryInfo`, `getHeapStatistics`, `getBlinkMemoryInfo`).

### Added
* **Traffic History & Analytics:** Dedicated **Traffic History** section with persistent local storage (`traffic-history.json`), separate upload/download tracking, Daily/Weekly/Monthly views, date navigation, bandwidth history chart, and per-application traffic breakdown.
* **Native Connection Notifications:** Cross-platform OS desktop notifications for VPN connect, intentional disconnect, unexpected connection loss, and reconnect after drop, with a Settings toggle and deduplication.
* **Auto-Refresh Subscriptions on Launch:** Automatically refreshes saved subscriptions in the background on startup to keep server lists, remaining data, and expiration dates up to date.

## [1.0.1] - 2026-11-27
### Added
* **Server Sorting:** Sort servers & configs by **Lowest Ping**, **Gaming Ready**, **Name (A–Z)**, or **Default** order (applies to both Servers & Subs and Dashboard Quick Server Picker).
* **Xray v26 JSON & File Import:** Added **+ Import JSON File** button and full support for Xray v26 **Hysteria 2 (`finalmask` / `salamander`)** and custom JSON configs.
* **GitHub Documentation:** Added `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and updated `LICENSE` to **CC BY-NC-SA 4.0 (Non-Commercial — No Selling/Reselling)**.

### Changed
* Generalized presets and UI copy for all online gaming & launchers (removed game-specific presets).
* Fixed TUN Mode DNS loop for `xray.exe` and stripped ANSI escape codes from Core Logs.

## [1.0.0] - 2026-11-27
### Added
* Initial Windows x64 release of **Nepi DNS** with dual-core `sing-box 1.14.5` + `Xray-core v26.11.9`.
* TUN Mode, Per-App Proxy (Global / Include / Bypass), Live Per-App Network Monitor, Real App Ping, Per-App Speed Limits, Complete Internet Block, Subscription Quota & Expiry Bar, Auto-Reconnect, and Windows Setup Wizard (`Nepi DNS Setup.exe`).
