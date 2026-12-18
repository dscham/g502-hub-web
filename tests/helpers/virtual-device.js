/**
 * WebHID-compatible virtual Logitech G502 fixtures for automated end-to-end tests.
 *
 * Implements the exact browser WebHID HIDDevice interface:
 *   - vendorId, productId, productName, opened, collections
 *   - open(), close(), sendReport(reportId, payloadWithoutReportId)
 *   - addEventListener("inputreport", fn), removeEventListener("inputreport", fn)
 *
 * Includes:
 * 1. Virtual G502 X LIGHTSPEED (MPM 30.01.B0019):
 *    - Wireless via 0xC547 receiver at device index 1
 *    - 0x2202 ExtendedAdjustableDpi with 4-page split-BE16 piecewise ranges (100–44,000 DPI) + X/Y + LOD
 *    - 0x8061 ExtendedAdjustableReportRate (125–1000 Hz)
 *    - 0x1004 UnifiedBattery (78%, discharging)
 *    - 0x8100 OnboardProfiles profile_format = 10 (0x0A), 16 × 255B sectors, seeded from real G502 X ROM/user dumps
 * 2. Virtual G502 HERO (U1 69.00.B0009):
 *    - Corded 0xC08B at device index 0xFF
 *    - 0x2201 AdjustableDpi (100–25,600 DPI step 50)
 *    - 0x8060 AdjustableReportRate (1/2/4/8 ms)
 *    - 0x8070 ColorLedEffects (2 zones: Primary DPI lights + Logo, 4 effects each)
 *    - 0x8100 OnboardProfiles profile_format = 2, 5 user + 5 ROM profiles seeded from real c08b hardware dumps
 */

import { FEATURES, USAGE_PAGE, VID } from "../../src/constants.js";
import {
  CORDED,
  ERR_BUSY,
  ERR_HARDWARE,
  ERR_INVALID_ARGUMENT,
  ERR_OUT_OF_RANGE,
  LONG,
  PAYLOAD_SIZES,
  SHORT,
} from "../../src/hidpp.js";
import {
  Directory,
  Profile,
  ROM_BASE,
  crcOk,
  encodeDpiWordsToPages2202,
  hexToBytes,
  seal,
} from "../../src/onboard.js";

// ---------------------------------------------------------------- Authentic Real Hardware Sector Seeds

// Real G502 X LIGHTSPEED onboard sectors (from g502-hub onboard-c098-probe.json & G502 X ROM layout)
export const REAL_X_LIGHTSPEED_DIR_HEX =
  "000101ff000201ff000300ff000400ff000500ff" +
  "ff".repeat(233) +
  "8232";

export const REAL_X_LIGHTSPEED_PROFILE1_HEX =
  "01000058020000000000000000ffffffff00ffffffffffffffffffff3c002c01" +
  "8001000180010002800100048001000890000000800100109001000090020000" +
  "9000000090000000900000009010000090110000ffffffffffffffffffffffff" +
  "8001000180010002800100048001000890000000800100109001000090020000" +
  "9000000090000000900000009010000090110000ffffffffffffffffffffffff" +
  "500052004f00460049004c0045005f004e0041004d0045005f00440045004600410055004c0054000000000000000000" +
  "0f000000000000006400000f000000000000006400001000000000000000640000100000000000000064000000e30e";

// Real G502 X LIGHTSPEED (MPM 30.01.B0019, profile_format=10) ROM directory & profiles
// captured verbatim from real hardware (onboard-c098-fmt10.json)
export const REAL_X_FMT10_ROM_DIR_HEX =
  "010101ff010201ffffff0001020304050609000000d0070000000000000dab0100000000002dab010000000000" +
  "ac0da00ee50e2f0f570f6b0f730f790f7f0f850f8b0f920f990fa10fa70fae0fb50fbb0fc20fc60fcc0fd00fd4" +
  "0fd70fda0fdd0fdf0fe10fe30fe60fe80fea0fed0fef0ff20ff50ff80ffa0ffe0f0110051007100b100f101210" +
  "161019101e10221025102a102e10321036103b10401045104a104f10541059105f106410661068103011ac0deb" +
  "0d1b0e400e510e560e590e5b0e5c0e5d0e5f0e650e6e0e730e780e7d0e840e890e8d0e900e930e960e9a0e9d0e" +
  "a10ea40ea70eaa0ead0eb10eb30eb60eb80eba0ebc0ebe0ec00ec30ec50e";

export const REAL_X_ROM_PROFILE1_HEX =
  "0102002003b00440066009800cffffffff00ffffffffffffffffffff3c002c01" +
  "8001000180010002800100048001000890070000800100109001000090020000" +
  "900a00009003000090040000ffffffffffffffffffffffffffffffffffffffff" +
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
  "0f000000000000006400000f0000000000000064000010000000000000006400001000000000000000640000000000";

// Real G502 X LIGHTSPEED MPM 30.01.B0019 ROM profile 2 (500 Hz, G-Shift populated + scroll slots 11/12)
export const REAL_X_ROM_PROFILE2_HEX =
  "0202002003b00440066009800cffffffff00ffffffffffffffffffff3c002c01" +
  "80010001800100028001000480010008900b0000800100109001000090020000" +
  "900a000090030000900400009010000090110000ffffffffffffffffffffffff" +
  "80010001800100028002011780010008ffffffff800100108002032b8002012b" +
  "800201278002011d8002011b800300ea800300e9ffffffffffffffffffffffff" +
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
  "0f000000000000006400000f0000000000000064000010000000000000006400001000000000000000640000000000";

