import test from "node:test";
import assert from "node:assert/strict";

import {
  LEGACY_V1_STORAGE_KEY,
  backupSectorsEqual,
  buildPatchedBackupDocument,
  buildUrlViewParams,
  computeDetailedChanges,
  computeSelectiveRevertSectors,
  deleteSavedBackup,
  deleteSavedBackups,
  diffBackupDocuments,
  estimateBackupStorageBytes,
  filterRecords,
  formatByteSize,
  getLatestBackupForDevice,
  loadSavedBackups,
  loadUserSettings,
  paginateBackups,
  parseUrlViewParams,
  renameSavedBackup,
  saveBackupEntry,
  saveUserSettings,
  summarizeBackupDocument,
} from "../src/backups.js";
import { G502Device } from "../src/device.js";
import { Binding, LedEffect, bytesEqual, seal } from "../src/onboard.js";
import { createVirtualG502X, createVirtualG502XPlus } from "./helpers/virtual-device.js";

function createMockStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

test("User settings default autoSave=true, sound channels enabled and persist toggles", () => {
  const storage = createMockStorage();
  assert.deepEqual(loadUserSettings(storage), {
    autoSave: true,
    soundEnabled: true,
    soundHaptics: true,
    soundConnection: true,
    hideOfflineNav: true,
  });
  saveUserSettings({ autoSave: false }, storage);
  assert.deepEqual(loadUserSettings(storage), {
    autoSave: false,
    soundEnabled: true,
    soundHaptics: true,
    soundConnection: true,
    hideOfflineNav: true,
  });
  saveUserSettings({ soundEnabled: false, soundHaptics: false, hideOfflineNav: false }, storage);
  assert.deepEqual(loadUserSettings(storage), {
    autoSave: false,
    soundEnabled: false,
    soundHaptics: false,
    soundConnection: true,
    hideOfflineNav: false,
  });
  saveUserSettings({ autoSave: true, soundEnabled: true, soundHaptics: true, soundConnection: false }, storage);
  assert.deepEqual(loadUserSettings(storage), {
    autoSave: true,
    soundEnabled: true,
    soundHaptics: true,
    soundConnection: false,
    hideOfflineNav: false,
  });
});

