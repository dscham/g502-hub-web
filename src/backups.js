/**
 * Local browser Saved Backups & Granular Change Diff / Selective Revert engine.
 *
 * Architecture:
 * - Saved Backups (`g502-hub-web:saved-backups:v2`):
 *     Permanent, full, verbatim `g502-hub` JSON documents (100% compatible with
 *     desktop `g502hub restore FILE`). Captured automatically once on page load
 *     when the mouse's flash differs from the latest stored backup, plus manual
 *     snapshots and imported `.json` files.
 * - Live Changes (`computeDetailedChanges` / `computeSelectiveRevertSectors`):
 *     Computes granular field-level differences between the latest saved backup
 *     for the connected mouse and the mouse's current onboard state so individual
 *     edits, multi-selected edits, or all edits can be reverted cleanly.
 * - Legacy v1 (`g502-hub-web:backups:v1`) auto-migrates cleanly into v2 on read.
 */

import { HERO_POSITIONS, X_POSITIONS, buttonMetaForSlot, resolveModel } from "./constants.js";
import { summarizeMacroSector } from "./macros.js";
import {
  DirEntry,
  Directory,
  Profile,
  bytesEqual,
  bytesToHex,
  crcOk,
  detectFormat10Sector,
  parseBackupDocument,
} from "./onboard.js";

export const LEGACY_V1_STORAGE_KEY = "g502-hub-web:backups:v1";
export const SAVED_BACKUPS_KEY = "g502-hub-web:saved-backups:v2";
export const SETTINGS_STORAGE_KEY = "g502-hub-web:settings:v1";

export const BACKUP_PAGE_SIZES = Object.freeze([5, 10, 20, 50]);
export const DEFAULT_BACKUP_PAGE_SIZE = 10;
export const VALID_TABS = Object.freeze([
  "about",
  "sensitivity",
  "assignments",
  "macros",
  "lighting",
  "profiles",
  "global",
  "changes",
  "backups",
  "diagnostics",
]);
export const VALID_SAVED_SOURCES = Object.freeze(["all", "load", "initial", "manual", "imported", "promoted"]);

function defaultStorage() {
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function loadUserSettings(storage = defaultStorage()) {
  const defaults = {
    autoSave: true,
    soundEnabled: true,
    soundHaptics: true,
    soundConnection: true,
    hideOfflineNav: true,
  };
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      autoSave: typeof parsed?.autoSave === "boolean" ? parsed.autoSave : true,
      soundEnabled: typeof parsed?.soundEnabled === "boolean" ? parsed.soundEnabled : true,
      soundHaptics: typeof parsed?.soundHaptics === "boolean" ? parsed.soundHaptics : true,
      soundConnection: typeof parsed?.soundConnection === "boolean" ? parsed.soundConnection : true,
      hideOfflineNav: typeof parsed?.hideOfflineNav === "boolean" ? parsed.hideOfflineNav : true,
    };
  } catch {
    return defaults;
  }
}

export function saveUserSettings(patch, storage = defaultStorage()) {
  const next = { ...loadUserSettings(storage), ...patch };
  if (!storage) return next;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors (private mode / quota)
  }
  return next;
}

function makeId(prefix, createdAt) {
  const ts = Date.parse(createdAt) || Date.now();
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0");
  return `${prefix}-${ts}-${rand}`;
}

function normalizeSectorKey(key) {
  const num = typeof key === "number" ? key : Number.parseInt(String(key), 16);
  if (!Number.isFinite(num) || num < 0) return String(key);
  return "0x" + num.toString(16).toUpperCase().padStart(4, "0");
}

function normalizeSectorsMap(rawSectors) {
  const out = {};
  if (!rawSectors || typeof rawSectors !== "object") return out;
  for (const [k, hex] of Object.entries(rawSectors)) {
    out[normalizeSectorKey(k)] = String(hex).toLowerCase();
  }
  return out;
}

/**
 * Compare two g502-hub backup documents by their onboard flash sectors.
 * By default ignores transient `current_profile` so cycling profiles on the mouse
 * does not trigger false diffs or redundant page-load backups.
 */
export function backupSectorsEqual(docA, docB, { includeCurrentProfile = false, userSectorsOnly = false } = {}) {
  if (!docA || !docB || !docA.sectors || !docB.sectors) return false;
  const secA = normalizeSectorsMap(docA.sectors);
  const secB = normalizeSectorsMap(docB.sectors);
  const filterKey = (k) => {
    if (!userSectorsOnly) return true;
    const num = Number.parseInt(k, 16);
    return Number.isFinite(num) && num >= 0 && num < 0x0100;
  };
  const keysA = Object.keys(secA).filter(filterKey).sort();
  const keysB = Object.keys(secB).filter(filterKey).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (k !== keysB[i]) return false;
    if (secA[k] !== secB[k]) return false;
  }
  if (includeCurrentProfile) {
    return (docA.current_profile ?? null) === (docB.current_profile ?? null);
  }
  return true;
}

function positionsForDevice(deviceId, deviceName) {
  if (deviceId) {
    const pid = Number.parseInt(String(deviceId).split(":")[1] ?? "", 16);
    if (Number.isFinite(pid)) {
      return resolveModel(pid, deviceName)?.positions ?? HERO_POSITIONS;
    }
  }
  const lower = String(deviceName ?? "").toLowerCase();
  if (lower.includes("g502 x")) return X_POSITIONS;
  return HERO_POSITIONS;
}

function isRgb8071Device(deviceId, deviceName) {
  if (deviceId) {
    const pid = Number.parseInt(String(deviceId).split(":")[1] ?? "", 16);
    if (Number.isFinite(pid) && (pid === 0xc095 || pid === 0x4099)) return true;
  }
  const lower = String(deviceName ?? "").toLowerCase();
  return lower.includes("g502 x plus");
}

function formatTimerSeconds(sec) {
  if (sec === null || sec === undefined || sec === 0xffff) return "Never";
  if (sec % 60 === 0 && sec >= 60) return `${sec / 60} min`;
  return `${sec} s`;
}

function rgbToHex(rgb) {
  return (
    "#" +
    rgb
      .slice(0, 3)
      .map((c) => Math.max(0, Math.min(255, c | 0)).toString(16).padStart(2, "0"))
      .join("")
  );
}

function cloneProfile(p) {
  return p.clone();
}

/**
 * Produce a concise human-readable summary of a g502-hub backup document.
 */
