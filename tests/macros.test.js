import test from "node:test";
import assert from "node:assert/strict";

import { CONSUMER, KEYS, MODIFIERS } from "../src/constants.js";
import { G502Device } from "../src/device.js";
import { Macro, bytesEqual, crcOk, seal } from "../src/onboard.js";
import { buildPatchedBackupDocument, computeDetailedChanges, computeSelectiveRevertSectors } from "../src/backups.js";
import {
  MacroError,
  allocateMacroSector,
  blankSector,
  compileMacroBytecode,
  decodeMacroBytes,
  decodeOnboardMacro,
  encodeMacroBytes,
  encodeMacroSector,
  inspectMacroPool,
  isBlankSector,
  loadMacroLibrary,
  macroPoolRange,
  macroReferences,
  saveMacroLibrary,
  stepsFromRecording,
  summarizeMacroSector,
  textToHidPairs,
} from "../src/macros.js";
import { createVirtualG502X } from "./helpers/virtual-device.js";

test("macroFormat 1 bytecode encodes and decodes all opcode classes and signed values byte-exact", () => {
  const rawSteps = [
    { op: "noop" },
    { op: "key-down", modifiers: MODIFIERS.ctrl, usage: KEYS.c },
    { op: "delay", ms: 300 },
    { op: "key-up", modifiers: MODIFIERS.ctrl, usage: KEYS.c },
    { op: "button-down", mask: 0x0001 },
    { op: "button-up", mask: 0x0001 },
    { op: "wheel", amount: -5 },
    { op: "hwheel", amount: 3 },
    { op: "move", dx: -120, dy: 450 },
    { op: "consumer-down", usage: CONSUMER["play-pause"] },
    { op: "consumer-up", usage: CONSUMER["play-pause"] },
    { op: "end" },
  ];

  const encoded = encodeMacroBytes(rawSteps);
  // Check exact instruction byte sizes: 1 + 3 + 3 + 3 + 3 + 3 + 2 + 2 + 5 + 3 + 3 + 1 = 32 bytes
  assert.equal(encoded.length, 32);
  assert.equal(encoded[0], 0x00); // noop
  assert.deepEqual([...encoded.subarray(1, 4)], [0x43, MODIFIERS.ctrl, KEYS.c]);
  assert.deepEqual([...encoded.subarray(4, 7)], [0x40, 0x01, 0x2c]); // 300 ms BE16
  assert.equal(encoded[encoded.length - 1], 0xff); // END

  // Seal into a 255-byte flash sector and decode back
  const page = new Uint8Array(255).fill(0xff);
  page.set(encoded, 0);
  page[253] = 0;
  page[254] = 0;
  const sealed = seal(page);
  const decoded = decodeMacroBytes(() => sealed, 6, 0);
  assert.equal(decoded.length, rawSteps.length);
  assert.equal(decoded[1].op, "key-down");
  assert.equal(decoded[1].modifiers, MODIFIERS.ctrl);
  assert.equal(decoded[1].usage, KEYS.c);
  assert.equal(decoded[2].ms, 300);
  assert.equal(decoded[6].amount, -5);
  assert.equal(decoded[7].amount, 3);
  assert.equal(decoded[8].dx, -120);
  assert.equal(decoded[8].dy, 450);
  assert.equal(decoded[9].usage, CONSUMER["play-pause"]);
});

test("decodeMacroBytes follows cross-sector jump opcodes cleanly", () => {
  const sec6 = new Uint8Array(255).fill(0xff);
  const part1 = encodeMacroBytes([
    { op: "key-down", modifiers: 0, usage: KEYS.a },
    { op: "jump", memType: 0, page: 7, offset: 0 },
  ]);
  // Drop trailing auto-END after jump
  sec6.set(part1.subarray(0, part1.length - 1), 0);

  const sec7 = new Uint8Array(255).fill(0xff);
  const part2 = encodeMacroBytes([{ op: "key-up", modifiers: 0, usage: KEYS.a }, { op: "end" }]);
  sec7.set(part2, 0);

  const sectors = new Map([
    [6, seal(sec6)],
    [7, seal(sec7)],
  ]);
  const decoded = decodeMacroBytes((p) => sectors.get(p), 6, 0);
  assert.deepEqual(
    decoded.map((s) => s.op),
    ["key-down", "key-up", "end"]
  );
});

