import test from "node:test";
import assert from "node:assert/strict";

import { generateUdevRules, resolveModel, X_POSITIONS, HERO_POSITIONS } from "../src/constants.js";
import {
  Binding,
  Consumer,
  Directory,
  DirEntry,
  Disabled,
  Key,
  LedEffect,
  Macro,
  MouseButton,
  Profile,
  Special,
  Unassigned,
  UnknownBinding,
  bytesEqual,
  bytesToHex,
  crc16,
  crcOk,
  createBackupDocument,
  encodeDpiWordsToPages2202,
  exportSingleProfile,
  hasDpiTerminator,
  hexToBytes,
  importSingleProfile,
  parseBackupDocument,
  parseDpiList2201,
  parseDpiPages2202,
  parseDpiWords,
  parseReportIntervals8060,
  parseReportRates8061,
  seal,
  snapDpi,
  stepDpi,
} from "../src/onboard.js";
import {
  REAL_HERO_SECTORS_HEX,
  REAL_X_FMT10_ROM_DIR_HEX,
  REAL_X_LIGHTSPEED_DIR_HEX,
  REAL_X_LIGHTSPEED_PROFILE1_HEX,
  REAL_X_ROM_PROFILE1_HEX,
  REAL_X_ROM_PROFILE2_HEX,
  X_LIGHTSPEED_44K_DPI_WORDS,
} from "./helpers/virtual-device.js";

test("CRC-16/CCITT-FALSE matches standard check value 0x29B1", () => {
  const bytes = new TextEncoder().encode("123456789");
  assert.equal(crc16(bytes), 0x29b1);
});

test("Real G502 HERO user sectors validate CRC and round-trip byte-for-byte", () => {
  for (const sector of [0x0001, 0x0002, 0x0003, 0x0004, 0x0005]) {
    const raw = hexToBytes(REAL_HERO_SECTORS_HEX[sector]);
    assert.equal(raw.length, 255);
    assert.equal(crcOk(raw), true, `sector 0x${sector.toString(16)} should have valid CRC`);
    const decoded = Profile.decode(raw);
    const encoded = decoded.encode();
    assert.equal(bytesEqual(encoded, raw), true, `sector 0x${sector.toString(16)} must round-trip byte-exact`);
  }
});

test("Real G502 HERO ROM profiles round-trip payload byte-for-byte (ignoring missing ROM CRC)", () => {
  for (const sector of [0x0101, 0x0102, 0x0103, 0x0104, 0x0105]) {
    const raw = hexToBytes(REAL_HERO_SECTORS_HEX[sector]);
    const decoded = Profile.decode(raw);
    assert.equal(decoded.name, null);
    const encoded = decoded.encode();
    assert.equal(crcOk(encoded), true);
    assert.equal(bytesEqual(encoded.subarray(0, 253), raw.subarray(0, 253)), true);
  }
});

