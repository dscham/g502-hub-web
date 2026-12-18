import test from "node:test";
import assert from "node:assert/strict";

import {
  BACKUPS_STORAGE_KEY,
  MAX_STORED_BACKUPS,
  addBackupEntry,
  backupSectorsEqual,
  buildPatchedBackupDocument,
  buildUrlViewParams,
  clearUnpinnedBackups,
  deleteBackupEntries,
  deleteBackupEntry,
  estimateBackupStorageBytes,
  filterBackups,
  formatByteSize,
  loadBackups,
  loadUserSettings,
  paginateBackups,
  parseUrlViewParams,
  saveUserSettings,
  setPinBackups,
  summarizeBackupDocument,
  togglePinBackup,
} from "../src/backups.js";
import { G502Device } from "../src/device.js";
import { bytesEqual } from "../src/onboard.js";
import { createVirtualG502X } from "./helpers/virtual-device.js";

function createMockStorage({ maxChars = Infinity } = {}) {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      const str = String(v);
      if (str.length > maxChars) {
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

test("Local backup store saves initial (pinned) & auto snapshots, deduplicates identical states, and summarizes profiles", async () => {
  const storage = createMockStorage();
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  const initialDoc = await dev.dumpBackup();
  const r1 = addBackupEntry(
    {
      backup: initialDoc,
      deviceId: dev.deviceId,
      deviceName: dev.model,
      kind: "initial",
      label: "Initial pre-edit backup",
      dedupeWithLatest: true,
    },
    storage
  );
  assert.equal(r1.deduplicated, false);
  assert.equal(r1.entry.pinned, true);
  assert.equal(r1.entry.kind, "initial");
  assert.equal(r1.entries.length, 1);
  assert.match(r1.entry.summary, /1000 Hz/);
  assert.ok(estimateBackupStorageBytes(storage) > 1000);
  assert.match(formatByteSize(estimateBackupStorageBytes(storage)), /KB/);

  // Deduplicates when sectors & active profile are identical
  const dup = addBackupEntry(
    {
      backup: initialDoc,
      deviceId: dev.deviceId,
      deviceName: dev.model,
      kind: "auto",
      label: "No-op save",
      dedupeWithLatest: true,
    },
    storage
  );
  assert.equal(dup.deduplicated, true);
  assert.equal(loadBackups(storage).length, 1);

  // Patching a modified profile creates a byte-accurate new snapshot without extra USB reads
  const p1 = await dev.readProfile(1);
  p1.dpi[0] = 1600;
  p1.reportIntervalMs = 2; // 500 Hz
  const encodedP1 = p1.encode();

  const patched = buildPatchedBackupDocument(initialDoc, {
    updatedSectors: new Map([[1, encodedP1]]),
    currentProfile: 1,
    createdAt: new Date(Date.now() + 5000).toISOString(),
  });
  assert.equal(backupSectorsEqual(initialDoc, patched), false);
  assert.equal(summarizeBackupDocument(patched).hz, 500);
  assert.ok(summarizeBackupDocument(patched).dpis.includes(1600));

  const r2 = addBackupEntry(
    {
      backup: patched,
      deviceId: dev.deviceId,
      deviceName: dev.model,
      kind: "auto",
      label: "Polling rate → 500 Hz on Slot 1",
      dedupeWithLatest: true,
    },
    storage
  );
  assert.equal(r2.deduplicated, false);
  assert.equal(r2.entry.pinned, false);
  assert.equal(loadBackups(storage).length, 2);
  // Newest first
  assert.equal(loadBackups(storage)[0].id, r2.entry.id);

  // Pinning, clearing unpinned, and deleting work as expected
  const { entry: pinnedR2 } = togglePinBackup(r2.entry.id, storage);
  assert.equal(pinnedR2.pinned, true);
  togglePinBackup(r2.entry.id, storage); // unpin again

  const cleared = clearUnpinnedBackups(storage);
  assert.equal(cleared.removedCount, 1);
  assert.equal(cleared.entries.length, 1);
  assert.equal(cleared.entries[0].id, r1.entry.id);

  const afterDel = deleteBackupEntry(r1.entry.id, storage);
  assert.equal(afterDel.length, 0);

  await dev.close();
});

test("Local backup store prunes oldest unpinned backups on cap and QuotaExceededError while protecting pinned backups", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);

  // 1. Test soft cap (MAX_STORED_BACKUPS) preserves pinned initial backup
  const bigStorage = createMockStorage();
  const initRes = addBackupEntry(
    {
      backup: baseDoc,
      deviceId: dev.deviceId,
      kind: "initial",
      label: "Initial",
      pinned: true,
    },
    bigStorage
  );

  for (let i = 0; i < MAX_STORED_BACKUPS + 4; i++) {
    p1.dpi[0] = 400 + i * 50;
    const doc = buildPatchedBackupDocument(baseDoc, {
      updatedSectors: new Map([[1, p1.encode()]]),
      createdAt: new Date(Date.now() + (i + 1) * 1000).toISOString(),
    });
    addBackupEntry(
      {
        backup: doc,
        deviceId: dev.deviceId,
        kind: "auto",
        label: `Edit #${i}`,
      },
      bigStorage
    );
  }
  const stored = loadBackups(bigStorage);
  assert.equal(stored.length, MAX_STORED_BACKUPS);
  assert.ok(stored.some((e) => e.id === initRes.entry.id), "Pinned initial backup must survive pruning");

  // 2. Test QuotaExceededError eviction
  const singleSize = JSON.stringify([initRes.entry]).length;
  const tightStorage = createMockStorage({ maxChars: Math.round(singleSize * 2.5) });
  const pinnedEntry = addBackupEntry(
    { backup: baseDoc, deviceId: dev.deviceId, kind: "initial", label: "Pinned Initial", pinned: true },
    tightStorage
  ).entry;

  for (let i = 0; i < 4; i++) {
    p1.dpi[0] = 1000 + i * 100;
    const doc = buildPatchedBackupDocument(baseDoc, {
      updatedSectors: new Map([[1, p1.encode()]]),
      createdAt: new Date(Date.now() + (i + 10) * 1000).toISOString(),
    });
    addBackupEntry({ backup: doc, deviceId: dev.deviceId, kind: "auto", label: `Tight #${i}` }, tightStorage);
  }
  const tightList = loadBackups(tightStorage);
  assert.ok(tightList.length >= 2);
  assert.ok(tightList.some((e) => e.id === pinnedEntry.id), "Pinned backup must survive QuotaExceeded eviction");
  assert.ok(tightStorage.getItem(BACKUPS_STORAGE_KEY).length <= Math.round(singleSize * 2.5));

  await dev.close();
});