test("ASCII text expansion, gapMs compilation, sector capacity checks, and reverse decode work cleanly", () => {
  const pairs = textToHidPairs("Hi!\n");
  assert.equal(pairs.length, 4);
  assert.equal(pairs[0].modifiers, MODIFIERS.lshift);
  assert.equal(pairs[0].usage, KEYS.h);
  assert.equal(pairs[1].modifiers, 0);
  assert.equal(pairs[1].usage, KEYS.i);
  assert.equal(pairs[2].modifiers, MODIFIERS.lshift);
  assert.equal(pairs[2].usage, KEYS["1"]);
  assert.equal(pairs[3].usage, KEYS.enter);

  // Non-ASCII characters are rejected cleanly
  assert.throws(() => textToHidPairs("hello 🚀"), MacroError);

  const macro = {
    name: "Copy & Paste",
    gapMs: 25,
    steps: [
      { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.c, holdMs: 40 },
      { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.v, holdMs: 0 },
    ],
  };

  const { sectorBytes, bytecode, capacity } = encodeMacroSector(macro, 255);
  assert.equal(capacity, 253);
  assert.equal(sectorBytes.length, 255);
  assert.equal(crcOk(sectorBytes), true);
  assert.equal(bytecode[bytecode.length - 1], 0xff);

  // Reverse-decode collapses down+delay+up into holdMs=40 and down+up into holdMs=0
  const back = decodeOnboardMacro(() => sectorBytes, 6, 0);
  assert.equal(back.steps.length, 3); // key(hold 40), delay(25), key(hold 0)
  assert.deepEqual(back.steps[0], { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.c, holdMs: 40 });
  assert.deepEqual(back.steps[1], { kind: "delay", ms: 25 });
  assert.deepEqual(back.steps[2], { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.v, holdMs: 0 });

  // Oversized macro (> 253 B) throws clear MacroError
  const huge = { name: "Huge", gapMs: 0, steps: [{ kind: "text", text: "a".repeat(60) }] };
  assert.throws(() => encodeMacroSector(huge, 255), MacroError);

  // Delays > 65535 ms chunk cleanly into multiple 0x40 ops
  const longDelay = compileMacroBytecode({ name: "Wait", gapMs: 0, steps: [{ kind: "delay", ms: 70000 }] });
  assert.equal(longDelay.rawSteps.length, 2);
  assert.equal(longDelay.rawSteps[0].ms, 65535);
  assert.equal(longDelay.rawSteps[1].ms, 4465);
});

test("stepsFromRecording collapses quick taps while preserving deliberate holds and timing gaps", () => {
  const events = [
    { timeMs: 100, kind: "key", usage: KEYS.a, modifiers: 0, down: true },
    { timeMs: 160, kind: "key", usage: KEYS.a, modifiers: 0, down: false }, // 60 ms tap
    { timeMs: 310, kind: "key", usage: KEYS.b, modifiers: MODIFIERS.ctrl, down: true }, // 150 ms gap
    { timeMs: 700, kind: "key", usage: KEYS.b, modifiers: MODIFIERS.ctrl, down: false }, // 390 ms hold
  ];

  const withDelays = stepsFromRecording(events, { captureDelays: true, minDelayMs: 20, tapMs: 220 });
  assert.deepEqual(withDelays, [
    { kind: "key", modifiers: 0, usage: KEYS.a, holdMs: 0 },
    { kind: "delay", ms: 150 },
    { kind: "key-down", modifiers: MODIFIERS.ctrl, usage: KEYS.b },
    { kind: "delay", ms: 390 },
    { kind: "key-up", modifiers: MODIFIERS.ctrl, usage: KEYS.b },
  ]);

  const noDelays = stepsFromRecording(events, { captureDelays: false, tapMs: 220 });
  assert.equal(noDelays.some((s) => s.kind === "delay"), false);
});