test("Real G502 X LIGHTSPEED sector (format 3/10 layout) round-trips byte-exact and preserves scroll slots & timeouts", () => {
  const dirRaw = hexToBytes(REAL_X_LIGHTSPEED_DIR_HEX);
  assert.equal(crcOk(dirRaw), true);
  const dir = Directory.decode(dirRaw);
  assert.deepEqual(
    dir.entries.map((e) => [e.sector, e.enabled]),
    [
      [1, true],
      [2, true],
      [3, false],
      [4, false],
      [5, false],
    ]
  );
  assert.equal(bytesEqual(dir.encode(255), dirRaw), true);

  const profRaw = hexToBytes(REAL_X_LIGHTSPEED_PROFILE1_HEX);
  assert.equal(crcOk(profRaw), true);
  const prof = Profile.decode(profRaw);
  assert.equal(prof.name, "PROFILE_NAME_DEFAULT");
  assert.equal(prof.label, null);
  // Scroll wheel slots 11 & 12 preserved verbatim
  assert.equal(prof.buttons[11].fn, 0x10);
  assert.equal(prof.buttons[12].fn, 0x11);
  assert.equal(bytesEqual(prof.encode(), profRaw), true);

  // Real G502 X LIGHTSPEED MPM 30.01.B0019 format-10 ROM directory & profiles round-trip payload-exact
  const romDir10 = Directory.decode(hexToBytes(REAL_X_FMT10_ROM_DIR_HEX));
  assert.deepEqual(
    romDir10.entries.map((e) => [e.sector, e.enabled]),
    [
      [0x0101, true],
      [0x0102, true],
    ]
  );

  for (const hex of [REAL_X_ROM_PROFILE1_HEX, REAL_X_ROM_PROFILE2_HEX]) {
    const raw = hexToBytes(hex);
    const decoded = Profile.decode(raw);
    const encoded = decoded.encode();
    assert.equal(crcOk(encoded), true);
    assert.equal(bytesEqual(encoded.subarray(0, 253), raw.subarray(0, 253)), true);
  }

  // Format 10 (0x0A) with 44,000 DPI (0xABE0 LE16) preserves scroll slots & power timeouts verbatim
  const rom2 = hexToBytes(REAL_X_ROM_PROFILE2_HEX);
  const p10 = Profile.decode(seal(rom2));
  assert.equal(p10.reportRateHz, 500);
  p10.dpi[4] = 44000;
  const encoded10 = p10.encode();
  assert.equal(crcOk(encoded10), true);
  const decoded10 = Profile.decode(encoded10);
  assert.equal(decoded10.dpi[4], 44000);
  // Power-save & power-off timeouts at offsets 28..31 (3c 00 2c 01) survived untouched
  assert.equal(bytesToHex(encoded10.subarray(28, 32)), "3c002c01");
  // Scroll slots 11 & 12 and G-Shift media volume keys survived untouched
  assert.equal(decoded10.buttons[11].fn, 0x10);
  assert.equal(decoded10.buttons[12].fn, 0x11);
  assert.equal(decoded10.gshift[11].describe(), "media volume-down");
  assert.equal(decoded10.gshift[12].describe(), "media volume-up");
});

test("Profile edit touches ONLY the edited bytes + CRC bytes", () => {
  const original = hexToBytes(REAL_HERO_SECTORS_HEX[0x0003]);
  const p = Profile.decode(original);
  p.name = "Test";
  p.gshift[6] = Binding.parse("key:ctrl+x");
  const data = p.encode();
  assert.equal(crcOk(data), true);

  const changed = [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== original[i]) changed.push(i);
  }
  for (const idx of changed) {
    const allowed =
      (idx >= 160 && idx < 208) || // UTF-16LE name
      (idx >= 120 && idx < 124) || // gshift[6] = 96 + 6*4 = 120..123
      idx === 253 ||
      idx === 254;                 // CRC-16
    assert.equal(allowed, true, `unexpected byte mutation at offset ${idx}`);
  }
  const reread = Profile.decode(data);
  assert.equal(reread.name, "Test");
  assert.equal(reread.gshift[6].modifiers, 0x01);
  assert.equal(reread.gshift[6].usage, 0x1b);
});

test("UTF-16LE profile name truncates cleanly at 24 code units without splitting surrogate pairs", () => {
  const p = Profile.decode(hexToBytes(REAL_HERO_SECTORS_HEX[0x0003]));
  p.name = "x".repeat(40);
  assert.equal(Profile.decode(p.encode()).name, "x".repeat(24));

  // 23 ASCII chars + 1 emoji (2 UTF-16 code units) => should trim to 23 chars, not broken high surrogate
  p.name = "a".repeat(23) + "🚀";
  const decoded = Profile.decode(p.encode()).name;
  assert.equal(decoded, "a".repeat(23));
});

test("Bindings parse, encode, decode, and preserve unknown bytes", () => {
  const cases = [
    ["left", "80010001"],
    ["back", "80010008"],
    ["forward", "80010010"],
    ["key:ctrl+shift+t", "80020317"],
    ["key:f13", "80020068"],
    ["media:volume-up", "800300e9"],
    ["dpi-shift", "9007ffff"],
    ["gshift", "900bffff"],
    ["profile-select:3", "900dff03"],
    ["disabled", "8000ffff"],
    ["unassigned", "ffffffff"],
  ];
  for (const [text, hex] of cases) {
    const b = Binding.parse(text);
    assert.equal(bytesToHex(b.encode()), hex, `encode ${text}`);
    const dec = Binding.decode(hexToBytes(hex));
    assert.equal(dec.equals(b), true, `decode ${hex}`);
  }

  // Macro & UnknownBinding round-trip
  const macroRaw = hexToBytes("00060010");
  const macro = Binding.decode(macroRaw);
  assert.ok(macro instanceof Macro);
  assert.equal(macro.page, 6);
  assert.equal(macro.offset, 16);
  assert.equal(bytesToHex(macro.encode()), "00060010");

  const unkRaw = hexToBytes("a1b2c3d4");
  const unk = Binding.decode(unkRaw);
  assert.ok(unk instanceof UnknownBinding);
  assert.equal(bytesToHex(unk.encode()), "a1b2c3d4");
});

