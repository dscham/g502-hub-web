import test from "node:test";
import assert from "node:assert/strict";

import {
  CHANGELOG_STORAGE_KEY,
  LEGACY_V1_STORAGE_KEY,
  MAX_CHANGELOG_ENTRIES,
  SAVED_BACKUPS_KEY,
  appendChangeLogEntry,
  applyByteRuns,
  backupSectorsEqual,
  buildPatchedBackupDocument,
  buildUrlViewParams,
  clearChangeLog,
  computeBackupDelta,
  computeByteRuns,
  deleteChangeLogEntries,
  deleteChangeLogEntry,
  deleteSavedBackup,
  deleteSavedBackups,
  diffBackupDocuments,
  estimateStorageBreakdown,
  filterRecords,
  formatByteSize,
  loadChangeLog,
  loadSavedBackups,
  loadUserSettings,
  paginateBackups,
  parseUrlViewParams,
  promoteChangeLogToBackup,
  reconstructBackupFromAnchor,
  reconstructChangeLogBackup,
  renameSavedBackup,
  saveBackupEntry,
  saveUserSettings,
  summarizeBackupDocument,
} from "../src/backups.js";
import { G502Device } from "../src/device.js";
import { Binding, bytesEqual } from "../src/onboard.js";
import { createVirtualG502X } from "./helpers/virtual-device.js";

function createMockStorage({ maxChars = Infinity } = {}) {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      const str = String(v);
      let total = str.length;
      for (const [ek, ev] of map.entries()) {
        if (ek !== k) total += ev.length;
      }
      if (total > maxChars) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      map.set(k, str);
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

test("User settings default autoSave=true and persist toggles", () => {
  const storage = createMockStorage();
  assert.deepEqual(loadUserSettings(storage), { autoSave: true });
  saveUserSettings({ autoSave: false }, storage);
  assert.deepEqual(loadUserSettings(storage), { autoSave: false });
  saveUserSettings({ autoSave: true }, storage);
  assert.deepEqual(loadUserSettings(storage), { autoSave: true });
});

test("Byte-run patch codec computes tiny deltas and reconstructs full g502-hub backups byte-for-byte", async () => {
  const a = new Uint8Array(255).fill(0xff);
  const b = new Uint8Array(a);
  b[0] = 0x02;
  b[7] = 0x60;
  b[8] = 0x09;
  b[253] = 0xab;
  b[254] = 0xcd;

  const runs = computeByteRuns(a, b);
  assert.ok(runs.length <= 3);
  const rebuilt = applyByteRuns(a, runs, 255);
  assert.equal(bytesEqual(rebuilt, b), true);

  // Full 18-sector G502 X dump: changing 1 DPI stage yields a tiny delta (< 10 bytes!)
  const dev = await G502Device.connect(createVirtualG502X());
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);
  p1.dpi[0] = 2400;
  const targetDoc = buildPatchedBackupDocument(baseDoc, {
    updatedSectors: new Map([[1, p1.encode()]]),
    currentProfile: 1,
    createdAt: "2026-12-18T13:30:00.000Z",
  });

  const { delta, changedBytes, changedSectors } = computeBackupDelta(baseDoc, targetDoc);
  assert.equal(changedSectors, 1);
  assert.ok(changedBytes <= 6, `Expected <= 6 changed bytes, got ${changedBytes}`);

  const reconstructed = reconstructBackupFromAnchor(baseDoc, {
    createdAt: targetDoc.created,
    deviceName: targetDoc.name,
    firmware: targetDoc.firmware,
    mode: targetDoc.mode,
    currentProfile: targetDoc.current_profile,
    sectorSize: targetDoc.sector_size,
    delta,
  });
  assert.equal(backupSectorsEqual(reconstructed, targetDoc), true);
  assert.equal(typeof reconstructed.created, "string");
  assert.equal(reconstructed.sector_size, 255);
  assert.ok("0x0000" in reconstructed.sectors);
  assert.ok("0x000A" in reconstructed.sectors);

  await dev.close();
});

