# Agent Instructions — G502 Hub Web

This document captures the architecture, hard-won Logitech HID++ 2.0 / WebHID hardware findings, non-negotiable flash safety invariants, UI conventions, and the mandatory **Semantic Versioning & GitHub Releases changelog** workflow for `dscham/g502-hub-web`.

Read this file before modifying protocol, flash, UI, or release code.

---

## 1. Repository Architecture & Constraints

- **Zero-build static browser app**: Pure ES modules (`index.html`, `styles.css`, `src/*.js`) with zero bundler and zero runtime npm dependencies.
- **Production static bundle boundary**: Production deployment serves **only** `index.html`, `styles.css`, and `src/`. Never make runtime code import from `docs/`, `tests/`, or root markdown/config files.
- **Node.js test runtime**: Pinned to Node 22 (`.nvmrc`) using Node's built-in test runner (`node --test tests/*.test.js`).
- **`DEV_MODE` invariant**: `DEV_MODE` in `src/config.js` **must always be `false`** in committed code. To test simulated models locally, either run `setG502DevMode(true)` in DevTools or temporarily toggle `DEV_MODE = true` and revert it before committing.
- **Desktop compatibility**: Full backups (`g502-hub` JSON) and `.g502profile` files must remain 100% round-trip compatible with upstream [`Ahmedxsaad/g502-hub`](https://github.com/Ahmedxsaad/g502-hub).

### Module Map

| File | Responsibility |
|---|---|
| `src/config.js` | `APP_VERSION` (must match `package.json`), `DEV_MODE` (default `false`) |
| `src/constants.js` | USB VID/PIDs (7 G502 models, 3 wireless child nodes, 8 LIGHTSPEED/POWERPLAY receivers), HID++ feature IDs, strict safety denylist, HERO vs G502 X button slot maps, HID key/consumer tables, Linux udev rule generator |
| `src/hidpp.js` | WebHID HID++ 2.0 framing, `FREE_SW_IDS` rotation, receiver (`0x8F`) vs device (`0xFF`) error decoding, HID++ 1.0 (`0x41`/`0x40`/`0x4B`) & DJ (`0x20 0x42`) link-event decoding, `isLinkOfflineError()`, WebHID filtering/ranking, and `probeDeviceIndex()` |
| `src/device.js` | High-level `G502Device` driver: `0x2201`/`0x2202` DPI + LOD, `0x8060`/`0x8061` report rate, `0x8090` ModeStatus (LIGHTFORCE & Gaming Surface), `0x8100` onboard flash read/write/verify/rollback/ROM init, `0x8070`/`0x8071`/`0x1300` lighting, `0x1004`/`0x1001` battery, `ping()`, and live event subscriptions |
| `src/onboard.js` | Binary profile codecs (formats `1–5`, `10`/`0x0A`), directory codec (`0x0000`), bindings (`MouseButton`, `Key`, `Consumer`, `Special`, `Macro`, `Disabled`, `Unassigned`), `LedEffect` codecs, CRC-16/CCITT-FALSE (`crc16`, `crcOk`, `seal`), piecewise DPI snapping, backup/`.g502profile` serialization |
| `src/macros.js` | Logitech `macroFormat 1` bytecode compiler/decompiler, ASCII US-QWERTY expander, live keystroke recorder normalizer, CRC-16 sector packer, blank-only flash pool allocator, and `localStorage` macro library |
| `src/backups.js` | `localStorage` Saved Backups store, user settings persistence, URL query-param state, granular `computeDetailedChanges()` (keeping macro sectors separate from profiles), and `computeSelectiveRevertSectors()` |
| `src/diagnostics.js` | Local diagnostic trace recorder, transparent `G502Device` call-trace proxy (`wrapDeviceForCallTrace`), cycle-safe value summarizer, and bug report serializer (`g502-hub-web-diagnostic-v2`: before/after flash & ROM snapshots, live X/Y DPI telemetry, driver/UI call traces, JS errors/warnings, app events, and HID++ TX/RX frames) |
| `src/svg-mouse.js` | Top-down Logitech product photo overlays (`resource.logitechg.com`) with calibrated button hotspots and LED glow regions for HERO and G502 X shapes |
| `src/sound.js` | Web Audio API synthesized tactile clicks, stepped DPI rail ticks, and connect/disconnect chimes with passive autoplay safety, rate limiting, and independent `Haptics` / `Connection` channel mutes |
| `src/simulator.js` | Virtual HID++ 2.0 devices for all 7 G502 models + fresh factory-ROM mouse (used by unit tests and `DEV_MODE`) |
| `src/app.js` | Browser controller, state management, sidebar console UI, Auto-Save, Undo stack, Connection Lost / Operation Interrupted / Auto-Resume pipeline, and live event syncing |

---

## 2. Mandatory Semantic Versioning & GitHub Releases Policy

**Every commit pushed to `main` MUST bump the version semantically and publish a matching GitHub Release with changelog notes.**

*(Exception: If the user explicitly asks to keep changes local for hardware testing first, hold the commit, push, and release until they confirm.)*

### Semantic Versioning Rules (`MAJOR.MINOR.PATCH`)

- **PATCH (`x.y.Z`)**: Bug fixes, protocol/parsing edge cases, UI/CSS polish, copy/docs fixes, test-only improvements.
- **MINOR (`x.Y.0`)**: New backwards-compatible features, newly supported models/features/LED modes, new tabs/controls, or meaningful UX additions.
- **MAJOR (`X.0.0`)**: Breaking changes to backup/profile compatibility, storage schema, or major architectural overhauls.

### Required Release Checklist on Every Commit

1. **Bump version in lockstep** (unit tests enforce parity):
   - `package.json` → `"version": "X.Y.Z"`
   - `src/config.js` → `export const APP_VERSION = "X.Y.Z";`
   - `index.html` → update fallback `vX.Y.Z` text in `#app-version-link`
2. **Verify everything locally** before committing:
   ```bash
   for f in src/*.js tests/*.js tests/helpers/*.js; do node --check "$f" || exit 1; done
   node --test tests/*.test.js
   ```
   Confirm `export const DEV_MODE = false;` in `src/config.js`.
3. **Commit cleanly**:
   - Write a concise, descriptive commit message explaining *what* changed and *why*.
   - **Do NOT add AI co-author or attribution trailers** (`Co-Authored-By`, `Generated with`, etc.) to git commit messages. Project AI attribution lives in `README.md`.
4. **Push & publish a GitHub Release** for every pushed commit on `main`:
   ```bash
   git push origin main
   gh release create "vX.Y.Z" \
     --target main \
     --title "vX.Y.Z — <Short Release Summary>" \
     --notes "<Markdown changelog grouped by Added / Changed / Fixed / Hardware & Protocol>"
   ```
   - Release notes are text-only (no binary assets needed for a static web app) and must clearly summarize all user-facing changes, protocol fixes, and safety improvements since the previous tag.
   - Verify with `gh release view "vX.Y.Z"`.

---

## 3. Non-Negotiable Hardware & Flash Safety Invariants

1. **Strict feature denylist**: Never communicate with DFU or internal/engineering HID++ features:
   - Blocked: `0x00C0–0x00C3`, `0x00D0`, `0x1800–0x18FF`, `0x1E00–0x1EFF`.
   - Enforced in `isBlockedFeature()` (`src/constants.js`) and `G502Device.call()` / `hasFeature()` (`src/device.js`), throwing `SafetyBlockedError` before sending any HID frame.
2. **Byte-exact read-modify-write**: Always preserve untouched bytes in flash sectors verbatim:
   - Scroll wheel slots `11/12` in button tables.
   - Power/inactivity timers (`bytes 28–31`) and custom `0x0C` animation slots on G502 X PLUS format-5 profiles.
   - Unknown waveform bytes in `LedEffect` when the effect type has not changed.
3. **CRC-16/CCITT-FALSE verification**:
   - Never write a profile or macro sector with an invalid CRC-16 unless explicitly erasing a sector to blank `0xFF` (`{ allowBadCrc: true }`).
   - Every write in `writeSector()` performs read-back verification (`bytesEqual(readback, data)`), retries up to 3× on transient `ERR_BUSY` / timeout / damaged-CRC (`0x04 HARDWARE_ERROR`), and rolls back to previous sector bytes on non-offline failure.
4. **Strict flash write ordering**:
   - **Directory last**: Always write profile sectors (`1..N`) *before* directory sector `0x0000` (critical during factory ROM initialization and full backup restore).
   - **Macros before pointers**: Always write/verify onboard macro sectors *before* writing any profile button binding pointing to them.
   - **Unbind before erase**: Always unbind and write all referencing profile slots *before* erasing a macro sector to blank `0xFF`. If a profile write fails mid-way (e.g., mouse goes offline), restore in-memory `state.profiles` from `state.originalProfileBytes` for any unwritten slot so retries still unbind before erasing.
   - **Never clobber unknown auxiliary sectors**: `allocateMacroSector()` must strictly reuse only sectors owned by that macro or blank (`0xFF` / `0x00`) sectors; non-blank unknown sectors are strictly preserved untouched.
5. **Offline write protection**:
   - When `writeSector()` fails with `isLinkOfflineError(err)`, **do not** attempt a futile rollback write to an unreachable mouse — flag `err.offline = true` and rethrow so the UI queues the operation for automatic resume on reconnect.

---

## 4. Real-Hardware & Protocol Findings (HID++ 2.0 / WebHID)

### WebHID Transport & Framing (`src/hidpp.js`)
- **Report ID omission**: WebHID `device.sendReport(reportId, payload)` expects `payload` **without** the leading `reportId` byte, and `inputreport` delivers `event.reportId` + `event.data` also **without** `reportId`:
  - `0x10` (SHORT): `6`-byte payload `[devIdx, featIdx, (fn<<4)|swId, p0..p2]`
  - `0x11` (LONG): `19`-byte payload `[devIdx, featIdx, (fn<<4)|swId, p0..p15]`
  - `0x20` (DJ): `14`-byte payload used by wireless receivers for DJ notifications (including `0x42` connection status)
- **Software ID rotation (`FREE_SW_IDS`)**: Rotate across `[0x6, 0x2, 0x3, 0x4, 0x5, 0x9, 0xA, 0xC, 0xE, 0xF]` per request — skipping kernel (`1`), OpenRGB (`7`), libratbag (`8`), Solaar (`B`), and G HUB (`D`). Keep the **same** `swId` across retries of the same request so late/stale replies from earlier requests are rejected cleanly (`g502-hub` PR #26).
- **Receiver (`0x8F`) vs Device (`0xFF`) errors**:
  - HID++ 1.0 receiver error sub-ID `0x8F` uses a separate error table (`0x04` connect fail, `0x08` unknown device, `0x09` resource error).
  - Never treat receiver `0x08` as HID++ 2.0 `ERR_BUSY` (`0x08`) and never retry unreachable receiver errors (`0x04`, `0x08`, `0x09`). Always use `err.means(code)` for device-level HID++ 2.0 error checks.
- **WebHID picker filtering & interface ranking**:
  - Filter strictly to G502 cable PIDs, wireless child nodes (`407f`, `409f`, `4099`), and known LIGHTSPEED / POWERPLAY receivers (`c539`, `c53a`, `c53f`, `c541`, `c543`, `c545`, `c547`, `c54d`) so unrelated office Unifying (`c52b`/`c532`), Bolt (`c548`), and Nano (`c52f`/`c534`) receivers don't clutter the chooser. Keep the "Browse all Logitech HID++ devices" (`{ vendorId: 0x046d, usagePage: 0xff00 }`) fallback for future/unlisted receivers.
  - Rank candidate interfaces preferring collections exposing LONG (`0x11`) output reports (important on Windows/macOS split HID collections).
  - On 2:1 multi-device LIGHTSPEED receivers (e.g. G915 TKL + G502), `probeDeviceIndex()` iterates slots `1–6` and verifies `DeviceName (0x0005)` matches a G502 (`isG502DeviceName()`) so paired keyboards/POWERPLAY pads are skipped cleanly.

### Wireless Connection State, Auto-Connect & Auto-Resume
- **Auto-connect timeout & wake listener**:
  - Auto-connect uses a `5 s` probe deadline (`AUTO_CONNECT_TIMEOUT_MS`) via `AbortController`/`AbortSignal`. Cancel the deadline as soon as the mouse responds (`onPhase`) so full sector reads aren't cut short.
  - Guard `renderHeader()` on `!state.connected || !state.info` because cancelling mid-`loadDeviceState` can momentarily observe `state.connected === true` while `state.info === null`.
  - When auto-connect times out on remembered devices, attach passive `inputreport` listeners (`startWakeReconnectListener`) so wiggling or clicking a sleeping wireless mouse immediately triggers auto-connect.
- **Connection Lost detection**:
  - Decode HID++ 1.0 `0x41` (`DEVICE_CONNECTION`, flags bit `0x40` = link lost), `0x40` (unpaired), `0x4B` (powered on), and DJ `0x20 0x42` (`CONNECTED`, bit `0` = disconnected) into `kind: "link"` transport events.
  - **Linux `hid-logitech-dj` quirk**: Wireless child HID nodes (e.g. `046d:409f`) often do **not** emit `0x41` when the mouse powers off. Therefore, combine link event decoding + request error classification (`isLinkOfflineError`) + a foreground-only quiet ping watchdog (`{ quiet: true }` suppresses trace spam; 5 s online / 3 s offline; paused when `document.visibilityState !== "visible"`).
  - Wait `150 ms` after wireless link-up before auto-resuming queued flash writes so the mouse MCU / SPI flash controller finishes waking.
  - Keep `loadDeviceState(..., { isPageLoad: false })` from wiping `state.interruptedOps` / `state.resumingOp`, since Undo / Revert / Backup Restore call it mid-resume.
  - Delay the large yellow offline banner by `3.5 s` (`OFFLINE_BANNER_DELAY_MS`); always show lightweight toasts and status pills immediately on every disconnect/reconnect so brief RF drops never shift layout.

### Model-Specific Firmware Quirks
- **G502 X LIGHTSPEED / G502 X PLUS Format 10 (`0x0A`) & `0x8090 ModeStatus` (real-hardware & OpenMouse verified)**:
  - Uses `0x2202 ExtendedAdjustableDpi` with 4-page split-BE16 9-segment piecewise DPI ranges (`100–44,000 DPI`), `caps=0x0D` (separate X/Y, no LOD; `defaultY` returns `0xFFFF` sentinel which must fall back cleanly instead of `65535`). On LOD-capable `0x2202` models (`caps=0x03` / `0x0F`), preserve valid LOD on `setLiveDpi`, and always guard `hasLod = Boolean(capsByte & 0x02) && lod > 0` (LOD is count-from-one: `0` = unsupported, `1` = Low, `2` = Medium, `3` = High).
  - Format 10 (`0x0A`) stores independent Y-axis DPI stages at bytes `0x56–0x5F` (`5 × uint16 LE`, right inside the old `buttons[13..15]` padding area!). Always cap Format 10 button serialization to `FORMAT_10_BUTTON_SLOTS = 13` so button writes never clobber `0x56–0x5F`, keep X and Y in sync on linked edits (`Profile.setStageDpi()`), and pass `layout8071` whenever `profileFormat === 5 || hasFeature(0x8071)` so Format 10 G502 X PLUS profiles keep full `0x8071` lighting support.
  - **`0x8090 ModeStatus`** (G502 X wireless family): `fn 0` reads `[status0, status1]`; `fn 1` requires a 4-byte masked write `[0x00, nextStatus1, 0x00, changeMask1]` (2-byte form fails with `INVALID_ARGUMENT`) to preserve unrelated firmware bits. Bit 0 (`0x01`) = LIGHTFORCE Switch Mode (`0 = Optical`, `1 = Hybrid`); bits 1–2 (`0x06`, shift 1) = Gaming Surface Mode (`0 = Auto`, `1 = On`, `2 = Off`; `3` invalid). Persists across power cycles in device NVM, shared across all profiles.
  - Uses `0x8061 ExtendedAdjustableReportRate`, `0x1004 UnifiedBattery`, 255 B sectors, and `X_POSITIONS` (swapped hardware button slot indices relative to HERO).
  - Firmware entity table (`0x0003`) contains trailing empty `00.00.B0000` (`type8`) entries — filter them out of primary firmware badges/tables and note omitted empty count in tooltips.
- **Onboard Mode reload, live profile events & directory quirks**:
  - In Onboard Mode (`MODE_ONBOARD = 1`), writing to the active profile sector **or** changing directory `0x0000` requires `reloadCurrentProfile()` (hop to another enabled slot and back, or toggle Host/Onboard mode if only 1 slot is enabled) so firmware re-parses the new profile or directory immediately. Always match `enabledSlots.has(targetDpiIndex)` (not `targetDpiIndex < dpiLevels().length`) and fall back to `profile.defaultDpiIndex` so disabling the currently active DPI stage never leaves firmware parked on an 800 DPI fallback.
  - Always look up directory entries by sector (`findDirectoryEntry` / `ensureDirectoryEntry`), never assume `entries[slot - 1]` exists (a directory with 2 entries must display slots 3–5 as disabled, never enabled), and always switch away from `activeSlot` before `setCurrentProfile()` if `activeSlot` itself was disabled.
  - Hardware profile switching: never drop `0x8100` Event 0 when `sector === 0` (query `syncLiveDeviceStatus()`), and inside `0x8100` Event 1 (`dpiIndexChanged`), always confirm `getCurrentProfile()` (matching Solaar `notifications.py:408`) because many G-series mice emit Event 1 on profile cycles without a non-zero Event 0. Also keep `isEditingTextInput()` returning `false` for checkboxes/radios/ranges so toggled switches never block live profile updates.
  - Volatile live DPI writes do not persist in Onboard Mode without flashing the profile sector; avoid redundant "live preview" toggles.
- **Battery Voltage (`0x1001`)**:
  - Must use the 13-point non-linear Li-Po discharge curve (`voltageMvToPercent()`) rather than linear `3500–4200 mV` interpolation (fixes real-world discrepancy such as `3922 mV` reading `61%` instead of G HUB's `~70%`), mask `0x1001` status flags properly per spec, and expose raw `mV` in tooltips & Diagnostics.
- **Lighting across models**:
  - `0x8070` (HERO / LIGHTSPEED / Proteus Spectrum): 2 zones (DPI + Logo), volatile RAM preview (`persistence = 0`), model-specific effect index maps.
  - `0x8071` + format-5 onboard profile (G502 X PLUS): 8-LED strip effects (`Off`, `Fixed`, `Breathing`, `Cycle`, `Color Wave`, `Pulsar Point`), inactivity lighting + dim/sleep timers (`bytes 28–31`), and `NvConfig` startup animation toggle. Always release `setLedSoftwareControl(false)` before switching profiles or returning to onboard mode.
  - `0x1300` (Proteus Core): monochrome blue DPI & Logo LEDs (`Off`, `On`, `Breathing`); release software indicator ownership immediately after writes.
  - Wired **G502 X (`046d:c099`)**: exposes **no** public HID++ LED feature (`0x8070`/`0x8071`/`0x1300`/`0x8081` are all absent; only engineering `0x18A1` exists and must never be touched) and no onboard flag for "DPI indicator always on" — the single status LED above the wheel is firmware-timed only.
- **Onboard Macros (`macroFormat 1`)**:
  - All 7 G502 models report `macroFormat = 1`, supporting both **Play Once** (`[..., 0xFF]`) and **Repeat While Held** (`[..., delay(>=20 ms), 0x02, 0xFF]`, hardware-verified on G502 X LIGHTSPEED `MPM 30.01.B0019`). Always keep the final wait step locked to `MIN_REPEAT_LOOP_MS = 20 ms` in `while-held` mode so held buttons cannot flood USB HID. (Toggle and multi-stage on-press/loop/on-release sequences still require Host Mode software outside WebHID; avoid exposing `0x03` repeat-forever casually since it can trap firmware in an infinite loop.)
  - Stored in spare flash sectors `N+1 .. sectorCount-1` (e.g., `S6–S15` on 5-profile 16-sector mice), CRC-16 sealed (`sectorSize - 2` max payload: `253 B` on 255 B sectors, `254 B` on 256 B sectors), terminated by `0xFF`.
  - In `src/backups.js`, always separate non-profile macro sectors from profile sectors in `computeDetailedChanges()` and `computeSelectiveRevertSectors()` — never decode a macro sector as a `Profile`.

---

## 5. UI / UX & Visual Conventions

- **Aesthetic & Sidebar Hierarchy**: Editorial dark sci-fi console — architectural left sidebar (`00 About` through `09 Diagnostics`), hairline borders, sharp geometry, tabular monospace telemetry (`JetBrains Mono`), editorial condensed headings (`Oswald`), clean body (`Inter`). Keep the existing color palette.
  - Per-profile tabs (`01 Sensitivity`, `02 Assignments`, `03 Macros`, and `04 Lighting` on RGB models) sit nested inside a framed **`Profile Scope`** tree module directly below the slot dropdown, while device-wide pages (`05 Profiles`, `06 Global`, `07 Changes`, `08 Backups`, `09 Diagnostics`) sit on the main sidebar spine.
  - When offline, a subtle `Hide disabled` toggle at the bottom of the sidebar (`hideOfflineNav`, default `true`) switches between hiding or showing disabled device tabs; connecting from offline defaults to `01 Sensitivity` with a horizontal page swipe and staggered sidebar wake-up animation (`prefers-reduced-motion` respected).
- **Tooltips**: Use small explicit `[?]` trigger buttons (`helpIcon(text, ariaLabel)` with `data-help`) rather than turning whole labels/cards into tooltip triggers.
- **Stepped DPI Rail (Single & Dual Linked X/Y)**:
  - Default range `100–6,400 DPI` with a `Ludicrous DPI` toggle above the rail for high-DPI ranges up to `44,000 DPI` (auto-enabled if a profile already has a stage `> 6,400`).
  - Format 10 mice render dual linked X (cyan) and Y (amber) rails with clickable unbroken/broken SVG couplers, two-tier hover states, and per-stage `Split X/Y` + `✕ DISABLE` / `+ ENABLE STAGE` controls.
  - Handle dragging snaps cleanly to piecewise hardware sensor steps; non-drag hover cursor & tooltip move smoothly and hide when hovering near/over a stage handle.
  - DPI stage cards sit horizontally in slider order.
- **Busy & Save Feedback**:
  - Show animated activity bars and lock mutating controls while flash writes are in flight (`syncBusyUi()`), keeping read-only/help/pagination/download controls interactive.
- **Tactile Audio (`src/sound.js`)**:
  - Synthesized Web Audio clicks, pitch-scaled DPI rail ticks, and connect/disconnect chimes with a persisted split topbar `SFX` toggle & channel dropdown (`Haptics` / `Connection`); never trigger AudioContext before a user gesture.
- **URL State**:
  - Keep active tab, search query, source filter, page number, and page size synced in URL query parameters (`parseUrlViewParams` / `buildUrlViewParams`) so reloads preserve view state.