test("LedEffect preserves unknown waveform byte when effect unchanged and drops stale bytes on switch", () => {
  const breathing = Profile.decode(hexToBytes(REAL_HERO_SECTORS_HEX[0x0002])).leds[0];
  assert.equal(breathing.effect, 0x0a);
  assert.equal(breathing.brightness, 100);
  assert.equal(breathing.periodMs, 8000);

  const cycle = LedEffect.cycle(5000, 50);
  assert.equal(bytesToHex(cycle.encode()), "0300000000001388320000");

  const customRaw = new Uint8Array(breathing.raw);
  customRaw[6] = 0x05; // sharkfin waveform
  const kept = new LedEffect({ effect: 0x0a, color: [1, 2, 3], periodMs: 1000, intensity: 0, raw: customRaw });
  assert.equal(kept.encode()[6], 0x05);
});

test("Directory decode/encode handles blank sectors, disabling, and shrinking cleanly", () => {
  assert.equal(Directory.decode(new Uint8Array(255).fill(0x00)), null);
  assert.equal(Directory.decode(new Uint8Array(255).fill(0xff)), null);

  const rawDir = hexToBytes(REAL_HERO_SECTORS_HEX[0x0000]);
  const dir = Directory.decode(rawDir);
  assert.equal(bytesEqual(dir.encode(255), rawDir), true);

  dir.entries[3].enabled = false;
  const disabledBytes = dir.encode(255);
  const diff = [];
  for (let i = 0; i < 255; i++) {
    if (disabledBytes[i] !== rawDir[i]) diff.push(i);
  }
  assert.deepEqual(diff, [14, 253, 254]);

  // Shrink by popping last entry
  dir.entries.pop();
  const shrunk = dir.encode(255);
  assert.equal(bytesToHex(shrunk.subarray(16, 20)), "ffff0000");
  assert.equal(bytesToHex(shrunk.subarray(20, 24)), "ffffffff");
  assert.deepEqual(
    Directory.decode(shrunk).entries.map((e) => e.sector),
    [1, 2, 3, 4]
  );
});

test("0x2201 DPI list parsing decodes 100–25,600 step 50", () => {
  const payload = hexToBytes("0064e0326400" + "00".repeat(9));
  const parsed = parseDpiList2201(payload);
  assert.equal(parsed.min, 100);
  assert.equal(parsed.max, 25600);
  assert.equal(parsed.step, 50);
  assert.deepEqual(parsed.segments, [{ min: 100, max: 25600, step: 50 }]);
});