export function summarizeBackupDocument(rawDoc) {
  try {
    const parsed = parseBackupDocument(rawDoc);
    const dirBytes = parsed.sectors.get(0x0000);
    const dir = dirBytes && crcOk(dirBytes) ? Directory.decode(dirBytes) : null;
    const userSectorCount = [...parsed.sectors.keys()].filter((s) => s < 0x0100).length;
    const romSectorCount = [...parsed.sectors.keys()].filter((s) => s >= 0x0100).length;

    let activeSlot = 1;
    let activeSector = parsed.currentProfile ?? 1;
    let enabledCount = null;

    if (dir) {
      enabledCount = dir.entries.filter((e) => e.enabled).length;
      const idx = dir.entries.findIndex((e) => e.sector === activeSector);
      if (idx >= 0) {
        activeSlot = idx + 1;
      } else if (activeSector >= 1 && activeSector <= dir.entries.length) {
        activeSlot = activeSector;
      }
    } else if (activeSector >= 0x0100) {
      activeSlot = activeSector - 0x0100;
    }

    const activeBytes = parsed.sectors.get(activeSector) ?? parsed.sectors.get(1);
    const activeProfile = activeBytes
      ? Profile.decode(activeBytes, { profileFormat: detectFormat10Sector(activeBytes) ? 10 : null })
      : null;
    const dpis = activeProfile ? activeProfile.dpiLevels().map((l) => l.dpi) : [];
    const dpiLabels = activeProfile
      ? activeProfile.dpiLevels().map((l) => (l.dpiY !== l.dpi ? `${l.dpi}×${l.dpiY}` : String(l.dpi)))
      : [];
    const hz = activeProfile ? activeProfile.reportRateHz : null;
    const activeName = activeProfile?.label || `Slot ${activeSlot}`;

    const parts = [];
    if (!dir) {
      parts.push("Factory ROM");
    } else {
      parts.push(`Active: ${activeName}`);
      if (enabledCount !== null) parts.push(`${enabledCount}/${dir.entries.length} enabled`);
    }
    if (hz) parts.push(`${hz} Hz`);
    if (dpiLabels.length > 0) parts.push(`DPI ${dpiLabels.join("/")}`);

    return {
      text: parts.join(" · ") || `${userSectorCount} user + ${romSectorCount} ROM sectors`,
      userSectorCount,
      romSectorCount,
      activeSlot,
      activeSector,
      usingRom: !dir,
      hz,
      dpis,
    };
  } catch {
    return {
      text: "Onboard memory backup",
      userSectorCount: 0,
      romSectorCount: 0,
      activeSlot: 1,
      activeSector: 1,
      usingRom: false,
      hz: null,
      dpis: [],
    };
  }
}

/**
 * Create a fresh g502-hub JSON backup document by patching newly verified written
 * sectors onto an existing baseline backup (zero extra USB reads).
 */
export function buildPatchedBackupDocument(
  baseBackup,
  { updatedSectors = new Map(), currentProfile = null, mode = null, name = null, firmware = null, createdAt = null } = {}
) {
  if (!baseBackup || typeof baseBackup !== "object" || !baseBackup.sectors) {
    throw new Error("Base backup document is required");
  }
  const sectors = normalizeSectorsMap(baseBackup.sectors);
  const entries = updatedSectors instanceof Map ? updatedSectors.entries() : Object.entries(updatedSectors);
  for (const [sectorKey, data] of entries) {
    const sectorNum = typeof sectorKey === "number" ? sectorKey : Number.parseInt(sectorKey, 16);
    if (!Number.isFinite(sectorNum)) continue;
    const key = normalizeSectorKey(sectorNum);
    sectors[key] = typeof data === "string" ? data.toLowerCase() : bytesToHex(data);
  }
  return {
    created: createdAt ?? new Date().toISOString(),
    name: name ?? baseBackup.name,
    firmware: Array.isArray(firmware) ? [...firmware] : Array.isArray(baseBackup.firmware) ? [...baseBackup.firmware] : [],
    mode: mode ?? baseBackup.mode,
    current_profile: currentProfile ?? baseBackup.current_profile,
    sector_size: baseBackup.sector_size,
    sectors,
  };
}

// ---------------------------------------------------------------- Granular Diff & Selective Revert

function applyKnownProfileFields(target, source) {
  target.name = source.name;
  target.reportIntervalMs = source.reportIntervalMs;
  target.angleSnapping = source.angleSnapping;
  target.dimAfterSeconds = source.dimAfterSeconds;
  target.lightsOffAfterSeconds = source.lightsOffAfterSeconds;
  target.defaultDpiIndex = source.defaultDpiIndex;
  target.shiftDpiIndex = source.shiftDpiIndex;
  target.dpi = [...source.dpi];
  if (target.hasSeparateDpiY && source.hasSeparateDpiY && Array.isArray(source.dpiY)) {
    target.dpiY = [...source.dpiY];
  }
  target.color = [...source.color];
  target.buttons = [...source.buttons];
  target.gshift = [...source.gshift];
  target.leds = [...source.leds];
  target.altLeds = [...source.altLeds];
  target.ledFlags = source.ledFlags;
}

function formatDpiVal(v) {
  return v && v !== 0xffff ? `${v} DPI` : "Off";
}

function formatDpiStagePair(x, y, hasSeparateY = false) {
  if (!x || x === 0xffff) return "Off";
  if (hasSeparateY && y && y !== 0xffff && y !== x) return `${x}×${y} DPI`;
  return `${x} DPI`;
}

/**
 * Compute structured, individually-revertible field-level changes from `baselineDoc` to `currentDoc`.
 *
 * Every returned item carries a deterministic `id`, display fields (`scopeLabel`, `category`,
 * `fieldLabel`, `beforeText`, `afterText`, `description`), and the exact revert metadata
 * (`sector`, `slot`, `kind`, `index`) consumed by `computeSelectiveRevertSectors`.
 */