test("computeDetailedChanges detects granular fields across profiles, directory, and raw unknown bytes", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const baselineDoc = await dev.dumpBackup();
  assert.equal(computeDetailedChanges(baselineDoc, baselineDoc, { deviceId: dev.deviceId }).isIdentical, true);

  const p1 = await dev.readProfile(1);
  p1.name = "FPS";
  p1.reportIntervalMs = 2; // 500 Hz
  p1.angleSnapping = 1;
  p1.dpi[0] = 1600;
  p1.buttons[4] = Binding.parse("gshift"); // G6 on G502 X
  p1.gshift[5] = Binding.parse("key:ctrl+c"); // G5 on G502 X
  // Also mutate an unknown/unparsed byte (timeout byte at offset 20)
  const raw1 = new Uint8Array(p1.encode());
  raw1[20] = (raw1[20] ^ 0x5a) & 0xff;
  const sealed1 = seal(raw1);

  const dir = await dev.userDirectory();
  dir.entries[2].enabled = true; // enable Slot 3

  const currentDoc = buildPatchedBackupDocument(baselineDoc, {
    updatedSectors: new Map([
      [0, dir.encode(255)],
      [1, sealed1],
    ]),
    currentProfile: 1,
  });

  const detailed = computeDetailedChanges(baselineDoc, currentDoc, { deviceId: dev.deviceId });
  assert.equal(detailed.isIdentical, false);
  assert.equal(detailed.changedSectorCount, 2);

  const kinds = detailed.items.map((it) => it.kind);
  assert.ok(kinds.includes("dir_slot_enabled"));
  assert.ok(kinds.includes("name"));
  assert.ok(kinds.includes("report_rate"));
  assert.ok(kinds.includes("angle_snapping"));
  assert.ok(kinds.includes("dpi_stage"));
  assert.ok(kinds.includes("button"));
  assert.ok(kinds.includes("gshift"));
  assert.ok(kinds.includes("raw_sector_other"));

  const diff = diffBackupDocuments(baselineDoc, currentDoc, { deviceId: dev.deviceId });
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

test("computeSelectiveRevertSectors reverts individual or multi-selected edits cleanly and reproduces baseline when all selected", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const baselineDoc = await dev.dumpBackup();

  // Apply 5 distinct edits across Slot 1 and Directory 0x0000 onto the live virtual mouse
  const p1 = await dev.readProfile(1);
  p1.name = "Arena";
  p1.reportIntervalMs = 2; // 500 Hz
  p1.dpi[0] = 2400;
  p1.buttons[4] = Binding.parse("gshift");
  // Also tweak an unknown byte to verify raw_sector_other selective revert too
  const rawEdited = new Uint8Array(p1.encode());
  rawEdited[20] = (rawEdited[20] ^ 0x33) & 0xff;
  await dev.writeSector(1, seal(rawEdited));

  const dir = await dev.userDirectory();
  dir.entries[2].enabled = true;
  await dev.writeSector(0x0000, dir.encode(255));

  const liveDoc1 = await dev.dumpBackup();
  const detailed1 = computeDetailedChanges(baselineDoc, liveDoc1, { deviceId: dev.deviceId });
  assert.equal(detailed1.items.length, 6);

  // 1. Multi-select ONLY DPI Stage 1 + Directory Slot 3 enabled (leaving Name, Polling, G6, and raw byte edited!)
  const subset = detailed1.items.filter((it) => it.kind === "dpi_stage" || it.kind === "dir_slot_enabled");
  assert.equal(subset.length, 2);

  const plan1 = computeSelectiveRevertSectors(baselineDoc, liveDoc1, subset);
  // Directory 0x0000 MUST be written LAST!
  assert.deepEqual(
    plan1.sectorsToWrite.map((s) => s.sector),
    [1, 0]
  );

  for (const { sector, data, allowBadCrc } of plan1.sectorsToWrite) {
    await dev.writeSector(sector, data, { allowBadCrc });
  }

  const liveDoc2 = await dev.dumpBackup();
  const detailed2 = computeDetailedChanges(baselineDoc, liveDoc2, { deviceId: dev.deviceId });
  assert.equal(detailed2.items.length, 4);
  const remainingKinds = new Set(detailed2.items.map((it) => it.kind));
  assert.equal(remainingKinds.has("dpi_stage"), false);
  assert.equal(remainingKinds.has("dir_slot_enabled"), false);
  assert.equal(remainingKinds.has("name"), true);
  assert.equal(remainingKinds.has("report_rate"), true);
  assert.equal(remainingKinds.has("button"), true);
  assert.equal(remainingKinds.has("raw_sector_other"), true);

  // 2. Revert ONLY the unknown raw byte — known fields stay edited!
  const rawOnly = detailed2.items.filter((it) => it.kind === "raw_sector_other");
  const plan2 = computeSelectiveRevertSectors(baselineDoc, liveDoc2, rawOnly);
  for (const { sector, data, allowBadCrc } of plan2.sectorsToWrite) {
    await dev.writeSector(sector, data, { allowBadCrc });
  }
  const liveDoc3 = await dev.dumpBackup();
  const detailed3 = computeDetailedChanges(baselineDoc, liveDoc3, { deviceId: dev.deviceId });
  assert.equal(detailed3.items.length, 3);
  assert.equal(detailed3.items.some((it) => it.kind === "raw_sector_other"), false);

  // 3. Revert ALL remaining changes — mouse flash now matches baselineDoc byte-for-byte!
  const plan3 = computeSelectiveRevertSectors(baselineDoc, liveDoc3, detailed3.items);
  for (const { sector, data, allowBadCrc } of plan3.sectorsToWrite) {
    await dev.writeSector(sector, data, { allowBadCrc });
  }
  const liveDoc4 = await dev.dumpBackup();
  assert.equal(backupSectorsEqual(baselineDoc, liveDoc4), true);
  assert.equal(computeDetailedChanges(baselineDoc, liveDoc4, { deviceId: dev.deviceId }).isIdentical, true);

  await dev.close();
});

