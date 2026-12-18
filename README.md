# G502 Hub Web

A standalone, zero-build-dependency **WebHID browser configurator** for Logitech G502 gaming mice, inspired by [g502-hub](https://github.com/Ahmedxsaad/g502-hub) and modern web-based peripheral configurators (Wooting / Keychron / Pulsar style).

No bundler, no `npm install`, no background daemon, and no telemetry — just plain ES modules talking directly to your mouse's HID++ 2.0 interface from a Chromium-based browser.

## Quick Start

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
| **G502 X PLUS** | `046d:c095` | `046d:4099` | `c547`, `c53a` | G502 X | `0x8071` (N/A) | `0x1004` Unified |
| **G502 LIGHTSPEED** | `046d:c08d` | `046d:407f` | `c53a` | HERO | Yes (2 zones) | `0x1001` Voltage |
| **G502 HERO** | `046d:c08b` | — | — | HERO | Yes (2 zones) | — |
| **G502 Proteus Spectrum** | `046d:c332` | — | — | HERO | Yes (2 zones) | — |
| **G502 Proteus Core** | `046d:c07d` | — | — | HERO | `0x1300` (N/A) | — |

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
- **Flash Safety**:
  - Strict denylist blocks all hidden engineering & DFU features (`0x00C0–0x00C3`, `0x00D0`, `0x18xx`, `0x1Exx`).
  - Byte-exact read-modify-write preserves all unknown/firmware bytes verbatim.
  - CRC-16/CCITT-FALSE validation before every write, 3× retry on `ERR_BUSY` / timeout / damaged sector (`0x04 HARDWARE_ERROR`), read-back comparison, and automatic rollback to old sector contents on persistent failure.
  - Automatic in-memory pre-write session backup before the first flash write (downloadable as `g502-hub`-compatible JSON).
  - Safe initialization of factory ROM-only mice (writes user profiles first, directory `0x0000` last).

## WebHID vs Desktop `g502-hub`

| Feature | G502 Hub Web | Desktop `g502-hub` |
|---|---|---|
| Install footprint | Zero install (static files in browser) | Python + PySide6 desktop app |
| Sensitivity, DPI stages (up to 44K), Polling, Angle Snapping | Yes | Yes |
| 11-button Normal & G-Shift remapping (Mouse, Keys incl. F13–F24, Media, Specials) | Yes | Yes |
| `0x8070` RGB Lighting + volatile RAM live preview | Yes | Yes |
| Profile slots, factory ROM init/reset, `.g502profile` & JSON backups | Yes (100% compatible) | Yes |
| Live HID++ traffic trace (`> TX` / `< RX`) | Yes (built-in) | Yes (`G502HUB_TRACE=1`) |
| Background per-app auto-profile switching (KWin/X11) | No (browser sandbox) | Yes |
| Host-mode software macros (`uinput`) & screen/audio LightSync | No (browser sandbox) | Yes |

## Running Automated Tests

Requires Node.js 20+ (no external packages needed):

```bash
node --test tests/*.test.js
```