// Real G502 HERO (046d:c08b, U1 69.00.B0009) sectors from g502-hub tests/fixtures/onboard-c08b.json
export const REAL_HERO_SECTORS_HEX = Object.freeze({
  0x0000:
    "0001010000020100000301000004010000050100ffff0000" +
    "ff".repeat(229) +
    "dd59",
  0x0001:
    "010100b0046009800c00190000ffffffffffffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "00".repeat(48) +
    "0300000000001f400000000300000000001f400000000300000000001f400000000300000000001f40000000ffa8bb",
  0x0002:
    "01020090012003400660090000ffffffffffffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "00".repeat(48) +
    "0a00dcff1f4000000000000a00dcff1f4000000000000a00dcff1f4000000000000a00dcff1f400000000000ffcb2f",
  0x0003:
    "020000f00a0000000000000000ffffffffffffffffffffffffffffffffffffff" +
    "8001000180010002800100048001000880010010900bffff8002010680020119" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "00".repeat(48) +
    "01ffffff0000000000000001cdab8f0000000000000001ffffff0000000000000001cdab8f00000000000000ffaa77",
  0x0004:
    "010000800c0000000000000000ffffffffffffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "00".repeat(48) +
    "01ffdc000000000000000001ffdc000000000000000001ffdc000000000000000001ffdc0000000000000000ff5c37",
  0x0005:
    "01000000190000000000000000ffffffffffffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "00".repeat(48) +
    "018000ff00000000000000018000ff00000000000000018000ff00000000000000018000ff00000000000000ff5466",
  0x0100:
    "010101ff010201ff010301ff010401ff010501ffffff553136392e30305f4230303039" +
    "00".repeat(220),
  0x0101:
    "010100b0046009800c00190000ffffffff00ffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ff".repeat(48) +
    "0300000000001f400000000300000000001f40000000" +
    "ff".repeat(25),
  0x0102:
    "01020090012003400660090000ffffffff00ffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ff".repeat(48) +
    "0a00dcff1f4000000000000a00dcff1f400000000000" +
    "ff".repeat(25),
  0x0103:
    "02000060090000000000000000ffffffff00ffffffffffffffffffffffffffff" +
    "8001000180010002800100048001000880010010900bffff8002010680020119" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "8001000180010002800201178002013d80020317ffffffff8002011b8002011d" +
    "800201278002012b8002032bffffffffffffffffffffffffffffffffffffffff" +
    "ff".repeat(48) +
    "01ffffff0000000000000001ffffff00000000000000" +
    "ff".repeat(25),
  0x0104:
    "010000800c0000000000000000ffffffff00ffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ff".repeat(48) +
    "01ffdc000000000000000001ffdc0000000000000000" +
    "ff".repeat(25),
  0x0105:
    "01000000190000000000000000ffffffff00ffffffffffffffffffffffffffff" +
    "80010001800100028001000480010008800100109007ffff9004ffff9003ffff" +
    "900affff9002ffff9001ffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" +
    "ff".repeat(48) +
    "018000ff00000000000000018000ff00000000000000" +
    "ff".repeat(25),
});

// Exact real 4-page split-BE16 piecewise DPI words captured from G502 X LIGHTSPEED (MPM 30.01.B0019, 0x2202 v0):
// 9 chained segments (100–200 step 1, 200–500 step 2, 500–1000 step 5, 1000–2000 step 10,
// 2000–5000 step 20, 5000–10000 step 50, 10000–20000 step 100, 20000–32000 step 125, 32000–44000 step 200).
// 19 words = 38 bytes + 2-byte 0x0000 terminator = 40 bytes => 4 × 13-byte pages!
// Splits 0x03E8 (1000) across page 0/1 (bytes 12/13) AND splits the 0x0000 terminator across page 2/3 (bytes 38/39)!
export const X_LIGHTSPEED_44K_DPI_WORDS = Object.freeze([
  100, 0xe001, 200,
  0xe002, 500,
  0xe005, 1000,
  0xe00a, 2000,
  0xe014, 5000,
  0xe032, 10000,
  0xe064, 20000,
  0xe07d, 32000,
  0xe0c8, 44000,
]);

function makeRomDirectory(romSectors, fwTag, size = 255) {
  const out = new Uint8Array(size).fill(0xff);
  let off = 0;
  for (const s of romSectors) {
    out[off] = (s >> 8) & 0xff;
    out[off + 1] = s & 0xff;
    out[off + 2] = 0x01;
    out[off + 3] = 0xff;
    off += 4;
  }
  out[off] = 0xff;
  out[off + 1] = 0xff;
  off += 2;
  const tagBytes = new TextEncoder().encode(fwTag);
  out.set(tagBytes, off);
  out[off + tagBytes.length] = 0x00;
  return out;
}

/**
 * Base virtual WebHID HIDDevice implementing HID++ 2.0 protocol over sendReport / inputreport.
 */