test("0x2202 4-page split-BE16 piecewise DPI parsing matches exact MPM 30.01.B0019 wire capture", () => {
  const pages = encodeDpiWordsToPages2202(X_LIGHTSPEED_44K_DPI_WORDS, 0, 0);
  assert.equal(pages.length, 4, "40-byte stream must span exactly 4 × 13-byte pages");

  // Compare against the exact wire bytes observed on real G502 X LIGHTSPEED MPM 30.01.B0019!
  assert.equal(bytesToHex(pages[0]), "0000000064e00100c8e00201f4e00503");
  assert.equal(bytesToHex(pages[1]), "000001e8e00a07d0e0141388e0322710");
  assert.equal(bytesToHex(pages[2]), "000002e0644e20e07d7d00e0c8abe000");
  assert.equal(bytesToHex(pages[3]), "00000300000000000000000000000000");

  // Verify split BE16 boundaries:
  // 0x03E8 (1000) splits across page 0 byte 15 (0x03) and page 1 byte 3 (0xE8)
  assert.equal(pages[0][15], 0x03);
  assert.equal(pages[1][3], 0xe8);
  // 0x0000 terminator splits across page 2 byte 15 (0x00) and page 3 byte 3 (0x00)
  assert.equal(pages[2][15], 0x00);
  assert.equal(pages[3][3], 0x00);

  const chunks = pages.map((p) => p.subarray(3, 16));
  // Terminator MUST NOT be detected in pages 0..2 (byte 38 alone is only the high byte of 0x0000!)
  const first3 = new Uint8Array(39);
  first3.set(chunks[0], 0);
  first3.set(chunks[1], 13);
  first3.set(chunks[2], 26);
  assert.equal(hasDpiTerminator(first3), false);

  const all4 = new Uint8Array(52);
  all4.set(first3, 0);
  all4.set(chunks[3], 39);
  assert.equal(hasDpiTerminator(all4), true);

  const parsed = parseDpiPages2202(chunks);
  assert.equal(parsed.min, 100);
  assert.equal(parsed.max, 44000);
  assert.deepEqual(parsed.segments, [
    { min: 100, max: 200, step: 1 },
    { min: 200, max: 500, step: 2 },
    { min: 500, max: 1000, step: 5 },
    { min: 1000, max: 2000, step: 10 },
    { min: 2000, max: 5000, step: 20 },
    { min: 5000, max: 10000, step: 50 },
    { min: 10000, max: 20000, step: 100 },
    { min: 20000, max: 32000, step: 125 },
    { min: 32000, max: 44000, step: 200 },
  ]);

  // Also test disjoint piecewise ranges
  const disjoint = parseDpiWords([100, 0xe005, 500, 1000, 0xe032, 4000]);
  assert.deepEqual(disjoint.segments, [
    { min: 100, max: 500, step: 5 },
    { min: 1000, max: 4000, step: 50 },
  ]);
});

test("Piecewise snapDpi and stepDpi work cleanly across all 9 MPM 30.01.B0019 segments up to 44,000 DPI", () => {
  const { segments } = parseDpiWords(X_LIGHTSPEED_44K_DPI_WORDS);

  assert.equal(snapDpi(50, segments), 100);
  assert.equal(snapDpi(153, segments), 153);       // 100–200 step 1
  assert.equal(snapDpi(201, segments), 202);       // 200–500 step 2 (tie breaks upward)
  assert.equal(snapDpi(753, segments), 755);       // 500–1000 step 5
  assert.equal(snapDpi(1504, segments), 1500);     // 1000–2000 step 10
  assert.equal(snapDpi(2012, segments), 2020);     // 2000–5000 step 20
  assert.equal(snapDpi(5026, segments), 5050);     // 5000–10000 step 50
  assert.equal(snapDpi(10060, segments), 10100);   // 10000–20000 step 100
  assert.equal(snapDpi(25600, segments), 25625);   // 20000–32000 step 125!
  assert.equal(snapDpi(32110, segments), 32200);   // 32000–44000 step 200
  assert.equal(snapDpi(44000, segments), 44000);
  assert.equal(snapDpi(50000, segments), 44000);

  // Stepping across chained segment boundaries without getting stuck
  assert.equal(stepDpi(199, 1, segments), 200);
  assert.equal(stepDpi(200, 1, segments), 202);
  assert.equal(stepDpi(200, -1, segments), 199);
  assert.equal(stepDpi(1000, 1, segments), 1010);
  assert.equal(stepDpi(1000, -1, segments), 995);
  assert.equal(stepDpi(20000, 1, segments), 20125);
  assert.equal(stepDpi(32000, 1, segments), 32200);
  assert.equal(stepDpi(32000, -1, segments), 31875);
  assert.equal(stepDpi(44000, 1, segments), 44000);
  assert.equal(stepDpi(100, -1, segments), 100);
});

test("0x8060 and 0x8061 report rate parsing", () => {
  assert.deepEqual(parseReportIntervals8060(0x8b), [1, 2, 4, 8]);

  const r1k = parseReportRates8061(new Uint8Array([0x00, 0x0f]));
  assert.equal(r1k.mask, 0x000f);
  assert.deepEqual(
    r1k.rates.map((r) => [r.index, r.hz, r.intervalMs]),
    [
      [0, 125, 8],
      [1, 250, 4],
      [2, 500, 2],
      [3, 1000, 1],
    ]
  );

  const r8k = parseReportRates8061(new Uint8Array([0x00, 0x7f]));
  assert.deepEqual(
    r8k.rates.map((r) => r.hz),
    [125, 250, 500, 1000, 2000, 4000, 8000]
  );
});