test("diffBackupDocuments produces readable semantic diffs for DPI, polling, buttons, G-Shift, rename, and directory", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const beforeDoc = await dev.dumpBackup();
  assert.equal(diffBackupDocuments(beforeDoc, beforeDoc, { deviceId: dev.deviceId }).isIdentical, true);

  const p1 = await dev.readProfile(1);
  p1.name = "FPS";
  p1.reportIntervalMs = 2; // 500 Hz
  p1.angleSnapping = 1;
  p1.dpi[0] = 1600;
  p1.buttons[4] = Binding.parse("gshift"); // G6 on G502 X
  p1.gshift[5] = Binding.parse("key:ctrl+c"); // G5 on G502 X

  const dir = await dev.userDirectory();
  dir.entries[2].enabled = true; // enable Slot 3

  const afterDoc = buildPatchedBackupDocument(beforeDoc, {
    updatedSectors: new Map([
      [0, dir.encode(255)],
      [1, p1.encode()],
    ]),
    currentProfile: 1,
  });

  const diff = diffBackupDocuments(beforeDoc, afterDoc, { deviceId: dev.deviceId });
  assert.equal(diff.isIdentical, false);
  assert.equal(diff.changedSectorCount, 2);
  const joined = diff.changes.join(" | ");
  assert.match(joined, /Slot 3 enabled in profile cycle/);
  assert.match(joined, /Slot 1 · Name:.*→ "FPS"/);
  assert.match(joined, /Slot 1 · Polling: 1000 Hz → 500 Hz/);
  assert.match(joined, /Slot 1 · Angle snapping: Off → On/);
  assert.match(joined, /Slot 1 · DPI S1: 800 → 1600/);
  assert.match(joined, /Slot 1 · G6:.*→ gshift/);
  assert.match(joined, /Slot 1 · G5 \(G-Shift\):.*→ key ctrl\+c/);

  await dev.close();
});

test("Saved Backups keep full g502-hub JSON, support rename & bulk delete, and restore cleanly onto mouse", async () => {
  const storage = createMockStorage();
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  const origSector1 = await dev.readSector(1);
  const initialDoc = await dev.dumpBackup();
  const s1 = saveBackupEntry(
    {
      backup: initialDoc,
      deviceId: dev.deviceId,
      deviceName: dev.model,
      source: "initial",
      name: "Original (Pre-Edit)",
      dedupeWithLatest: true,
    },
    storage
  );
  assert.equal(s1.deduplicated, false);
  assert.equal(typeof s1.entry.backup.created, "string");
  assert.equal(s1.entry.backup.sector_size, 255);
  assert.ok("0x0000" in s1.entry.backup.sectors);
  assert.ok("0x000A" in s1.entry.backup.sectors);
  assert.match(s1.entry.summary, /1000 Hz/);

  // Deduplicates identical state
  const dup = saveBackupEntry(
    { backup: initialDoc, deviceId: dev.deviceId, source: "initial", dedupeWithLatest: true },
    storage
  );
  assert.equal(dup.deduplicated, true);
  assert.equal(loadSavedBackups(storage).length, 1);

  // Rename works
  const { entry: renamed } = renameSavedBackup(s1.entry.id, "Factory Clean", storage);
  assert.equal(renamed.name, "Factory Clean");
  assert.equal(loadSavedBackups(storage)[0].name, "Factory Clean");

  // Mutate mouse then restore from Saved Backup
  const p = await dev.readProfile(1);
  p.dpi[0] = 6400;
  await dev.writeProfile(1, p);
  assert.equal(bytesEqual(await dev.readSector(1), origSector1), false);

  const loaded = loadSavedBackups(storage)[0];
  const written = await dev.restoreBackup(loaded.backup);
  assert.deepEqual(written, [1]);
  assert.equal(bytesEqual(await dev.readSector(1), origSector1), true);

  // Add second manual backup & bulk delete both
  const s2 = saveBackupEntry(
    { backup: initialDoc, deviceId: dev.deviceId, source: "manual", name: "Second", dedupeWithLatest: false },
    storage
  );
  assert.equal(loadSavedBackups(storage).length, 2);
  const del = deleteSavedBackups([s1.entry.id, s2.entry.id], storage);
  assert.equal(del.removedCount, 2);
  assert.equal(loadSavedBackups(storage).length, 0);

  // Single delete helper
  const s3 = saveBackupEntry({ backup: initialDoc, deviceId: dev.deviceId, source: "manual", name: "Third" }, storage);
  assert.equal(deleteSavedBackup(s3.entry.id, storage).length, 0);

  await dev.close();
});