test("computeSelectiveRevertSectors blocks reverting directory if it would leave zero enabled slots", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const baselineDoc = await dev.dumpBackup();

  // Baseline has Slot 1 enabled, Slot 2 enabled, Slot 3 disabled.
  // Suppose current state disabled Slot 1 & Slot 2 and enabled ONLY Slot 3.
  const dir = await dev.userDirectory();
  dir.entries[0].enabled = false;
  dir.entries[1].enabled = false;
  dir.entries[2].enabled = true;

  const curDoc = buildPatchedBackupDocument(baselineDoc, {
    updatedSectors: new Map([[0, dir.encode(255)]]),
  });

  const changes = computeDetailedChanges(baselineDoc, curDoc, { deviceId: dev.deviceId }).items;
  const onlySlot3 = changes.filter((c) => c.kind === "dir_slot_enabled" && c.index === 2);
  assert.equal(onlySlot3.length, 1);

  // Reverting ONLY Slot 3 back to disabled would leave ALL slots disabled — must throw clear safety error!
  assert.throws(
    () => computeSelectiveRevertSectors(baselineDoc, curDoc, onlySlot3),
    /At least one profile slot must stay enabled/
  );

  await dev.close();
});

test("Saved Backups deduplicate page-load snapshots ignoring current_profile, separate devices, rename, bulk delete, and restore", async () => {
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
      name: "Original (Initial)",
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

  // Page reload after merely cycling active profile pointer (same flash sectors) deduplicates cleanly!
  const switchedProfileDoc = { ...initialDoc, current_profile: 2 };
  const dup = saveBackupEntry(
    {
      backup: switchedProfileDoc,
      deviceId: dev.deviceId,
      deviceName: dev.model,
      source: "load",
      name: "Session Load",
      dedupeWithLatest: true,
    },
    storage
  );
  assert.equal(dup.deduplicated, true);
  assert.equal(loadSavedBackups(storage).length, 1);

  // Latest backup lookup strictly isolates by deviceId
  assert.equal(getLatestBackupForDevice(loadSavedBackups(storage), { deviceId: dev.deviceId, sectorSize: 255 })?.id, s1.entry.id);
  assert.equal(getLatestBackupForDevice(loadSavedBackups(storage), { deviceId: "046d:c08b", sectorSize: 255 }), null);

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

  // Storage estimator & bulk delete
  assert.ok(estimateBackupStorageBytes(storage) > 0);
  assert.match(formatByteSize(estimateBackupStorageBytes(storage)), /KB/);

  const s2 = saveBackupEntry(
    { backup: initialDoc, deviceId: dev.deviceId, source: "manual", name: "Second", dedupeWithLatest: false },
    storage
  );
  assert.equal(loadSavedBackups(storage).length, 2);
  const del = deleteSavedBackups([s1.entry.id, s2.entry.id], storage);
  assert.equal(del.removedCount, 2);
  assert.equal(loadSavedBackups(storage).length, 0);

  const s3 = saveBackupEntry({ backup: initialDoc, deviceId: dev.deviceId, source: "manual", name: "Third" }, storage);
  assert.equal(deleteSavedBackup(s3.entry.id, storage).length, 0);

  await dev.close();
});

test("Legacy v1 permanent backups auto-migrate cleanly into Saved Backups", async () => {
  const storage = createMockStorage();
  const dev = await G502Device.connect(createVirtualG502X());
  const baseDoc = await dev.dumpBackup();
  const p1 = await dev.readProfile(1);
  p1.dpi[0] = 3200;
  const editedDoc = buildPatchedBackupDocument(baseDoc, {
    updatedSectors: new Map([[1, p1.encode()]]),
    createdAt: "2026-12-18T12:10:00.000Z",
  });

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
  assert.equal(storage.getItem(LEGACY_V1_STORAGE_KEY), null);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].source, "initial");
  assert.equal(backupSectorsEqual(saved[0].backup, baseDoc), true);

  await dev.close();
});