test("g502-hub-compatible backup JSON and .g502profile export/import round-trip cleanly", () => {
  const s0 = hexToBytes(REAL_HERO_SECTORS_HEX[0x0000]);
  const s1 = hexToBytes(REAL_HERO_SECTORS_HEX[0x0001]);
  const doc = createBackupDocument({
    name: "G502 HERO Gaming Mouse",
    firmware: ["U1 69.00.B0009"],
    mode: 1,
    currentProfile: 1,
    sectorSize: 255,
    sectors: new Map([
      [0, s0],
      [1, s1],
    ]),
  });
  const parsed = parseBackupDocument(JSON.stringify(doc));
  assert.equal(parsed.sectorSize, 255);
  assert.equal(bytesEqual(parsed.sectors.get(0), s0), true);
  assert.equal(bytesEqual(parsed.sectors.get(1), s1), true);

  // Single profile share + macro stripping + model mismatch check
  const p = Profile.decode(s1);
  p.buttons[5] = new Macro(6, 0);
  const exported = exportSingleProfile(p, "046d:c08b");
  const { profile: loaded, notes } = importSingleProfile(exported, "046d:c08b", 255);
  assert.ok(loaded.buttons[5] instanceof Disabled);
  assert.equal(notes.length, 1);
  assert.throws(() => importSingleProfile(exported, "046d:c098", 255), /another mouse/);
});

test("Model resolution and udev rule generation cover all 7 G502 models & receivers", () => {
  assert.equal(resolveModel(0xc098).name, "G502 X LIGHTSPEED");
  assert.deepEqual(resolveModel(0xc098).positions, X_POSITIONS);
  assert.equal(resolveModel(0xc547, "G502 X PLUS").name, "G502 X PLUS");
  assert.equal(resolveModel(0xc545, "G502 X PLUS").name, "G502 X PLUS");
  assert.equal(resolveModel(0xc539, "G502 LIGHTSPEED Wireless Gaming Mouse").name, "G502 LIGHTSPEED");
  assert.equal(resolveModel(0xc53a, "G502 LIGHTSPEED Wireless Gaming Mouse").name, "G502 LIGHTSPEED");
  // Unlisted future receiver PID resolves longest-name match first (G502 X PLUS != G502 X!)
  assert.equal(resolveModel(0xc55f, "G502 X PLUS").name, "G502 X PLUS");
  assert.equal(resolveModel(0xc55f, "G502 X LIGHTSPEED").name, "G502 X LIGHTSPEED");
  assert.deepEqual(resolveModel(0xc08b).positions, HERO_POSITIONS);

  const udev = generateUdevRules();
  for (const pid of [
    "c08b",
    "c332",
    "c07d",
    "c08d",
    "c098",
    "c099",
    "c095",
    "c539",
    "c53a",
    "c53f",
    "c541",
    "c543",
    "c545",
    "c547",
    "c54d",
  ]) {
    assert.ok(udev.includes(`ATTRS{idProduct}=="${pid}"`), `udev missing PID ${pid}`);
  }
  for (const node of ["407F", "409F", "4099"]) {
    assert.ok(udev.includes(`KERNELS=="0003:046D:${node}.*"`), `udev missing wireless node ${node}`);
  }
});

