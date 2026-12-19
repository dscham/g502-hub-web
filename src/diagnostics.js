/**
 * Diagnostic session recorder, driver call tracer & hardware report serializer for G502 Hub Web.
 *
 * Produces a self-contained, local-only JSON report (no personal files or OS keystrokes)
 * capturing hardware identity, HID++ 2.0 features, live sensor/DPI X+Y telemetry, raw onboard
 * & ROM flash sectors, chronological app events, structured driver/UI function call traces
 * (method, sanitized args, duration, result or error + stack), JS errors/warnings, and raw
 * HID++ TX/RX frames so hardware & logic bugs can be reproduced and fixed accurately.
 */

import { Directory, LedEffect, Profile, bytesToHex, crcOk, hexToBytes } from "./onboard.js";

export const DIAGNOSTIC_SCHEMA = "g502-hub-web-diagnostic-v2";
export const MAX_RECORDED_TRACE_FRAMES = 5000;
export const MAX_RECORDED_APP_EVENTS = 2000;
export const MAX_RECORDED_CALLS = 2000;
export const MAX_RECORDED_ERRORS = 500;

const UNTRACED_DEVICE_METHODS = new Set(["call", "onDeviceEvent", "withExclusive"]);
const CALL_TRACED_SYM = Symbol("g502CallTraced");

function formatSectorHexKey(sector) {
  return "0x" + Number(sector).toString(16).toUpperCase().padStart(4, "0");
}

