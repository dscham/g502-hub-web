# G502 Hub Web

**Live app:** **https://g502-hub.dslan.at** *(open in Chromium, Chrome, Vivaldi, Edge, or Brave)*

![G502 Hub Web connected to a Logitech G502 X LIGHTSPEED over WebHID](docs/screenshot-hero.png)

A cross-platform, zero-build-dependency **WebHID browser rewrite / port** of [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub) for Logitech G502 gaming mice.

Unlike the original Linux-only desktop app, running over WebHID means it works across **Linux, Windows, and macOS** right in any Chromium-based browser — no installer, no Logitech G HUB, no background daemon, no bundler, and no telemetry. It re-implements `g502-hub`'s HID++ 2.0 protocol transport, onboard memory codecs, button maps, safety guarantees, backup/profile JSON formats, and Linux udev rules in plain browser ES modules.

> **Looking for the full Linux desktop experience?** Use the original [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub) app, which also supports background per-app/game profile switching, software macros/toggles (`uinput`), screen/audio LightSync, CS2/Dota 2 GSI, and the Proton `LogitechLed.dll` bridge.

## Screenshots

*Captured live over WebHID on a physical Logitech G502 X LIGHTSPEED (`MPM 30.01.B0019`). Click any image to view full size.*

| Sensitivity & Stepped DPI Rail | Onboard Profile Slots |
|---|---|
| ![Sensitivity — Stepped logarithmic DPI rail with Ludicrous 44K toggle, horizontal stage cards, and polling rate](docs/screenshot-sensitivity.png) | ![Profiles — 5 onboard flash slots with cycle switches, rename, copy, factory ROM reset, and .g502profile import/export](docs/screenshot-profiles.png) |

| Saved Backups Archive | Live HID++ 2.0 Diagnostics & Trace |
|---|---|
| ![Backups — Automatic page-load g502-hub JSON backups with search, filtering, and diff preview](docs/screenshot-backups.png) | ![Diagnostics — Hardware identity, HID++ 2.0 geometry, firmware entities, and live TX/RX traffic trace](docs/screenshot-diagnostics.png) |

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

Every Logitech G502 model is supported with full onboard DPI, report rate, 11-button + G-Shift remapping, backup/restore, and lighting control:

| Model | USB Cable PID | Wireless Node PID | Receiver PID(s) | Sensor & DPI | Onboard Profiles | Button Map | Lighting | Battery |
|---|---|---|---|---|---|---|---|---|
| **G502 X LIGHTSPEED** | `046d:c098` | `046d:409f` | `c547`, `c53a`, `c545`, `c54d`, `c541`, `c543` | HERO 25K / HERO 2 up to 44K (`0x2201` / `0x2202`) | 5 × 255 B (fmt 3 / 10) | G502 X | None *(no RGB hardware)* | `0x1004` Unified |
| **G502 X** (wired) | `046d:c099` | — *(wired only)* | — *(wired only)* | HERO 25K (`0x2201`) | 5 × 255 B (fmt 4) | G502 X | None *(no RGB hardware)* | Wired |
| **G502 X PLUS** | `046d:c095` | `046d:4099` | `c547`, `c53a`, `c545`, `c54d`, `c541`, `c543` | HERO 25K / HERO 2 up to 44K (`0x2201` / `0x2202` + LOD) | 5 × 255 B (fmt 5 / 10) | G502 X | **`0x8071` Onboard RGB Strip** *(Off, Fixed, Breathing, Cycle, Color Wave, Pulsar Point, Neutron Null, idle timers & startup toggle)* | `0x1004` Unified |
| **G502 LIGHTSPEED** | `046d:c08d` | `046d:407f` | `c539`, `c53a`, `c53f` | HERO 25K (`0x2201`) | 5 × 255 B (fmt 3) | HERO | **`0x8070` 2-Zone RGB** *(DPI Lights + G Logo)* | `0x1001` Voltage |
| **G502 HERO** | `046d:c08b` | — *(wired only)* | — *(wired only)* | HERO 25K (`0x2201`) | 5 × 255 B (fmt 2) | HERO | **`0x8070` 2-Zone RGB** *(DPI Lights + G Logo)* | Wired |
| **G502 Proteus Spectrum** | `046d:c332` | — *(wired only)* | — *(wired only)* | PMW3366 12K (`0x2201`) | 3 × 256 B (fmt 2) | HERO | **`0x8070` 2-Zone RGB** *(DPI Lights + G Logo)* | Wired |
| **G502 Proteus Core** | `046d:c07d` | — *(wired only)* | — *(wired only)* | PMW3366 12K (`0x2201`) | 3 × 256 B (fmt 1) | HERO | **`0x1300` Blue LEDs** *(DPI & G Logo: Off, On, Breathing)* | Wired |