test("G502 X PLUS format-5 lighting codecs match real G HUB captures byte-for-byte", () => {
  // Real G HUB format-5 captures from LibreHub (ghub-E1..E4) and g502-hub onboard-c095-probe-21.json
  const waveHoriz = LedEffect.wave(5000, 0x01, 100);
  assert.equal(bytesToHex(waveHoriz.encode()), "0400000000000088016413");
  const waveRev = LedEffect.wave(5000, 0x06, 80);
  assert.equal(bytesToHex(waveRev.encode()), "0400000000000088065013");
  const waveSlow = LedEffect.wave(18500, 0x01, 50);
  assert.equal(bytesToHex(waveSlow.encode()), "0400000000000044013248");

  const fixed5 = LedEffect.fixed([0x06, 0xd6, 0xf0], { layout8071: true });
  assert.equal(bytesToHex(fixed5.encode()), "0106d6f002000000000000");

  const cycle5 = LedEffect.cycle(11000, 50, { layout8071: true });
  assert.equal(bytesToHex(cycle5.encode()), "0300000000002af8320000");
  const cycle5Full = LedEffect.cycle(8000, 100, { layout8071: true });
  assert.equal(bytesToHex(cycle5Full.encode()), "0300000000001f40640000"); // literal 0x64 = 100%

  const breath5 = LedEffect.breathing([0x00, 0xff, 0xff], 5000, 100, { layout8071: true });
  assert.equal(bytesToHex(breath5.encode()), "0a00ffff13880064000000");

  const pulsar = LedEffect.pulsarPoint(32, 100);
  assert.equal(bytesToHex(pulsar.encode()), "0f00000000000020640000");
  const neutron = LedEffect.neutronNull(32, 100);
  assert.equal(bytesToHex(neutron.encode()), "1000000000000020640000");

  // Decode & verify Profile slot routing (byte 252 bit 0 = active all-slot, bit 1 = inactive all-slot)
  const baseRaw = hexToBytes(REAL_X_LIGHTSPEED_PROFILE1_HEX);
  const p = Profile.decode(baseRaw, { layout8071: true });
  assert.equal(p.dimAfterSeconds, 60);
  assert.equal(p.lightsOffAfterSeconds, 300);

  // Active Wave (all slot) + Inactive Dimmed Wave (all slot) -> ledFlags = 0x03 (ghub-E1)
  p.setActive8071Led(LedEffect.wave(5000, 0x01, 100));
  p.setInactive8071Led(LedEffect.wave(5000, 0x01, 50));
  p.dimAfterSeconds = 120;
  p.lightsOffAfterSeconds = null;
  let enc = p.encode();
  assert.equal(crcOk(enc), true);
  assert.equal(bytesToHex(enc.subarray(28, 32)), "7800ffff");
  assert.equal(bytesToHex(enc.subarray(208, 219)), "0400000000000088016413");
  assert.equal(bytesToHex(enc.subarray(219, 230)), "0000000000000000000000");
  assert.equal(bytesToHex(enc.subarray(230, 241)), "0400000000000088013213");
  assert.equal(bytesToHex(enc.subarray(241, 252)), "0000000000000000000000");
  assert.equal(enc[252], 0x03);

  // Active Cycle (primary) + Inactive Breathing (primary) -> ledFlags = 0x00 (ghub-E3)
  p.setActive8071Led(LedEffect.cycle(11000, 50, { layout8071: true }));
  p.setInactive8071Led(LedEffect.breathing([0x00, 0xff, 0xff], 5000, 100, { layout8071: true }));
  enc = p.encode();
  assert.equal(enc[252], 0x00);
  assert.equal(bytesToHex(enc.subarray(208, 219)), "0000000000000000000000");
  assert.equal(bytesToHex(enc.subarray(219, 230)), "0300000000002af8320000");
  assert.equal(bytesToHex(enc.subarray(241, 252)), "0a00ffff13880064000000");

  // Active Wave (all) + Inactive Breathing (primary) -> ledFlags = 0x01 (ghub-E4)
  p.setActive8071Led(LedEffect.wave(18500, 0x01, 50));
  enc = p.encode();
  assert.equal(enc[252], 0x01);
  const decoded = Profile.decode(enc, { layout8071: true });
  assert.equal(decoded.getActive8071Led().effect, 0x04);
  assert.equal(decoded.getActive8071Led().periodMs, 18500);
  assert.equal(decoded.getInactive8071Led().effect, 0x0a);
  assert.equal(decoded.getInactive8071Led().hexColor, "#00ffff");

  // Preserve custom stored animation (0x0C) byte-exact when untouched
  const customBytes = hexToBytes("0c02000000010020640000");
  const customEff = LedEffect.decode(customBytes, { layout8071: true });
  assert.equal(customEff.effect, 0x0c);
  assert.equal(customEff.slot, 2);
  assert.equal(bytesToHex(customEff.encode()), "0c02000000010020640000");
});

