# G502 Hub Web

**Live app:** **https://g502-hub.dslan.at** *(open in Chromium, Chrome, Vivaldi, Edge, or Brave)*

A cross-platform, zero-build-dependency **WebHID browser rewrite / port** of [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub) for Logitech G502 gaming mice.

Unlike the original Linux-only desktop app, running over WebHID means it works across **Linux, Windows, and macOS** right in any Chromium-based browser — no installer, no Logitech G HUB, no background daemon, no bundler, and no telemetry. It re-implements `g502-hub`'s HID++ 2.0 protocol transport, onboard memory codecs, button maps, safety guarantees, backup/profile JSON formats, and Linux udev rules in plain browser ES modules.

> **Looking for the full Linux desktop experience?** Use the original [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub) app, which also supports background per-app/game profile switching, software macros/toggles (`uinput`), screen/audio LightSync, CS2/Dota 2 GSI, and the Proton `LogitechLed.dll` bridge.

## Quick Start

### Use the hosted version

Open **https://g502-hub.dslan.at** directly in a Chromium-based browser (Chromium, Chrome, Vivaldi, Edge, or Brave) and click **Connect G502 via WebHID**. Everything runs locally in your browser—nothing is sent to any server.

### Or run locally

Serve the directory over `localhost` (a Secure Context required by WebHID):

```bash
python3 -m http.server 8765
```

Then open **http://localhost:8765** in **Chromium, Chrome, Vivaldi, Edge, or Brave**.

## Supported Mice

| Model | USB Cable PID | Wireless Node PID | Receiver PID(s) | Button Map | RGB (`0x8070`) | Battery |
|---|---|---|---|---|---|---|
| **G502 X LIGHTSPEED** | `046d:c098` | `046d:409f` | `c547`, `c53a` | G502 X | No | `0x1004` Unified |
| **G502 X** (wired) | `046d:c099` | — | — | G502 X | No | — |
| **G502 X PLUS** | `046d:c095` | `046d:4099` | `c547`, `c53a` | G502 X | `0x8071` *(not yet supported)* | `0x1004` Unified |
| **G502 LIGHTSPEED** | `046d:c08d` | `046d:407f` | `c53a` | HERO | Yes (2 zones) | `0x1001` Voltage |
| **G502 HERO** | `046d:c08b` | — | — | HERO | Yes (2 zones) | — |
| **G502 Proteus Spectrum** | `046d:c332` | — | — | HERO | Yes (2 zones) | — |
| **G502 Proteus Core** | `046d:c07d` | — | — | HERO | `0x1300` *(not yet supported)* | — |

## Platform Notes

- **Windows & macOS**: Works out of the box with no driver or udev setup required—just open **https://g502-hub.dslan.at** in Chrome, Edge, Vivaldi, or Brave. Close Logitech G HUB while configuring so it doesn't hold the mouse in Host Mode or overwrite onboard changes. *(Note: hardware-tested on Linux; Windows/macOS WebHID framing including split short/long HID collections is implemented and unit-tested, feedback welcome.)*
- **Linux**: Requires a one-time udev permission rule so the browser can open `/dev/hidraw*` without root (below).

## Linux Setup (udev Permission Rule)

On Linux, browsers need non-root access to the mouse's `/dev/hidraw*` HID++ interface. Install the exact same udev rule used by `g502-hub` (also copyable directly inside the app's **Device Info & Diagnostics** tab):