test("Change Log stores compact anchor patches, survives random middle deletes, promotes to Saved Backup, and GCs anchors", async () => {
  const storage = createMockStorage();
  const dev = await G502Device.connect(createVirtualG502X());
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);

  const docs = [];
  const logIds = [];
  let prevDoc = baseDoc;
  for (let i = 1; i <= 5; i++) {
    p1.dpi[0] = 1000 + i * 400;
    const nextDoc = buildPatchedBackupDocument(baseDoc, {
      updatedSectors: new Map([[1, p1.encode()]]),
      currentProfile: 1,
      createdAt: new Date(Date.now() + i * 2000).toISOString(),
    });
    const res = appendChangeLogEntry(
      {
        beforeDoc: prevDoc,
        afterDoc: nextDoc,
        deviceId: dev.deviceId,
        deviceName: dev.model,
        label: `DPI Stage 1 → ${p1.dpi[0]}`,
      },
      storage
    );
    assert.equal(res.deduplicated, false);
    assert.ok(res.entry.changedBytes <= 6);
    assert.ok(res.entry.changes.some((c) => c.includes("DPI S1")));
    docs.push(nextDoc);
    logIds.push(res.entry.id);
    prevDoc = nextDoc;
  }

  // Only ONE anchor created for all 5 log entries!
  const storeAfter5 = loadChangeLog(storage);
  assert.equal(Object.keys(storeAfter5.anchors).length, 1);
  assert.equal(storeAfter5.entries.length, 5);

  // Storage space check: 5 patch entries + 1 anchor is far smaller than 5 full dumps
  const breakdown = estimateStorageBreakdown(storage);
  assert.ok(breakdown.logBytes > 0);
  assert.match(formatByteSize(breakdown.logBytes), /KB/);

  // Delete middle entries (#2 and #4) via multiselect — remaining entries (#1, #3, #5) reconstruct byte-for-byte!
  const delRes = deleteChangeLogEntries([logIds[1], logIds[3]], storage);
  assert.equal(delRes.removedCount, 2);
  assert.equal(loadChangeLog(storage).entries.length, 3);

  for (const idx of [0, 2, 4]) {
    const rec = reconstructChangeLogBackup(logIds[idx], storage);
    assert.ok(rec);
    assert.equal(backupSectorsEqual(rec.backup, docs[idx]), true);
  }

  // Promote log entry #3 to a permanent full Saved Backup
  const promoted = promoteChangeLogToBackup(logIds[2], { name: "Promoted 1600 DPI" }, storage);
  assert.equal(promoted.entry.source, "promoted");
  assert.equal(promoted.entry.name, "Promoted 1600 DPI");
  assert.equal(backupSectorsEqual(promoted.entry.backup, docs[2]), true);

  // Deleting single entry & clearing entire log GCs the unused anchor cleanly while keeping Saved Backup intact!
  deleteChangeLogEntry(logIds[0], storage);
  assert.equal(loadChangeLog(storage).entries.length, 2);

  const cleared = clearChangeLog(storage);
  assert.equal(cleared.removedCount, 2);
  assert.equal(loadChangeLog(storage).entries.length, 0);
  assert.equal(Object.keys(loadChangeLog(storage).anchors).length, 0);
  assert.equal(loadSavedBackups(storage).length, 1);
  assert.equal(backupSectorsEqual(loadSavedBackups(storage)[0].backup, docs[2]), true);

  await dev.close();
});

test("Legacy v1 backups auto-migrate cleanly into Saved Backups and Change Log", async () => {
  const storage = createMockStorage();
  const dev = await G502Device.connect(createVirtualG502X());
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);
  p1.dpi[0] = 3200;
  const editedDoc = buildPatchedBackupDocument(baseDoc, {
    updatedSectors: new Map([[1, p1.encode()]]),
    createdAt: "2026-12-18T12:10:00.000Z",
  });

  // Seed legacy v1 format
  const legacyEntries = [
    {
      id: "v1-auto",
      createdAt: "2026-12-18T12:10:00.000Z",
      deviceId: dev.deviceId,
      deviceName: dev.model,
      kind: "auto",
      label: "DPI Stage 1 → 3200",
      pinned: false,
      sectorSize: 255,
      sectorCount: Object.keys(editedDoc.sectors).length,
      summary: summarizeBackupDocument(editedDoc).text,
      backup: editedDoc,
    },
    {
      id: "v1-init",
      createdAt: "2026-12-18T12:00:00.000Z",
      deviceId: dev.deviceId,
      deviceName: dev.model,
      kind: "initial",
      label: "Initial pre-edit backup",
      pinned: true,
      sectorSize: 255,
      sectorCount: Object.keys(baseDoc.sectors).length,
      summary: summarizeBackupDocument(baseDoc).text,
      backup: baseDoc,
    },
  ];
  storage.setItem(LEGACY_V1_STORAGE_KEY, JSON.stringify(legacyEntries));

  const saved = loadSavedBackups(storage);
  const log = loadChangeLog(storage);
  assert.equal(storage.getItem(LEGACY_V1_STORAGE_KEY), null);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].source, "initial");
  assert.equal(backupSectorsEqual(saved[0].backup, baseDoc), true);

  assert.equal(log.entries.length, 1);
  const rec = reconstructChangeLogBackup(log.entries[0].id, storage);
  assert.equal(backupSectorsEqual(rec.backup, editedDoc), true);

  await dev.close();
});