test("Real Format 10 (0x0A) G502 X PLUS sector decodes/encodes independent X/Y DPI at 0x56–0x5F byte-exact (OpenMouse #463)", () => {
  // Real hardware-tested CRC-valid Format 10 dump from OpenMouse-Project/mouse-protocol#463 (u/PIume / blnwe):
  // Stage 2 active: X=1500 (dc 05 at 0x05), Y=1200 (b0 04 at 0x58); unused stages have X=0 and leftover Y=[800, 1600, 2400, 3200]
  const fmt10Hex =
    "0101010000dc05000000000000ffffff" +
    "ff01ffff0303ffffffffffff3c002c01" +
    "80010001800100028001000480010008" +
    "80010020800100109001000090020000" +
    "8000ffff8001008080010040ffffffff" +
    "ffffffffffff2003b00440066009800c" +
    "ff".repeat(112) +
    "000000000000000000000001ffffff02" +
    "00000000000010000000000000206400" +
    "000000000000000000000000025d81";
  const raw = hexToBytes(fmt10Hex);
  assert.equal(raw.length, 255);
  assert.equal(crcOk(raw), true);

  const p = Profile.decode(raw, { layout8071: true, profileFormat: 10 });
  assert.equal(p.hasSeparateDpiY, true);
  assert.deepEqual(p.dpi, [0, 1500, 0, 0, 0]);
  assert.deepEqual(p.dpiY, [800, 1200, 1600, 2400, 3200]);
  assert.equal(p.effectiveDpiY(1), 1200);
  assert.equal(p.isDpiSplit(1), true);
  assert.deepEqual(p.dpiLevels(), [{ slot: 1, dpi: 1500, dpiY: 1200 }]);
  assert.equal(p.getActive8071Led().effect, 0x01); // Fixed white (#ffffff)
  assert.equal(p.getActive8071Led().hexColor, "#ffffff");

  // Untouched round-trip MUST be 100% byte-for-byte identical (never clobbering 0x54..0x5F with button slots 13..15)
  assert.equal(bytesEqual(p.encode(), raw), true);

  // Linked edit on stage 2 (1600 DPI) updates BOTH X (0x05..0x06) AND Y (0x58..0x59) without touching other bytes
  const linked = p.clone();
  linked.setStageDpi(1, 1600);
  const linkedBytes = linked.encode();
  assert.equal(crcOk(linkedBytes), true);
  const linkedDecoded = Profile.decode(linkedBytes, { layout8071: true, profileFormat: 10 });
  assert.equal(linkedDecoded.dpi[1], 1600);
  assert.equal(linkedDecoded.effectiveDpiY(1), 1600);
  assert.equal(linkedDecoded.isDpiSplit(1), false);
  // Check exact mutated offsets: ONLY 0x05..0x06 (X stage 2), 0x58..0x59 (Y stage 2), and 0xFD..0xFE (CRC)
  const changedOffsets = [];
  for (let i = 0; i < 255; i++) {
    if (linkedBytes[i] !== raw[i]) changedOffsets.push(i);
  }
  assert.deepEqual(changedOffsets, [5, 6, 88, 89, 253, 254]);

  // Split edit on stage 2 (X=1800, Y=900) + .g502profile export/import round-trip
  const split = p.clone();
  split.setStageDpi(1, 1800, 900);
  const exported = exportSingleProfile(split, "046d:c095");
  const parsedExport = JSON.parse(exported);
  assert.deepEqual(parsedExport.summary.dpi, [1800]);
  assert.deepEqual(parsedExport.summary.dpi_y, [900]);
  const { profile: imported } = importSingleProfile(exported, "046d:c095", 255, {
    layout8071: true,
    profileFormat: 10,
  });
  assert.equal(imported.hasSeparateDpiY, true);
  assert.equal(imported.dpi[1], 1800);
  assert.equal(imported.effectiveDpiY(1), 900);
  assert.equal(imported.isDpiSplit(1), true);

  // Re-enabling a disabled stage (stage 3, which had stale Y=2400) linked to 2000 syncs Y=2000 too
  split.setStageDpi(3, 2000);
  assert.equal(split.dpi[3], 2000);
  assert.equal(split.effectiveDpiY(3), 2000);
  assert.equal(split.isDpiSplit(3), false);
});
