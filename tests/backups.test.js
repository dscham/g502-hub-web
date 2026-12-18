import test from "node:test";
import assert from "node:assert/strict";

import {
  BACKUPS_STORAGE_KEY,
  MAX_STORED_BACKUPS,
  addBackupEntry,
  backupSectorsEqual,
  buildPatchedBackupDocument,
  clearUnpinnedBackups,
  deleteBackupEntry,
  estimateBackupStorageBytes,
  formatByteSize,
  loadBackups,
  loadUserSettings,
  saveUserSettings,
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