test("filterRecords, paginateBackups, and URL params work cleanly for both Changes and Backups tabs", () => {
  const savedSample = [
    {
      id: "s1",
      source: "initial",
      deviceId: "046d:c098",
      deviceName: "G502 X LIGHTSPEED",
      name: "Original (Initial)",
      summary: "Active: Slot 1 · 1000 Hz · DPI 800/1600",
      createdAt: "2026-12-18T10:00:00Z",
    },
    {
      id: "s2",
      source: "load",
      deviceId: "046d:c098",
      deviceName: "G502 X LIGHTSPEED",
      name: "Session Load",
      summary: "Active: Slot 1 · 500 Hz · DPI 400/800",
      createdAt: "2026-12-18T10:05:00Z",
    },
    {
      id: "s3",
      source: "manual",
      deviceId: "046d:c08b",
      deviceName: "G502 HERO",
      name: "FPS Tournament",
      summary: "Active: Slot 2 · 500 Hz · DPI 400/800",
      createdAt: "2026-12-18T10:10:00Z",
    },
  ];

  assert.deepEqual(
    filterRecords(savedSample, { query: "hero fps" }).map((e) => e.id),
    ["s3"]
  );
  // "load" source filter matches both "load" and "initial"
  assert.deepEqual(
    filterRecords(savedSample, { source: "load" }).map((e) => e.id),
    ["s1", "s2"]
  );
  assert.deepEqual(
    filterRecords(savedSample, { deviceId: "046d:c098", deviceOnly: true }).map((e) => e.id),
    ["s1", "s2"]
  );

  // Change item search filtering
  const changeSample = [
    {
      id: "sec:1:btn:4",
      scopeLabel: "Slot 1 · FPS",
      category: "Button",
      fieldLabel: "G6 (DPI Shift)",
      beforeText: "dpi-shift",
      afterText: "gshift",
      description: "Slot 1 · G6: dpi-shift → gshift",
    },
  ];
  assert.deepEqual(
    filterRecords(changeSample, { query: "g6 gshift" }).map((e) => e.id),
    ["sec:1:btn:4"]
  );

  // Pagination & clamping
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `x${i + 1}` }));
  const p2 = paginateBackups(many, { page: 2, pageSize: 5 });
  assert.equal(p2.page, 2);
  assert.equal(p2.totalPages, 3);
  assert.equal(p2.from, 6);
  assert.equal(p2.to, 10);
  assert.equal(paginateBackups(many, { page: 99, pageSize: 5 }).page, 3);

  // URL param round-trips for Changes tab
  const qsChanges = buildUrlViewParams({
    tab: "changes",
    query: "dpi",
    page: 2,
    pageSize: 5,
  });
  assert.equal(qsChanges, "?tab=changes&q=dpi&page=2&per=5");
  assert.deepEqual(parseUrlViewParams(qsChanges), {
    tab: "changes",
    query: "dpi",
    source: "all",
    page: 2,
    pageSize: 5,
    deviceOnly: false,
  });

  // URL param round-trips for Backups tab
  const qsBackups = buildUrlViewParams({
    tab: "backups",
    query: "500 Hz",
    source: "load",
    page: 2,
    pageSize: 20,
    deviceOnly: true,
  });
  assert.equal(qsBackups, "?tab=backups&q=500+Hz&source=load&page=2&per=20&device=1");
  assert.deepEqual(parseUrlViewParams(qsBackups), {
    tab: "backups",
    query: "500 Hz",
    source: "load",
    page: 2,
    pageSize: 20,
    deviceOnly: true,
  });

  // Global tab URL param round-trip
  assert.equal(buildUrlViewParams({ tab: "global" }), "?tab=global");
  assert.equal(parseUrlViewParams("?tab=global").tab, "global");
});

test("G502 X PLUS format-5 lighting & timer changes diff cleanly and selectively revert atomically", async () => {
  const dev = await G502Device.connect(createVirtualG502XPlus());
  const baseDoc = await dev.dumpBackup();

  const p1 = await dev.readProfile(1);
  p1.setActive8071Led(LedEffect.fixed([0x06, 0xd6, 0xf0], { layout8071: true })); // switches slot 0 -> slot 1 + ledFlags bit0
  p1.setInactive8071Led(LedEffect.breathing([0x00, 0xff, 0xff], 5000, 50, { layout8071: true })); // switches alt0 -> alt1 + bit1
  p1.dimAfterSeconds = 300;
  p1.lightsOffAfterSeconds = null;
  await dev.writeProfile(1, p1);

  const curDoc = await dev.dumpBackup();
  const detailed = computeDetailedChanges(baseDoc, curDoc, { deviceId: dev.deviceId });
  const kinds = detailed.items.map((i) => i.kind).sort();
  assert.deepEqual(kinds, ["dim_after", "led_8071_active", "led_8071_inactive", "lights_off"]);

  // Selectively revert ONLY active lighting -> restores leds[0], leds[1], and ledFlags bit 0 while keeping inactive + timers
  const activeItem = detailed.items.find((i) => i.kind === "led_8071_active");
  const partial = computeSelectiveRevertSectors(baseDoc, curDoc, [activeItem]);
  assert.equal(partial.sectorsToWrite.length, 1);
  await dev.writeSector(1, partial.sectorsToWrite[0].data);

  const midDoc = await dev.dumpBackup();
  const midDetailed = computeDetailedChanges(baseDoc, midDoc, { deviceId: dev.deviceId });
  assert.deepEqual(
    midDetailed.items.map((i) => i.kind).sort(),
    ["dim_after", "led_8071_inactive", "lights_off"]
  );
  const pMid = await dev.readProfile(1);
  assert.equal(pMid.getActive8071Led().effect, 0x0f); // Pulsar Point back
  assert.equal(pMid.getInactive8071Led().effect, 0x0a); // Breathing kept
  assert.equal(pMid.ledFlags & 0x03, 0x01); // bit 0 restored, bit 1 kept

  // Revert remaining 3 items -> reproduces baseline byte-for-byte
  const full = computeSelectiveRevertSectors(baseDoc, midDoc, midDetailed.items);
  await dev.writeSector(1, full.sectorsToWrite[0].data);
  const finalDoc = await dev.dumpBackup();
  assert.equal(backupSectorsEqual(baseDoc, finalDoc), true);

  await dev.close();
});