### Supported LIGHTSPEED & POWERPLAY Receivers

The default WebHID picker filters strictly to G502 cables, wireless child nodes, and all known Logitech LIGHTSPEED / POWERPLAY receivers (hiding unrelated office Unifying `c52b`/`c532`, Logi Bolt `c548`, and Nano `c52f`/`c534` dongles). On 2:1 multi-device keyboard receivers, `probeDeviceIndex()` inspects `DeviceName (0x0005)` across slots `1–6` so paired keyboards (e.g. G915 TKL) or POWERPLAY pads are skipped cleanly.

| Receiver PID | Role / Hardware |
|---|---|
| `046d:c539` | Bundled G502 LIGHTSPEED / G Pro Wireless LIGHTSPEED receiver |
| `046d:c53a` | Logitech POWERPLAY (1st-gen) charging mousepad built-in receiver |
| `046d:c53f` | LIGHTSPEED 1.1 receiver |
| `046d:c541` | LIGHTSPEED 1.6 receiver (G915 2:1) |
| `046d:c543` | LIGHTSPEED 1.2 receiver |
| `046d:c545` | LIGHTSPEED 1.5 receiver (G915 TKL / G715 2:1 multi-device) |
| `046d:c547` | Bundled G502 X LIGHTSPEED & G502 X PLUS receiver (also G515 / PRO X TKL 2:1) |
| `046d:c54d` | LIGHTSPEED 1.4 Gen-2 / 2:1 receiver |

*Using a newer or unlisted LIGHTSPEED receiver?* Click **Browse all Logitech HID++ devices →** on the Welcome screen to open WebHID for any `046d` `0xFF00` device — the app still verifies `DeviceName` identifies a G502 before connecting.

> **Hardware testing note:** Direct hardware testing was performed on a physical **G502 X LIGHTSPEED** (`MPM 30.01.B0019`). Support for **G502 X PLUS** (`0x8071` / format 5 onboard lighting), **G502 Proteus Core** (`0x1300`), and the remaining G502 models is implemented from verified real-device wire captures & G HUB dumps and covered by automated protocol tests — real-hardware feedback via issues is very welcome.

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
# LIGHTSPEED & POWERPLAY receivers
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c539", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c53a", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c53f", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c547", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c545", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c54d", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c541", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", ATTRS{idProduct}=="c543", TAG+="uaccess"
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Unplug and replug the mouse or receiver after reloading udev rules.

## Protocol & Safety Highlights