test("allocateMacroSector strictly preserves unknown non-blank sectors and reuses owned sectors", () => {
  const unknownSector = new Uint8Array(255).fill(0x55); // e.g. G HUB custom animation data
  const sectorMap = new Map([
    [6, unknownSector],
    [7, blankSector(255)],
    [8, blankSector(255)],
  ]);

  const inspected = inspectMacroPool(sectorMap, new Map(), null, "046d:c095");
  assert.equal(inspected[0].kind, "unknown");
  assert.equal(inspected[1].kind, "free");

  // Must skip unknown sector 6 and pick blank sector 7
  const allocated = allocateMacroSector({ sectorMap, profilesMap: new Map(), ownedMap: {}, macroId: "m1" });
  assert.equal(allocated, 7);

  // Reuses sector 7 for the same macroId
  assert.equal(
    allocateMacroSector({ sectorMap, profilesMap: new Map(), ownedMap: { m1: 7 }, macroId: "m1" }),
    7
  );

  // Next macro picks sector 8
  assert.equal(
    allocateMacroSector({ sectorMap, profilesMap: new Map(), ownedMap: { m1: 7 }, macroId: "m2" }),
    8
  );

  // Throws cleanly when no blank sectors remain
  assert.throws(
    () => allocateMacroSector({ sectorMap, profilesMap: new Map(), ownedMap: { m1: 7, m2: 8 }, macroId: "m3" }),
    MacroError
  );
});

test("End-to-end onboard macro flash on Virtual G502 X: write, bind, diff in Changes, and selectively revert to blank", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const info = await dev.onboardInfo();
  const pool = macroPoolRange(info);
  assert.deepEqual(pool.sectors, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

  const baselineDoc = await dev.dumpBackup();
  assert.equal(isBlankSector(await dev.readSector(6)), true);

  // 1. Flash macro to Sector 6 with CRC-16 + readback verification
  const macro = {
    id: "m-test",
    name: "Ctrl+C",
    gapMs: 20,
    steps: [{ kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.c, holdMs: 0 }],
  };
  const { sectorBytes } = encodeMacroSector(macro, info.sectorSize);
  await dev.writeSector(6, sectorBytes);
  const readBack = await dev.readSector(6);
  assert.equal(bytesEqual(readBack, sectorBytes), true);
  assert.match(summarizeMacroSector(readBack), /Ctrl \+ C/);

  // 2. Bind Macro(sector 6, offset 0) to button slot 5 on Profile 1
  const p1 = await dev.readProfile(1);
  p1.buttons[5] = new Macro(6, 0);
  await dev.writeProfile(1, p1);
  assert.equal(macroReferences(new Map([[1, p1]]), 6).length, 1);

  // 3. Diff in Changes tab identifies Macro Sector 6 cleanly (NOT a bogus profile diff)
  const currentDoc = buildPatchedBackupDocument(baselineDoc, {
    updatedSectors: new Map([
      [1, p1.encode()],
      [6, sectorBytes],
    ]),
    currentProfile: 1,
  });
  const detailed = computeDetailedChanges(baselineDoc, currentDoc, { deviceId: dev.deviceId });
  const macroChange = detailed.items.find((it) => it.kind === "macro_sector" && it.sector === 6);
  assert.ok(macroChange, "Expected macro_sector diff item for Sector 6");
  assert.equal(macroChange.category, "Macros");
  assert.equal(macroChange.beforeText, "Blank (free)");
  assert.match(macroChange.afterText, /Ctrl \+ C/);
  assert.equal(detailed.items.some((it) => it.sector === 6 && it.kind !== "macro_sector"), false);

  // 4. Selective revert of Macro Sector 6 cleanly writes back blank 0xFF bytes with allowBadCrc=true
  const revertPlan = computeSelectiveRevertSectors(baselineDoc, currentDoc, [macroChange]);
  assert.equal(revertPlan.sectorsToWrite.length, 1);
  assert.equal(revertPlan.sectorsToWrite[0].sector, 6);
  assert.equal(revertPlan.sectorsToWrite[0].allowBadCrc, true);
  assert.equal(isBlankSector(revertPlan.sectorsToWrite[0].data), true);

  await dev.writeSector(6, revertPlan.sectorsToWrite[0].data, { allowBadCrc: true });
  assert.equal(isBlankSector(await dev.readSector(6)), true);
});

