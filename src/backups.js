/**
 * Local browser backup history & user preferences stored in localStorage.
 *
 * Every backup entry wraps a standard g502-hub JSON backup document
 * (`format: "g502-hub-onboard-backup"`, `version: 1`) so any snapshot can be
 * applied straight back to the mouse or downloaded for desktop `g502hub restore`.
 */

import {
  Directory,
  Profile,
  bytesToHex,
  crcOk,
  parseBackupDocument,
} from "./onboard.js";

export const BACKUPS_STORAGE_KEY = "g502-hub-web:backups:v1";
export const SETTINGS_STORAGE_KEY = "g502-hub-web:settings:v1";
export const MAX_STORED_BACKUPS = 50;
export const BACKUP_PAGE_SIZES = Object.freeze([5, 10, 20, 50]);
export const DEFAULT_BACKUP_PAGE_SIZE = 10;
export const VALID_TABS = Object.freeze(["sensitivity", "assignments", "lighting", "profiles", "backups", "diagnostics"]);
export const VALID_BACKUP_KINDS = Object.freeze(["all", "pinned", "initial", "auto", "manual", "imported"]);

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

function makeBackupId(createdAt) {
  const ts = Date.parse(createdAt) || Date.now();
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0");
  return `bk-${ts}-${rand}`;
}

export function backupSectorsEqual(docA, docB) {
  if (!docA || !docB || !docA.sectors || !docB.sectors) return false;
  const keysA = Object.keys(docA.sectors).sort();
  const keysB = Object.keys(docB.sectors).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (k !== keysB[i]) return false;
    if (String(docA.sectors[k]).toLowerCase() !== String(docB.sectors[k]).toLowerCase()) {
      return false;
    }
  }
  return (docA.current_profile ?? null) === (docB.current_profile ?? null);
}

/**
 * Produce a concise human-readable summary of a g502-hub backup document
 * (active profile slot, enabled count, active polling rate & DPI stages).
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
  const sectors = { ...baseBackup.sectors };
  const entries = updatedSectors instanceof Map ? updatedSectors.entries() : Object.entries(updatedSectors);
  for (const [sectorKey, data] of entries) {
    const sectorNum = typeof sectorKey === "number" ? sectorKey : Number.parseInt(sectorKey, 16);
    if (!Number.isFinite(sectorNum)) continue;
    const key = "0x" + sectorNum.toString(16).padStart(4, "0");
    sectors[key] = typeof data === "string" ? data.toLowerCase() : bytesToHex(data);
  }
  return {
    ...baseBackup,
    created_at: createdAt ?? new Date().toISOString(),
    name: name ?? baseBackup.name,
    firmware: firmware ?? baseBackup.firmware,
    mode: mode ?? baseBackup.mode,
    current_profile: currentProfile ?? baseBackup.current_profile,
    sectors,
  };
}

export function loadBackups(storage = defaultStorage()) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(BACKUPS_STORAGE_KEY);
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

function persistBackups(entries, storage) {
  if (!storage) return { entries, evictedCount: 0 };
  const list = [...entries];
  let evictedCount = 0;

  // Enforce soft max cap by dropping oldest unpinned entries first
  while (list.length > MAX_STORED_BACKUPS) {
    let dropIdx = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].pinned) {
        dropIdx = i;
        break;
      }
    }
    if (dropIdx < 0) break;
    list.splice(dropIdx, 1);
    evictedCount += 1;
  }

  // Write to localStorage, evicting oldest unpinned backups on QuotaExceededError
  while (true) {
    try {
      storage.setItem(BACKUPS_STORAGE_KEY, JSON.stringify(list));
      return { entries: list, evictedCount };
    } catch (err) {
      let dropIdx = -1;
      for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i].pinned) {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx < 0 || list.length <= 1) {
        throw err;
      }
      list.splice(dropIdx, 1);
      evictedCount += 1;
    }
  }
}

/**
 * Add a backup snapshot to localStorage.
 * If `dedupeWithLatest` is true and the newest entry for the same device has
 * byte-identical flash sectors & active profile, returns the existing entry without duplicating.
 */
export function addBackupEntry(
  { backup, deviceId = null, deviceName = null, kind = "auto", label = "", pinned = null, dedupeWithLatest = false },
  storage = defaultStorage()
) {
  const parsed = parseBackupDocument(backup);
  const normalizedBackup = typeof backup === "string" ? JSON.parse(backup) : backup;
  const createdAt = normalizedBackup.created_at || new Date().toISOString();
  const existing = loadBackups(storage);

  if (dedupeWithLatest) {
    const latestForDevice = existing.find((e) => !deviceId || !e.deviceId || e.deviceId === deviceId);
    if (latestForDevice && backupSectorsEqual(latestForDevice.backup, normalizedBackup)) {
      return { entry: latestForDevice, entries: existing, deduplicated: true, evictedCount: 0 };
    }
  }

  const summary = summarizeBackupDocument(normalizedBackup);
  const entry = {
    id: makeBackupId(createdAt),
    createdAt,
    deviceId: deviceId || null,
    deviceName: deviceName || parsed.name || "Logitech G502",
    kind,
    label: label || (kind === "initial" ? "Initial pre-edit backup" : kind === "manual" ? "Manual snapshot" : "Auto backup"),
    pinned: pinned !== null ? Boolean(pinned) : kind === "initial",
    sectorSize: parsed.sectorSize,
    sectorCount: parsed.sectors.size,
    summary: summary.text,
    backup: normalizedBackup,
  };

  const next = [entry, ...existing];
  const { entries, evictedCount } = persistBackups(next, storage);
  return { entry, entries, deduplicated: false, evictedCount };
}

