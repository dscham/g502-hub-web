/**
 * High-level Logitech G502 HID++ 2.0 device driver over WebHID.
 *
 * Supports:
 * - Legacy DPI (0x2201 AdjustableDpi) & Extended DPI (0x2202 ExtendedAdjustableDpi with
 *   multi-page split-BE16 piecewise ranges up to 44,000 DPI, separate X/Y reading, and LOD)
 * - Legacy Report Rate (0x8060) & Extended Report Rate (0x8061)
 * - Onboard Profiles (0x8100, profile formats 1–5 and 10/0x0A) with strict CRC-16 validation,
 *   read-modify-write, 3x retry on BUSY/timeout/damaged CRC, read-back verification, and rollback
 * - Color LED Effects (0x8070) when present (cleanly absent on non-RGB mice)
 * - Unified Battery (0x1004) and Battery Voltage (0x1001)
 * - Strict safety denylist refusing hidden/engineering/DFU features (0x18xx, 0x1Exx, 0x00C2)
 */

import {
  FEATURES,
  FEATURE_NAMES,
  FEATURE_TYPE_FLAGS,
  LED_1300_MODES,
  LED_1300_TYPES,
  isBlockedFeature,
  resolveModel,
} from "./constants.js";
import {
  CORDED,
  ERR_BUSY,
  ERR_HARDWARE,
  ERR_UNSUPPORTED,
  HidppError,
  HidppTimeoutError,
  HidppTransport,
  isLinkOfflineError,
  probeDeviceIndex,
} from "./hidpp.js";
import {
  DirEntry,
  Directory,
  EXTENDED_RATE_HZ,
  Profile,
  ROM_BASE,
  SUPPORTED_PROFILE_FORMATS,
  bytesEqual,
  crcOk,
  createBackupDocument,
  hasDpiTerminator,
  hzToExtendedRateIndex,
  hzToIntervalMs,
  intervalMsToHz,
  parseBackupDocument,
  parseDpiList2201,
  parseDpiPages2202,
  parseReportIntervals8060,
  parseReportRates8061,
  seal,
} from "./onboard.js";

export const MODE_ONBOARD = 1;
export const MODE_HOST = 2;
export const ROM = ROM_BASE;

// 0x8090 ModeStatus persistent device-wide hardware settings (G502 X wireless family)
export const MODE_STATUS_LIGHTFORCE = Object.freeze({
  OPTICAL: 0,
  HYBRID: 1,
});

export const MODE_STATUS_GAMING_SURFACE = Object.freeze({
  AUTO: 0,
  ON: 1,
  OFF: 2,
});

export function decodeModeStatusBytes(status0 = 0, status1 = 0) {
  const b0 = status0 & 0xff;
  const b1 = status1 & 0xff;
  const lightforce = b1 & 0x01; // bit 0: 0 = Optical, 1 = Hybrid
  const rawSurface = (b1 & 0x06) >> 1; // bits 1-2: 0 = Auto, 1 = On, 2 = Off (3 invalid)
  const gamingSurface = rawSurface <= 2 ? rawSurface : null;
  return {
    supported: true,
    status0: b0,
    status1: b1,
    lightforce,
    gamingSurface,
    hasLightforce: true,
    hasGamingSurface: gamingSurface !== null,
  };
}

export function buildModeStatusPayload({ lightforce, gamingSurface } = {}) {
  let val1 = 0;
  let mask1 = 0;
  if (lightforce !== undefined && lightforce !== null) {
    const lf = Number(lightforce);
    if (lf !== MODE_STATUS_LIGHTFORCE.OPTICAL && lf !== MODE_STATUS_LIGHTFORCE.HYBRID) {
      throw new Error(`Invalid LIGHTFORCE switch mode: ${lightforce} (expected 0=Optical or 1=Hybrid)`);
    }
    val1 |= lf & 0x01;
    mask1 |= 0x01;
  }
  if (gamingSurface !== undefined && gamingSurface !== null) {
    const gs = Number(gamingSurface);
    if (
      gs !== MODE_STATUS_GAMING_SURFACE.AUTO &&
      gs !== MODE_STATUS_GAMING_SURFACE.ON &&
      gs !== MODE_STATUS_GAMING_SURFACE.OFF
    ) {
      throw new Error(`Invalid Gaming Surface mode: ${gamingSurface} (expected 0=Auto, 1=On, or 2=Off)`);
    }
    val1 |= (gs & 0x03) << 1;
    mask1 |= 0x06;
  }
  if (mask1 === 0) {
    throw new Error("setModeStatus requires at least one setting (lightforce or gamingSurface)");
  }
  // 4-byte masked write: [modeStatus0, modeStatus1, changeMask0, changeMask1]
  // Only masked bits are updated in firmware NVM; unknown status bits stay untouched.
  return new Uint8Array([0x00, val1 & 0xff, 0x00, mask1 & 0xff]);
}

// 0x8071 manageSwControl payloads (Solaar / LibreHub verified):
// [0x01 = set, 0x03 = full SW mode, 0x04 = keep firmware NV config] / [0x01, 0x00, 0x00] to release.
const RGB8071_SW_ACTIVE = [0x01, 0x03, 0x04];
const RGB8071_SW_RELEASE = [0x01, 0x00, 0x00];

function encodeRgb8071LiveParams(effect) {
  const p = new Uint8Array(10);
  const period = Math.min(0xffff, Math.max(0, Math.round(effect.periodMs || 0)));
  const brightness = Math.min(100, Math.max(1, Math.round(effect.brightness || 100)));
  if (effect.effect === 0x01) {
    p[0] = effect.color[0] & 0xff;
    p[1] = effect.color[1] & 0xff;
    p[2] = effect.color[2] & 0xff;
  } else if (effect.effect === 0x0a) {
    p[0] = effect.color[0] & 0xff;
    p[1] = effect.color[1] & 0xff;
    p[2] = effect.color[2] & 0xff;
    p[3] = (period >> 8) & 0xff;
    p[4] = period & 0xff;
    p[6] = brightness & 0xff;
  } else if (effect.effect === 0x03) {
    p[5] = (period >> 8) & 0xff;
    p[6] = period & 0xff;
    p[7] = brightness & 0xff;
  }
  return p;
}

export class WriteRejectedError extends Error {
  constructor(message) {
    super(message);
    this.name = "WriteRejectedError";
  }
}

export class SafetyBlockedError extends Error {
  constructor(featureId) {
    super(
      `Refusing to invoke blocked internal/DFU feature 0x${featureId
        .toString(16)
        .toUpperCase()
        .padStart(4, "0")}`
    );
    this.name = "SafetyBlockedError";
    this.featureId = featureId;
  }
}

export class OnboardInfo {
  constructor({
    memoryModel,
    profileFormat,
    macroFormat,
    profileCount,
    romProfileCount,
    buttonCount,
    sectorCount,
    sectorSize,
    mechanicalLayout,
    variousInfo,
    raw = new Uint8Array(16),
  }) {
    this.memoryModel = memoryModel;
    this.profileFormat = profileFormat;
    this.macroFormat = macroFormat;
    this.profileCount = profileCount;
    this.romProfileCount = romProfileCount;
    this.buttonCount = buttonCount;
    this.sectorCount = sectorCount;
    this.sectorSize = sectorSize;
    this.mechanicalLayout = mechanicalLayout;
    this.variousInfo = variousInfo;
    this.raw = new Uint8Array(raw);
  }