test("Backup stored in localStorage restores cleanly onto virtual mouse byte-for-byte", async () => {
  const storage = createMockStorage();
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  const origSector1 = await dev.readSector(1);
  const initialDoc = await dev.dumpBackup();
  const { entry } = addBackupEntry(
    { backup: initialDoc, deviceId: dev.deviceId, kind: "initial", label: "Initial" },
    storage
  );

  // Mutate profile 1 on the mouse
  const p = await dev.readProfile(1);
  p.dpi[0] = 6400;
  p.name = "Changed";
  await dev.writeProfile(1, p);
  assert.equal(bytesEqual(await dev.readSector(1), origSector1), false);

  // Reload from localStorage and apply back to mouse
  const loaded = loadBackups(storage).find((e) => e.id === entry.id);
  const written = await dev.restoreBackup(loaded.backup);
  assert.deepEqual(written, [1]);
  assert.equal(bytesEqual(await dev.readSector(1), origSector1), true);

  await dev.close();
});

test("filterBackups, paginateBackups, and URL view param round-trip work accurately", () => {
  const sample = [
    {
      id: "b1",
      kind: "initial",
      pinned: true,
      deviceId: "046d:c098",
      deviceName: "G502 X LIGHTSPEED",
      label: "Initial pre-edit backup",
      summary: "Active: Slot 1 · 1000 Hz · DPI 800/1600",
      createdAt: "2026-12-18T10:00:00Z",
    },
    {
      id: "b2",
      kind: "auto",
      pinned: false,
      deviceId: "046d:c098",
      deviceName: "G502 X LIGHTSPEED",
      label: "Polling rate → 500 Hz on Slot 1",
      summary: "Active: Slot 1 · 500 Hz · DPI 800/1600",
      createdAt: "2026-12-18T10:05:00Z",
    },
    {
      id: "b3",
      kind: "manual",
      pinned: true,
      deviceId: "046d:c08b",
      deviceName: "G502 HERO",
      label: "FPS Tournament Preset",
      summary: "Active: Slot 2 · 1000 Hz · DPI 400/800",
      createdAt: "2026-12-18T10:10:00Z",
    },
  ];

  // Multi-term AND search (case-insensitive)
  assert.deepEqual(
    filterBackups(sample, { query: "slot 500hz" }).map((e) => e.id),
    []
  );
  assert.deepEqual(
    filterBackups(sample, { query: "slot 500" }).map((e) => e.id),
    ["b2"]
  );
  assert.deepEqual(
    filterBackups(sample, { query: "hero fps" }).map((e) => e.id),
    ["b3"]
  );

  // Kind & pinned filters
  assert.deepEqual(
    filterBackups(sample, { kind: "pinned" }).map((e) => e.id),
    ["b1", "b3"]
  );
  assert.deepEqual(
    filterBackups(sample, { kind: "auto" }).map((e) => e.id),
    ["b2"]
  );

  // Device-only filter
  assert.deepEqual(
    filterBackups(sample, { deviceId: "046d:c098", deviceOnly: true }).map((e) => e.id),
    ["b1", "b2"]
  );

  // Pagination & clamping
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `x${i + 1}` }));
  const p2 = paginateBackups(many, { page: 2, pageSize: 5 });
  assert.equal(p2.page, 2);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.from, 6);
  assert.equal(p2.to, 10);
  assert.equal(p2.items.length, 5);

  const clamped = paginateBackups(many, { page: 99, pageSize: 5 });
  assert.equal(clamped.page, 3);
  assert.equal(clamped.from, 11);
  assert.equal(clamped.to, 12);
  assert.equal(clamped.items.length, 2);

  const empty = paginateBackups([], { page: 3, pageSize: 10 });
  assert.equal(empty.page, 1);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.from, 0);
  assert.equal(empty.to, 0);

  // URL params round-trip
  const qs = buildUrlViewParams({
    tab: "backups",
    query: "500 Hz",
    kind: "auto",
    page: 2,
    pageSize: 5,
    deviceOnly: true,
  });
  assert.equal(qs, "?tab=backups&q=500+Hz&kind=auto&page=2&per=5&device=1");
  assert.deepEqual(parseUrlViewParams(qs), {
    tab: "backups",
    query: "500 Hz",
    kind: "auto",
    page: 2,
    pageSize: 5,
    deviceOnly: true,
  });

  // Defaults omitted cleanly; invalid values fall back safely
  assert.equal(buildUrlViewParams({ tab: "sensitivity" }), "");
  assert.equal(buildUrlViewParams({ tab: "backups", page: 1, pageSize: 10, kind: "all" }), "?tab=backups");
  assert.deepEqual(parseUrlViewParams("?tab=nope&kind=bad&page=-3&per=999"), {
    tab: "sensitivity",
    query: "",
    kind: "all",
    page: 1,
    pageSize: 10,
    deviceOnly: false,
  });
});