export function computeDetailedChanges(
  baselineDoc,
  currentDoc,
  { deviceId = null, positions = null, profileFormat = null } = {}
) {
  try {
    const a = parseBackupDocument(baselineDoc);
    const b = parseBackupDocument(currentDoc);
    const pos = positions ?? positionsForDevice(deviceId, b.name || a.name);
    const items = [];

    const userKeys = new Set(
      [...a.sectors.keys(), ...b.sectors.keys()].filter((s) => s >= 0 && s < 0x0100)
    );
    let changedSectorCount = 0;
    for (const s of userKeys) {
      const ba = a.sectors.get(s);
      const bb = b.sectors.get(s);
      if (!ba || !bb || !bytesEqual(ba, bb)) {
        changedSectorCount += 1;
      }
    }

    // 1. Directory (0x0000)
    const dirBytesA = a.sectors.get(0x0000);
    const dirBytesB = b.sectors.get(0x0000);
    const dirA = dirBytesA && crcOk(dirBytesA) ? Directory.decode(dirBytesA) : null;
    const dirB = dirBytesB && crcOk(dirBytesB) ? Directory.decode(dirBytesB) : null;

    if (dirBytesA && dirBytesB && !bytesEqual(dirBytesA, dirBytesB)) {
      if (!dirA && dirB) {
        items.push({
          id: "dir:init",
          sector: 0x0000,
          slot: null,
          scopeLabel: "Profile Cycle",
          category: "Cycle",
          fieldLabel: "User Flash Directory",
          beforeText: "Factory ROM",
          afterText: "User Flash Initialized",
          description: "User flash initialized from factory ROM",
          kind: "dir_init",
          index: null,
        });
      } else if (dirA && !dirB) {
        items.push({
          id: "dir:blank",
          sector: 0x0000,
          slot: null,
          scopeLabel: "Profile Cycle",
          category: "Cycle",
          fieldLabel: "User Flash Directory",
          beforeText: "User Flash Active",
          afterText: "Factory ROM (Blank)",
          description: "Directory reverted to blank (factory ROM mode)",
          kind: "dir_blank",
          index: null,
        });
      } else if (dirA && dirB) {
        const maxEntries = Math.max(dirA.entries.length, dirB.entries.length);
        for (let i = 0; i < maxEntries; i++) {
          const ea = dirA.entries[i];
          const eb = dirB.entries[i];
          if (!ea && eb) {
            items.push({
              id: `dir:slot:${i}:added`,
              sector: 0x0000,
              slot: i + 1,
              scopeLabel: "Profile Cycle",
              category: "Cycle",
              fieldLabel: `Slot ${i + 1}`,
              beforeText: "Not in cycle",
              afterText: eb.enabled ? "Added (Enabled)" : "Added (Disabled)",
              description: `Slot ${i + 1} added to profile cycle`,
              kind: "dir_slot_added",
              index: i,
            });
          } else if (ea && !eb) {
            items.push({
              id: `dir:slot:${i}:removed`,
              sector: 0x0000,
              slot: i + 1,
              scopeLabel: "Profile Cycle",
              category: "Cycle",
              fieldLabel: `Slot ${i + 1}`,
              beforeText: ea.enabled ? "Enabled" : "Disabled",
              afterText: "Removed",
              description: `Slot ${i + 1} removed from profile cycle`,
              kind: "dir_slot_removed",
              index: i,
            });
          } else if (ea && eb && ea.enabled !== eb.enabled) {
            items.push({
              id: `dir:slot:${i}:enabled`,
              sector: 0x0000,
              slot: i + 1,
              scopeLabel: "Profile Cycle",
              category: "Cycle",
              fieldLabel: `Slot ${i + 1} Enabled`,
              beforeText: ea.enabled ? "Enabled" : "Disabled",
              afterText: eb.enabled ? "Enabled" : "Disabled",
              description: `Slot ${i + 1} ${eb.enabled ? "enabled" : "disabled"} in profile cycle`,
              kind: "dir_slot_enabled",
              index: i,
            });
          }
        }
        // Detect any extra/sector-pointer/terminator bytes in directory beyond enabled/count changes
        const projectedEntries = dirB.entries.map((eb, i) => {
          const ea = dirA.entries[i];
          return new DirEntry(ea ? ea.sector : eb.sector, eb.enabled, ea ? ea.flag : eb.flag);
        });
        const projectedDir = new Directory(projectedEntries, dirA.terminator, dirA.raw);
        if (!bytesEqual(projectedDir.encode(b.sectorSize), dirBytesB)) {
          items.push({
            id: "dir:raw",
            sector: 0x0000,
            slot: null,
            scopeLabel: "Profile Cycle",
            category: "Flash",
            fieldLabel: "Directory Metadata",
            beforeText: "Backup directory bytes",
            afterText: "Modified",
            description: "Profile directory metadata updated",
            kind: "dir_raw_other",
            index: null,
          });
        }
      }
    }

    // 2. User Profile Sectors (1..N) & Auxiliary / Macro Sectors (N+1..sectorCount-1)
    const dirForSlots = dirB ?? dirA;
    const seenSectors = new Set([0x0000]);
    const slotList = [];
    const macroSectorList = [];
    const fallbackProfileCount = b.sectorSize === 256 ? 3 : 5;
    if (dirForSlots) {
      dirForSlots.entries.forEach((e, i) => {
        if (e.sector > 0 && e.sector < 0x0100 && !seenSectors.has(e.sector)) {
          seenSectors.add(e.sector);
          slotList.push({ slot: i + 1, sector: e.sector });
        }
      });
    }
    for (const sec of [...userKeys].sort((x, y) => x - y)) {
      if (!seenSectors.has(sec)) {
        seenSectors.add(sec);
        if (!dirForSlots && sec <= fallbackProfileCount) {
          slotList.push({ slot: sec, sector: sec });
        } else {
          macroSectorList.push(sec);
        }
      }
    }

    for (const sector of macroSectorList) {
      const rawA = a.sectors.get(sector);
      const rawB = b.sectors.get(sector);
      if (!rawA && !rawB) continue;
      if (rawA && rawB && bytesEqual(rawA, rawB)) continue;
      changedSectorCount += 1;
      const beforeText = summarizeMacroSector(rawA);
      const afterText = summarizeMacroSector(rawB);
      items.push({
        id: `sec:${sector}:macro`,
        sector,
        slot: null,
        scopeLabel: `Macro Sector ${sector}`,
        category: "Macros",
        fieldLabel: "Onboard Macro",
        beforeText,
        afterText,
        description: `Macro Sector ${sector}: ${beforeText} → ${afterText}`,
        kind: "macro_sector",
        index: null,
      });
    }

    for (const { slot, sector } of slotList) {
      const rawA = a.sectors.get(sector);
      const rawB = b.sectors.get(sector);
      if (!rawA || !rawB || bytesEqual(rawA, rawB)) continue;

      const validA = crcOk(rawA);
      const validB = crcOk(rawB);
      const slotTag = `Slot ${slot}`;

      if (!validA && validB) {
        items.push({
          id: `sec:${sector}:init`,
          sector,
          slot,
          scopeLabel: slotTag,
          category: "Profile",
          fieldLabel: "Profile Sector",
          beforeText: "Empty / Erased",
          afterText: "Initialized",
          description: `${slotTag} initialized`,
          kind: "profile_init",
          index: null,
        });
        continue;
      }
      if (validA && !validB) {
        items.push({
          id: `sec:${sector}:cleared`,
          sector,
          slot,
          scopeLabel: slotTag,
          category: "Profile",
          fieldLabel: "Profile Sector",
          beforeText: "Active Profile",
          afterText: "Cleared",
          description: `${slotTag} cleared`,
          kind: "profile_cleared",
          index: null,
        });
        continue;
      }

      const layout8071 = isRgb8071Device(deviceId, b.name || a.name);
      const sectorFmt =
        profileFormat ?? (detectFormat10Sector(rawA) || detectFormat10Sector(rawB) ? 10 : null);
      const pa = Profile.decode(rawA, { layout8071, profileFormat: sectorFmt });
      const pb = Profile.decode(rawB, { layout8071, profileFormat: sectorFmt });
      const scopeLabel = pb.label ? `${slotTag} · ${pb.label}` : pa.label ? `${slotTag} · ${pa.label}` : slotTag;

      if ((pa.name ?? null) !== (pb.name ?? null)) {
        const beforeName = pa.label || `Profile ${slot}`;
        const afterName = pb.label || `Profile ${slot}`;
        items.push({
          id: `sec:${sector}:name`,
          sector,
          slot,
          scopeLabel,
          category: "Profile",
          fieldLabel: "Profile Name",
          beforeText: `"${beforeName}"`,
          afterText: `"${afterName}"`,
          description: `${slotTag} · Name: "${beforeName}" → "${afterName}"`,
          kind: "name",
          index: null,
        });
      }

      if (pa.reportIntervalMs !== pb.reportIntervalMs) {
        items.push({
          id: `sec:${sector}:rate`,
          sector,
          slot,
          scopeLabel,
          category: "Polling",
          fieldLabel: "Polling Rate",
          beforeText: `${pa.reportRateHz} Hz`,
          afterText: `${pb.reportRateHz} Hz`,
          description: `${slotTag} · Polling: ${pa.reportRateHz} Hz → ${pb.reportRateHz} Hz`,
          kind: "report_rate",
          index: null,
        });
      }

      if (pa.angleSnapping !== pb.angleSnapping) {
        const beforeSnap = pa.angleSnapping === 1 ? "On" : "Off";
        const afterSnap = pb.angleSnapping === 1 ? "On" : "Off";
        items.push({
          id: `sec:${sector}:snap`,
          sector,
          slot,
          scopeLabel,
          category: "Sensor",
          fieldLabel: "Angle Snapping",
          beforeText: beforeSnap,
          afterText: afterSnap,
          description: `${slotTag} · Angle snapping: ${beforeSnap} → ${afterSnap}`,
          kind: "angle_snapping",
          index: null,
        });
      }

      if (pa.defaultDpiIndex !== pb.defaultDpiIndex) {
        items.push({
          id: `sec:${sector}:defdpi`,
          sector,
          slot,
          scopeLabel,
          category: "DPI",
          fieldLabel: "Default DPI Stage",
          beforeText: `Stage ${pa.defaultDpiIndex + 1}`,
          afterText: `Stage ${pb.defaultDpiIndex + 1}`,
          description: `${slotTag} · Default DPI: S${pa.defaultDpiIndex + 1} → S${pb.defaultDpiIndex + 1}`,
          kind: "default_dpi",
          index: null,
        });
      }

      if (pa.shiftDpiIndex !== pb.shiftDpiIndex) {
        items.push({
          id: `sec:${sector}:shiftdpi`,
          sector,
          slot,
          scopeLabel,
          category: "DPI",
          fieldLabel: "Sniper Shift Stage",
          beforeText: `Stage ${pa.shiftDpiIndex + 1}`,
          afterText: `Stage ${pb.shiftDpiIndex + 1}`,
          description: `${slotTag} · Sniper Shift: S${pa.shiftDpiIndex + 1} → S${pb.shiftDpiIndex + 1}`,
          kind: "shift_dpi",
          index: null,
        });
      }

      for (let i = 0; i < 5; i++) {
        const da = pa.dpi[i] && pa.dpi[i] !== 0xffff ? pa.dpi[i] : 0;
        const db = pb.dpi[i] && pb.dpi[i] !== 0xffff ? pb.dpi[i] : 0;
        const daY = pa.effectiveDpiY(i);
        const dbY = pb.effectiveDpiY(i);
        if (da !== db || (pa.hasSeparateDpiY && daY !== dbY)) {
          const anySplit = pa.hasSeparateDpiY && ((da && daY !== da) || (db && dbY !== db));
          const shortBefore = da ? (pa.hasSeparateDpiY && daY !== da ? `${da}×${daY}` : String(da)) : "Off";
          const shortAfter = db ? (pb.hasSeparateDpiY && dbY !== db ? `${db}×${dbY}` : String(db)) : "Off";
          items.push({
            id: `sec:${sector}:dpi:${i}`,
            sector,
            slot,
            scopeLabel,
            category: "DPI",
            fieldLabel: anySplit ? `DPI Stage ${i + 1} (X/Y)` : `DPI Stage ${i + 1}`,
            beforeText: formatDpiStagePair(da, daY, pa.hasSeparateDpiY),
            afterText: formatDpiStagePair(db, dbY, pb.hasSeparateDpiY),
            description: `${slotTag} · DPI S${i + 1}: ${shortBefore} → ${shortAfter}`,
            kind: "dpi_stage",
            index: i,
          });
        }
      }

      for (let i = 0; i < 11; i++) {
        const ba = pa.buttons[i];
        const bb = pb.buttons[i];
        if (!bytesEqual(ba.encode(), bb.encode())) {
          const meta = buttonMetaForSlot(i, pos);
          items.push({
            id: `sec:${sector}:btn:${i}`,
            sector,
            slot,
            scopeLabel,
            category: "Button",
            fieldLabel: `${meta.short} (${meta.name})`,
            beforeText: ba.describe(),
            afterText: bb.describe(),
            description: `${slotTag} · ${meta.short}: ${ba.describe()} → ${bb.describe()}`,
            kind: "button",
            index: i,
          });
        }
      }

      for (let i = 0; i < 11; i++) {
        const ba = pa.gshift[i];
        const bb = pb.gshift[i];
        if (!bytesEqual(ba.encode(), bb.encode())) {
          const meta = buttonMetaForSlot(i, pos);
          items.push({
            id: `sec:${sector}:gshift:${i}`,
            sector,
            slot,
            scopeLabel,
            category: "G-Shift",
            fieldLabel: `${meta.short} · G-Shift (${meta.name})`,
            beforeText: ba.describe(),
            afterText: bb.describe(),
            description: `${slotTag} · ${meta.short} (G-Shift): ${ba.describe()} → ${bb.describe()}`,
            kind: "gshift",
            index: i,
          });
        }
      }

      if (layout8071) {
        const activeChanged =
          !bytesEqual(pa.leds[0].encode(), pb.leds[0].encode()) ||
          !bytesEqual(pa.leds[1].encode(), pb.leds[1].encode()) ||
          (pa.ledFlags & 0x01) !== (pb.ledFlags & 0x01);
        if (activeChanged) {
          const la = pa.getActive8071Led();
          const lb = pb.getActive8071Led();
          items.push({
            id: `sec:${sector}:led8071:active`,
            sector,
            slot,
            scopeLabel,
            category: "Lighting",
            fieldLabel: "Active Strip Effect",
            beforeText: la.describe(),
            afterText: lb.describe(),
            description: `${slotTag} · Active LED: ${la.describe()} → ${lb.describe()}`,
            kind: "led_8071_active",
            index: null,
          });
        }

        const inactiveChanged =
          !bytesEqual(pa.altLeds[0].encode(), pb.altLeds[0].encode()) ||
          !bytesEqual(pa.altLeds[1].encode(), pb.altLeds[1].encode()) ||
          (pa.ledFlags & 0x02) !== (pb.ledFlags & 0x02);
        if (inactiveChanged) {
          const la = pa.getInactive8071Led();
          const lb = pb.getInactive8071Led();
          items.push({
            id: `sec:${sector}:led8071:inactive`,
            sector,
            slot,
            scopeLabel,
            category: "Lighting",
            fieldLabel: "Inactivity Effect",
            beforeText: la.describe(),
            afterText: lb.describe(),
            description: `${slotTag} · Inactivity LED: ${la.describe()} → ${lb.describe()}`,
            kind: "led_8071_inactive",
            index: null,
          });
        }
      } else {
        for (let z = 0; z < 2; z++) {
          const la = pa.leds[z];
          const lb = pb.leds[z];
          if (la && lb && !bytesEqual(la.encode(), lb.encode())) {
            const zoneLabel = z === 0 ? "Primary LED" : "Logo LED";
            items.push({
              id: `sec:${sector}:led:${z}`,
              sector,
              slot,
              scopeLabel,
              category: "Lighting",
              fieldLabel: zoneLabel,
              beforeText: la.describe(),
              afterText: lb.describe(),
              description: `${slotTag} · LED ${z === 0 ? "Primary" : "Logo"}: ${la.describe()} → ${lb.describe()}`,
              kind: "led",
              index: z,
            });
          }
        }

        for (let z = 0; z < 2; z++) {
          const la = pa.altLeds[z];
          const lb = pb.altLeds[z];
          if (la && lb && !bytesEqual(la.encode(), lb.encode())) {
            const zoneLabel = z === 0 ? "Primary Alt LED" : "Logo Alt LED";
            items.push({
              id: `sec:${sector}:altled:${z}`,
              sector,
              slot,
              scopeLabel,
              category: "Lighting",
              fieldLabel: zoneLabel,
              beforeText: la.describe(),
              afterText: lb.describe(),
              description: `${slotTag} · ${zoneLabel}: ${la.describe()} → ${lb.describe()}`,
              kind: "alt_led",
              index: z,
            });
          }
        }
      }

      if (pa.dimAfterSeconds !== pb.dimAfterSeconds) {
        const beforeT = formatTimerSeconds(pa.dimAfterSeconds);
        const afterT = formatTimerSeconds(pb.dimAfterSeconds);
        items.push({
          id: `sec:${sector}:dim_after`,
          sector,
          slot,
          scopeLabel,
          category: "Lighting",
          fieldLabel: "Inactivity Dim Timer",
          beforeText: beforeT,
          afterText: afterT,
          description: `${slotTag} · Dim timer: ${beforeT} → ${afterT}`,
          kind: "dim_after",
          index: null,
        });
      }

      if (pa.lightsOffAfterSeconds !== pb.lightsOffAfterSeconds) {
        const beforeT = formatTimerSeconds(pa.lightsOffAfterSeconds);
        const afterT = formatTimerSeconds(pb.lightsOffAfterSeconds);
        items.push({
          id: `sec:${sector}:lights_off`,
          sector,
          slot,
          scopeLabel,
          category: "Lighting",
          fieldLabel: "Lights Off Timer",
          beforeText: beforeT,
          afterText: afterT,
          description: `${slotTag} · Lights off timer: ${beforeT} → ${afterT}`,
          kind: "lights_off",
          index: null,
        });
      }

      const otherLedFlagsChanged = layout8071
        ? (pa.ledFlags & ~0x03) !== (pb.ledFlags & ~0x03)
        : pa.ledFlags !== pb.ledFlags;
      if (otherLedFlagsChanged) {
        items.push({
          id: `sec:${sector}:led_flags`,
          sector,
          slot,
          scopeLabel,
          category: "Lighting",
          fieldLabel: "Lighting Routing Flags",
          beforeText: `0x${pa.ledFlags.toString(16).toUpperCase().padStart(2, "0")}`,
          afterText: `0x${pb.ledFlags.toString(16).toUpperCase().padStart(2, "0")}`,
          description: `${slotTag} · Lighting flags: 0x${pa.ledFlags.toString(16).toUpperCase().padStart(2, "0")} → 0x${pb.ledFlags.toString(16).toUpperCase().padStart(2, "0")}`,
          kind: "led_flags",
          index: null,
        });
      }

      if (pa.color[0] !== pb.color[0] || pa.color[1] !== pb.color[1] || pa.color[2] !== pb.color[2]) {
        const beforeHex = rgbToHex(pa.color);
        const afterHex = rgbToHex(pb.color);
        items.push({
          id: `sec:${sector}:color`,
          sector,
          slot,
          scopeLabel,
          category: "Lighting",
          fieldLabel: "Profile Color",
          beforeText: beforeHex,
          afterText: afterHex,
          description: `${slotTag} · Color: ${beforeHex} → ${afterHex}`,
          kind: "color",
          index: null,
        });
      }

      // Check whether any remaining unparsed/unknown bytes differ in this sector
      const projected = cloneProfile(pa);
      applyKnownProfileFields(projected, pb);
      if (!bytesEqual(projected.encode(), rawB)) {
        items.push({
          id: `sec:${sector}:raw`,
          sector,
          slot,
          scopeLabel,
          category: "Flash",
          fieldLabel: "Other Onboard Bytes",
          beforeText: "Backup bytes",
          afterText: "Modified",
          description: `${slotTag} · Other onboard bytes updated`,
          kind: "raw_sector_other",
          index: null,
        });
      }
    }

    return {
      items,
      changedSectorCount,
      isIdentical: changedSectorCount === 0,
    };
  } catch {
    return { items: [], changedSectorCount: 0, isIdentical: false };
  }
}