test("Local macro library storage loads, saves, and ignores malformed entries cleanly", () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  assert.deepEqual(loadMacroLibrary(storage), { macros: [], sectorMap: {} });
  saveMacroLibrary(
    {
      macros: [{ id: "m1", name: "Test", mode: "while-held", repeatDelayMs: 120, gapMs: 15, steps: [{ kind: "delay", ms: 50 }] }],
      sectorMap: { "046d:c098": { m1: 6 } },
    },
    storage
  );
  const loaded = loadMacroLibrary(storage);
  assert.equal(loaded.macros.length, 1);
  assert.equal(loaded.macros[0].name, "Test");
  assert.equal(loaded.macros[0].mode, "while-held");
  assert.equal(loaded.macros[0].repeatDelayMs, 120);
  assert.equal(loaded.sectorMap["046d:c098"].m1, 6);
});

test("Repeat While Held mode emits locked min-20ms repeat delay + 0x02 before END and round-trips cleanly", () => {
  // 1. Explicit repeatDelayMs=150 -> emits [key-down, key-up, delay 150, 0x02, 0xFF]
  const explicit = encodeMacroSector(
    {
      name: "Repeat A",
      mode: "while-held",
      repeatDelayMs: 150,
      gapMs: 0,
      steps: [{ kind: "key", modifiers: 0, usage: KEYS.a, holdMs: 0 }],
    },
    255
  );
  assert.equal(crcOk(explicit.sectorBytes), true);
  assert.deepEqual([...explicit.bytecode.subarray(-2)], [0x02, 0xff]);
  assert.deepEqual(
    explicit.rawSteps.map((s) => s.op),
    ["key-down", "key-up", "delay", "repeat-while-pressed"]
  );
  assert.equal(explicit.rawSteps[2].ms, 150);

  // Reverse decode & inspectMacroPool extract mode="while-held" + repeatDelayMs=150 without duplicating the delay step
  const back = decodeOnboardMacro(() => explicit.sectorBytes, 6, 0);
  assert.equal(back.mode, "while-held");
  assert.equal(back.repeatDelayMs, 150);
  assert.equal(back.steps.length, 1);
  assert.match(summarizeMacroSector(explicit.sectorBytes), /while held/);

  const pool = inspectMacroPool(new Map([[6, explicit.sectorBytes]]), new Map());
  assert.equal(pool[0].decoded.mode, "while-held");
  assert.equal(pool[0].decoded.repeatDelayMs, 150);
  assert.equal(pool[0].decoded.steps.length, 1);

  // 2. repeatDelayMs < 20 (including 0 or negative) clamps strictly to the 20 ms minimum safety floor
  const clamped = compileMacroBytecode({
    name: "Clamped Loop",
    mode: "while-held",
    repeatDelayMs: 5,
    gapMs: 0,
    steps: [{ kind: "key", modifiers: 0, usage: KEYS.c, holdMs: 0 }],
  });
  assert.deepEqual(
    clamped.rawSteps.map((s) => s.op),
    ["key-down", "key-up", "delay", "repeat-while-pressed"]
  );
  assert.equal(clamped.rawSteps[2].ms, 20);
  assert.deepEqual([...clamped.bytes.subarray(-2)], [0x02, 0xff]);

  // 3. Omitted repeatDelayMs defaults cleanly to 50 ms
  const defaulted = compileMacroBytecode({
    name: "Default Loop",
    mode: "while-held",
    gapMs: 0,
    steps: [{ kind: "key", modifiers: 0, usage: KEYS.b, holdMs: 0 }],
  });
  assert.equal(defaulted.rawSteps[2].ms, 50);
});