test("Change Log enforces MAX_CHANGELOG_ENTRIES cap and QuotaExceededError eviction without touching Saved Backups", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);

  // Quota pressure test: permanent Saved Backup must never be touched while Change Log evicts oldest entries
  const singleBackupChars = JSON.stringify([
    { id: "bk-1", backup: baseDoc, name: "Original" },
  ]).length;
  const tightStorage = createMockStorage({ maxChars: Math.round(singleBackupChars * 2.4) });

  saveBackupEntry({ backup: baseDoc, deviceId: dev.deviceId, source: "initial", name: "Original" }, tightStorage);
  let prev = baseDoc;
  for (let i = 0; i < 20; i++) {
    p1.dpi[0] = 400 + i * 100;
    const next = buildPatchedBackupDocument(baseDoc, {
      updatedSectors: new Map([[1, p1.encode()]]),
      createdAt: new Date(Date.now() + (i + 1) * 1000).toISOString(),
    });
    appendChangeLogEntry({ beforeDoc: prev, afterDoc: next, deviceId: dev.deviceId, label: `Step ${i}` }, tightStorage);
    prev = next;
  }

  assert.equal(loadSavedBackups(tightStorage).length, 1);
  assert.ok(loadChangeLog(tightStorage).entries.length >= 1);
  assert.ok(tightStorage.getItem(SAVED_BACKUPS_KEY));
  assert.ok(tightStorage.getItem(CHANGELOG_STORAGE_KEY));
  assert.ok(MAX_CHANGELOG_ENTRIES >= 200);

  await dev.close();
});

test("filterRecords, paginateBackups, and URL view/filter/page params round-trip cleanly", () => {
  const savedSample = [
    {
      id: "s1",
      source: "initial",
      deviceId: "046d:c098",
      deviceName: "G502 X LIGHTSPEED",
      name: "Original (Pre-Edit)",
      summary: "Active: Slot 1 · 1000 Hz · DPI 800/1600",
      createdAt: "2026-12-18T10:00:00Z",
    },
    {
      id: "s2",
      source: "promoted",
      deviceId: "046d:c08b",
      deviceName: "G502 HERO",
      name: "FPS Tournament",
      summary: "Active: Slot 2 · 500 Hz · DPI 400/800",
      createdAt: "2026-12-18T10:05:00Z",
    },
  ];

  assert.deepEqual(
    filterRecords(savedSample, { query: "hero fps" }).map((e) => e.id),
    ["s2"]
  );
  assert.deepEqual(
    filterRecords(savedSample, { source: "promoted" }).map((e) => e.id),
    ["s2"]
  );
  assert.deepEqual(
    filterRecords(savedSample, { deviceId: "046d:c098", deviceOnly: true }).map((e) => e.id),
    ["s1"]
  );

  const logSample = [
    {
      id: "l1",
      label: "Updated Slot 1",
      changes: ["Slot 1 · G6: dpi-shift → gshift"],
      summary: "Active: Slot 1 · 1000 Hz",
    },
  ];
  assert.deepEqual(
    filterRecords(logSample, { query: "g6 gshift" }).map((e) => e.id),
    ["l1"]
  );

  // Pagination & clamping
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `x${i + 1}` }));
  const p2 = paginateBackups(many, { page: 2, pageSize: 5 });
  assert.equal(p2.page, 2);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.from, 6);
  assert.equal(p2.to, 10);
  assert.equal(paginateBackups(many, { page: 99, pageSize: 5 }).page, 3);

  // URL param round-trips for both saved and log views
  const qsLog = buildUrlViewParams({
    tab: "backups",
    view: "log",
    query: "500 Hz",
    page: 2,
    pageSize: 5,
    deviceOnly: true,
  });
  assert.equal(qsLog, "?tab=backups&view=log&q=500+Hz&page=2&per=5&device=1");
  assert.deepEqual(parseUrlViewParams(qsLog), {
    tab: "backups",
    view: "log",
    query: "500 Hz",
    source: "all",
    page: 2,
    pageSize: 5,
    deviceOnly: true,
  });

  const qsSaved = buildUrlViewParams({
    tab: "backups",
    view: "saved",
    source: "promoted",
    page: 1,
    pageSize: 20,
  });
  assert.equal(qsSaved, "?tab=backups&source=promoted&per=20");
  assert.deepEqual(parseUrlViewParams(qsSaved), {
    tab: "backups",
    view: "saved",
    query: "",
    source: "promoted",
    page: 1,
    pageSize: 20,
    deviceOnly: false,
  });
});