/**
 * Produce concise semantic diff lines between two full `g502-hub` backup documents.
 */
export function diffBackupDocuments(beforeDoc, afterDoc, opts = {}) {
  const detailed = computeDetailedChanges(beforeDoc, afterDoc, opts);
  return {
    changes: detailed.items.map((item) => item.description),
    items: detailed.items,
    changedSectorCount: detailed.changedSectorCount,
    isIdentical: detailed.isIdentical,
  };
}

/**
 * Given a baseline backup, the current live backup, and a list of selected change items
 * (from `computeDetailedChanges`), compute the exact minimal set of sectors to write back
 * so ONLY the selected changes revert to baseline while all unselected edits remain intact.
 *
 * Returns `{ sectorsToWrite: Array<{ sector, data, allowBadCrc }>, revertedCount }`
 * ordered with profile sectors FIRST and directory `0x0000` LAST.
 */
export function computeSelectiveRevertSectors(
  baselineDoc,
  currentDoc,
  selectedItems,
  { deviceId = null, profileFormat = null } = {}
) {
  const list = Array.isArray(selectedItems) ? selectedItems : [];
  if (list.length === 0) {
    return { sectorsToWrite: [], revertedCount: 0 };
  }

  const base = parseBackupDocument(baselineDoc);
  const cur = parseBackupDocument(currentDoc);

  // Group selected items by sector
  const bySector = new Map();
  for (const item of list) {
    if (!item || typeof item.sector !== "number") continue;
    if (!bySector.has(item.sector)) bySector.set(item.sector, []);
    bySector.get(item.sector).push(item);
  }

  const profileWrites = [];
  let dirWrite = null;

  for (const [sector, items] of bySector.entries()) {
    const baseBytes = base.sectors.get(sector);
    const curBytes = cur.sectors.get(sector);
    if (!baseBytes || !curBytes) continue;

    if (sector === 0x0000) {
      const hasWholeDir = items.some(
        (it) => it.kind === "dir_init" || it.kind === "dir_blank" || it.kind === "dir_raw_other"
      );
      if (hasWholeDir && items.some((it) => it.kind === "dir_init" || it.kind === "dir_blank")) {
        const out = new Uint8Array(baseBytes);
        if (!bytesEqual(out, curBytes)) {
          dirWrite = { sector: 0x0000, data: out, allowBadCrc: !crcOk(out) };
        }
        continue;
      }

      const baseDir = crcOk(baseBytes) ? Directory.decode(baseBytes) : null;
      const curDir = crcOk(curBytes) ? Directory.decode(curBytes) : null;
      if (!baseDir || !curDir) {
        const out = new Uint8Array(baseBytes);
        if (!bytesEqual(out, curBytes)) {
          dirWrite = { sector: 0x0000, data: out, allowBadCrc: !crcOk(out) };
        }
        continue;
      }

      const nextEntries = hasWholeDir
        ? baseDir.entries.map((e, i) => {
            const curE = curDir.entries[i];
            const revertedThis = items.some((it) => it.kind === "dir_slot_enabled" && it.index === i);
            return new DirEntry(e.sector, !revertedThis && curE ? curE.enabled : e.enabled, e.flag);
          })
        : curDir.entries.map((e) => new DirEntry(e.sector, e.enabled, e.flag));

      if (!hasWholeDir) {
        // Apply per-slot reverts
        const removedIndices = [];
        for (const it of items) {
          if (it.kind === "dir_slot_enabled" && Number.isInteger(it.index)) {
            if (nextEntries[it.index] && baseDir.entries[it.index]) {
              nextEntries[it.index].enabled = baseDir.entries[it.index].enabled;
            }
          } else if (it.kind === "dir_slot_removed" && Number.isInteger(it.index)) {
            if (baseDir.entries[it.index]) {
              nextEntries[it.index] = new DirEntry(
                baseDir.entries[it.index].sector,
                baseDir.entries[it.index].enabled,
                baseDir.entries[it.index].flag
              );
            }
          } else if (it.kind === "dir_slot_added" && Number.isInteger(it.index)) {
            removedIndices.push(it.index);
          }
        }
        if (removedIndices.length > 0) {
          const rmSet = new Set(removedIndices);
          const filtered = nextEntries.filter((e, idx) => e && !rmSet.has(idx));
          nextEntries.length = 0;
          nextEntries.push(...filtered);
        }
      }

      const compactEntries = nextEntries.filter(Boolean);
      if (compactEntries.length > 0 && compactEntries.every((e) => !e.enabled)) {
        throw new Error(
          "At least one profile slot must stay enabled in the cycle — also select another slot or use Revert All."
        );
      }

      const templateDir = hasWholeDir ? baseDir : curDir;
      const out = new Directory(compactEntries, templateDir.terminator, templateDir.raw).encode(cur.sectorSize);
      if (!bytesEqual(out, curBytes)) {
        dirWrite = { sector: 0x0000, data: out, allowBadCrc: false };
      }
      continue;
    }

    // Profile or Macro sector (1..N+)
    if (items.some((it) => it.kind === "profile_init" || it.kind === "profile_cleared" || it.kind === "macro_sector")) {
      const out = new Uint8Array(baseBytes);
      if (!bytesEqual(out, curBytes)) {
        profileWrites.push({ sector, data: out, allowBadCrc: !crcOk(out) });
      }
      continue;
    }

    const layout8071 = isRgb8071Device(deviceId, cur.name || base.name);
    const sectorFmt =
      profileFormat ?? (detectFormat10Sector(baseBytes) || detectFormat10Sector(curBytes) ? 10 : null);
    const baseProfile = Profile.decode(baseBytes, { layout8071, profileFormat: sectorFmt });
    const curProfile = Profile.decode(curBytes, { layout8071, profileFormat: sectorFmt });
    const revertRawOther = items.some((it) => it.kind === "raw_sector_other");

    // Start from baseline raw bytes if reverting unknown bytes (keeping current known fields),
    // otherwise start from current raw bytes (preserving current unknown bytes).
    const target = revertRawOther ? cloneProfile(baseProfile) : cloneProfile(curProfile);
    if (revertRawOther) {
      applyKnownProfileFields(target, curProfile);
    }

    const revertedKinds = new Set(items.map((it) => it.kind));

    for (const it of items) {
      switch (it.kind) {
        case "name":
          target.name = baseProfile.name;
          break;
        case "report_rate":
          target.reportIntervalMs = baseProfile.reportIntervalMs;
          break;
        case "angle_snapping":
          target.angleSnapping = baseProfile.angleSnapping;
          break;
        case "default_dpi":
          target.defaultDpiIndex = baseProfile.defaultDpiIndex;
          break;
        case "shift_dpi":
          target.shiftDpiIndex = baseProfile.shiftDpiIndex;
          break;
        case "dpi_stage":
          if (Number.isInteger(it.index) && it.index >= 0 && it.index < 5) {
            target.dpi[it.index] = baseProfile.dpi[it.index];
            if (target.hasSeparateDpiY && Array.isArray(target.dpiY) && Array.isArray(baseProfile.dpiY)) {
              target.dpiY[it.index] = baseProfile.dpiY[it.index];
            }
          }
          break;
        case "button":
          if (Number.isInteger(it.index) && it.index >= 0 && it.index < 11) {
            target.buttons[it.index] = baseProfile.buttons[it.index];
          }
          break;
        case "gshift":
          if (Number.isInteger(it.index) && it.index >= 0 && it.index < 11) {
            target.gshift[it.index] = baseProfile.gshift[it.index];
          }
          break;
        case "led":
          if (Number.isInteger(it.index) && it.index >= 0 && it.index < 2) {
            target.leds[it.index] = baseProfile.leds[it.index];
          }
          break;
        case "alt_led":
          if (Number.isInteger(it.index) && it.index >= 0 && it.index < 2) {
            target.altLeds[it.index] = baseProfile.altLeds[it.index];
          }
          break;
        case "led_8071_active":
          target.leds[0] = baseProfile.leds[0];
          target.leds[1] = baseProfile.leds[1];
          target.ledFlags = (target.ledFlags & ~0x01) | (baseProfile.ledFlags & 0x01);
          break;
        case "led_8071_inactive":
          target.altLeds[0] = baseProfile.altLeds[0];
          target.altLeds[1] = baseProfile.altLeds[1];
          target.ledFlags = (target.ledFlags & ~0x02) | (baseProfile.ledFlags & 0x02);
          break;
        case "dim_after":
          target.dimAfterSeconds = baseProfile.dimAfterSeconds;
          break;
        case "lights_off":
          target.lightsOffAfterSeconds = baseProfile.lightsOffAfterSeconds;
          break;
        case "led_flags":
          target.ledFlags = baseProfile.ledFlags;
          break;
        case "color":
          target.color = [...baseProfile.color];
          break;
        case "raw_sector_other":
          // already handled by seeding target from baseProfile
          break;
      }
    }

    // Safety invariant: keep defaultDpiIndex and shiftDpiIndex pointing to an enabled DPI stage
    const enabledLevels = target.dpiLevels();
    if (enabledLevels.length === 0) {
      throw new Error(
        `Slot ${items[0]?.slot ?? sector} would have zero enabled DPI stages — also select another DPI stage or use Revert All.`
      );
    }
    const enabledIndices = new Set(enabledLevels.map((l) => l.slot));
    if (!enabledIndices.has(target.defaultDpiIndex) && !revertedKinds.has("default_dpi")) {
      target.defaultDpiIndex = enabledIndices.has(baseProfile.defaultDpiIndex)
        ? baseProfile.defaultDpiIndex
        : enabledLevels[0].slot;
    }
    if (!enabledIndices.has(target.shiftDpiIndex) && !revertedKinds.has("shift_dpi")) {
      target.shiftDpiIndex = enabledIndices.has(baseProfile.shiftDpiIndex)
        ? baseProfile.shiftDpiIndex
        : enabledLevels[0].slot;
    }

    const out = target.encode();
    if (!bytesEqual(out, curBytes)) {
      profileWrites.push({ sector, data: out, allowBadCrc: false });
    }
  }

  profileWrites.sort((a, b) => a.sector - b.sector);
  const sectorsToWrite = dirWrite ? [...profileWrites, dirWrite] : profileWrites;

  return {
    sectorsToWrite,
    revertedCount: list.length,
  };
}