  get hasGshift() {
    return (this.mechanicalLayout & 0x03) === 2;
  }

  get hasDpiShift() {
    return ((this.mechanicalLayout & 0x0c) >> 2) === 2;
  }

  get isSupportedFormat() {
    return SUPPORTED_PROFILE_FORMATS.has(this.profileFormat);
  }
}

const FW_TYPE_NAMES = {
  0: "main",
  1: "bootloader",
  2: "hardware",
  3: "other",
  4: "sensor",
  5: "softdevice",
  6: "rf",
  7: "factory",
  8: "empty",
};

const LED_LOCATIONS = {
  1: "primary",
  2: "logo",
  3: "left",
  4: "right",
  5: "combined",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 13-point single-cell Li-Po discharge curve used by Logitech / Solaar for 0x1001 BatteryVoltage
const BATTERY_VOLTAGE_CURVE = Object.freeze([
  [4186, 100],
  [4067, 90],
  [3989, 80],
  [3922, 70],
  [3859, 60],
  [3811, 50],
  [3778, 40],
  [3751, 30],
  [3717, 20],
  [3671, 10],
  [3646, 5],
  [3579, 2],
  [3500, 0],
]);

export function voltageMvToPercent(mv) {
  if (!Number.isFinite(mv) || mv <= BATTERY_VOLTAGE_CURVE[BATTERY_VOLTAGE_CURVE.length - 1][0]) return 0;
  if (mv >= BATTERY_VOLTAGE_CURVE[0][0]) return 100;
  for (let i = 0; i < BATTERY_VOLTAGE_CURVE.length - 1; i++) {
    const [vHigh, pHigh] = BATTERY_VOLTAGE_CURVE[i];
    const [vLow, pLow] = BATTERY_VOLTAGE_CURVE[i + 1];
    if (mv >= vLow && mv <= vHigh) {
      const pct = pLow + ((pHigh - pLow) * (mv - vLow)) / (vHigh - vLow);
      return Math.max(0, Math.min(100, Math.round(pct)));
    }
  }
  return 0;
}

const UNIFIED_BATTERY_STATUS_NAMES = Object.freeze({
  0: "Discharging",
  1: "Charging",
  2: "Charging slowly",
  3: "Full",
  4: "Error",
});

export function parseUnifiedBatteryReply(r) {
  const chargingCode = r[2] ?? 0;
  return {
    feature: FEATURES.UNIFIED_BATTERY,
    percent: r[0] ?? 0,
    levelMask: r[1] ?? 0,
    charging: chargingCode === 1 || chargingCode === 2,
    full: chargingCode === 3,
    status: UNIFIED_BATTERY_STATUS_NAMES[chargingCode] ?? `Status ${chargingCode}`,
    externalPower: Boolean(r[3]),
  };
}

export function parseBatteryVoltageReply(r) {
  const voltageMv = ((r[0] ?? 0) << 8) | (r[1] ?? 0);
  const flags = r[2] ?? 0;
  const externalPower = Boolean(flags & 0x80);
  const chargeCode = flags & 0x03;
  const full = externalPower && chargeCode === 0x01;
  const slowCharge = externalPower && Boolean(flags & 0x10);
  const fastCharge = externalPower && Boolean(flags & 0x08);
  const notCharging = externalPower && chargeCode === 0x02;
  const critical = Boolean(flags & 0x20);
  const charging = externalPower && !full && !notCharging;

  let status = "Discharging";
  if (full) status = "Full";
  else if (slowCharge) status = "Charging slowly";
  else if (fastCharge) status = "Fast charging";
  else if (notCharging) status = "Not charging";
  else if (externalPower) status = "Charging";

  return {
    feature: FEATURES.BATTERY_VOLTAGE,
    percent: full ? 100 : voltageMvToPercent(voltageMv),
    voltageMv,
    charging,
    full,
    critical,
    status,
    externalPower,
  };
}

/**
 * Decode an unsolicited HID++ 2.0 device notification (swId === 0) into a typed event object.
 * Returns null for unrecognized or ignorable notifications.
 */
export function decodeDeviceEvent(featureId, eventId, params) {
  if (featureId === null || featureId === undefined) return null;

  if (featureId === FEATURES.ONBOARD_PROFILES) {
    if (eventId === 0) {
      const rawSector = ((params[0] ?? 0) << 8) | (params[1] ?? 0);
      return {
        type: "profileChanged",
        featureId,
        eventId,
        sector: rawSector || null,
        isRom: rawSector >= ROM,
      };
    }
    if (eventId === 1) {
      const dpiIndex = params[0] ?? 0;
      if (dpiIndex > 4) return null;
      return {
        type: "dpiIndexChanged",
        featureId,
        eventId,
        dpiIndex,
      };
    }
    return null;
  }

  if (featureId === FEATURES.UNIFIED_BATTERY && eventId === 0) {
    return {
      type: "batteryChanged",
      featureId,
      eventId,
      battery: parseUnifiedBatteryReply(params),
    };
  }

  if (featureId === FEATURES.BATTERY_VOLTAGE && eventId === 0) {
    return {
      type: "batteryChanged",
      featureId,
      eventId,
      battery: parseBatteryVoltageReply(params),
    };
  }

  if (featureId === FEATURES.WIRELESS_DEVICE_STATUS && eventId === 0) {
    const status = params[0] ?? 0;
    return {
      type: "wirelessStatus",
      featureId,
      eventId,
      status,
      reconnected: status === 0x00,
    };
  }

  return null;
}

export class G502Device {
  constructor(transport, { index = null, protocol = null, reportedName = null } = {}) {
    this.transport = transport;
    this.protocol = protocol;
    this.reportedName = reportedName;
    if (index !== null) {
      this.transport.setDeviceIndex(index);
    }
    this._onboardInfo = null;
    this._zones = null;
    this._ledFeature = undefined;
    this._rgb8071Claimed = false;
    this._startupNvColors = null;
    this._featureTable = null;
    this._dpiCaps = new Map();
    this._lastLod = null;
    this._exclusiveChain = Promise.resolve();
    this._exclusiveDepth = 0;
  }

  static async connect(hidDevice, options = {}) {
    const signal = options.signal ?? null;
    if (signal?.aborted) {
      const err = new Error("Connection cancelled");
      err.name = "AbortError";
      throw err;
    }
    const transport = new HidppTransport(hidDevice, options);
    const onAbort = () => {
      transport.close().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    await transport.open();
    try {
      const probe = await probeDeviceIndex(transport, {
        timeout: options.probeTimeout ?? 350,
        signal,
      });
      const dev = new G502Device(transport, {
        index: probe.index,
        protocol: probe.protocol,
        reportedName: probe.name,
      });
      return dev;
    } catch (err) {
      await transport.close();
      if (signal?.aborted && err?.name !== "AbortError") {
        const abortErr = new Error("Connection cancelled");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      throw err;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  get productId() {
    return this.transport.productId;
  }

  get index() {
    return this.transport.index;
  }

  get wireless() {
    return this.transport.index !== CORDED;
  }

  get modelInfo() {
    return resolveModel(this.productId, this.reportedName);
  }

  get model() {
    return this.modelInfo.name;
  }

  get deviceId() {
    return this.modelInfo.deviceId;
  }

  async close() {
    await this.transport.close();
  }

  /**
   * Re-entrant async exclusive lock so multi-request flash read/write sequences never interleave.
   */
  async withExclusive(fn) {
    if (this._exclusiveDepth > 0) {
      this._exclusiveDepth += 1;
      try {
        return await fn();
      } finally {
        this._exclusiveDepth -= 1;
      }
    }
    let release;
    const prev = this._exclusiveChain;
    const gate = new Promise((r) => {
      release = r;
    });
    this._exclusiveChain = prev.then(() => gate);
    await prev;
    this._exclusiveDepth += 1;
    try {
      return await fn();
    } finally {
      this._exclusiveDepth -= 1;
      release();
    }
  }

  /**
   * Invoke a HID++ feature by 16-bit feature ID with strict engineering/DFU denylist enforcement.
   */
  async call(featureId, fn, params = [], opts = {}) {
    if (isBlockedFeature(featureId)) {
      throw new SafetyBlockedError(featureId);
    }
    const idx = await this.transport.featureIndex(featureId);
    if (idx === null) {
      throw new HidppError(ERR_UNSUPPORTED, featureId, fn, false);
    }
    return this.transport.request(idx, fn, params, opts);
  }

  async hasFeature(featureId) {
    if (isBlockedFeature(featureId)) return false;
    return (await this.transport.featureIndex(featureId)) !== null;
  }

  featureIdForIndex(featureIndex) {
    if (this._featureTable) {
      const found = this._featureTable.find((f) => f.index === featureIndex);
      if (found) return found.id;
    }
    for (const [id, idx] of this.transport._features.entries()) {
      if (idx === featureIndex) return id;
    }
    return null;
  }

  /**
   * Lightweight wireless/wired reachability ping (quiet by default so keepalives don't clutter traces).
   */
  async ping({ timeout = 450, quiet = true } = {}) {
    try {
      const protocol = await this.transport.protocolVersion({ timeout, retries: 0, quiet });
      return { ok: true, protocol, offline: false, error: null };
    } catch (err) {
      return { ok: false, protocol: null, offline: isLinkOfflineError(err), error: err };
    }
  }

  /**
   * Subscribe to unsolicited HID++ notifications decoded into typed events:
   * linkChanged (HID++ 1.0 0x41 / DJ 0x42), profileChanged, dpiIndexChanged, batteryChanged, wirelessStatus.
   */
  onDeviceEvent(listener) {
    return this.transport.onEvent((ev) => {
      if (ev?.kind === "link") {
        listener({
          type: "linkChanged",
          connected: Boolean(ev.connected),
          reason: ev.reason || (ev.connected ? "reconnected" : "link_lost"),
          raw: ev,
        });
        return;
      }
      const featureId = this.featureIdForIndex(ev.featureIndex);
      const decoded = decodeDeviceEvent(featureId, ev.eventId, ev.params);
      if (!decoded) return;
      listener({ ...decoded, raw: ev });
    });
  }

  // ---------------------------------------------------------------- Identity & Diagnostics

  async features(forceRefresh = false) {
    if (this._featureTable && !forceRefresh) return this._featureTable;
    const countReply = await this.call(FEATURES.FEATURE_SET, 0);
    const count = countReply[0];
    const out = [
      {
        index: 0,
        id: FEATURES.ROOT,
        idHex: "0x0000",
        name: "Root",
        flagsByte: 0,
        flags: [],
        version: 0,
        blocked: false,
      },
    ];
    for (let i = 1; i <= count; i++) {
      const r = await this.call(FEATURES.FEATURE_SET, 1, [i]);
      const id = (r[0] << 8) | r[1];
      const flagsByte = r[2];
      const version = r[3];
      const flags = FEATURE_TYPE_FLAGS.filter(([bit]) => flagsByte & bit).map(([, name]) => name);
      if (!isBlockedFeature(id) && !this.transport._features.has(id)) {
        this.transport._features.set(id, i);
      }
      out.push({
        index: i,
        id,
        idHex: "0x" + id.toString(16).toUpperCase().padStart(4, "0"),
        name: FEATURE_NAMES[id] ?? "unknown",
        flagsByte,
        flags,
        version,
        blocked: isBlockedFeature(id),
      });
    }
    this._featureTable = out;
    return out;
  }

  async name() {
    const n = await this.transport.readDeviceName();
    if (n) this.reportedName = n;
    return n ?? this.model;
  }

  async firmware() {
    const info = await this.call(FEATURES.FW_VERSION, 0);
    const count = info[0];
    const entities = [];
    for (let e = 0; e < count; e++) {
      const r = await this.call(FEATURES.FW_VERSION, 1, [e]);
      const typeCode = r[0] & 0x0f;
      const prefix = new TextDecoder("ascii")
        .decode(r.subarray(1, 4))
        .replace(/[\0\s]+$/g, "")
        .trim();
      const major = r[4].toString(16).toUpperCase().padStart(2, "0");
      const minor = r[5].toString(16).toUpperCase().padStart(2, "0");
      const build = ((r[6] << 8) | r[7]).toString(16).toUpperCase().padStart(4, "0");
      const label = `${prefix} ${major}.${minor}.B${build}`.trim();
      const isEmpty = !prefix && major === "00" && minor === "00" && build === "0000";
      entities.push({
        index: e,
        typeCode,
        type: FW_TYPE_NAMES[typeCode] ?? `type${typeCode}`,
        prefix,
        version: `${major}.${minor}`,
        build,
        label,
        active: Boolean(r[8] & 0x01),
        isEmpty,
      });
    }
    return entities;
  }

  // ---------------------------------------------------------------- Onboard Profiles (0x8100)

  async onboardInfo(forceRefresh = false) {
    if (!this._onboardInfo || forceRefresh) {
      const r = await this.call(FEATURES.ONBOARD_PROFILES, 0);
      this._onboardInfo = new OnboardInfo({
        memoryModel: r[0],
        profileFormat: r[1],
        macroFormat: r[2],
        profileCount: r[3],
        romProfileCount: r[4],
        buttonCount: r[5],
        sectorCount: r[6],
        sectorSize: (r[7] << 8) | r[8],
        mechanicalLayout: r[9],
        variousInfo: r[10],
        raw: r.subarray(0, 16),
      });
    }
    return this._onboardInfo;
  }

  async getMode() {
    return (await this.call(FEATURES.ONBOARD_PROFILES, 2))[0];
  }

  async setMode(mode) {
    if (mode !== MODE_ONBOARD && mode !== MODE_HOST) {
      throw new Error("mode must be 1 (onboard) or 2 (host)");
    }
    if (mode === MODE_ONBOARD && this._rgb8071Claimed) {
      await this.setLedSoftwareControl(false);
    }
    await this.call(FEATURES.ONBOARD_PROFILES, 1, [mode]);
  }

  async getCurrentProfile() {
    const r = await this.call(FEATURES.ONBOARD_PROFILES, 4);
    return (r[0] << 8) | r[1];
  }

  async setCurrentProfile(sector) {
    if (this._rgb8071Claimed) {
      await this.setLedSoftwareControl(false);
    }
    await this.call(FEATURES.ONBOARD_PROFILES, 3, [(sector >> 8) & 0xff, sector & 0xff]);
  }

  async getCurrentDpiIndex() {
    return (await this.call(FEATURES.ONBOARD_PROFILES, 11))[0];
  }

  async setCurrentDpiIndex(index) {
    if (!Number.isInteger(index) || index < 0 || index > 4) {
      throw new Error("DPI index must be 0-4");
    }
    await this.call(FEATURES.ONBOARD_PROFILES, 12, [index]);
  }

  async readSector(sector) {
    return this.withExclusive(async () => {
      const size = (await this.onboardInfo()).sectorSize;
      const data = new Uint8Array(size);
      for (let off = 0; off < size; off += 16) {
        // Firmware rejects offsets past sector_size - 16
        const start = Math.min(off, size - 16);
        const r = await this.call(FEATURES.ONBOARD_PROFILES, 5, [
          (sector >> 8) & 0xff,
          sector & 0xff,
          (start >> 8) & 0xff,
          start & 0xff,
        ]);
        data.set(r.subarray(0, 16), start);
      }
      return data;
    });
  }

  async writeSector(sector, rawData, { allowBadCrc = false } = {}) {
    return this.withExclusive(async () => {
      const data = rawData instanceof Uint8Array ? new Uint8Array(rawData) : new Uint8Array(rawData);
      const info = await this.onboardInfo();
      if (!Number.isInteger(sector) || sector < 0 || sector >= ROM || sector >= info.sectorCount) {
        throw new Error(`Sector 0x${Number(sector).toString(16).toUpperCase().padStart(4, "0")} is not writable`);
      }
      if (data.length !== info.sectorSize) {
        throw new Error(`Sector data must be ${info.sectorSize} bytes (got ${data.length})`);
      }
      const sealed = crcOk(data);
      if (!sealed && !allowBadCrc) {
        throw new Error("Refusing to write a sector with a bad CRC-16 checksum");
      }

      const old = await this.readSector(sector);
      try {
        await this._writeVerified(sector, data);
      } catch (err) {
        if (isLinkOfflineError(err)) {
          err.offline = true;
          throw err;
        }
        try {
          await this._writeVerified(sector, old);
        } catch (rollbackErr) {
          const wrapped = new Error(
            `${err.message}. Restoring the old sector contents failed too — restore your session backup JSON.`,
            { cause: isLinkOfflineError(rollbackErr) ? rollbackErr : err }
          );
          if (isLinkOfflineError(rollbackErr)) wrapped.offline = true;
          throw wrapped;
        }
        throw new Error(`${err.message}. Nothing changed: the old contents are back.`, { cause: err });
      }
    });
  }

  async _writeVerified(sector, data) {
    const sealed = crcOk(data);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this._writeOnce(sector, data, sealed);
        break;
      } catch (err) {
        const retryable =
          err instanceof HidppTimeoutError ||
          err instanceof WriteRejectedError ||
          (err instanceof HidppError && err.means(ERR_BUSY));
        if (attempt === 2 || !retryable) {
          throw err;
        }
        await sleep(50);
      }
    }
    const readback = await this.readSector(sector);
    if (!bytesEqual(readback, data)) {
      throw new Error(
        `Read-back verification failed for sector 0x${sector.toString(16).toUpperCase().padStart(4, "0")}`
      );
    }
  }

  async _writeOnce(sector, data, sealed) {
    // fn 6: memoryAddrWrite(sectorHi, sectorLo, offsetHi=0, offsetLo=0, lenHi, lenLo)
    await this.call(
      FEATURES.ONBOARD_PROFILES,
      6,
      [
        (sector >> 8) & 0xff,
        sector & 0xff,
        0x00,
        0x00,
        (data.length >> 8) & 0xff,
        data.length & 0xff,
      ],
      { retries: 0 }
    );
    // fn 7: memoryWrite (16-byte chunks, final partial chunk padded with 0xFF)
    for (let off = 0; off < data.length; off += 16) {
      const chunk = new Uint8Array(16).fill(0xff);
      const slice = data.subarray(off, Math.min(data.length, off + 16));
      chunk.set(slice, 0);
      await this.call(FEATURES.ONBOARD_PROFILES, 7, chunk, { retries: 0 });
    }
    // fn 8: memoryWriteEnd (firmware checks CRC, returns 0x04 HARDWARE_ERROR if mismatch)
    try {
      await this.call(FEATURES.ONBOARD_PROFILES, 8, [], { retries: 0 });
    } catch (err) {
      if (!(err instanceof HidppError) || !err.means(ERR_HARDWARE)) {
        throw err;
      }
      if (sealed) {
        throw new WriteRejectedError(
          `Sector 0x${sector.toString(16).toUpperCase().padStart(4, "0")} arrived damaged at the mouse`
        );
      }
    }
  }

  async userDirectory() {
    return Directory.decode(await this.readSector(0x0000));
  }

  async readDirectory() {
    return (await this.userDirectory()) ?? Directory.decode(await this.readSector(ROM));
  }

  /**
   * Copy factory ROM profiles into user sectors 1..N (sealing CRCs), write directory 0x0000 LAST,
   * and switch active profile to the user copy of the active ROM profile.
   */
  async initUserProfiles() {
    return this.withExclusive(async () => {
      const info = await this.onboardInfo();
      const romDir = Directory.decode(await this.readSector(ROM));
      const romEntries = romDir.entries.slice(0, info.profileCount);

      for (let i = 0; i < romEntries.length; i++) {
        const slotSector = i + 1;
        const romBytes = await this.readSector(romEntries[i].sector);
        await this.writeSector(slotSector, seal(romBytes));
      }

      // If profileCount > romProfileCount, populate extra slots from first ROM profile (disabled)
      const firstRom = romEntries.length > 0 ? await this.readSector(romEntries[0].sector) : null;
      const entries = [];
      for (let i = 0; i < info.profileCount; i++) {
        if (i < romEntries.length) {
          entries.push(new DirEntry(i + 1, romEntries[i].enabled, 0x00));
        } else if (firstRom) {
          await this.writeSector(i + 1, seal(firstRom));
          entries.push(new DirEntry(i + 1, false, 0x00));
        }
      }

      // Write directory LAST so any failure leaves the mouse safely on factory ROM profiles
      const dir = new Directory(entries);
      await this.writeSector(0x0000, dir.encode(info.sectorSize));

      const current = await this.getCurrentProfile();
      for (let i = 0; i < romEntries.length; i++) {
        if (romEntries[i].sector === current) {
          await this.setCurrentProfile(i + 1);
          break;
        }
      }
      return dir;
    });
  }

  async readProfile(sector) {
    const info = await this.onboardInfo();
    const layout8071 = info.profileFormat === 5 || (await this.hasFeature(FEATURES.RGB_EFFECTS));
    return Profile.decode(await this.readSector(sector), {
      layout8071,
      profileFormat: info.profileFormat,
    });
  }

  async writeProfile(sector, profile) {
    await this.writeSector(sector, profile.encode());
  }

  async reloadCurrentProfile(dpiIndex = null) {
    return this.withExclusive(async () => {
      if (this._rgb8071Claimed) {
        await this.setLedSoftwareControl(false);
      }
      const current = await this.getCurrentProfile();
      let targetDpiIndex = dpiIndex;
      if (targetDpiIndex === null || targetDpiIndex === undefined) {
        try {
          targetDpiIndex = await this.getCurrentDpiIndex();
        } catch {
          targetDpiIndex = 0;
        }
      }
      const dir = await this.readDirectory();
      const others = (dir?.entries ?? [])
        .filter((e) => e.sector !== current && e.enabled)
        .map((e) => e.sector);
      if (others.length > 0) {
        await this.setCurrentProfile(others[0]);
        await this.setCurrentProfile(current);
      } else {
        await this.setMode(MODE_HOST);
        await this.setMode(MODE_ONBOARD);
      }
      const profile = await this.readProfile(current);
      const enabledLevels = profile.dpiLevels();
      const enabledSlots = new Set(enabledLevels.map((l) => l.slot));
      if (enabledSlots.has(targetDpiIndex)) {
        await this.setCurrentDpiIndex(targetDpiIndex);
      } else if (enabledSlots.has(profile.defaultDpiIndex)) {
        await this.setCurrentDpiIndex(profile.defaultDpiIndex);
      } else if (enabledLevels.length > 0) {
        await this.setCurrentDpiIndex(enabledLevels[0].slot);
      }
    });
  }

  // ---------------------------------------------------------------- DPI (0x2202 & 0x2201)

  async readDpiInfo(sensor = 0) {
    const valid16 = (v) => (v && v !== 0xffff ? v : 0);
    if (await this.hasFeature(FEATURES.EXTENDED_ADJUSTABLE_DPI)) {
      let capsByte = 0;
      try {
        const caps = await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 1, [sensor]);
        capsByte = caps[2];
        this._dpiCaps.set(sensor, capsByte);
      } catch {
        // tolerate firmware without capabilities bitfield
      }
      const separateY = Boolean(capsByte & 0x01);
      const capsHasLod = Boolean(capsByte & 0x02);

      const readAxisPages = async (direction) => {
        const chunks = [];
        let totalLen = 0;
        for (let page = 0; page < 32; page++) {
          let r;
          try {
            r = await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 2, [sensor, direction, page]);
          } catch (err) {
            if (page > 0 && err instanceof HidppError) break;
            throw err;
          }
          const payload = r.subarray(3, 16); // 13 bytes per page
          chunks.push(new Uint8Array(payload));
          totalLen += payload.length;
          // Concatenate accumulated bytes to check for aligned 0x0000 terminator
          const combined = new Uint8Array(totalLen);
          let off = 0;
          for (const c of chunks) {
            combined.set(c, off);
            off += c.length;
          }
          if (hasDpiTerminator(combined)) break;
        }
        return parseDpiPages2202(chunks);
      };

      const rangeX = await readAxisPages(0);
      const rangeY = separateY ? await readAxisPages(1) : rangeX;

      let dpiX = rangeX.min;
      let defaultX = rangeX.min;
      let dpiY = rangeY.min;
      let defaultY = rangeY.min;
      let lod = 0;

      try {
        const params = await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 5, [sensor]);
        const rawX = valid16((params[1] << 8) | params[2]);
        const rawDefX = valid16((params[3] << 8) | params[4]);
        const rawY = valid16((params[5] << 8) | params[6]);
        const rawDefY = valid16((params[7] << 8) | params[8]);
        defaultX = rawDefX || rawX || rangeX.min;
        dpiX = rawX || defaultX;
        defaultY = rawDefY || rawY || defaultX;
        dpiY = rawY || dpiX;
        lod = params[9] ?? 0;
        this._lastLod = lod;
      } catch {
        // ignore if live readout fails
      }

      const hasLod = capsHasLod && lod > 0;

      return {
        feature: FEATURES.EXTENDED_ADJUSTABLE_DPI,
        featureName: "ExtendedAdjustableDpi (0x2202)",
        capabilitiesByte: capsByte,
        segments: rangeX.segments,
        segmentsY: rangeY.segments,
        min: rangeX.min,
        max: rangeX.max,
        separateY,
        hasLod,
        dpiX,
        defaultX,
        dpiY,
        defaultY,
        lod,
      };
    }

    if (await this.hasFeature(FEATURES.ADJUSTABLE_DPI)) {
      const listReply = await this.call(FEATURES.ADJUSTABLE_DPI, 1, [sensor]);
      const parsed = parseDpiList2201(listReply.subarray(1));
      let dpiX = parsed.min;
      let defaultX = parsed.min;
      try {
        const cur = await this.call(FEATURES.ADJUSTABLE_DPI, 2, [sensor]);
        const rawCur = valid16((cur[1] << 8) | cur[2]);
        const rawDef = valid16((cur[3] << 8) | cur[4]);
        defaultX = rawDef || rawCur || parsed.min;
        dpiX = rawCur || defaultX;
      } catch {
        // ignore
      }
      return {
        feature: FEATURES.ADJUSTABLE_DPI,
        featureName: "AdjustableDpi (0x2201)",
        segments: parsed.segments,
        segmentsY: parsed.segments,
        min: parsed.min,
        max: parsed.max,
        separateY: false,
        hasLod: false,
        dpiX,
        defaultX,
        dpiY: dpiX,
        defaultY: defaultX,
        lod: 0,
      };
    }

    return {
      feature: null,
      featureName: "None",
      segments: [{ min: 100, max: 25600, step: 50 }],
      segmentsY: [{ min: 100, max: 25600, step: 50 }],
      min: 100,
      max: 25600,
      separateY: false,
      hasLod: false,
      dpiX: 800,
      defaultX: 800,
      dpiY: 800,
      defaultY: 800,
      lod: 0,
    };
  }

  async setLiveDpi(dpiX, { dpiY = dpiX, lod = null, sensor = 0 } = {}) {
    if (await this.hasFeature(FEATURES.EXTENDED_ADJUSTABLE_DPI)) {
      let capsByte = this._dpiCaps.get(sensor);
      if (capsByte === undefined) {
        try {
          capsByte = (await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 1, [sensor]))[2];
        } catch {
          capsByte = 0x01;
        }
        this._dpiCaps.set(sensor, capsByte);
      }
      const separateY = Boolean(capsByte & 0x01);
      const hasLod = Boolean(capsByte & 0x02);
      const effectiveY = separateY ? dpiY : 0;

      let effectiveLod = 0;
      if (hasLod) {
        if (lod !== null && lod !== undefined) {
          effectiveLod = lod;
        } else if (this._lastLod !== null && this._lastLod !== 0) {
          effectiveLod = this._lastLod;
        } else {
          try {
            const params = await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 5, [sensor]);
            effectiveLod = params[9] ?? 1;
          } catch {
            effectiveLod = 1;
          }
        }
      }

      await this.call(FEATURES.EXTENDED_ADJUSTABLE_DPI, 6, [
        sensor,
        (dpiX >> 8) & 0xff,
        dpiX & 0xff,
        (effectiveY >> 8) & 0xff,
        effectiveY & 0xff,
        effectiveLod & 0xff,
      ]);
      this._lastLod = effectiveLod;
      return;
    }

    if (await this.hasFeature(FEATURES.ADJUSTABLE_DPI)) {
      await this.call(FEATURES.ADJUSTABLE_DPI, 3, [sensor, (dpiX >> 8) & 0xff, dpiX & 0xff]);
    }
  }

  // ---------------------------------------------------------------- Report Rate (0x8061 & 0x8060)

  async readReportRateInfo() {
    if (await this.hasFeature(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE)) {
      const connType = this.wireless ? 1 : 0;
      let listReply;
      try {
        listReply = await this.call(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, 1);
      } catch {
        listReply = await this.call(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, 0, [connType]);
      }
      const { mask, rates } = parseReportRates8061(listReply);
      let currentHz = 1000;
      let currentIndex = 3;
      try {
        const cur = await this.call(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, 2);
        currentIndex = cur[0];
        currentHz = EXTENDED_RATE_HZ[currentIndex] ?? 1000;
      } catch {
        try {
          const cur = await this.call(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, 2, [connType]);
          currentIndex = cur[0];
          currentHz = EXTENDED_RATE_HZ[currentIndex] ?? 1000;
        } catch {
          // ignore
        }
      }
      const hzList = rates.length > 0 ? rates.map((r) => r.hz) : [125, 250, 500, 1000];
      return {
        feature: FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE,
        featureName: "ExtendedAdjustableReportRate (0x8061)",
        mask,
        rates,
        hzList,
        intervalsMs: hzList.map(hzToIntervalMs).filter((ms) => ms !== null),
        currentHz,
        currentIndex,
      };
    }

    if (await this.hasFeature(FEATURES.ADJUSTABLE_REPORT_RATE)) {
      const mask = (await this.call(FEATURES.ADJUSTABLE_REPORT_RATE, 0))[0];
      const intervalsMs = parseReportIntervals8060(mask);
      const standardIntervals = intervalsMs.filter((ms) => [1, 2, 4, 8].includes(ms));
      const usable = standardIntervals.length > 0 ? standardIntervals : intervalsMs;
      let currentMs = 1;
      try {
        currentMs = (await this.call(FEATURES.ADJUSTABLE_REPORT_RATE, 1))[0] || 1;
      } catch {
        // ignore
      }
      const hzList = usable.map(intervalMsToHz).sort((a, b) => a - b);
      return {
        feature: FEATURES.ADJUSTABLE_REPORT_RATE,
        featureName: "AdjustableReportRate (0x8060)",
        mask,
        rates: hzList.map((hz) => ({ index: hzToExtendedRateIndex(hz), hz, intervalMs: hzToIntervalMs(hz) })),
        hzList,
        intervalsMs: usable,
        currentHz: intervalMsToHz(currentMs),
        currentIntervalMs: currentMs,
      };
    }

    return {
      feature: null,
      featureName: "None",
      mask: 0,
      rates: [125, 250, 500, 1000].map((hz, index) => ({ index, hz, intervalMs: hzToIntervalMs(hz) })),
      hzList: [125, 250, 500, 1000],
      intervalsMs: [1, 2, 4, 8],
      currentHz: 1000,
    };
  }

  async setLiveReportRate(hz) {
    if (await this.hasFeature(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE)) {
      const idx = hzToExtendedRateIndex(hz);
      if (idx < 0) throw new Error(`Unsupported extended report rate ${hz} Hz`);
      await this.call(FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE, 3, [idx]);
      return;
    }
    if (await this.hasFeature(FEATURES.ADJUSTABLE_REPORT_RATE)) {
      const ms = hzToIntervalMs(hz);
      if (!ms) throw new Error(`Unsupported report rate ${hz} Hz`);
      await this.call(FEATURES.ADJUSTABLE_REPORT_RATE, 2, [ms]);
    }
  }

  // ---------------------------------------------------------------- LEDs (0x8070, 0x8071 & 0x1300)

  async ledFeature(forceRefresh = false) {
    if (this._ledFeature !== undefined && !forceRefresh) return this._ledFeature;
    if (await this.hasFeature(FEATURES.COLOR_LED_EFFECTS)) {
      this._ledFeature = FEATURES.COLOR_LED_EFFECTS;
    } else if (await this.hasFeature(FEATURES.RGB_EFFECTS)) {
      this._ledFeature = FEATURES.RGB_EFFECTS;
    } else if (await this.hasFeature(FEATURES.LED_CONTROL)) {
      this._ledFeature = FEATURES.LED_CONTROL;
    } else {
      this._ledFeature = null;
    }
    return this._ledFeature;
  }

  async ledZones(forceRefresh = false) {
    if (this._zones && !forceRefresh) return this._zones;
    this._zones = [];
    const fid = await this.ledFeature(forceRefresh);
    if (!fid) return this._zones;

    if (fid === FEATURES.COLOR_LED_EFFECTS) {
      const info = await this.call(FEATURES.COLOR_LED_EFFECTS, 0);
      const zoneCount = info[0];
      for (let z = 0; z < zoneCount; z++) {
        const zi = await this.call(FEATURES.COLOR_LED_EFFECTS, 1, [z]);
        const location = (zi[1] << 8) | zi[2];
        const effectCount = zi[3];
        const effects = new Map(); // effectId -> zoneEffectIdx
        for (let e = 0; e < effectCount; e++) {
          const ei = await this.call(FEATURES.COLOR_LED_EFFECTS, 2, [z, e]);
          const effectId = (ei[2] << 8) | ei[3];
          effects.set(effectId, e);
        }
        this._zones.push({
          index: z,
          location,
          feature: FEATURES.COLOR_LED_EFFECTS,
          name: LED_LOCATIONS[location] ?? `zone-${location}`,
          label: location === 1 ? "DPI Lights (Primary)" : location === 2 ? "G Logo" : `Zone ${z + 1}`,
          effects,
        });
      }
      return this._zones;
    }

    if (fid === FEATURES.RGB_EFFECTS) {
      const info = await this.call(FEATURES.RGB_EFFECTS, 0, [0xff, 0xff, 0x00]);
      const zoneCount = info[2];
      for (let z = 0; z < zoneCount; z++) {
        const zi = await this.call(FEATURES.RGB_EFFECTS, 0, [z, 0xff, 0x00]);
        const location = (zi[2] << 8) | zi[3];
        const effectCount = zi[4];
        const effects = new Map();
        for (let e = 0; e < effectCount; e++) {
          const ei = await this.call(FEATURES.RGB_EFFECTS, 0, [z, e, 0x00]);
          const effectId = (ei[2] << 8) | ei[3];
          effects.set(effectId, e);
        }
        this._zones.push({
          index: z,
          location,
          feature: FEATURES.RGB_EFFECTS,
          name: LED_LOCATIONS[location] ?? `zone-${location}`,
          label: zoneCount === 1 ? "LIGHTSYNC 8-LED Strip" : LED_LOCATIONS[location] ?? `Zone ${z + 1}`,
          effects,
        });
      }
      return this._zones;
    }

    if (fid === FEATURES.LED_CONTROL) {
      const countReply = await this.call(FEATURES.LED_CONTROL, 0);
      const count = countReply[0];
      for (let i = 0; i < count; i++) {
        const info = await this.call(FEATURES.LED_CONTROL, 1, [i]);
        const ledType = info[1];
        const physicalCount = info[2];
        const caps = (info[3] << 8) | info[4];
        const nvCaps = info[5];
        let ledState = { mode: LED_1300_MODES.ON, brightness: 100, periodMs: 4000 };
        try {
          ledState = await this.readLed1300State(i);
        } catch {
          // keep default state if device declines getLedState
        }
        const effects = new Map();
        if (caps & LED_1300_MODES.OFF) effects.set(LED_1300_MODES.OFF, 0);
        if (caps & LED_1300_MODES.ON) effects.set(LED_1300_MODES.ON, 1);
        if (caps & LED_1300_MODES.BREATHING) effects.set(LED_1300_MODES.BREATHING, 2);
        const label = LED_1300_TYPES[ledType] ?? `LED ${i + 1}`;
        this._zones.push({
          index: i,
          location: ledType,
          ledType,
          physicalCount,
          caps,
          nvCaps,
          state: ledState,
          monochrome: true,
          feature: FEATURES.LED_CONTROL,
          name: ledType === 4 ? "logo" : ledType === 2 ? "dpi" : `led-${i}`,
          label,
          effects,
        });
      }
      return this._zones;
    }

    return this._zones;
  }

  async setLed(zoneIndex, effect, persistence = 0) {
    const zones = await this.ledZones();
    const z = zones[zoneIndex];
    if (!z) throw new Error(`Unknown LED zone ${zoneIndex}`);

    if (z.feature === FEATURES.RGB_EFFECTS) {
      if (!z.effects.has(effect.effect)) {
        throw new Error(`Zone ${zoneIndex} does not support live 0x8071 effect 0x${effect.effect.toString(16)}`);
      }
      if (!this._rgb8071Claimed) {
        await this.setLedSoftwareControl(true);
      }
      const effectIdx = z.effects.get(effect.effect);
      const params = encodeRgb8071LiveParams(effect);
      const payload = new Uint8Array(13);
      payload[0] = z.index & 0xff;
      payload[1] = effectIdx & 0xff;
      payload.set(params, 2);
      payload[12] = 0x01; // Solaar / G HUB 13-byte write marker
      await this.call(FEATURES.RGB_EFFECTS, 1, payload);
      return;
    }

    if (z.feature === FEATURES.COLOR_LED_EFFECTS) {
      if (!z.effects.has(effect.effect)) {
        throw new Error(`Zone ${zoneIndex} does not support effect 0x${effect.effect.toString(16)}`);
      }
      const effectIdx = z.effects.get(effect.effect);
      const params = effect.encode().subarray(1); // 10 parameter bytes
      const payload = new Uint8Array(13);
      payload[0] = zoneIndex & 0xff;
      payload[1] = effectIdx & 0xff;
      payload.set(params, 2);
      if (effect.effect === 0x01) {
        payload[5] = 0x02; // no ramp for live fixed color (matches G HUB & g502-hub)
      }
      payload[12] = persistence & 0xff; // 0 = volatile RAM only
      await this.call(FEATURES.COLOR_LED_EFFECTS, 3, payload);
      return;
    }

    throw new Error(`Unsupported LED feature for zone ${zoneIndex}`);
  }

  async setLedSoftwareControl(on) {
    const fid = await this.ledFeature();
    if (fid === FEATURES.RGB_EFFECTS) {
      const want = Boolean(on);
      if (want === this._rgb8071Claimed) return;
      await this.call(FEATURES.RGB_EFFECTS, 5, want ? RGB8071_SW_ACTIVE : RGB8071_SW_RELEASE);
      this._rgb8071Claimed = want;
      return;
    }
    if (fid === FEATURES.COLOR_LED_EFFECTS) {
      await this.call(FEATURES.COLOR_LED_EFFECTS, 8, on ? [1, 1] : [0, 0]);
    }
  }

  /**
   * Read 0x8071 fn 3 NvConfig startup animation (capability 0x0001).
   * Persisted non-volatile on the mouse; on G502 X PLUS only the On/Off toggle is honored.
   */
  async readStartupEffect8071() {
    if (!(await this.hasFeature(FEATURES.RGB_EFFECTS))) {
      return { supported: false, enabled: false };
    }
    try {
      const r = await this.call(FEATURES.RGB_EFFECTS, 3, [0x00, 0x00, 0x01]);
      if (!r || r.length < 10) return { supported: false, enabled: false };
      this._startupNvColors = new Uint8Array(r.subarray(4, 10));
      return {
        supported: true,
        enabled: r[3] === 0x01,
        rawColors: new Uint8Array(this._startupNvColors),
      };
    } catch {
      return { supported: false, enabled: false };
    }
  }

  async setStartupEffect8071(enabled) {
    if (!(await this.hasFeature(FEATURES.RGB_EFFECTS))) {
      throw new Error("Device does not expose 0x8071 RGB Effects");
    }
    if (!this._startupNvColors) {
      const cur = await this.readStartupEffect8071();
      if (!cur.supported) throw new Error("Startup animation NvConfig is not supported on this firmware");
    }
    const colors = this._startupNvColors ?? new Uint8Array([0xff, 0x00, 0x81, 0x80, 0xaa, 0xff]);
    const payload = [0x01, 0x00, 0x01, enabled ? 0x01 : 0x02, ...colors];
    await this.call(FEATURES.RGB_EFFECTS, 3, payload);
    return { supported: true, enabled: Boolean(enabled) };
  }

  /**
   * Read state of a non-RGB 0x1300 LedControl zone (e.g. G502 Proteus Core).
   */
  async readLed1300State(ledIndex) {
    const r = await this.call(FEATURES.LED_CONTROL, 4, [ledIndex & 0xff]);
    const mode = (r[1] << 8) | r[2];
    if (mode === LED_1300_MODES.BREATHING) {
      const rawBright = (r[3] << 8) | r[4];
      const brightness = rawBright > 100 ? Math.min(100, Math.max(1, Math.round((rawBright / 255) * 100))) : Math.min(100, Math.max(1, rawBright || 100));
      const periodMs = ((r[5] << 8) | r[6]) || 4000;
      const timeout = (r[7] << 8) | r[8];
      return { mode, brightness, periodMs, timeout };
    }
    return { mode: mode || LED_1300_MODES.OFF, brightness: 100, periodMs: 4000, timeout: 300 };
  }

  /**
   * Write state to a non-RGB 0x1300 LedControl zone (G502 Proteus Core).
   * Matches libratbag's hidpp20drv_update_led_1300: briefly takes SW control (fn 3 = 1),
   * sends setLedState (fn 5, long report), and always restores HW control (fn 3 = 0)
   * so hardware DPI/profile indicators keep working.
   */
  async setLed1300State(ledIndex, { mode = LED_1300_MODES.ON, brightness = 100, periodMs = 4000, timeout = 300 } = {}) {
    return this.withExclusive(async () => {
      const zones = await this.ledZones();
      const z = zones.find((item) => item.index === ledIndex && item.feature === FEATURES.LED_CONTROL);
      if (!z) throw new Error(`Unknown 0x1300 LED index ${ledIndex}`);
      if (!(z.caps & mode)) {
        throw new Error(`LED ${ledIndex} does not support mode 0x${mode.toString(16)}`);
      }

      const payload = new Uint8Array(9);
      payload[0] = ledIndex & 0xff;
      payload[1] = (mode >> 8) & 0xff;
      payload[2] = mode & 0xff;
      if (mode === LED_1300_MODES.BREATHING) {
        const bright255 = Math.min(255, Math.max(1, Math.round((Math.min(100, Math.max(1, brightness)) / 100) * 255)));
        const pMs = Math.min(0xffff, Math.max(500, Math.round(periodMs)));
        const t = Math.min(0xffff, Math.max(0, Math.round(timeout)));
        payload[3] = (bright255 >> 8) & 0xff;
        payload[4] = bright255 & 0xff;
        payload[5] = (pMs >> 8) & 0xff;
        payload[6] = pMs & 0xff;
        payload[7] = (t >> 8) & 0xff;
        payload[8] = t & 0xff;
      } else {
        // HIDPP20_LED_SW_CONTROL_LED_INDEX_ALL = 0x00FF (matches libratbag)
        payload[3] = 0x00;
        payload[4] = 0xff;
      }

      let swActive = false;
      try {
        const curSw = await this.call(FEATURES.LED_CONTROL, 2);
        swActive = Boolean(curSw[0]);
      } catch {
        swActive = false;
      }
      if (!swActive) {
        await this.call(FEATURES.LED_CONTROL, 3, [1]);
      }
      try {
        await this.call(FEATURES.LED_CONTROL, 5, payload);
      } finally {
        await this.call(FEATURES.LED_CONTROL, 3, [0]).catch(() => {});
      }

      z.state = {
        mode,
        brightness: Math.min(100, Math.max(1, Math.round(brightness))),
        periodMs: Math.round(periodMs),
        timeout: Math.round(timeout),
      };
      return z.state;
    });
  }

  // ---------------------------------------------------------------- Mode Status (0x8090)

  /**
   * Read persistent device-wide hardware settings exposed via 0x8090 ModeStatus
   * (LIGHTFORCE optical/hybrid switch mode + Gaming Surface Mode on G502 X wireless mice).
   */
  async readModeStatus() {
    if (!(await this.hasFeature(FEATURES.MODE_STATUS))) {
      return {
        supported: false,
        status0: 0,
        status1: 0,
        lightforce: null,
        gamingSurface: null,
        hasLightforce: false,
        hasGamingSurface: false,
      };
    }
    const r = await this.call(FEATURES.MODE_STATUS, 0);
    return decodeModeStatusBytes(r[0] ?? 0, r[1] ?? 0);
  }

  /**
   * Update persistent device-wide 0x8090 ModeStatus bits using the mandatory 4-byte masked write
   * [status0, status1, mask0, mask1], then read back from firmware NVM to confirm.
   */
  async setModeStatus(changes) {
    return this.withExclusive(async () => {
      if (!(await this.hasFeature(FEATURES.MODE_STATUS))) {
        throw new Error("Device does not expose ModeStatus (0x8090)");
      }
      const payload = buildModeStatusPayload(changes);
      await this.call(FEATURES.MODE_STATUS, 1, payload);
      const r = await this.call(FEATURES.MODE_STATUS, 0);
      return decodeModeStatusBytes(r[0] ?? 0, r[1] ?? 0);
    });
  }

  // ---------------------------------------------------------------- Battery (0x1004 & 0x1001)

  async battery() {
    if (await this.hasFeature(FEATURES.UNIFIED_BATTERY)) {
      const r = await this.call(FEATURES.UNIFIED_BATTERY, 1);
      return parseUnifiedBatteryReply(r);
    }
    if (await this.hasFeature(FEATURES.BATTERY_VOLTAGE)) {
      try {
        const r = await this.call(FEATURES.BATTERY_VOLTAGE, 0);
        return parseBatteryVoltageReply(r);
      } catch {
        return null;
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- Full Backup & Restore

  async dumpBackup(onProgress = null) {
    return this.withExclusive(async () => {
      const info = await this.onboardInfo();
      const sectorList = [];
      for (let s = 0; s < info.sectorCount; s++) sectorList.push(s);
      for (let s = ROM; s <= ROM + info.romProfileCount; s++) sectorList.push(s);

      const sectors = new Map();
      for (let i = 0; i < sectorList.length; i++) {
        const s = sectorList[i];
        try {
          sectors.set(s, await this.readSector(s));
        } catch (err) {
          // Tolerate missing optional ROM sectors beyond advertised count
          if (s >= ROM) continue;
          throw err;
        }
        if (onProgress) onProgress(i + 1, sectorList.length, s);
      }

      const [devName, fw, mode, currentProfile] = await Promise.all([
        this.name().catch(() => this.model),
        this.firmware().catch(() => []),
        this.getMode().catch(() => MODE_ONBOARD),
        this.getCurrentProfile().catch(() => 1),
      ]);

      return createBackupDocument({
        name: devName,
        firmware: fw.map((e) => e.label),
        mode,
        currentProfile,
        sectorSize: info.sectorSize,
        sectors,
      });
    });
  }

  async restoreBackup(rawBackupDoc, onProgress = null) {
    return this.withExclusive(async () => {
      const parsed = parseBackupDocument(rawBackupDoc);
      const info = await this.onboardInfo();
      if (parsed.sectorSize !== info.sectorSize) {
        throw new Error(
          `Backup sector size (${parsed.sectorSize} B) does not match this mouse (${info.sectorSize} B)`
        );
      }
      const userSectors = [...parsed.sectors.keys()]
        .filter((s) => s >= 0 && s < info.sectorCount)
        .sort((a, b) => a - b);
      // Directory sector 0x0000 MUST be written LAST
      const writeOrder = [...userSectors.filter((s) => s !== 0), ...(userSectors.includes(0) ? [0] : [])];
      const written = [];

      for (let i = 0; i < writeOrder.length; i++) {
        const sector = writeOrder[i];
        const want = parsed.sectors.get(sector);
        const current = await this.readSector(sector);
        if (!bytesEqual(current, want)) {
          await this.writeSector(sector, want, { allowBadCrc: !crcOk(want) });
          written.push(sector);
        }
        if (onProgress) onProgress(i + 1, writeOrder.length, sector);
      }

      if (written.length > 0 && parsed.currentProfile) {
        try {
          await this.setCurrentProfile(parsed.currentProfile);
        } catch {
          // If backup was blank (ROM fallback), active profile may be a ROM sector
        }
      }
      return written;
    });
  }
}
