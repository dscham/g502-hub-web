/**
 * Local browser Saved Backups & Patch-Based Change Log stored in localStorage.
 *
 * Architecture:
 * - Saved Backups (`g502-hub-web:saved-backups:v2`):
 *     Permanent, named, never auto-pruned. Each record holds a full, verbatim
 *     `g502-hub` onboard backup JSON document (100% compatible with desktop
 *     `g502hub restore FILE`).
 * - Change Log (`g502-hub-web:changelog:v2`):
 *     Automatic rolling transaction log (up to 200 entries). Stores one immutable
 *     full-flash anchor snapshot per device + compact anchor-relative byte-run
 *     deltas per change (~100–350 B instead of ~11 KB). Every entry reconstructs
 *     a byte-exact full `g502-hub` backup in O(1) and can be deleted or pruned
 *     in any order without breaking chains.
 * - Legacy v1 (`g502-hub-web:backups:v1`) auto-migrates cleanly into v2 on read.
 */

import { HERO_POSITIONS, X_POSITIONS, buttonMetaForSlot, resolveModel } from "./constants.js";
import {
  Directory,
  Profile,
  bytesEqual,
  bytesToHex,
  crcOk,
  hexToBytes,
  parseBackupDocument,
} from "./onboard.js";

export const LEGACY_V1_STORAGE_KEY = "g502-hub-web:backups:v1";
export const SAVED_BACKUPS_KEY = "g502-hub-web:saved-backups:v2";
export const CHANGELOG_STORAGE_KEY = "g502-hub-web:changelog:v2";
export const SETTINGS_STORAGE_KEY = "g502-hub-web:settings:v1";

export const MAX_CHANGELOG_ENTRIES = 200;
export const BACKUP_PAGE_SIZES = Object.freeze([5, 10, 20, 50]);
export const DEFAULT_BACKUP_PAGE_SIZE = 10;
export const VALID_TABS = Object.freeze(["sensitivity", "assignments", "lighting", "profiles", "backups", "diagnostics"]);
export const VALID_BACKUP_VIEWS = Object.freeze(["saved", "log"]);
export const VALID_SAVED_SOURCES = Object.freeze(["all", "initial", "manual", "promoted", "imported"]);