test("setPinBackups and deleteBackupEntries perform bulk multiselect pin, unpin, and delete atomically", async () => {
  const storage = createMockStorage();
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);

  const ids = [];
  for (let i = 0; i < 4; i++) {
    p1.dpi[0] = 500 + i * 200;
    const doc = buildPatchedBackupDocument(baseDoc, {
      updatedSectors: new Map([[1, p1.encode()]]),
      createdAt: new Date(Date.now() + i * 1000).toISOString(),
    });
    const { entry } = addBackupEntry(
      { backup: doc, deviceId: dev.deviceId, kind: "auto", label: `Step ${i}`, pinned: i === 0 },
      storage
    );
    ids.push(entry.id);
  }

  // Bulk pin 3 items (1 already pinned -> 2 actually updated)
  const pinRes = setPinBackups([ids[0], ids[1], ids[2]], true, storage);
  assert.equal(pinRes.updatedCount, 2);
  assert.equal(loadBackups(storage).filter((e) => e.pinned).length, 3);

  // Bulk unpin 2 items
  const unpinRes = setPinBackups([ids[1], ids[2]], false, storage);
  assert.equal(unpinRes.updatedCount, 2);
  assert.equal(loadBackups(storage).filter((e) => e.pinned).length, 1);

  // Bulk delete 2 items (including 1 pinned)
  const delRes = deleteBackupEntries(new Set([ids[0], ids[3]]), storage);
  assert.equal(delRes.removedCount, 2);
  assert.deepEqual(
    loadBackups(storage).map((e) => e.id).sort(),
    [ids[1], ids[2]].sort()
  );

  await dev.close();
});