```bash
sudo tee /etc/udev/rules.d/70-g502-hub.rules >/dev/null <<'EOF'
# Mice on their cable
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c08b", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c332", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c07d", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c08d", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c098", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c099", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c095", TAG+="uaccess"
# Wireless mice through any receiver (their own, POWERPLAY mousepad, etc.)
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", KERNELS=="0003:046D:407F.*", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", KERNELS=="0003:046D:409F.*", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", KERNELS=="0003:046D:4099.*", TAG+="uaccess"
# Receivers
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c53a", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c547", TAG+="uaccess"
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Unplug and replug the mouse or receiver after reloading udev rules.

## Protocol & Safety Highlights

- **WebHID HID++ 2.0 Framing (`src/hidpp.js`)**: Sends exact 6-byte (`0x10`) and 19-byte (`0x11`) payloads (without the `reportId` byte) via `device.sendReport(reportId, payload)`, decodes `inputreport` without the `reportId` byte, and rotates software IDs across `FREE_SW_IDS` per request (keeping the same ID across retries, matching `g502-hub` PR #26).
- **Dual Sensor & Report Rate Support (`src/device.js`)**:
  - Legacy `0x2201` AdjustableDpi + `0x8060` AdjustableReportRate
  - Modern `0x2202` ExtendedAdjustableDpi (multi-page split-BE16 piecewise ranges up to 44,000 DPI, separate X/Y reading, and Lift-Off Distance preservation) + `0x8061` ExtendedAdjustableReportRate
  - Onboard profile formats `1–5` and `10` (`0x0A`)
- **Real-Time Hardware Listener & Auto-Save**:
  - Always-on HID++ 2.0 event listener updates the active profile, live DPI stage, and battery indicator immediately whenever you press hardware DPI or profile-cycle buttons on the mouse.
  - Debounced Auto-Save (enabled by default, toggleable) writes verified edits straight to onboard flash; `Ctrl+Z` / `⌘+Z` (and the topbar Undo button) step back across up to 25 session flash writes.
- **Flash Safety, Page-Load Backups & Granular Revert (`src/backups.js`)**:
  - Strict denylist blocks all hidden engineering & DFU features (`0x00C0–0x00C3`, `0x00D0`, `0x18xx`, `0x1Exx`).
  - Byte-exact read-modify-write preserves all unknown/firmware bytes verbatim.
  - CRC-16/CCITT-FALSE validation before every write, 3× retry on `ERR_BUSY` / timeout / damaged sector (`0x04 HARDWARE_ERROR`), read-back comparison, and automatic rollback to old sector contents on persistent failure.
  - Captures a full, desktop-compatible `g502-hub` JSON backup in browser `localStorage` automatically on page load whenever mouse flash differs from the latest stored backup (deduplicated against the latest backup per mouse).
  - Dedicated **Changes** tab shows granular field-level diffs against the latest backup (DPI stages, polling rate, angle snapping, button & G-Shift remaps, profile names, LEDs, profile cycle toggles) with 1-click per-item revert, multiselect **Revert Selected**, and **Revert All**.
  - Dedicated **Backups** tab (also accessible offline from the Welcome screen) supports search, source filtering, URL-persisted pagination (`5 / 10 / 20 / 50`), inline rename, multiselect bulk delete, live diff preview before applying, and `.json` import/export 100% compatible with desktop `g502hub restore FILE`.
  - Safe initialization of factory ROM-only mice (writes user profiles first, directory `0x0000` last).

## WebHID vs Desktop `g502-hub`

| Feature | G502 Hub Web | Desktop `g502-hub` |
|---|---|---|
| Operating systems | **Linux, Windows & macOS** (Chromium WebHID) | Linux only (`/dev/hidraw`) |
| Install footprint | Zero install (static files in browser) | Python + PySide6 desktop app |
| Sensitivity, horizontal slider-sorted DPI stages (up to 44K), Polling, Angle Snapping, LOD | Yes | Yes |
| 11-button Normal & G-Shift remapping on real mouse product photos | Yes | Yes |
| `0x8070` RGB Lighting (HERO / LIGHTSPEED / Proteus Spectrum) | Yes | Yes |
| Always-on hardware event sync (DPI / profile / battery) & debounced Auto-Save | Yes | Yes |
| Page-load `localStorage` backups, **Changes** selective revert, `Ctrl+Z` Undo & offline backup manager | Yes (100% `g502-hub` JSON compatible) | Disk backups (`g502hub restore`) |
| Profile slots, factory ROM init/reset, `.g502profile` sharing | Yes (100% compatible) | Yes |
| Live HID++ traffic trace (`> TX` / `< RX`) | Yes (built-in) | Yes (`G502HUB_TRACE=1`) |
| Background per-app auto-profile switching (KWin/X11) | No (browser sandbox) | Yes |
| Host-mode software macros (`uinput`) & screen/audio LightSync | No (browser sandbox) | Yes |

## Running Automated Tests & Dev Mode Simulator

Requires Node.js 20+ (no external packages needed):

```bash
node --test tests/*.test.js
```

### Dev Mode Multi-Mouse Simulator

For testing button overlays, photo alignment, and reduced/extended model configurability without physical hardware, `src/config.js` exposes a global `DEV_MODE` flag (default `false` so production builds show zero simulator UI). Enable it either by:

- Setting `export const DEV_MODE = true;` in `src/config.js` while developing locally, or
- Running `setG502DevMode(true)` in the browser DevTools console.

When enabled, a **DEV MODE** bar lets you connect simulated HID++ 2.0 instances of all 7 G502 models (plus a blank factory-ROM mouse) using isolated in-memory backup storage so your real browser backups are never modified.

## Credits & Acknowledgments

A huge thank you to **Ahmed Saad** ([Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub)) for building the original **G502 Hub** and documenting the G502 HID++ 2.0 wire protocol, hardware quirks, button layouts, photo hotspot geometry, safety rules, and udev rules that this browser rewrite is ported from.

As with the original `g502-hub`, this project also stands on the shoulders of the open-source Logitech reverse-engineering community: [libratbag](https://github.com/libratbag/libratbag), [Solaar](https://github.com/pwr-Solaar/Solaar), [cvuchener/hidpp](https://github.com/cvuchener/hidpp), [OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB), [OpenLogi](https://github.com/AprilNEA/OpenLogi), [omalogi](https://github.com/elberacasa/omalogi), and the Linux kernel's `hid-logitech-hidpp` driver.

### Mouse Product Photos

Just like desktop `g502-hub`, the top-down mouse photos displayed in the UI are Logitech's official product images loaded directly from `resource.logitechg.com` by your browser. No Logitech image files are stored or redistributed in this repository.

## License

Licensed under [GNU GPL v3 or later](LICENSE), matching the original [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub).

An unofficial, independent project. Not affiliated with, endorsed, or supported by Logitech. Logitech, Logitech G, G HUB, LIGHTSYNC, HERO, and G502 are trademarks of Logitech Europe S.A.