// ---------------------------------------------------------------- Legacy v1 -> v2 Migration

function migrateV1IfNeeded(storage) {
  if (!storage) return;
  let legacyRaw = null;
  try {
    legacyRaw = storage.getItem(LEGACY_V1_STORAGE_KEY);
  } catch {
    return;
  }
  if (!legacyRaw) return;

  try {
    const v1List = JSON.parse(legacyRaw);
    if (!Array.isArray(v1List) || v1List.length === 0) {
      storage.removeItem(LEGACY_V1_STORAGE_KEY);
      return;
    }
    const existingSaved = readSavedBackupsRaw(storage);
    const existingIds = new Set(existingSaved.map((e) => e.id));

    const chronological = [...v1List]
      .filter((x) => x && x.backup && x.backup.sectors)
      .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));

    for (const item of chronological) {
      const isPermanent = Boolean(item.pinned) || item.kind === "initial" || item.kind === "manual" || item.kind === "imported";
      if (!isPermanent) continue;
      const id = item.id || makeId("bk", item.createdAt);
      if (existingIds.has(id)) continue;
      const parsed = parseBackupDocument(item.backup);
      const summary = summarizeBackupDocument(item.backup);
      existingSaved.unshift({
        id,
        createdAt: item.createdAt || item.backup.created || item.backup.created_at || new Date().toISOString(),
        deviceId: item.deviceId || null,
        deviceName: item.deviceName || parsed.name || "Logitech G502",
        source: item.kind === "auto" ? "promoted" : item.kind || "manual",
        name: item.label || "Saved Backup",
        sectorSize: parsed.sectorSize,
        sectorCount: parsed.sectors.size,
        summary: summary.text,
        backup: item.backup,
      });
    }

    writeSavedBackupsRaw(existingSaved, storage);
    storage.removeItem(LEGACY_V1_STORAGE_KEY);
  } catch {
    // leave legacy key intact if malformed
  }
}