export function togglePinBackup(id, storage = defaultStorage()) {
  const existing = loadBackups(storage);
  let updated = null;
  const next = existing.map((e) => {
    if (e.id !== id) return e;
    updated = { ...e, pinned: !e.pinned };
    return updated;
  });
  const { entries } = persistBackups(next, storage);
  return { entry: updated, entries };
}

export function setPinBackups(ids, pinned, storage = defaultStorage()) {
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);
  if (idSet.size === 0) {
    return { entries: loadBackups(storage), updatedCount: 0 };
  }
  const targetPinned = Boolean(pinned);
  const existing = loadBackups(storage);
  let updatedCount = 0;
  const next = existing.map((e) => {
    if (!idSet.has(e.id)) return e;
    if (Boolean(e.pinned) !== targetPinned) {
      updatedCount += 1;
      return { ...e, pinned: targetPinned };
    }
    return e;
  });
  const { entries } = persistBackups(next, storage);
  return { entries, updatedCount };
}

export function deleteBackupEntry(id, storage = defaultStorage()) {
  const existing = loadBackups(storage);
  const next = existing.filter((e) => e.id !== id);
  const { entries } = persistBackups(next, storage);
  return entries;
}

export function deleteBackupEntries(ids, storage = defaultStorage()) {
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);
  const existing = loadBackups(storage);
  if (idSet.size === 0) return { entries: existing, removedCount: 0 };
  const kept = existing.filter((e) => !idSet.has(e.id));
  const removedCount = existing.length - kept.length;
  const { entries } = persistBackups(kept, storage);
  return { entries, removedCount };
}

export function clearUnpinnedBackups(storage = defaultStorage()) {
  const existing = loadBackups(storage);
  const kept = existing.filter((e) => e.pinned);
  const removedCount = existing.length - kept.length;
  const { entries } = persistBackups(kept, storage);
  return { entries, removedCount };
}

/**
 * Filter stored backups by multi-term text query, kind/pinned filter, and optional device filter.
 */
export function filterBackups(entries, { query = "", kind = "all", deviceId = null, deviceOnly = false } = {}) {
  const terms = String(query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return (entries ?? []).filter((entry) => {
    if (deviceOnly && deviceId && entry.deviceId && entry.deviceId !== deviceId) {
      return false;
    }
    if (kind === "pinned") {
      if (!entry.pinned) return false;
    } else if (kind && kind !== "all") {
      if ((entry.kind || "auto") !== kind) return false;
    }
    if (terms.length > 0) {
      const haystack = [
        entry.label,
        entry.summary,
        entry.deviceName,
        entry.deviceId,
        entry.kind,
        entry.createdAt,
        entry.pinned ? "pinned" : "",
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

/**
 * Paginate a list of backups with safe page clamping.
 */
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

/**
 * Parse view & Backups pagination/filter parameters from a URL query string.
 */
export function parseUrlViewParams(search = "") {
  const params = new URLSearchParams(search);
  const rawTab = params.get("tab") || "sensitivity";
  const tab = VALID_TABS.includes(rawTab) ? rawTab : "sensitivity";
  const query = params.get("q") || "";
  const rawKind = params.get("kind") || "all";
  const kind = VALID_BACKUP_KINDS.includes(rawKind) ? rawKind : "all";
  const rawPage = Number.parseInt(params.get("page") || "1", 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawPer = Number.parseInt(params.get("per") || String(DEFAULT_BACKUP_PAGE_SIZE), 10);
  const pageSize = BACKUP_PAGE_SIZES.includes(rawPer) ? rawPer : DEFAULT_BACKUP_PAGE_SIZE;
  const deviceOnly = params.get("device") === "1";
  return { tab, query, kind, page, pageSize, deviceOnly };
}

/**
 * Serialize view & Backups pagination/filter state to a clean URL query string (omitting defaults).
 */
export function buildUrlViewParams({
  tab = "sensitivity",
  query = "",
  kind = "all",
  page = 1,
  pageSize = DEFAULT_BACKUP_PAGE_SIZE,
  deviceOnly = false,
} = {}) {
  const params = new URLSearchParams();
  if (tab && tab !== "sensitivity" && VALID_TABS.includes(tab)) {
    params.set("tab", tab);
  }
  if (tab === "backups") {
    const cleanQ = String(query ?? "").trim();
    if (cleanQ) params.set("q", cleanQ);
    if (kind && kind !== "all" && VALID_BACKUP_KINDS.includes(kind)) params.set("kind", kind);
    if (Number.isInteger(page) && page > 1) params.set("page", String(page));
    if (BACKUP_PAGE_SIZES.includes(pageSize) && pageSize !== DEFAULT_BACKUP_PAGE_SIZE) {
      params.set("per", String(pageSize));
    }
    if (deviceOnly) params.set("device", "1");
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function estimateBackupStorageBytes(storage = defaultStorage()) {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(BACKUPS_STORAGE_KEY);
    return raw ? raw.length * 2 : 0; // UTF-16 code units in Web Storage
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