function defaultStorage() {
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function loadUserSettings(storage = defaultStorage()) {
  const defaults = { autoSave: true };
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      autoSave: typeof parsed?.autoSave === "boolean" ? parsed.autoSave : true,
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

export function backupSectorsEqual(docA, docB) {
  if (!docA || !docB || !docA.sectors || !docB.sectors) return false;
  const secA = normalizeSectorsMap(docA.sectors);
  const secB = normalizeSectorsMap(docB.sectors);
  const keysA = Object.keys(secA).sort();
  const keysB = Object.keys(secB).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (k !== keysB[i]) return false;
    if (secA[k] !== secB[k]) {
      return false;
    }
  }
  return (docA.current_profile ?? null) === (docB.current_profile ?? null);
}

// ---------------------------------------------------------------- Byte-Run Patch Codec

/**
 * Compute minimal contiguous differing byte runs `[[offset, hex], ...]` from `base` to `target`.
 * Adjacent runs separated by <= 4 identical bytes are merged to keep JSON compact.
 */
export function computeByteRuns(baseBytes, targetBytes) {
  if (!baseBytes || baseBytes.length !== targetBytes.length) {
    return [[0, bytesToHex(targetBytes)]];
  }
  const runs = [];
  let i = 0;
  const n = targetBytes.length;
  while (i < n) {
    if (baseBytes[i] === targetBytes[i]) {
      i += 1;
      continue;
    }
    const start = i;
    let end = i + 1;
    while (end < n) {
      if (baseBytes[end] !== targetBytes[end]) {
        end += 1;
        continue;
      }
      // Look ahead up to 4 identical bytes to see if another difference immediately follows
      let nextDiff = -1;
      for (let k = 1; k <= 4 && end + k < n; k++) {
        if (baseBytes[end + k] !== targetBytes[end + k]) {
          nextDiff = end + k;
          break;
        }
      }
      if (nextDiff >= 0) {
        end = nextDiff + 1;
      } else {
        break;
      }
    }
    runs.push([start, bytesToHex(targetBytes.subarray(start, end))]);
    i = end;
  }
  return runs;
}

export function applyByteRuns(baseBytes, runs, expectedLength = null) {
  const out = baseBytes ? new Uint8Array(baseBytes) : new Uint8Array(expectedLength ?? 0);
  for (const [offset, hex] of runs) {
    const patch = hexToBytes(hex);
    if (offset + patch.length > out.length) {
      const grown = new Uint8Array(offset + patch.length);
      grown.set(out, 0);
      grown.set(patch, offset);
      return grown;
    }
    out.set(patch, offset);
  }
  return out;
}

/**
 * Compute an anchor-relative sector delta `{ delta, changedBytes, changedSectors }`
 * between an immutable anchor backup document and a target backup document.
 */
export function computeBackupDelta(anchorBackup, targetBackup) {
  const anchorSectors = normalizeSectorsMap(anchorBackup?.sectors);
  const targetSectors = normalizeSectorsMap(targetBackup?.sectors);
  const delta = {};
  let changedBytes = 0;
  let changedSectors = 0;

  for (const [key, normTarget] of Object.entries(targetSectors)) {
    const baseHex = anchorSectors[key];
    if (baseHex !== undefined && baseHex === normTarget) {
      continue;
    }
    const targetBytes = hexToBytes(normTarget);
    const baseBytes = baseHex !== undefined ? hexToBytes(baseHex) : null;
    const runs = computeByteRuns(baseBytes, targetBytes);
    if (runs.length > 0) {
      delta[key] = runs;
      changedSectors += 1;
      for (const [, runHex] of runs) {
        changedBytes += runHex.length / 2;
      }
    }
  }

  for (const key of Object.keys(anchorSectors)) {
    if (!(key in targetSectors)) {
      delta[key] = null;
      changedSectors += 1;
    }
  }

  return { delta, changedBytes, changedSectors };
}

/**
 * Reconstruct a complete, verbatim `g502-hub` backup JSON document
 * in O(1) from an anchor backup and a change-log patch entry.
 */
export function reconstructBackupFromAnchor(anchorBackup, entry) {
  const sectors = normalizeSectorsMap(anchorBackup?.sectors);
  const delta = entry?.delta ?? {};
  const sectorSize = entry?.sectorSize ?? anchorBackup?.sector_size ?? 255;

  for (const [rawKey, runs] of Object.entries(delta)) {
    const key = normalizeSectorKey(rawKey);
    if (runs === null) {
      delete sectors[key];
      continue;
    }
    const baseBytes = sectors[key] !== undefined ? hexToBytes(sectors[key]) : null;
    const patched = applyByteRuns(baseBytes, runs, sectorSize);
    sectors[key] = bytesToHex(patched);
  }

  return {
    created: entry?.createdAt ?? new Date().toISOString(),
    name: entry?.deviceName ?? anchorBackup?.name ?? "Logitech G502",
    firmware: entry?.firmware ?? anchorBackup?.firmware ?? [],
    mode: entry?.mode ?? anchorBackup?.mode ?? 1,
    current_profile: entry?.currentProfile ?? anchorBackup?.current_profile ?? 1,
    sector_size: sectorSize,
    sectors,
  };
}

// ---------------------------------------------------------------- Summary & Semantic Diff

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
    const activeProfile = activeBytes ? Profile.decode(activeBytes) : null;
    const dpis = activeProfile ? activeProfile.dpiLevels().map((l) => l.dpi) : [];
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
    if (dpis.length > 0) parts.push(`DPI ${dpis.join("/")}`);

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
 * Compute a concise human-readable semantic diff between two full `g502-hub` backup documents.
 */
export function diffBackupDocuments(beforeDoc, afterDoc, { deviceId = null, positions = null } = {}) {
  try {
    const a = parseBackupDocument(beforeDoc);
    const b = parseBackupDocument(afterDoc);
    const pos = positions ?? positionsForDevice(deviceId, b.name || a.name);
    const changes = [];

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

    const dirBytesA = a.sectors.get(0x0000);
    const dirBytesB = b.sectors.get(0x0000);
    const dirA = dirBytesA && crcOk(dirBytesA) ? Directory.decode(dirBytesA) : null;
    const dirB = dirBytesB && crcOk(dirBytesB) ? Directory.decode(dirBytesB) : null;

    if (!dirA && dirB) {
      changes.push("User flash initialized from factory ROM");
    } else if (dirA && !dirB) {
      changes.push("Directory reverted to blank (factory ROM mode)");
    } else if (dirA && dirB) {
      const maxEntries = Math.max(dirA.entries.length, dirB.entries.length);
      for (let i = 0; i < maxEntries; i++) {
        const ea = dirA.entries[i];
        const eb = dirB.entries[i];
        if (!ea && eb) {
          changes.push(`Slot ${i + 1} added to profile cycle`);
        } else if (ea && !eb) {
          changes.push(`Slot ${i + 1} removed from profile cycle`);
        } else if (ea && eb && ea.enabled !== eb.enabled) {
          changes.push(`Slot ${i + 1} ${eb.enabled ? "enabled" : "disabled"} in profile cycle`);
        }
      }
    }

    const dirForSlots = dirB ?? dirA;
    const slotList = dirForSlots
      ? dirForSlots.entries.map((e, i) => ({ slot: i + 1, sector: e.sector }))
      : [1, 2, 3, 4, 5].map((s) => ({ slot: s, sector: s }));

    for (const { slot, sector } of slotList) {
      const rawA = a.sectors.get(sector);
      const rawB = b.sectors.get(sector);
      if (!rawA || !rawB || bytesEqual(rawA, rawB)) continue;

      const validA = crcOk(rawA);
      const validB = crcOk(rawB);
      if (!validA && validB) {
        changes.push(`Slot ${slot} initialized`);
        continue;
      }
      if (validA && !validB) {
        changes.push(`Slot ${slot} cleared`);
        continue;
      }

      const pa = Profile.decode(rawA);
      const pb = Profile.decode(rawB);
      const slotTag = `Slot ${slot}`;
      const beforeCount = changes.length;

      if ((pa.label ?? "") !== (pb.label ?? "")) {
        changes.push(`${slotTag} · Name: "${pa.label || `Profile ${slot}`}" → "${pb.label || `Profile ${slot}`}"`);
      }
      if (pa.reportIntervalMs !== pb.reportIntervalMs) {
        changes.push(`${slotTag} · Polling: ${pa.reportRateHz} Hz → ${pb.reportRateHz} Hz`);
      }
      if (pa.angleSnapping !== pb.angleSnapping) {
        changes.push(`${slotTag} · Angle snapping: ${pa.angleSnapping === 1 ? "On" : "Off"} → ${pb.angleSnapping === 1 ? "On" : "Off"}`);
      }
      if (pa.defaultDpiIndex !== pb.defaultDpiIndex) {
        changes.push(`${slotTag} · Default DPI: S${pa.defaultDpiIndex + 1} → S${pb.defaultDpiIndex + 1}`);
      }
      if (pa.shiftDpiIndex !== pb.shiftDpiIndex) {
        changes.push(`${slotTag} · Sniper Shift: S${pa.shiftDpiIndex + 1} → S${pb.shiftDpiIndex + 1}`);
      }
      for (let i = 0; i < 5; i++) {
        const da = pa.dpi[i] && pa.dpi[i] !== 0xffff ? pa.dpi[i] : 0;
        const db = pb.dpi[i] && pb.dpi[i] !== 0xffff ? pb.dpi[i] : 0;
        if (da !== db) {
          changes.push(`${slotTag} · DPI S${i + 1}: ${da || "Off"} → ${db || "Off"}`);
        }
      }
      for (let i = 0; i < 11; i++) {
        const ba = pa.buttons[i];
        const bb = pb.buttons[i];
        if (!bytesEqual(ba.encode(), bb.encode())) {
          const meta = buttonMetaForSlot(i, pos);
          changes.push(`${slotTag} · ${meta.short}: ${ba.describe()} → ${bb.describe()}`);
        }
      }
      for (let i = 0; i < 11; i++) {
        const ba = pa.gshift[i];
        const bb = pb.gshift[i];
        if (!bytesEqual(ba.encode(), bb.encode())) {
          const meta = buttonMetaForSlot(i, pos);
          changes.push(`${slotTag} · ${meta.short} (G-Shift): ${ba.describe()} → ${bb.describe()}`);
        }
      }
      for (let z = 0; z < 2; z++) {
        const la = pa.leds[z];
        const lb = pb.leds[z];
        if (la && lb && !bytesEqual(la.encode(), lb.encode())) {
          changes.push(`${slotTag} · LED ${z === 0 ? "Primary" : "Logo"}: ${la.describe()} → ${lb.describe()}`);
        }
      }
      if (changes.length === beforeCount) {
        changes.push(`${slotTag} · Onboard sector updated`);
      }
    }

    if (changes.length === 0 && a.currentProfile !== b.currentProfile) {
      const fmtSlot = (sec) => (sec >= 0x0100 ? `ROM ${sec - 0x0100}` : `Slot ${sec}`);
      changes.push(`Active profile: ${fmtSlot(a.currentProfile)} → ${fmtSlot(b.currentProfile)}`);
    }

    return {
      changes,
      changedSectorCount,
      isIdentical: changedSectorCount === 0 && a.currentProfile === b.currentProfile,
    };
  } catch {
    return { changes: [], changedSectorCount: 0, isIdentical: false };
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
    const existingLog = readChangeLogRaw(storage);

    // Process oldest -> newest so diffs & anchors build cleanly
    const chronological = [...v1List]
      .filter((x) => x && x.backup && x.backup.sectors)
      .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));

    const prevDocByDevice = new Map();
    for (const item of chronological) {
      const devKey = `${item.deviceId || "unknown"}:${item.sectorSize || item.backup.sector_size || 255}`;
      const isPermanent = Boolean(item.pinned) || item.kind === "initial" || item.kind === "manual" || item.kind === "imported";
      if (isPermanent) {
        const parsed = parseBackupDocument(item.backup);
        const summary = summarizeBackupDocument(item.backup);
        existingSaved.unshift({
          id: item.id || makeId("bk", item.createdAt),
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
      } else {
        const prevDoc = prevDocByDevice.get(devKey) ?? item.backup;
        appendLogEntryToStore(existingLog, {
          beforeDoc: prevDoc,
          afterDoc: item.backup,
          deviceId: item.deviceId || null,
          deviceName: item.deviceName || item.backup.name || "Logitech G502",
          label: item.label || "Auto update",
          createdAt: item.createdAt || item.backup.created || item.backup.created_at,
          dedupeWithLatest: false,
        });
      }
      prevDocByDevice.set(devKey, item.backup);
    }

    writeSavedBackupsRaw(existingSaved, storage);
    writeChangeLogRaw(existingLog, storage);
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
    const latest = existing.find((e) => !deviceId || !e.deviceId || e.deviceId === deviceId);
    if (latest && backupSectorsEqual(latest.backup, normalizedBackup)) {
      return { entry: latest, entries: existing, deduplicated: true };
    }
  }

  const summary = summarizeBackupDocument(normalizedBackup);
  const defaultName =
    source === "initial"
      ? "Original (Pre-Edit)"
      : source === "promoted"
      ? "Saved from Change Log"
      : source === "imported"
      ? "Imported Backup"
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
  // If localStorage is full, prune Change Log entries first to make room for permanent backups
  try {
    writeSavedBackupsRaw(next, storage);
  } catch (err) {
    const logStore = readChangeLogRaw(storage);
    let freed = false;
    while (logStore.entries.length > 0) {
      logStore.entries.pop();
      gcUnusedAnchors(logStore);
      writeChangeLogRaw(logStore, storage);
      try {
        writeSavedBackupsRaw(next, storage);
        freed = true;
        break;
      } catch {
        // continue freeing log entries
      }
    }
    if (!freed) throw err;
  }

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

// ---------------------------------------------------------------- Patch-Based Change Log Store

function emptyChangeLogStore() {
  return { version: 2, anchors: {}, entries: [] };
}

function readChangeLogRaw(storage) {
  if (!storage) return emptyChangeLogStore();
  try {
    const raw = storage.getItem(CHANGELOG_STORAGE_KEY);
    if (!raw) return emptyChangeLogStore();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyChangeLogStore();
    const anchors = parsed.anchors && typeof parsed.anchors === "object" ? parsed.anchors : {};
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries
          .filter((e) => e && typeof e === "object" && e.id && e.anchorId && anchors[e.anchorId])
          .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      : [];
    return { version: 2, anchors, entries };
  } catch {
    return emptyChangeLogStore();
  }
}

function gcUnusedAnchors(store) {
  const used = new Set(store.entries.map((e) => e.anchorId));
  for (const anchorId of Object.keys(store.anchors)) {
    if (!used.has(anchorId)) {
      delete store.anchors[anchorId];
    }
  }
}

function writeChangeLogRaw(store, storage) {
  if (!storage) return { store, evictedCount: 0 };
  let evictedCount = 0;

  while (store.entries.length > MAX_CHANGELOG_ENTRIES) {
    store.entries.pop();
    evictedCount += 1;
  }
  gcUnusedAnchors(store);

  while (true) {
    try {
      storage.setItem(CHANGELOG_STORAGE_KEY, JSON.stringify(store));
      return { store, evictedCount };
    } catch (err) {
      if (store.entries.length <= 1) {
        throw err;
      }
      store.entries.pop();
      evictedCount += 1;
      gcUnusedAnchors(store);
    }
  }
}

function findOrCreateAnchor(store, baseDoc, { deviceId, deviceName, sectorSize }) {
  for (const anchor of Object.values(store.anchors)) {
    const sameDev = (anchor.deviceId || null) === (deviceId || null);
    const sameSize = anchor.sectorSize === sectorSize;
    const sameName = anchor.deviceName === (deviceName || baseDoc.name);
    if ((deviceId ? sameDev : sameName) && sameSize) {
      return anchor;
    }
  }
  const createdAt = baseDoc.created || baseDoc.created_at || new Date().toISOString();
  const anchor = {
    id: makeId("anc", createdAt),
    createdAt,
    deviceId: deviceId || null,
    deviceName: deviceName || baseDoc.name || "Logitech G502",
    sectorSize,
    backup: baseDoc,
  };
  store.anchors[anchor.id] = anchor;
  return anchor;
}

function appendLogEntryToStore(
  store,
  { beforeDoc, afterDoc, deviceId = null, deviceName = null, label = "", createdAt = null, dedupeWithLatest = true }
) {
  const parsedAfter = parseBackupDocument(afterDoc);
  const normAfter = typeof afterDoc === "string" ? JSON.parse(afterDoc) : afterDoc;
  const normBefore = beforeDoc ? (typeof beforeDoc === "string" ? JSON.parse(beforeDoc) : beforeDoc) : normAfter;

  if (dedupeWithLatest && store.entries.length > 0) {
    const latest = store.entries.find((e) => !deviceId || !e.deviceId || e.deviceId === deviceId);
    if (latest) {
      const latestAnchor = store.anchors[latest.anchorId];
      if (latestAnchor) {
        const latestFull = reconstructBackupFromAnchor(latestAnchor.backup, latest);
        if (backupSectorsEqual(latestFull, normAfter)) {
          return { entry: latest, deduplicated: true };
        }
      }
    }
  }

  const anchor = findOrCreateAnchor(store, normBefore, {
    deviceId,
    deviceName: deviceName || parsedAfter.name,
    sectorSize: parsedAfter.sectorSize,
  });

  const { delta, changedBytes, changedSectors } = computeBackupDelta(anchor.backup, normAfter);
  const diff = diffBackupDocuments(normBefore, normAfter, { deviceId });
  const summary = summarizeBackupDocument(normAfter);
  const ts = createdAt || normAfter.created || normAfter.created_at || new Date().toISOString();

  const entry = {
    id: makeId("tx", ts),
    createdAt: ts,
    anchorId: anchor.id,
    deviceId: deviceId || null,
    deviceName: deviceName || parsedAfter.name || "Logitech G502",
    label: String(label || "").trim() || diff.changes[0] || "Onboard profile update",
    changes: diff.changes,
    summary: summary.text,
    currentProfile: parsedAfter.currentProfile ?? 1,
    mode: parsedAfter.mode ?? 1,
    firmware: Array.isArray(normAfter.firmware) ? normAfter.firmware : [],
    sectorSize: parsedAfter.sectorSize,
    sectorCount: parsedAfter.sectors.size,
    changedBytes,
    changedSectors,
    delta,
  };

  store.entries.unshift(entry);
  return { entry, deduplicated: false };
}

export function loadChangeLog(storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  return readChangeLogRaw(storage);
}

export function appendChangeLogEntry(options, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const store = readChangeLogRaw(storage);
  const { entry, deduplicated } = appendLogEntryToStore(store, options);
  if (deduplicated) {
    return { entry, entries: store.entries, anchors: store.anchors, deduplicated: true, evictedCount: 0 };
  }
  const { store: persisted, evictedCount } = writeChangeLogRaw(store, storage);
  return {
    entry,
    entries: persisted.entries,
    anchors: persisted.anchors,
    deduplicated: false,
    evictedCount,
  };
}

export function reconstructChangeLogBackup(entryId, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const store = readChangeLogRaw(storage);
  const entry = store.entries.find((e) => e.id === entryId);
  if (!entry) return null;
  const anchor = store.anchors[entry.anchorId];
  if (!anchor) return null;
  return {
    entry,
    backup: reconstructBackupFromAnchor(anchor.backup, entry),
  };
}

/**
 * Promote a Change Log patch entry into a permanent, full `g502-hub` Saved Backup.
 */
export function promoteChangeLogToBackup(entryId, { name = "" } = {}, storage = defaultStorage()) {
  const reconstructed = reconstructChangeLogBackup(entryId, storage);
  if (!reconstructed) {
    throw new Error("Change log entry not found");
  }
  const { entry, backup } = reconstructed;
  return saveBackupEntry(
    {
      backup,
      deviceId: entry.deviceId,
      deviceName: entry.deviceName,
      source: "promoted",
      name: String(name || "").trim() || entry.label,
      dedupeWithLatest: false,
    },
    storage
  );
}

export function deleteChangeLogEntry(id, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const store = readChangeLogRaw(storage);
  store.entries = store.entries.filter((e) => e.id !== id);
  const { store: persisted } = writeChangeLogRaw(store, storage);
  return persisted.entries;
}

export function deleteChangeLogEntries(ids, storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);
  const store = readChangeLogRaw(storage);
  if (idSet.size === 0) return { entries: store.entries, removedCount: 0 };
  const before = store.entries.length;
  store.entries = store.entries.filter((e) => !idSet.has(e.id));
  const { store: persisted } = writeChangeLogRaw(store, storage);
  return { entries: persisted.entries, removedCount: before - persisted.entries.length };
}

export function clearChangeLog(storage = defaultStorage()) {
  migrateV1IfNeeded(storage);
  const store = readChangeLogRaw(storage);
  const removedCount = store.entries.length;
  const cleared = emptyChangeLogStore();
  writeChangeLogRaw(cleared, storage);
  return { entries: [], removedCount };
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
      if ((entry.source || "") !== source) return false;
    }
    if (terms.length > 0) {
      const haystack = [
        entry.name,
        entry.label,
        ...(Array.isArray(entry.changes) ? entry.changes : []),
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
  const rawView = params.get("view") || "saved";
  const view = VALID_BACKUP_VIEWS.includes(rawView) ? rawView : "saved";
  const query = params.get("q") || "";
  const rawSource = params.get("source") || "all";
  const source = VALID_SAVED_SOURCES.includes(rawSource) ? rawSource : "all";
  const rawPage = Number.parseInt(params.get("page") || "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawPer = Number.parseInt(params.get("per") || String(DEFAULT_BACKUP_PAGE_SIZE), 10);
  const pageSize = BACKUP_PAGE_SIZES.includes(rawPer) ? rawPer : DEFAULT_BACKUP_PAGE_SIZE;
  const deviceOnly = params.get("device") === "1";
  return { tab, view, query, source, page, pageSize, deviceOnly };
}

export function buildUrlViewParams({
  tab = "sensitivity",
  view = "saved",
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
  if (tab === "backups") {
    if (view && view !== "saved" && VALID_BACKUP_VIEWS.includes(view)) {
      params.set("view", view);
    }
    const cleanQ = String(query ?? "").trim();
    if (cleanQ) params.set("q", cleanQ);
    if (view === "saved" && source && source !== "all" && VALID_SAVED_SOURCES.includes(source)) {
      params.set("source", source);
    }
    if (Number.isInteger(page) && page > 1) params.set("page", String(page));
    if (BACKUP_PAGE_SIZES.includes(pageSize) && pageSize !== DEFAULT_BACKUP_PAGE_SIZE) {
      params.set("per", String(pageSize));
    }
    if (deviceOnly) params.set("device", "1");
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function estimateStorageBreakdown(storage = defaultStorage()) {
  if (!storage) return { savedBytes: 0, logBytes: 0, totalBytes: 0 };
  try {
    const savedRaw = storage.getItem(SAVED_BACKUPS_KEY);
    const logRaw = storage.getItem(CHANGELOG_STORAGE_KEY);
    const savedBytes = savedRaw ? savedRaw.length * 2 : 0;
    const logBytes = logRaw ? logRaw.length * 2 : 0;
    return { savedBytes, logBytes, totalBytes: savedBytes + logBytes };
  } catch {
    return { savedBytes: 0, logBytes: 0, totalBytes: 0 };
  }
}

export function formatByteSize(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