// ---------------------------------------------------------------- Saved Backups Store (Full g502-hub JSON)

function readSavedBackupsRaw(storage) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_BACKUPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object" && item.id && item.backup && item.backup.sectors)
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  } catch {
    return [];
  }
}

function writeSavedBackupsRaw(entries, storage) {
  if (!storage) return entries;
  storage.setItem(SAVED_BACKUPS_KEY, JSON.stringify(entries));
  return entries;
}

export function loadSavedBackups(storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  return readSavedBackupsRaw(storage);
}

/**
 * Find the newest saved backup that applies to the connected mouse (used as the
 * baseline for the Changes tab).
 */
export function getLatestBackupForDevice(backups, { deviceId = null, sectorSize = null } = {}) {
  const list = backups ?? [];
  if (list.length === 0) return null;
  if (deviceId) {
    const exact = list.find((e) => e.deviceId === deviceId && (!sectorSize || e.sectorSize === sectorSize));
    if (exact) return exact;
    const unpinnedImport = list.find((e) => !e.deviceId && (!sectorSize || e.sectorSize === sectorSize));
    return unpinnedImport ?? null;
  }
  if (sectorSize) {
    return list.find((e) => e.sectorSize === sectorSize) ?? null;
  }
  return list[0];
}

/**
 * Save a full, self-contained `g502-hub` JSON backup into permanent Saved Backups.
 */