export class VirtualHidppDevice {
  constructor(config) {
    this.vendorId = VID;
    this.productId = config.productId;
    this.productName = config.productName;
    this.opened = false;
    this.collections = [
      {
        usagePage: USAGE_PAGE,
        usage: 1,
        inputReports: [{ reportId: SHORT }, { reportId: LONG }],
        outputReports: [{ reportId: SHORT }, { reportId: LONG }],
      },
    ];

    this.deviceIndex = config.deviceIndex;
    this.protocolMajor = config.protocolMajor ?? 4;
    this.protocolMinor = config.protocolMinor ?? 2;
    this.deviceName = config.deviceName;
    this.firmwareEntities = config.firmwareEntities;
    this.featureList = config.featureList; // [{ id, flags, version }] excluding Root (index 0)
    this.onboardDesc = config.onboardDesc; // 16-byte Uint8Array
    this.sectors = new Map(config.sectors); // sector -> Uint8Array
    this.mode = config.mode ?? 1;
    this.currentProfile = config.currentProfile ?? 1;
    this.currentDpiIndex = config.currentDpiIndex ?? 0;

    // DPI state
    this.dpi2201 = config.dpi2201 ?? null; // { listBytes, current, defaultDpi }
    this.dpi2202 = config.dpi2202 ?? null; // { capabilitiesByte, pagesX, pagesY, dpiX, defX, dpiY, defY, lod }

    // Report rate state
    this.rate8060 = config.rate8060 ?? null; // { mask, currentMs }
    this.rate8061 = config.rate8061 ?? null; // { maskHi, maskLo, currentIdx }

    // LED 0x8070 state
    this.led8070 = config.led8070 ?? null; // { zones: [{ location, effects: [id...], current }] }
    this.ledSwControl = false;

    // Battery 0x1004 state
    this.battery1004 = config.battery1004 ?? null; // { percent, levelMask, chargingCode, externalPower }

    // Fault injection hooks for unit tests
    this.damagedWrites = config.damagedWrites ?? 0;
    this.busyReplies = config.busyReplies ?? 0;
    this.latencyMs = config.latencyMs ?? 0;

    // Internal write transaction buffer
    this._writeState = null;
    this._listeners = new Set();
    this.sentReports = []; // recorded for test assertions
  }

  addEventListener(type, listener) {
    if (type === "inputreport") this._listeners.add(listener);
  }

  removeEventListener(type, listener) {
    if (type === "inputreport") this._listeners.delete(listener);
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
  }

  _dispatchInput(reportId, payload) {
    const buf = new Uint8Array(payload);
    const event = {
      device: this,
      reportId,
      data: new DataView(buf.buffer, buf.byteOffset, buf.byteLength),
    };
    const emit = () => {
      if (!this.opened) return;
      for (const fn of [...this._listeners]) {
        fn(event);
      }
    };
    if (this.latencyMs > 0) {
      setTimeout(emit, this.latencyMs);
    } else {
      queueMicrotask(emit);
    }
  }

  _reply(deviceIdx, featIdx, funcSw, params = []) {
    const payload = new Uint8Array(PAYLOAD_SIZES[LONG]); // 19 bytes (WITHOUT reportId)
    payload[0] = deviceIdx & 0xff;
    payload[1] = featIdx & 0xff;
    payload[2] = funcSw & 0xff;
    payload.set(params.slice(0, 16), 3);
    this._dispatchInput(LONG, payload);
  }

  /**
   * Emit an unsolicited HID++ 2.0 device notification (swId === 0) for a feature ID.
   */
  emitEvent(featureId, eventId, params = [], reportId = LONG) {
    const featIdx = this.featureList.findIndex((f) => f.id === featureId) + 1;
    if (featIdx <= 0) {
      throw new Error(`Virtual device does not expose feature 0x${featureId.toString(16)}`);
    }
    const payload = new Uint8Array(PAYLOAD_SIZES[reportId]);
    payload[0] = this.deviceIndex & 0xff;
    payload[1] = featIdx & 0xff;
    payload[2] = (eventId & 0x0f) << 4; // swId = 0 => event
    payload.set(params.slice(0, payload.length - 3), 3);
    this._dispatchInput(reportId, payload);
  }

  _error(deviceIdx, featIdx, funcSw, code, receiver = false) {
    const reportId = receiver ? SHORT : LONG;
    const payload = new Uint8Array(PAYLOAD_SIZES[reportId]);
    payload[0] = deviceIdx & 0xff;
    payload[1] = receiver ? 0x8f : 0xff;
    payload[2] = featIdx & 0xff;
    payload[3] = funcSw & 0xff;
    payload[4] = code & 0xff;
    this._dispatchInput(reportId, payload);
  }