- **WebHID HID++ 2.0 Framing (`src/hidpp.js`)**: Sends exact 6-byte (`0x10`) and 19-byte (`0x11`) payloads (without the `reportId` byte) via `device.sendReport(reportId, payload)`, decodes `inputreport` without the `reportId` byte, and rotates software IDs across `FREE_SW_IDS` per request (keeping the same ID across retries, matching `g502-hub` PR #26).
- **Dual Sensor, Report Rate & Global Hardware Controls (`src/device.js`)**:
  - Legacy `0x2201` AdjustableDpi + `0x8060` AdjustableReportRate
  - Modern `0x2202` ExtendedAdjustableDpi (multi-page split-BE16 piecewise ranges up to 44,000 DPI, independent X/Y DPI, and Lift-Off Distance) + `0x8061` ExtendedAdjustableReportRate
  - Onboard profile formats `1–5` and `10` (`0x0A`), including Format 10 independent X/Y DPI (`0x56–0x5F`) with interactive **Dual Linked X/Y Vernier Rails** (click couplers or per-stage toggles to split or re-link axes)
  - Dedicated **Global** tab (`06 Global`, shown when supported) for device-wide NVM hardware settings: `0x8090 ModeStatus` (**LIGHTFORCE Optical / Hybrid** switch mode & **Gaming Surface Mode** Auto / On / Off via safe 4-byte masked writes), `0x2202` **Lift-Off Distance**, and `0x8071` **Startup Lighting Animation**
- **Complete Lighting Stack (`0x8070`, `0x8071`, `0x1300`)**:
  - **`0x8070` ColorLedEffects** (G502 HERO, LIGHTSPEED, Proteus Spectrum): 2-zone RGB (DPI Lights + G Logo) with sync toggle, Off / Fixed / Breathing / Color Cycle, and volatile RAM live preview.
  - **`0x8071` RgbEffects + Onboard Format 5** (G502 X PLUS): Built-in onboard 8-LED strip effects saved directly to flash (Off, Fixed, Breathing, Color Cycle, Color Wave Horizontal / Reverse, Pulsar Point), inactivity lighting (Dim Active, Neutron Null, Breathing, Off) + dim/sleep timers (bytes `28–31`), and device-wide `0x8071` NvConfig startup animation toggle — persisting over LIGHTSPEED with zero background software while preserving any stored custom animation slots (`0x0C`).
  - **`0x1300` LedControl** (G502 Proteus Core): Monochrome blue LED control (DPI Indicator & G Logo: Off, On, Breathing) that immediately restores hardware indicator ownership after each write.
- **Onboard Hardware Macros (`src/macros.js`, `macroFormat 1`)**:
  - Dedicated **Macros** tab compiles keys, modifiers, ASCII text, delays, mouse clicks, vertical/horizontal scroll, pointer moves, media keys, and **hardware Repeat While Held (`0x02`)** loops (hardware-verified on G502 X LIGHTSPEED, with a locked minimum `20 ms` cycle wait to prevent USB HID flooding) into Logitech `macroFormat 1` bytecode stored in spare onboard flash sectors (e.g., `S6–S15`, CRC-16 sealed, up to `253 B` on 255-byte sectors) so macros execute directly from mouse firmware on any OS with zero background software.
  - Includes a live keystroke recorder (with optional timing capture), starter templates, visual flash pool map (strictly preserving unknown non-blank auxiliary sectors), bytecode/hex inspector, one-click button assignment (with safe flash-before-pointer and unbind-before-erase ordering), and granular **Changes** diff & selective revert support.
- **Connection Resilience, Auto-Connect & Auto-Resume**:
  - Auto-connect status strip with `Cancel` control, 5 s probe timeout, wireless wake-up hints, and a passive `inputreport` wake-reconnect listener for sleeping wireless mice.
  - Live wireless **Connection Lost** detection via HID++ 1.0 (`0x41`/`0x40`/`0x4B`) & DJ (`0x20 0x42`) notifications plus a quiet foreground watchdog. Disconnect/reconnect notifications appear immediately as lightweight toasts; the full warning banner waits `3.5 s` so brief drops never shift the layout.
  - **Operation Interrupted & Automatic Resume**: any flash write or device action interrupted mid-flight (or queued while offline) is tracked cleanly and automatically resumed with full CRC-16 + read-back verification as soon as the mouse reconnects.
- **Real-Time Hardware Listener, Battery Telemetry, Audio & Auto-Save**:
  - Always-on HID++ 2.0 event listener updates the active profile, live DPI stage, and battery indicator immediately whenever you press hardware DPI or profile-cycle buttons on the mouse.
  - Accurate battery telemetry across both `0x1004` UnifiedBattery and `0x1001` BatteryVoltage (13-point non-linear Li-Po discharge curve with raw `mV` telemetry).
  - Debounced Auto-Save (enabled by default, toggleable) writes verified edits straight to onboard flash; `Ctrl+Z` / `⌘+Z` (and the topbar Undo button) step back across up to 25 session flash writes.
  - Optional Web Audio API synthesized tactile click, stepped DPI rail ticks, and connect/disconnect chimes with a persisted split topbar `SFX` toggle & channel dropdown (`Haptics` / `Connection`).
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
| Sensitivity, dual linked X/Y DPI stages (up to 44K), Polling, Angle Snapping, LOD & `0x8090` Global NVM (LIGHTFORCE / Gaming Surface) | Yes | Yes (without `0x8090`) |
| 11-button Normal & G-Shift remapping on real mouse product photos | Yes | Yes |
| Onboard hardware macros (`macroFormat 1`: Play Once & Repeat While Held `0x02`, zero background software) | Yes | Play Once onboard (repeat in desktop app) |
| `0x8070` 2-Zone RGB Lighting (HERO / LIGHTSPEED / Proteus Spectrum) | Yes | Yes |
| `0x8071` Onboard RGB Strip + Idle Timers & Startup Toggle (G502 X PLUS) | Yes (format 5 onboard) | Pending ([#30](https://github.com/Ahmedxsaad/g502-hub/issues/30)) |
| `0x1300` Monochrome Blue LED Control (G502 Proteus Core) | Yes (Off / On / Breathing) | Not yet supported |
| Always-on hardware event sync, wireless link-loss detection & auto-resume | Yes | Hardware event sync |
| Page-load `localStorage` backups, **Changes** selective revert, `Ctrl+Z` Undo & offline backup manager | Yes (100% `g502-hub` JSON compatible) | Disk backups (`g502hub restore`) |
| Profile slots, factory ROM init/reset, `.g502profile` sharing | Yes (100% compatible) | Yes |
| Live HID++ traffic trace (`> TX` / `< RX`) | Yes (built-in) | Yes (`G502HUB_TRACE=1`) |
| Background per-app auto-profile switching (KWin/X11) | No (browser sandbox) | Yes |
| Host-mode toggle / multi-stage sequence software macros (`uinput`) & screen/audio LightSync | No (browser sandbox) | Yes |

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

## AI Attribution

This project was built using **Antigravity** (Google DeepMind's agentic AI coding assistant), guided, reviewed, and hardware-tested by [@dscham](https://github.com/dscham). The codebase, WebHID transport, protocol codecs, UI, and automated test suite were written collaboratively with Antigravity.

## Credits & Acknowledgments

A huge thank you to **Ahmed Saad** ([Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub)) for building the original **G502 Hub** and documenting the G502 HID++ 2.0 wire protocol, hardware quirks, button layouts, photo hotspot geometry, safety rules, and udev rules that this browser rewrite is ported from.

As with the original `g502-hub`, this project also stands on the shoulders of the open-source Logitech reverse-engineering community: [OpenMouse-Project/mouse-protocol](https://github.com/OpenMouse-Project/mouse-protocol) (for documenting Format 10 independent X/Y DPI at `0x56–0x5F` in [#463](https://github.com/OpenMouse-Project/mouse-protocol/issues/463) and `0x8090 ModeStatus`), [CharlExMachina/LibreHub](https://github.com/CharlExMachina/LibreHub) (for the G502 X PLUS `0x8071` / format-5 G HUB protocol map), [g502-hub #30](https://github.com/Ahmedxsaad/g502-hub/issues/30), [libratbag](https://github.com/libratbag/libratbag), [Solaar](https://github.com/pwr-Solaar/Solaar), [cvuchener/hidpp](https://github.com/cvuchener/hidpp), [OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB), [OpenLogi](https://github.com/AprilNEA/OpenLogi), [omalogi](https://github.com/elberacasa/omalogi), and the Linux kernel's `hid-logitech-hidpp` driver. Thanks also to `u/PIume` on Reddit for reporting and helping diagnose the Format 10 X/Y DPI firmware interaction!

### Mouse Product Photos

Just like desktop `g502-hub`, the top-down mouse photos displayed in the UI are Logitech's official product images loaded directly from `resource.logitechg.com` by your browser. No standalone Logitech product image files are bundled or served by the app itself.

## License

Licensed under [GNU GPL v3 or later](LICENSE), matching the original [Ahmedxsaad/g502-hub](https://github.com/Ahmedxsaad/g502-hub).

An unofficial, independent project. Not affiliated with, endorsed, or supported by Logitech. Logitech, Logitech G, G HUB, LIGHTSYNC, HERO, and G502 are trademarks of Logitech Europe S.A.
