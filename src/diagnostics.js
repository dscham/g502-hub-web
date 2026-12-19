/**
 * Diagnostic session recorder & hardware report serializer for G502 Hub Web.
 *
 * Produces a self-contained, local-only JSON report (no personal files or OS keystrokes)
 * capturing hardware identity, HID++ 2.0 features, live sensor/DPI X+Y telemetry, raw onboard
 * & ROM flash sectors, chronological app events, and raw HID++ TX/RX frames so hardware bugs
 * on models the maintainer doesn't own can be reproduced and fixed accurately.
 */

import { Profile, bytesToHex, crcOk, hexToBytes } from "./onboard.js";

export const DIAGNOSTIC_SCHEMA = "g502-hub-web-diagnostic-v1";
export const MAX_RECORDED_TRACE_FRAMES = 5000;
export const MAX_RECORDED_APP_EVENTS = 2000;

function formatSectorHexKey(sector) {
  return "0x" + Number(sector).toString(16).toUpperCase().padStart(4, "0");
}

function summarizeProfilesFromSectors(sectors, { profileCount = 5, directory = null, layout8071 = false } = {}) {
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
      const p = Profile.decode(raw, { layout8071 });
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
    },
    profileSummaries: summarizeProfilesFromSectors(sectors, {
      profileCount: onboardInfo?.profileCount ?? 5,
      directory,
      layout8071,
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
  appEvents = [],
  hidppTrace = [],
  truncatedAppEvents = 0,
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
      "Generated locally by G502 Hub Web. Contains mouse hardware descriptors, flash sector bytes, app activity events, and HID++ frames — no personal files or OS keystrokes.",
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
      appEventCount: appEvents.length,
      hidppFrameCount: hidppTrace.length,
      truncatedAppEvents,
      truncatedTraceFrames,
    },
    appEvents,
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