function truncateString(str, maxLen = 500) {
  const s = String(str);
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}… (+${s.length - maxLen} chars)`;
}

/**
 * Safely serialize arbitrary JS/protocol arguments and return values into compact,
 * cycle-safe, bounded JSON-friendly summaries for call traces.
 */
export function summarizeTraceValue(val, _depth = 0, _seen = new WeakSet()) {
  if (val === null || val === undefined) return val ?? null;
  const t = typeof val;
  if (t === "boolean" || t === "number") return Number.isNaN(val) ? "NaN" : val;
  if (t === "string") return truncateString(val, 500);
  if (t === "bigint") return val.toString();
  if (t === "function") return `[Function ${val.name || "anonymous"}]`;
  if (t !== "object") return String(val);

  if (val instanceof Error) {
    const stackLines = typeof val.stack === "string" ? val.stack.split("\n").slice(0, 8).join("\n") : null;
    return {
      _type: "Error",
      name: val.name,
      message: truncateString(val.message || String(val), 400),
      ...(val.code !== undefined ? { code: val.code } : {}),
      ...(val.receiver !== undefined ? { receiver: Boolean(val.receiver) } : {}),
      ...(val.offline !== undefined ? { offline: Boolean(val.offline) } : {}),
      ...(stackLines ? { stack: stackLines } : {}),
    };
  }

  if (val instanceof Uint8Array || ArrayBuffer.isView(val)) {
    const bytes = val instanceof Uint8Array ? val : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    if (bytes.length <= 32) {
      return { _type: "Uint8Array", length: bytes.length, hex: bytesToHex(bytes, " ") };
    }
    return {
      _type: "Uint8Array",
      length: bytes.length,
      crcOk: crcOk(bytes),
      headHex: bytesToHex(bytes.subarray(0, 32), " "),
      tailHex: bytesToHex(bytes.subarray(bytes.length - 8), " "),
    };
  }

  if (val instanceof Profile) {
    return {
      _type: "Profile",
      reportRateHz: val.reportRateHz,
      defaultDpiIndex: val.defaultDpiIndex,
      shiftDpiIndex: val.shiftDpiIndex,
      dpi: [...val.dpi],
      angleSnapping: val.angleSnapping,
      ledFlags: "0x" + (val.ledFlags & 0xff).toString(16).toUpperCase().padStart(2, "0"),
      name: val.name,
    };
  }

  if (val instanceof LedEffect) {
    return {
      _type: "LedEffect",
      describe: val.describe(),
      effect: val.effect,
      color: [...val.color],
      periodMs: val.periodMs,
      brightness: val.brightness,
    };
  }

  if (val instanceof Directory) {
    return {
      _type: "Directory",
      entries: val.entries.map((e) => ({ sector: e.sector, enabled: e.enabled, flag: e.flag })),
    };
  }

  if (_seen.has(val)) return "[Circular]";
  if (_depth >= 4) return `[${val.constructor?.name || "Object"}]`;
  _seen.add(val);

  if (val instanceof Map) {
    const out = { _type: "Map", size: val.size, entries: {} };
    let count = 0;
    for (const [k, v] of val.entries()) {
      if (count >= 32) {
        out.truncated = val.size - count;
        break;
      }
      out.entries[String(k)] = summarizeTraceValue(v, _depth + 1, _seen);
      count += 1;
    }
    return out;
  }

  if (val instanceof Set) {
    const items = [];
    let count = 0;
    for (const v of val.values()) {
      if (count >= 32) {
        items.push(`… (+${val.size - count} more)`);
        break;
      }
      items.push(summarizeTraceValue(v, _depth + 1, _seen));
      count += 1;
    }
    return { _type: "Set", size: val.size, values: items };
  }

  if (Array.isArray(val)) {
    const out = [];
    const limit = Math.min(val.length, 32);
    for (let i = 0; i < limit; i++) {
      out.push(summarizeTraceValue(val[i], _depth + 1, _seen));
    }
    if (val.length > limit) out.push(`… (+${val.length - limit} more)`);
    return out;
  }

  const keys = Object.keys(val);
  const out = {};
  const limit = Math.min(keys.length, 32);
  for (let i = 0; i < limit; i++) {
    const k = keys[i];
    if (k === "raw" && val[k] instanceof Uint8Array) {
      out[k] = summarizeTraceValue(val[k], _depth + 1, _seen);
    } else {
      out[k] = summarizeTraceValue(val[k], _depth + 1, _seen);
    }
  }
  if (keys.length > limit) out._truncatedKeys = keys.length - limit;
  return out;
}

/**
 * Wrap a G502Device instance in a transparent Proxy that records every public driver
 * method invocation (args, duration, return value or thrown error) without altering
 * behavior or swallowing exceptions.
 */
export function wrapDeviceForCallTrace(dev, onCall) {
  if (!dev || typeof dev !== "object" || typeof onCall !== "function") return dev;
  if (dev[CALL_TRACED_SYM]) return dev;
  return new Proxy(dev, {
    get(target, prop, receiver) {
      if (prop === CALL_TRACED_SYM) return true;
      const value = Reflect.get(target, prop, target);
      if (
        typeof prop !== "string" ||
        typeof value !== "function" ||
        prop.startsWith("_") ||
        UNTRACED_DEVICE_METHODS.has(prop)
      ) {
        return value;
      }
      return function tracedDeviceMethod(...args) {
        const isQuietPing = prop === "ping" && Boolean(args[0]?.quiet);
        const startedAt = Date.now();
        const safeEmit = (record) => {
          try {
            onCall(record);
          } catch {
            // Tracing must never break hardware calls
          }
        };
        try {
          const ret = value.apply(target, args);
          if (ret && typeof ret.then === "function") {
            return ret.then(
              (resolved) => {
                if (!(isQuietPing && resolved?.ok)) {
                  safeEmit({
                    ts: startedAt,
                    call: `G502Device.${prop}`,
                    args: args.map((a) => summarizeTraceValue(a)),
                    durationMs: Date.now() - startedAt,
                    ok: true,
                    result: summarizeTraceValue(resolved),
                  });
                }
                return resolved;
              },
              (err) => {
                safeEmit({
                  ts: startedAt,
                  call: `G502Device.${prop}`,
                  args: args.map((a) => summarizeTraceValue(a)),
                  durationMs: Date.now() - startedAt,
                  ok: false,
                  error: summarizeTraceValue(err),
                });
                throw err;
              }
            );
          }
          safeEmit({
            ts: startedAt,
            call: `G502Device.${prop}`,
            args: args.map((a) => summarizeTraceValue(a)),
            durationMs: Date.now() - startedAt,
            ok: true,
            result: summarizeTraceValue(ret),
          });
          return ret;
        } catch (err) {
          safeEmit({
            ts: startedAt,
            call: `G502Device.${prop}`,
            args: args.map((a) => summarizeTraceValue(a)),
            durationMs: Date.now() - startedAt,
            ok: false,
            error: summarizeTraceValue(err),
          });
          throw err;
        }
      };
    },
  });
}

function summarizeProfilesFromSectors(
  sectors,
  { profileCount = 5, directory = null, layout8071 = false, profileFormat = null } = {}
) {
  const summaries = [];
  if (!sectors || typeof sectors !== "object") return summaries;
  for (let slot = 1; slot <= profileCount; slot++) {
    const sectorNum = directory?.entries?.[slot - 1]?.sector ?? slot;
    const key = formatSectorHexKey(sectorNum);
    const hex = sectors[key];
    if (!hex) {
      summaries.push({ slot, sector: key, present: false });
      continue;
    }
    try {
      const raw = hexToBytes(hex);
      const validCrc = crcOk(raw);
      const p = Profile.decode(raw, { layout8071, profileFormat });
      summaries.push({
        slot,
        sector: key,
        present: true,
        byteLength: raw.length,
        crcOk: validCrc,
        reportIntervalMs: p.reportIntervalMs,
        reportRateHz: p.reportRateHz,
        defaultDpiIndex: p.defaultDpiIndex,
        shiftDpiIndex: p.shiftDpiIndex,
        dpi: [...p.dpi],
        ...(p.hasSeparateDpiY && Array.isArray(p.dpiY) ? { dpiY: [...p.dpiY] } : {}),
        angleSnapping: p.angleSnapping,
        dimAfterSeconds: p.dimAfterSeconds,
        lightsOffAfterSeconds: p.lightsOffAfterSeconds,
        headerBytes13to31Hex: bytesToHex(raw.subarray(13, 32), " "),
        ledFlagsHex: "0x" + (p.ledFlags & 0xff).toString(16).toUpperCase().padStart(2, "0"),
        name: p.name,
      });
    } catch (err) {
      summaries.push({ slot, sector: key, present: true, decodeError: err.message });
    }
  }
  return summaries;
}

export function buildHardwareSnapshot({
  capturedAt = new Date().toISOString(),
  firmware = [],
  features = [],
  onboardInfo = null,
  directory = null,
  live = {},
  sectors = {},
  layout8071 = false,
  warning = null,
} = {}) {
  const populatedFw = Array.isArray(firmware) ? firmware.filter((f) => !f.isEmpty) : [];
  const emptyFwCount = Array.isArray(firmware) ? firmware.length - populatedFw.length : 0;

  return {
    capturedAt,
    ...(warning ? { warning } : {}),
    firmware: populatedFw.map((f) => ({
      index: f.index,
      type: f.type,
      prefix: f.prefix,
      version: f.version,
      build: f.build,
      label: f.label,
      active: Boolean(f.active),
    })),
    emptyFirmwareSlotCount: emptyFwCount,
    features: (features || []).map((f) => ({
      index: f.index,
      id: "0x" + Number(f.id).toString(16).toUpperCase().padStart(4, "0"),
      name: f.name,
      version: f.version,
      flags: [...(f.flags || [])],
    })),
    onboardInfo: onboardInfo
      ? {
          rawHex: onboardInfo.raw ? bytesToHex(onboardInfo.raw, " ") : null,
          memoryModel: onboardInfo.memoryModel,
          profileFormat: onboardInfo.profileFormat,
          macroFormat: onboardInfo.macroFormat,
          profileCount: onboardInfo.profileCount,
          romProfileCount: onboardInfo.romProfileCount,
          buttonCount: onboardInfo.buttonCount,
          sectorCount: onboardInfo.sectorCount,
          sectorSize: onboardInfo.sectorSize,
          mechanicalLayout: onboardInfo.mechanicalLayout,
          variousInfo: onboardInfo.variousInfo,
          hasGshift: Boolean(onboardInfo.hasGshift),
          hasDpiShift: Boolean(onboardInfo.hasDpiShift),
          isSupportedFormat: Boolean(onboardInfo.isSupportedFormat),
        }
      : null,
    live: {
      mode: live.mode ?? null,
      usingRom: Boolean(live.usingRom),
      linkLost: Boolean(live.linkLost),
      currentProfileHex:
        Number.isInteger(live.currentProfile) ? formatSectorHexKey(live.currentProfile) : null,
      activeSlot: live.activeSlot ?? null,
      editingSlot: live.editingSlot ?? null,
      activeDpiIndex: live.activeDpiIndex ?? null,
      dpiInfo: live.dpiInfo
        ? {
            feature: live.dpiInfo.feature
              ? "0x" + Number(live.dpiInfo.feature).toString(16).toUpperCase().padStart(4, "0")
              : null,
            featureName: live.dpiInfo.featureName ?? null,
            dpiX: live.dpiInfo.dpiX ?? null,
            dpiY: live.dpiInfo.dpiY ?? null,
            defaultX: live.dpiInfo.defaultX ?? null,
            defaultY: live.dpiInfo.defaultY ?? null,
            separateY: Boolean(live.dpiInfo.separateY),
            lod: live.dpiInfo.lod ?? null,
            hasLod: Boolean(live.dpiInfo.hasLod),
            capabilitiesByte: live.dpiInfo.capabilitiesByte ?? null,
            min: live.dpiInfo.min ?? null,
            max: live.dpiInfo.max ?? null,
            segments: Array.isArray(live.dpiInfo.segments) ? live.dpiInfo.segments.map((s) => ({ ...s })) : [],
          }
        : null,
      rateInfo: live.rateInfo
        ? {
            feature: live.rateInfo.feature
              ? "0x" + Number(live.rateInfo.feature).toString(16).toUpperCase().padStart(4, "0")
              : null,
            featureName: live.rateInfo.featureName ?? null,
            hzList: [...(live.rateInfo.hzList || [])],
            currentHz: live.rateInfo.currentHz ?? null,
          }
        : null,
      battery: live.battery ? { ...live.battery } : null,
      ledFeature: live.ledFeature
        ? "0x" + Number(live.ledFeature).toString(16).toUpperCase().padStart(4, "0")
        : null,
      ledZones: Array.isArray(live.ledZones)
        ? live.ledZones.map((z) => ({
            index: z.index,
            name: z.name ?? z.label ?? null,
            location: z.location ?? z.ledType ?? null,
            effects: z.effects instanceof Map ? Object.fromEntries(z.effects.entries()) : z.effects ?? null,
            state: z.state ? { ...z.state } : null,
          }))
        : [],
      startupEffect8071: live.startupEffect8071 ? { ...live.startupEffect8071 } : null,
      modeStatus: live.modeStatus ? { ...live.modeStatus } : null,
    },
    profileSummaries: summarizeProfilesFromSectors(sectors, {
      profileCount: onboardInfo?.profileCount ?? 5,
      directory,
      layout8071,
      profileFormat: onboardInfo?.profileFormat ?? null,
    }),
    sectors: { ...(sectors || {}) },
  };
}

export function buildDiagnosticReport({
  kind = "snapshot",
  appVersion = "0.0.0",
  startedAt = new Date().toISOString(),
  endedAt = new Date().toISOString(),
  durationMs = 0,
  environment = {},
  device = {},
  beforeSnapshot = null,
  afterSnapshot = null,
  callTrace = [],
  appEvents = [],
  runtimeErrors = [],
  hidppTrace = [],
  truncatedCalls = 0,
  truncatedAppEvents = 0,
  truncatedErrors = 0,
  truncatedTraceFrames = 0,
} = {}) {
  return {
    schema: DIAGNOSTIC_SCHEMA,
    kind, // "trace" | "snapshot"
    appVersion,
    startedAt,
    endedAt,
    durationMs: Math.max(0, Math.round(durationMs)),
    privacyNote:
      "Generated locally by G502 Hub Web. Contains mouse hardware descriptors, flash sector bytes, driver/UI call traces, JS errors/warnings, app activity events, and HID++ frames — no personal files or OS keystrokes.",
    environment: {
      userAgent: environment.userAgent ?? null,
      platform: environment.platform ?? null,
      language: environment.language ?? null,
    },
    device: {
      model: device.model ?? null,
      reportedName: device.reportedName ?? null,
      deviceId: device.deviceId ?? null,
      vendorId: Number.isInteger(device.vendorId)
        ? "0x" + device.vendorId.toString(16).toUpperCase().padStart(4, "0")
        : null,
      productId: Number.isInteger(device.productId)
        ? "0x" + device.productId.toString(16).toUpperCase().padStart(4, "0")
        : null,
      wireless: Boolean(device.wireless),
      deviceIndex: device.deviceIndex ?? null,
      protocol: device.protocol ? `${device.protocol.major}.${device.protocol.minor}` : null,
      simulated: Boolean(device.simulated),
    },
    ...(kind === "trace"
      ? { before: beforeSnapshot, after: afterSnapshot }
      : { snapshot: afterSnapshot ?? beforeSnapshot }),
    summary: {
      callCount: callTrace.length,
      appEventCount: appEvents.length,
      runtimeErrorCount: runtimeErrors.length,
      hidppFrameCount: hidppTrace.length,
      truncatedCalls,
      truncatedAppEvents,
      truncatedErrors,
      truncatedTraceFrames,
    },
    callTrace,
    appEvents,
    runtimeErrors,
    hidppTrace,
  };
}

export function buildDiagnosticFilename(model = "g502", kind = "trace", now = new Date()) {
  const slug = String(model || "g502")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "g502";
  const d = now instanceof Date ? now : new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  const stamp =
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  const prefix = kind === "trace" ? "g502-hub-trace" : "g502-hub-diagnostic";
  return `${prefix}-${slug}-${stamp}.json`;
}

export function formatElapsedDuration(ms) {
  const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