test("Format 10 independent X/Y DPI edits diff cleanly and selectively revert both X and Y bytes without raw diffs", async () => {
  const dev = await G502Device.connect(createVirtualG502XPlus({ profileFormat: 10 }));
  const baseDoc = await dev.dumpBackup();

  // Edit stage 2 (index 1) split X=1500 / Y=1200, and stage 3 (index 2) linked to 2000
  const p1 = await dev.readProfile(1);
  assert.equal(p1.hasSeparateDpiY, true);
  assert.equal(p1.layout8071, true);
  p1.setStageDpi(1, 1500, 1200);
  p1.setStageDpi(2, 2000);
  await dev.writeProfile(1, p1);

  const curDoc = await dev.dumpBackup();
  // Verify diff both WITH explicit profileFormat=10 and WITHOUT (offline auto-detect via 0x56..0x5F)
  for (const opts of [{ deviceId: dev.deviceId, profileFormat: 10 }, { deviceId: dev.deviceId }]) {
    const detailed = computeDetailedChanges(baseDoc, curDoc, opts);
    assert.deepEqual(
      detailed.items.map((i) => [i.kind, i.index, i.beforeText, i.afterText]),
      [
        ["dpi_stage", 1, "1200 DPI", "1500×1200 DPI"],
        ["dpi_stage", 2, "1600 DPI", "2000 DPI"],
      ]
    );
    // Zero false raw_sector_other items!
    assert.equal(detailed.items.some((i) => i.kind === "raw_sector_other"), false);
  }

  // Selectively revert ONLY stage 2 (index 1) -> restores both X and Y on stage 2 while keeping stage 3 at 2000
  const detailed = computeDetailedChanges(baseDoc, curDoc, { deviceId: dev.deviceId, profileFormat: 10 });
  const stage2Item = detailed.items.find((i) => i.index === 1);
  const partial = computeSelectiveRevertSectors(baseDoc, curDoc, [stage2Item], {
    deviceId: dev.deviceId,
    profileFormat: 10,
  });
  assert.equal(partial.sectorsToWrite.length, 1);
  await dev.writeSector(1, partial.sectorsToWrite[0].data);

  const pMid = await dev.readProfile(1);
  assert.equal(pMid.dpi[1], 1200);
  assert.equal(pMid.effectiveDpiY(1), 1200);
  assert.equal(pMid.dpi[2], 2000);
  assert.equal(pMid.effectiveDpiY(2), 2000);

  // Revert remaining stage 3 -> byte-exact match with baseline
  const midDoc = await dev.dumpBackup();
  const midDetailed = computeDetailedChanges(baseDoc, midDoc, { deviceId: dev.deviceId, profileFormat: 10 });
  assert.equal(midDetailed.items.length, 1);
  const full = computeSelectiveRevertSectors(baseDoc, midDoc, midDetailed.items, {
    deviceId: dev.deviceId,
    profileFormat: 10,
  });
  await dev.writeSector(1, full.sectorsToWrite[0].data);
  const finalDoc = await dev.dumpBackup();
  assert.equal(backupSectorsEqual(baseDoc, finalDoc), true);

  await dev.close();
});