  async sendReport(reportId, data) {
    if (!this.opened) throw new Error("Virtual HIDDevice is not open");
    const payload = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
    if (!(reportId in PAYLOAD_SIZES)) {
      throw new Error(`Invalid HID++ reportId 0x${reportId.toString(16)}`);
    }
    if (payload.length !== PAYLOAD_SIZES[reportId]) {
      throw new Error(
        `WebHID payload length mismatch for report 0x${reportId.toString(16)}: expected ${PAYLOAD_SIZES[reportId]}, got ${payload.length}`
      );
    }

    this.sentReports.push({ reportId, payload: new Uint8Array(payload) });

    const devIdx = payload[0];
    const featIdx = payload[1];
    const funcSw = payload[2];
    const fn = (funcSw >> 4) & 0x0f;
    const params = payload.subarray(3);

    // Receiver slot routing: wrong index returns receiver HID++ 1.0 UNKNOWN_DEVICE (0x08)
    if (devIdx !== this.deviceIndex) {
      if (this.deviceIndex !== CORDED && devIdx >= 1 && devIdx <= 6) {
        this._error(devIdx, featIdx, funcSw, 0x08, true);
      } else if (this.deviceIndex !== CORDED && devIdx === CORDED) {
        // Receiver itself answers 0xFF with HID++ 1.0 INVALID_SUBID
        this._error(devIdx, featIdx, funcSw, 0x01, true);
      }
      return;
    }

    if (this.busyReplies > 0) {
      this.busyReplies -= 1;
      this._error(devIdx, featIdx, funcSw, ERR_BUSY, false);
      return;
    }

    // Feature 0: Root
    if (featIdx === 0) {
      if (fn === 0) {
        const wanted = (params[0] << 8) | params[1];
        if (wanted === 0) {
          this._reply(devIdx, featIdx, funcSw, [0, 0, 0]);
          return;
        }
        const pos = this.featureList.findIndex((f) => f.id === wanted);
        if (pos >= 0) {
          const f = this.featureList[pos];
          this._reply(devIdx, featIdx, funcSw, [pos + 1, f.flags ?? 0, f.version ?? 0]);
        } else {
          this._reply(devIdx, featIdx, funcSw, [0, 0, 0]);
        }
        return;
      }
      if (fn === 1) {
        this._reply(devIdx, featIdx, funcSw, [this.protocolMajor, this.protocolMinor, params[2] ?? 0]);
        return;
      }
      this._error(devIdx, featIdx, funcSw, 0x07);
      return;
    }

    const feat = this.featureList[featIdx - 1];
    if (!feat) {
      this._error(devIdx, featIdx, funcSw, 0x06);
      return;
    }

    switch (feat.id) {
      case FEATURES.FEATURE_SET:
        return this._handleFeatureSet(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.FW_VERSION:
        return this._handleFwVersion(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.DEVICE_NAME:
        return this._handleDeviceName(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.ONBOARD_PROFILES:
        return this._handleOnboard(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.ADJUSTABLE_DPI:
        return this._handleDpi2201(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.EXTENDED_ADJUSTABLE_DPI:
        return this._handleDpi2202(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.ADJUSTABLE_REPORT_RATE:
        return this._handleRate8060(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE:
        return this._handleRate8061(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.COLOR_LED_EFFECTS:
        return this._handleLed8070(devIdx, featIdx, funcSw, fn, params);
      case FEATURES.UNIFIED_BATTERY:
        return this._handleBattery1004(devIdx, featIdx, funcSw, fn);
      default:
        this._error(devIdx, featIdx, funcSw, 0x09);
    }
  }

  _handleFeatureSet(devIdx, featIdx, funcSw, fn, params) {
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [this.featureList.length]);
      return;
    }
    if (fn === 1) {
      const i = params[0];
      const f = this.featureList[i - 1];
      if (!f) {
        this._error(devIdx, featIdx, funcSw, ERR_OUT_OF_RANGE);
        return;
      }
      this._reply(devIdx, featIdx, funcSw, [
        (f.id >> 8) & 0xff,
        f.id & 0xff,
        f.flags ?? 0,
        f.version ?? 0,
      ]);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleFwVersion(devIdx, featIdx, funcSw, fn, params) {
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [
        this.firmwareEntities.length,
        0x11, 0x22, 0x33, 0x44, // unitId
        0x00, 0x0c,             // transport (USB + eQuad)
        (this.productId >> 8) & 0xff,
        this.productId & 0xff,
      ]);
      return;
    }
    if (fn === 1) {
      const ent = this.firmwareEntities[params[0]];
      if (!ent) {
        this._error(devIdx, featIdx, funcSw, ERR_OUT_OF_RANGE);
        return;
      }
      const prefix = new TextEncoder().encode(ent.prefix.padEnd(3, " ").slice(0, 3));
      this._reply(devIdx, featIdx, funcSw, [
        ent.typeCode,
        prefix[0],
        prefix[1],
        prefix[2],
        ent.major,
        ent.minor,
        (ent.build >> 8) & 0xff,
        ent.build & 0xff,
        ent.active ? 1 : 0,
      ]);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleDeviceName(devIdx, featIdx, funcSw, fn, params) {
    const encoded = new TextEncoder().encode(this.deviceName);
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [encoded.length]);
      return;
    }
    if (fn === 1) {
      const start = params[0];
      this._reply(devIdx, featIdx, funcSw, Array.from(encoded.subarray(start, start + 16)));
      return;
    }
    if (fn === 2) {
      this._reply(devIdx, featIdx, funcSw, [3]); // 3 = mouse
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _activeDirectory() {
    const user = this.sectors.get(0x0000);
    if (user && crcOk(user)) {
      const dir = Directory.decode(user);
      if (dir) return dir;
    }
    const rom = this.sectors.get(ROM_BASE);
    return rom ? Directory.decode(rom) : null;
  }

  _syncLiveFromProfile(sector) {
    const bytes = this.sectors.get(sector);
    if (!bytes) return;
    if (sector < ROM_BASE && !crcOk(bytes)) return;
    const p = Profile.decode(bytes);
    const levels = p.dpiLevels();
    const target = levels.find((l) => l.slot === this.currentDpiIndex) ?? levels[0];
    if (target) {
      if (this.dpi2202) {
        this.dpi2202.dpiX = target.dpi;
        this.dpi2202.dpiY = target.dpi;
      }
      if (this.dpi2201) {
        this.dpi2201.current = target.dpi;
      }
    }
    if (this.rate8060 && p.reportIntervalMs) {
      this.rate8060.currentMs = p.reportIntervalMs;
    }
    if (this.rate8061 && p.reportIntervalMs) {
      const msToIdx = { 8: 0, 4: 1, 2: 2, 1: 3 };
      if (p.reportIntervalMs in msToIdx) {
        this.rate8061.currentIdx = msToIdx[p.reportIntervalMs];
      }
    }
  }

  _handleOnboard(devIdx, featIdx, funcSw, fn, params) {
    const sectorSize = (this.onboardDesc[7] << 8) | this.onboardDesc[8];
    const sectorCount = this.onboardDesc[6];

    switch (fn) {
      case 0: // getDescription
        this._reply(devIdx, featIdx, funcSw, Array.from(this.onboardDesc));
        return;
      case 1: // setMode
        if (params[0] !== 1 && params[0] !== 2) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this.mode = params[0];
        if (this.mode === 1) {
          this._syncLiveFromProfile(this.currentProfile);
        }
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      case 2: // getMode
        this._reply(devIdx, featIdx, funcSw, [this.mode]);
        return;
      case 3: { // setCurrentProfile
        if (this.mode !== 1) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        const sector = (params[0] << 8) | params[1];
        const dir = this._activeDirectory();
        const entry = dir?.entries.find((e) => e.sector === sector && e.enabled);
        const targetBytes = this.sectors.get(sector);
        if (!entry || !targetBytes || (sector < ROM_BASE && !crcOk(targetBytes))) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this.currentProfile = sector;
        const p = Profile.decode(targetBytes);
        this.currentDpiIndex = p.defaultDpiIndex;
        this._syncLiveFromProfile(sector);
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      }
      case 4: // getCurrentProfile
        this._reply(devIdx, featIdx, funcSw, [
          (this.currentProfile >> 8) & 0xff,
          this.currentProfile & 0xff,
        ]);
        return;
      case 5: { // memoryRead
        const sector = (params[0] << 8) | params[1];
        const offset = (params[2] << 8) | params[3];
        if (offset > sectorSize - 16) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        const buf = this.sectors.get(sector);
        if (!buf) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this._reply(devIdx, featIdx, funcSw, Array.from(buf.subarray(offset, offset + 16)));
        return;
      }
      case 6: { // memoryAddrWrite
        const sector = (params[0] << 8) | params[1];
        const offset = (params[2] << 8) | params[3];
        const length = (params[4] << 8) | params[5];
        if (sector >= ROM_BASE || sector >= sectorCount || offset !== 0 || length > sectorSize) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this._writeState = { sector, length, chunks: [] };
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      }
      case 7: { // memoryWrite
        if (!this._writeState) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this._writeState.chunks.push(new Uint8Array(params.subarray(0, 16)));
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      }
      case 8: { // memoryWriteEnd
        if (!this._writeState) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        const { sector, length, chunks } = this._writeState;
        this._writeState = null;
        const full = new Uint8Array(chunks.length * 16);
        chunks.forEach((c, idx) => full.set(c, idx * 16));
        const written = new Uint8Array(full.subarray(0, length));

        // Optional fault injection: corrupt a byte in transit just like g502-hub issue #15!
        if (this.damagedWrites > 0) {
          this.damagedWrites -= 1;
          written[40] ^= 0xff;
        }

        // Real firmware stores the bytes even if CRC fails, then replies 0x04 HARDWARE_ERROR
        this.sectors.set(sector, written);
        if (!crcOk(written)) {
          this._error(devIdx, featIdx, funcSw, ERR_HARDWARE);
          return;
        }
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      }
      case 11: // getCurrentDpiIndex
        this._reply(devIdx, featIdx, funcSw, [this.currentDpiIndex]);
        return;
      case 12: { // setCurrentDpiIndex
        if (this.mode !== 1 || params[0] > 4) {
          this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
          return;
        }
        this.currentDpiIndex = params[0];
        this._syncLiveFromProfile(this.currentProfile);
        this._reply(devIdx, featIdx, funcSw, []);
        return;
      }
      default:
        this._error(devIdx, featIdx, funcSw, 0x07);
    }
  }

  _handleDpi2201(devIdx, featIdx, funcSw, fn, params) {
    if (!this.dpi2201) {
      this._error(devIdx, featIdx, funcSw, 0x09);
      return;
    }
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [1]);
      return;
    }
    if (fn === 1) {
      this._reply(devIdx, featIdx, funcSw, [params[0], ...this.dpi2201.listBytes]);
      return;
    }
    if (fn === 2) {
      const c = this.dpi2201.current;
      const d = this.dpi2201.defaultDpi;
      this._reply(devIdx, featIdx, funcSw, [
        params[0],
        (c >> 8) & 0xff,
        c & 0xff,
        (d >> 8) & 0xff,
        d & 0xff,
      ]);
      return;
    }
    if (fn === 3) {
      const dpi = (params[1] << 8) | params[2];
      this.dpi2201.current = dpi;
      this._reply(devIdx, featIdx, funcSw, [params[0], params[1], params[2]]);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleDpi2202(devIdx, featIdx, funcSw, fn, params) {
    if (!this.dpi2202) {
      this._error(devIdx, featIdx, funcSw, 0x09);
      return;
    }
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [1]);
      return;
    }
    if (fn === 1) {
      this._reply(devIdx, featIdx, funcSw, [params[0], 0x00, this.dpi2202.capabilitiesByte]);
      return;
    }
    if (fn === 2) {
      const direction = params[1];
      const page = params[2];
      const pages = direction === 1 ? this.dpi2202.pagesY : this.dpi2202.pagesX;
      if (page >= pages.length) {
        this._error(devIdx, featIdx, funcSw, ERR_OUT_OF_RANGE);
        return;
      }
      this._reply(devIdx, featIdx, funcSw, Array.from(pages[page]));
      return;
    }
    if (fn === 5) {
      const { dpiX, defX, dpiY, defY, lod } = this.dpi2202;
      this._reply(devIdx, featIdx, funcSw, [
        params[0],
        (dpiX >> 8) & 0xff,
        dpiX & 0xff,
        (defX >> 8) & 0xff,
        defX & 0xff,
        (dpiY >> 8) & 0xff,
        dpiY & 0xff,
        (defY >> 8) & 0xff,
        defY & 0xff,
        lod,
      ]);
      return;
    }
    if (fn === 6) {
      const dpiX = (params[1] << 8) | params[2];
      const dpiY = (params[3] << 8) | params[4];
      const lod = params[5];
      // Real Logitech HERO 2 / 0x2202 firmware rejects LOD=0 when LOD is supported!
      if ((this.dpi2202.capabilitiesByte & 0x02) && (lod < 1 || lod > 3)) {
        this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
        return;
      }
      this.dpi2202.dpiX = dpiX;
      this.dpi2202.dpiY = dpiY || dpiX;
      this.dpi2202.lod = lod;
      this._reply(devIdx, featIdx, funcSw, [
        params[0],
        params[1],
        params[2],
        params[3],
        params[4],
        lod,
      ]);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleRate8060(devIdx, featIdx, funcSw, fn, params) {
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [this.rate8060.mask]);
      return;
    }
    if (fn === 1) {
      this._reply(devIdx, featIdx, funcSw, [this.rate8060.currentMs]);
      return;
    }
    if (fn === 2) {
      const ms = params[0];
      if (ms < 1 || ms > 8 || !(this.rate8060.mask & (1 << (ms - 1)))) {
        this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
        return;
      }
      this.rate8060.currentMs = ms;
      this._reply(devIdx, featIdx, funcSw, []);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleRate8061(devIdx, featIdx, funcSw, fn, params) {
    if (fn === 0 || fn === 1) {
      this._reply(devIdx, featIdx, funcSw, [this.rate8061.maskHi, this.rate8061.maskLo]);
      return;
    }
    if (fn === 2) {
      this._reply(devIdx, featIdx, funcSw, [this.rate8061.currentIdx]);
      return;
    }
    if (fn === 3) {
      const idx = params[0];
      const mask = (this.rate8061.maskHi << 8) | this.rate8061.maskLo;
      if (!(mask & (1 << idx))) {
        this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
        return;
      }
      this.rate8061.currentIdx = idx;
      this._reply(devIdx, featIdx, funcSw, []);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleLed8070(devIdx, featIdx, funcSw, fn, params) {
    if (!this.led8070) {
      this._error(devIdx, featIdx, funcSw, 0x09);
      return;
    }
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [this.led8070.zones.length, 0x00, 0x03, 0x00, 0x00]);
      return;
    }
    if (fn === 1) {
      const z = this.led8070.zones[params[0]];
      if (!z) {
        this._error(devIdx, featIdx, funcSw, ERR_OUT_OF_RANGE);
        return;
      }
      this._reply(devIdx, featIdx, funcSw, [
        params[0],
        (z.location >> 8) & 0xff,
        z.location & 0xff,
        z.effects.length,
        0x00,
      ]);
      return;
    }
    if (fn === 2) {
      const z = this.led8070.zones[params[0]];
      const effId = z?.effects[params[1]];
      if (effId === undefined) {
        this._error(devIdx, featIdx, funcSw, ERR_OUT_OF_RANGE);
        return;
      }
      this._reply(devIdx, featIdx, funcSw, [
        params[0],
        params[1],
        (effId >> 8) & 0xff,
        effId & 0xff,
        0x00,
        0x05,
        0x03,
        0xe0,
      ]);
      return;
    }
    if (fn === 3) {
      const z = this.led8070.zones[params[0]];
      if (!z || params[1] >= z.effects.length) {
        this._error(devIdx, featIdx, funcSw, ERR_INVALID_ARGUMENT);
        return;
      }
      z.liveEffect = {
        effectId: z.effects[params[1]],
        params: new Uint8Array(params.subarray(2, 12)),
        persistence: params[12],
      };
      this._reply(devIdx, featIdx, funcSw, []);
      return;
    }
    if (fn === 7) {
      this._reply(devIdx, featIdx, funcSw, [this.ledSwControl ? 1 : 0, 0]);
      return;
    }
    if (fn === 8) {
      this.ledSwControl = Boolean(params[0]);
      this._reply(devIdx, featIdx, funcSw, []);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }

  _handleBattery1004(devIdx, featIdx, funcSw, fn) {
    if (fn === 0) {
      this._reply(devIdx, featIdx, funcSw, [0x0f, 0x01]);
      return;
    }
    if (fn === 1) {
      const b = this.battery1004;
      this._reply(devIdx, featIdx, funcSw, [
        b.percent,
        b.levelMask,
        b.chargingCode,
        b.externalPower ? 1 : 0,
      ]);
      return;
    }
    this._error(devIdx, featIdx, funcSw, 0x07);
  }
}

// ---------------------------------------------------------------- Factory Functions

/**
 * Create a Virtual G502 X LIGHTSPEED (firmware MPM 30.01.B0019):
 * - 0x2202 ExtendedAdjustableDpi (4-page split-BE16 100–44,000 DPI, separate X/Y + LOD)
 * - 0x8061 ExtendedAdjustableReportRate (125–1000 Hz)
 * - 0x1004 UnifiedBattery (78%, discharging)
 * - 0x8100 profile_format = 10 (0x0A), 16 × 255B sectors, seeded from real ROM & user sectors
 */
export function createVirtualG502X({
  productId = 0xc547, // LIGHTSPEED receiver by default
  deviceIndex = 1,
  blankUserFlash = false,
  damagedWrites = 0,
  busyReplies = 0,
  latencyMs = 0,
} = {}) {
  const sectors = new Map();
  const empty = () => new Uint8Array(255).fill(0xff);

  const rom1 = hexToBytes(REAL_X_ROM_PROFILE1_HEX);
  const rom2 = hexToBytes(REAL_X_ROM_PROFILE2_HEX);
  sectors.set(0x0100, hexToBytes(REAL_X_FMT10_ROM_DIR_HEX));
  sectors.set(0x0101, rom1);
  sectors.set(0x0102, rom2);

  if (blankUserFlash) {
    for (let s = 0; s < 16; s++) sectors.set(s, empty());
  } else {
    // Seed user profiles 1 & 2 from real G502 X format-10 ROM sectors, 3-5 erased/disabled like real G502 X
    const p1 = Profile.decode(rom1);
    p1.name = "Desktop";
    p1.dpi = [800, 1200, 1600, 2400, 3200];
    p1.defaultDpiIndex = 2;
    p1.shiftDpiIndex = 0;

    const p2 = Profile.decode(rom2);
    p2.name = "Productivity G-Shift";

    sectors.set(0x0000, hexToBytes(REAL_X_LIGHTSPEED_DIR_HEX));
    sectors.set(0x0001, p1.encode());
    sectors.set(0x0002, p2.encode());
    for (let s = 3; s < 16; s++) sectors.set(s, empty());
  }

  // OnboardInfo: model=1, profile_format=10 (0x0A), macro=1, 5 profiles, 2 ROM profiles,
  // 11 buttons, 16 sectors, sector_size=255 (0x00FF), mechanical_layout=0x0A, various=0x04
  const onboardDesc = new Uint8Array([
    0x01, 0x0a, 0x01, 0x05, 0x02, 0x0b, 0x10, 0x00, 0xff, 0x0a, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);

  const pagesX = encodeDpiWordsToPages2202(X_LIGHTSPEED_44K_DPI_WORDS, 0, 0);
  const pagesY = encodeDpiWordsToPages2202(X_LIGHTSPEED_44K_DPI_WORDS, 0, 1);

  return new VirtualHidppDevice({
    productId,
    productName: productId === 0xc547 ? "USB Receiver" : "G502 X LIGHTSPEED",
    deviceIndex,
    protocolMajor: 4,
    protocolMinor: 2,
    deviceName: "G502 X LIGHTSPEED",
    firmwareEntities: [
      { typeCode: 0, prefix: "MPM", major: 0x30, minor: 0x01, build: 0x0019, active: true },
      { typeCode: 1, prefix: "BL1", major: 0x48, minor: 0x01, build: 0x0019, active: false },
    ],
    featureList: [
      { id: FEATURES.FEATURE_SET, flags: 0, version: 1 },
      { id: FEATURES.FW_VERSION, flags: 0, version: 4 },
      { id: FEATURES.DEVICE_NAME, flags: 0, version: 0 },
      { id: 0x0020, flags: 0, version: 0 }, // ConfigChange
      { id: FEATURES.UNIFIED_BATTERY, flags: 0, version: 5 },
      { id: 0x1d4b, flags: 0, version: 0 }, // WirelessDeviceStatus
      { id: 0x2121, flags: 0, version: 1 }, // HiResWheel
      { id: FEATURES.EXTENDED_ADJUSTABLE_DPI, flags: 0, version: 0 },
      { id: FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, flags: 0, version: 0 },
      { id: 0x8090, flags: 0, version: 0 }, // ModeStatus
      { id: FEATURES.ONBOARD_PROFILES, flags: 0, version: 0 },
      { id: FEATURES.BUTTON_SPY, flags: 0, version: 0 },
      { id: FEATURES.DFU_CONTROL_SIGNED, flags: 0x40, version: 0 },
      { id: 0x1802, flags: 0x60, version: 0 },
      { id: 0x1e00, flags: 0x60, version: 0 },
    ],
    onboardDesc,
    sectors,
    mode: 1,
    currentProfile: blankUserFlash ? 0x0101 : 0x0001,
    currentDpiIndex: 2,
    dpi2202: {
      // Exact real MPM 30.01.B0019 capabilities byte 0x0D (separateY=1, LOD=0) and defY=0xFFFF
      capabilitiesByte: 0x0d,
      pagesX,
      pagesY,
      dpiX: 1600,
      defX: 1600,
      dpiY: 1600,
      defY: 0xffff,
      lod: 0,
    },
    rate8061: {
      maskHi: 0x00,
      maskLo: 0x0f, // 125, 250, 500, 1000 Hz
      currentIdx: 3, // 1000 Hz
    },
    battery1004: {
      percent: 78,
      levelMask: 0x08,
      chargingCode: 0, // Discharging
      externalPower: false,
    },
    damagedWrites,
    busyReplies,
    latencyMs,
  });
}

/**
 * Create a Virtual G502 HERO (firmware U1 69.00.B0009):
 * - Corded 0xC08B at device index 0xFF
 * - 0x2201 AdjustableDpi (100–25,600 DPI step 50)
 * - 0x8060 AdjustableReportRate (1/2/4/8 ms)
 * - 0x8070 ColorLedEffects (2 zones: Primary DPI lights & Logo; idx 0=Off, 1=Fixed, 2=Breathing, 3=Cycle)
 * - 0x8100 profile_format = 2, seeded from real c08b hardware dumps
 */
export function createVirtualG502Hero({
  blankUserFlash = false,
  damagedWrites = 0,
  busyReplies = 0,
  latencyMs = 0,
} = {}) {
  const sectors = new Map();
  const empty = () => new Uint8Array(255).fill(0xff);

  for (const [sec, hex] of Object.entries(REAL_HERO_SECTORS_HEX)) {
    const num = Number(sec);
    if (blankUserFlash && num < ROM_BASE) {
      sectors.set(num, empty());
    } else {
      sectors.set(num, hexToBytes(hex));
    }
  }
  for (let s = 6; s < 16; s++) sectors.set(s, empty());

  // OnboardInfo from real c08b probe: 01 02 01 05 05 0B 10 00 FF 0A 01
  const onboardDesc = new Uint8Array([
    0x01, 0x02, 0x01, 0x05, 0x05, 0x0b, 0x10, 0x00, 0xff, 0x0a, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);

  return new VirtualHidppDevice({
    productId: 0xc08b,
    productName: "G502 HERO Gaming Mouse",
    deviceIndex: CORDED,
    protocolMajor: 4,
    protocolMinor: 2,
    deviceName: "G502 HERO Gaming Mouse",
    firmwareEntities: [
      { typeCode: 0, prefix: "U1 ", major: 0x69, minor: 0x00, build: 0x0009, active: true },
      { typeCode: 1, prefix: "BL2", major: 0x40, minor: 0x00, build: 0x0009, active: false },
    ],
    featureList: [
      { id: FEATURES.FEATURE_SET, flags: 0, version: 1 },
      { id: FEATURES.COLOR_LED_EFFECTS, flags: 0, version: 3 },
      { id: FEATURES.FW_VERSION, flags: 0, version: 2 },
      { id: FEATURES.DEVICE_NAME, flags: 0, version: 0 },
      { id: FEATURES.LED_CONTROL, flags: 0, version: 0 },
      { id: 0x1e00, flags: 0x60, version: 0 },
      { id: FEATURES.ADJUSTABLE_DPI, flags: 0, version: 1 },
      { id: FEATURES.ADJUSTABLE_REPORT_RATE, flags: 0, version: 0 },
      { id: FEATURES.ONBOARD_PROFILES, flags: 0, version: 0 },
      { id: FEATURES.BUTTON_SPY, flags: 0, version: 0 },
      { id: FEATURES.DFU_CONTROL_SIGNED, flags: 0x40, version: 0 },
    ],
    onboardDesc,
    sectors,
    mode: 1,
    currentProfile: blankUserFlash ? 0x0101 : 0x0002,
    currentDpiIndex: 2,
    dpi2201: {
      // 100 .. 25600 step 50: 00 64 E0 32 64 00 00 00
      listBytes: [0x00, 0x64, 0xe0, 0x32, 0x64, 0x00, 0x00, 0x00],
      current: 1600,
      defaultDpi: 1600,
    },
    rate8060: {
      mask: 0x8b, // 1, 2, 4, 8 ms (1000, 500, 250, 125 Hz)
      currentMs: 1,
    },
    led8070: {
      zones: [
        // Real c08b order: idx 0=Off, 1=Fixed, 2=Breathing(0x0A), 3=Cycle(0x03)
        { location: 1, effects: [0x0000, 0x0001, 0x000a, 0x0003], liveEffect: null },
        { location: 2, effects: [0x0000, 0x0001, 0x000a, 0x0003], liveEffect: null },
      ],
    },
    damagedWrites,
    busyReplies,
    latencyMs,
  });
}