export function saveBackupEntry(
  { backup, deviceId = null, deviceName = null, source = "manual", name = "", dedupeWithLatest = false },
  storage = defaultStorage()
) {
  migrateV1IfNeeded(storage);
  const parsed = parseBackupDocument(backup);
  const normalizedBackup = typeof backup === "string" ? JSON.parse(backup) : backup;
  const createdAt = normalizedBackup.created || normalizedBackup.created_at || new Date().toISOString();
  const existing = readSavedBackupsRaw(storage);

  if (dedupeWithLatest) {
    const latest = getLatestBackupForDevice(existing, { deviceId, sectorSize: parsed.sectorSize });
    if (latest && backupSectorsEqual(latest.backup, normalizedBackup, { includeCurrentProfile: false })) {
      return { entry: latest, entries: existing, deduplicated: true };
    }
  }

  const summary = summarizeBackupDocument(normalizedBackup);
  const defaultName =
    source === "initial"
      ? "Original (Initial)"
      : source === "load"
      ? "Session Load"
      : source === "imported"
      ? "Imported Backup"
      : source === "promoted"
      ? "Saved Backup"
      : "Manual Snapshot";

  const entry = {
    id: makeId("bk", createdAt),
    createdAt,
    deviceId: deviceId || null,
    deviceName: deviceName || parsed.name || "Logitech G502",
    source,
    name: String(name || "").trim() || defaultName,
    sectorSize: parsed.sectorSize,
    sectorCount: parsed.sectors.size,
    summary: summary.text,
    backup: normalizedBackup,
  };

  const next = [entry, ...existing];
  writeSavedBackupsRaw(next, storage);
  return { entry, entries: next, deduplicated: false };
}

export function renameSavedBackup(id, newName, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const trimmed = String(newName ?? "").trim();
  const existing = readSavedBackupsRaw(storage);
  if (!trimmed) return { entry: null, entries: existing };
  let updated = null;
  const next = existing.map((e) => {
    if (e.id !== id) return e;
    updated = { ...e, name: trimmed };
    return updated;
  });
  writeSavedBackupsRaw(next, storage);
  return { entry: updated, entries: next };
}

export function deleteSavedBackup(id, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const next = readSavedBackupsRaw(storage).filter((e) => e.id !== id);
  writeSavedBackupsRaw(next, storage);
  return next;
}

export function deleteSavedBackups(ids, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);
  const existing = readSavedBackupsRaw(storage);
  if (idSet.size === 0) return { entries: existing, removedCount: 0 };
  const next = existing.filter((e) => !idSet.has(e.id));
  writeSavedBackupsRaw(next, storage);
  return { entries: next, removedCount: existing.length - next.length };
}

// ---------------------------------------------------------------- Filtering, Pagination & URL Params

export function filterRecords(entries, { query = "", source = "all", deviceId = null, deviceOnly = false } = {}) {
  const terms = String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return (entries ?? []).filter((entry) => {
    if (deviceOnly && deviceId && entry.deviceId && entry.deviceId !== deviceId) {
      return false;
    }
    if (source && source !== "all") {
      if (source === "load") {
        if (entry.source !== "load" && entry.source !== "initial") return false;
      } else if ((entry.source || "") !== source) {
        return false;
      }
    }
    if (terms.length > 0) {
      const haystack = [
        entry.name,
        entry.label,
        entry.scopeLabel,
        entry.category,
        entry.fieldLabel,
        entry.beforeText,
        entry.afterText,
        entry.description,
        entry.summary,
        entry.deviceName,
        entry.deviceId,
        entry.source,
        entry.createdAt,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      for (const term of terms) {
        if (!haystack.includes(term)) return false;
      }
    }
    return true;
  });
}

export function paginateBackups(entries, { page = 1, pageSize = DEFAULT_BACKUP_PAGE_SIZE } = {}) {
  const list = entries ?? [];
  const validSize = BACKUP_PAGE_SIZES.includes(Number(pageSize)) ? Number(pageSize) : DEFAULT_BACKUP_PAGE_SIZE;
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / validSize));
  const rawPage = Number.parseInt(page, 10);
  const clampedPage = Number.isFinite(rawPage) ? Math.min(totalPages, Math.max(1, rawPage)) : 1;
  const start = (clampedPage - 1) * validSize;
  const items = list.slice(start, start + validSize);
  return {
    items,
    page: clampedPage,
    pageSize: validSize,
    totalItems,
    totalPages,
    from: totalItems === 0 ? 0 : start + 1,
    to: totalItems === 0 ? 0 : start + items.length,
  };
}

export function parseUrlViewParams(search = "") {
  const params = new URLSearchParams(search);
  const rawTab = params.get("tab") || "sensitivity";
  const tab = VALID_TABS.includes(rawTab) ? rawTab : "sensitivity";
  const query = params.get("q") || "";
  const rawSource = params.get("source") || "all";
  const source = VALID_SAVED_SOURCES.includes(rawSource) ? rawSource : "all";
  const rawPage = Number.parseInt(params.get("page") || "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawPer = Number.parseInt(params.get("per") || String(DEFAULT_BACKUP_PAGE_SIZE), 10);
  const pageSize = BACKUP_PAGE_SIZES.includes(rawPer) ? rawPer : DEFAULT_BACKUP_PAGE_SIZE;
  const deviceOnly = params.get("device") === "1";
  return { tab, query, source, page, pageSize, deviceOnly };
}

export function buildUrlViewParams({
  tab = "sensitivity",
  query = "",
  source = "all",
  page = 1,
  pageSize = DEFAULT_BACKUP_PAGE_SIZE,
  deviceOnly = false,
} = {}) {
  const params = new URLSearchParams();
  if (tab && tab !== "sensitivity" && VALID_TABS.includes(tab)) {
    params.set("tab", tab);
  }
  if (tab === "backups" || tab === "changes") {
    const cleanQ = String(query ?? "").trim();
    if (cleanQ) params.set("q", cleanQ);
    if (tab === "backups" && source && source !== "all" && VALID_SAVED_SOURCES.includes(source)) {
      params.set("source", source);
    }
    if (Number.isInteger(page) && page > 1) params.set("page", String(page));
    if (BACKUP_PAGE_SIZES.includes(pageSize) && pageSize !== DEFAULT_BACKUP_PAGE_SIZE) {
      params.set("per", String(pageSize));
    }
    if (tab === "backups" && deviceOnly) params.set("device", "1");
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function estimateBackupStorageBytes(storage = defaultStorage()) {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(SAVED_BACKUPS_KEY);
    return raw ? raw.length * 2 : 0;
  } catch {
    return 0;
  }
}

export function formatByteSize(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
