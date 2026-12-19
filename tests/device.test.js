import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { APP_VERSION, DEV_MODE, isDevMode } from "../src/config.js";
import { FEATURES, HERO_POSITIONS, LED_1300_MODES, X_POSITIONS } from "../src/constants.js";
import {
  G502Device,
  MODE_ONBOARD,
  MODE_STATUS_GAMING_SURFACE,
  MODE_STATUS_LIGHTFORCE,
  ROM,
  SafetyBlockedError,
  buildModeStatusPayload,
  decodeDeviceEvent,
  decodeModeStatusBytes,
  parseBatteryVoltageReply,
  voltageMvToPercent,
} from "../src/device.js";
import { SHORT, isLinkOfflineError } from "../src/hidpp.js";
import { Binding, LedEffect, Profile, bytesEqual, crcOk } from "../src/onboard.js";
import { SIMULATOR_PRESETS, createSimulatedDevice } from "../src/simulator.js";
import { MOUSE_PHOTOS, renderMouseSvg } from "../src/svg-mouse.js";
import {
  createVirtualG502Hero,
  createVirtualG502X,
  createVirtualG502XPlus,
  createVirtualProteusCore,
} from "./helpers/virtual-device.js";

test("Safety denylist strictly blocks DFU (0x00C2) and internal/engineering features (0x18xx, 0x1Exx)", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);
  const sentBefore = virtual.sentReports.length;

  for (const blockedId of [0x00c0, 0x00c2, 0x00d0, 0x1802, 0x18a1, 0x1e00, 0x1e22, 0x1eb0]) {
    await assert.rejects(() => dev.call(blockedId, 0), SafetyBlockedError);
    assert.equal(await dev.hasFeature(blockedId), false);
  }
  // Zero HID reports sent for any blocked feature
  assert.equal(virtual.sentReports.length, sentBefore);
  await dev.close();
});

test("Virtual G502 X LIGHTSPEED (MPM 30.01.B0019): 0x2202 4-page 44K DPI, 0x8061, format 10, battery, no RGB", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  assert.equal(dev.model, "G502 X LIGHTSPEED");
  assert.equal(dev.deviceId, "046d:c098");
  assert.equal(dev.wireless, true);
  assert.equal(dev.index, 1);

  const fw = await dev.firmware();
  assert.equal(fw[0].label, "MPM 30.01.B0019");

  const info = await dev.onboardInfo();
  assert.equal(info.profileFormat, 10);
  assert.equal(info.isSupportedFormat, true);
  assert.equal(info.sectorSize, 255);
  assert.equal(info.hasGshift, true);
  assert.equal(info.hasDpiShift, true);

  // No 0x8070 LEDs on G502 X LIGHTSPEED
  assert.deepEqual(await dev.ledZones(), []);

  // Unified Battery 0x1004
  const bat = await dev.battery();
  assert.equal(bat.percent, 78);
  assert.equal(bat.charging, false);

  // 0x2202 ExtendedAdjustableDpi: exact MPM 30.01.B0019 4-page 9-segment 100..44,000 + separate X/Y + caps=0x0D
  const dpi = await dev.readDpiInfo();
  assert.equal(dpi.feature, FEATURES.EXTENDED_ADJUSTABLE_DPI);
  assert.equal(dpi.min, 100);
  assert.equal(dpi.max, 44000);
  assert.equal(dpi.segments.length, 9);
  assert.equal(dpi.separateY, true);
  assert.equal(dpi.hasLod, false);
  assert.equal(dpi.defaultY, 1600); // 0xFFFF in reply[7..8] cleanly falls back instead of 65535
  assert.equal(dpi.lod, 0);

  // Live DPI write on caps=0x0D sets X/Y cleanly with lod=0
  await dev.setLiveDpi(25625);
  const dpiAfter = await dev.readDpiInfo();
  assert.equal(dpiAfter.dpiX, 25625);
  assert.equal(dpiAfter.dpiY, 25625);
  assert.equal(dpiAfter.lod, 0);

  // Also test LOD-capable 0x2202 sensor (caps=0x03) preserves valid LOD=2 on setLiveDpi!
  virtual.dpi2202.capabilitiesByte = 0x03;
  virtual.dpi2202.lod = 2;
  dev._dpiCaps.clear();
  dev._lastLod = null;
  await dev.setLiveDpi(24000);
  assert.equal(virtual.dpi2202.dpiX, 24000);
  assert.equal(virtual.dpi2202.lod, 2);

  // 0x8061 ExtendedAdjustableReportRate
  const rate = await dev.readReportRateInfo();
  assert.equal(rate.feature, FEATURES.EXTENDED_ADJUSTABLE_REPORT_RATE);
  assert.deepEqual(rate.hzList, [125, 250, 500, 1000]);
  assert.equal(rate.currentHz, 1000);
  await dev.setLiveReportRate(500);
  assert.equal((await dev.readReportRateInfo()).currentHz, 500);

  // Profile write + read-back verification with 44,000 DPI and G-Shift remap (on profile 2 which has scroll slots 11/12)
  const p2 = await dev.readProfile(2);
  p2.dpi[4] = 44000;
  p2.gshift[4] = Binding.parse("key:ctrl+shift+m");
  await dev.writeProfile(2, p2);

  const reread = await dev.readProfile(2);
  assert.equal(reread.dpi[4], 44000);
  assert.equal(reread.gshift[4].describe(), "key ctrl+shift+m");
  // Unknown bytes (scroll slots 11/12 & power timeouts) preserved
  assert.equal(reread.buttons[11].fn, 0x10);
  assert.equal(reread.buttons[12].fn, 0x11);

  await dev.close();
});

test("Virtual G502 HERO (U1 69.00.B0009): 0x2201, 0x8060, 0x8070 dual RGB with persistence=0 RAM preview", async () => {
  const virtual = createVirtualG502Hero();
  const dev = await G502Device.connect(virtual);

  assert.equal(dev.model, "G502 HERO");
  assert.equal(dev.wireless, false);

  const dpi = await dev.readDpiInfo();
  assert.equal(dpi.feature, FEATURES.ADJUSTABLE_DPI);
  assert.equal(dpi.min, 100);
  assert.equal(dpi.max, 25600);
  assert.equal(dpi.dpiX, 1600);

  const rate = await dev.readReportRateInfo();
  assert.equal(rate.feature, FEATURES.ADJUSTABLE_REPORT_RATE);
  assert.deepEqual(rate.hzList, [125, 250, 500, 1000]);

  const zones = await dev.ledZones();
  assert.equal(zones.length, 2);
  assert.equal(zones[0].name, "primary");
  assert.equal(zones[1].name, "logo");
  // Verify exact c08b effect index map (idx 2 = breathing 0x0A, idx 3 = cycle 0x03)
  assert.equal(zones[0].effects.get(0x0a), 2);
  assert.equal(zones[0].effects.get(0x03), 3);

  // Volatile live LED preview (persistence=0) across all 4 effects on both zones
  await dev.setLed(1, LedEffect.fixed([0x06, 0xd6, 0xf0]), 0);
  assert.equal(virtual.led8070.zones[1].liveEffect.effectId, 0x0001);
  assert.equal(virtual.led8070.zones[1].liveEffect.persistence, 0);
  assert.deepEqual([...virtual.led8070.zones[1].liveEffect.params.subarray(0, 4)], [0x06, 0xd6, 0xf0, 0x02]);

  await dev.setLed(0, LedEffect.breathing([0xff, 0x44, 0x00], 3500, 75), 0);
  assert.equal(virtual.led8070.zones[0].liveEffect.effectId, 0x000a);
  assert.equal(virtual.led8070.zones[0].liveEffect.persistence, 0);
  assert.deepEqual([...virtual.led8070.zones[0].liveEffect.params.subarray(0, 5)], [0xff, 0x44, 0x00, 0x0d, 0xac]);
  assert.equal(virtual.led8070.zones[0].liveEffect.params[6], 75);

  await dev.setLed(1, LedEffect.cycle(6000, 100), 0);
  assert.equal(virtual.led8070.zones[1].liveEffect.effectId, 0x0003);
  assert.deepEqual([...virtual.led8070.zones[1].liveEffect.params.subarray(5, 8)], [0x17, 0x70, 0x00]);

  await dev.setLed(0, LedEffect.off(), 0);
  assert.equal(virtual.led8070.zones[0].liveEffect.effectId, 0x0000);

  // Rejects unsupported effect ID cleanly
  await assert.rejects(() => dev.setLed(0, new LedEffect({ effect: 0x05 }), 0), /does not support effect/);

  // Saving LED changes into onboard flash verifies CRC-16 and persists on read-back
  const profile = await dev.readProfile(1);
  profile.leds[0] = LedEffect.fixed([0x10, 0xb9, 0x81]);
  profile.altLeds[0] = profile.leds[0];
  profile.leds[1] = LedEffect.breathing([0x38, 0xbd, 0xf8], 4000, 80);
  profile.altLeds[1] = profile.leds[1];
  await dev.writeProfile(1, profile);

  const reread = await dev.readProfile(1);
  assert.equal(reread.leds[0].effect, 0x01);
  assert.deepEqual(reread.leds[0].color, [0x10, 0xb9, 0x81]);
  assert.equal(reread.leds[1].effect, 0x0a);
  assert.deepEqual(reread.leds[1].color, [0x38, 0xbd, 0xf8]);
  assert.equal(reread.leds[1].periodMs, 4000);
  assert.equal(reread.leds[1].brightness, 80);

  await dev.close();
});

test("writeSector rejects ROM sectors, out-of-range sectors, bad length, and bad CRC", async () => {
  const dev = await G502Device.connect(createVirtualG502X());
  const valid = await dev.readSector(1);
  const badCrc = new Uint8Array(valid);
  badCrc[254] ^= 0xff;

  await assert.rejects(() => dev.writeSector(ROM, valid), /not writable/);
  await assert.rejects(() => dev.writeSector(ROM + 1, valid), /not writable/);
  await assert.rejects(() => dev.writeSector(16, valid), /not writable/);
  await assert.rejects(() => dev.writeSector(1, new Uint8Array(100)), /must be 255 bytes/);
  await assert.rejects(() => dev.writeSector(1, badCrc), /bad CRC/);

  await dev.close();
});

test("writeSector retries on damaged CRC (1 fault -> succeeds) and rolls back cleanly on persistent failure (3 faults)", async () => {
  // 1 damaged write -> retries automatically on attempt 2 and succeeds
  const v1 = createVirtualG502X({ damagedWrites: 1 });
  const dev1 = await G502Device.connect(v1);
  const p = await dev1.readProfile(1);
  p.dpi[0] = 450;
  await dev1.writeProfile(1, p);
  assert.equal((await dev1.readProfile(1)).dpi[0], 450);
  await dev1.close();

  // 3 consecutive damaged writes -> exhausts retries and restores the original sector!
  const v3 = createVirtualG502X({ damagedWrites: 3 });
  const dev3 = await G502Device.connect(v3);
  const original = await dev3.readSector(1);
  const edited = Profile.decode(original);
  edited.dpi[0] = 450;

  await assert.rejects(
    () => dev3.writeProfile(1, edited),
    /arrived damaged.*Nothing changed: the old contents are back/
  );
  // Original sector must be completely intact with valid CRC
  const after = await dev3.readSector(1);
  assert.equal(bytesEqual(after, original), true);
  assert.equal(crcOk(after), true);
  await dev3.close();
});

test("Fresh ROM-only mouse initUserProfiles copies ROM -> user flash, writes directory 0x0000 LAST, and switches active slot", async () => {
  const virtual = createVirtualG502X({ blankUserFlash: true });
  const dev = await G502Device.connect(virtual);

  assert.equal(await dev.userDirectory(), null);
  assert.equal(await dev.getCurrentProfile(), 0x0101);

  // Track write order by inspecting 0x8100 fn 6 (memoryAddrWrite) frames
  const writtenSectors = [];
  const origSend = virtual.sendReport.bind(virtual);
  virtual.sendReport = async (reportId, payload) => {
    const feat = virtual.featureList[payload[1] - 1];
    const fn = (payload[2] >> 4) & 0x0f;
    if (feat?.id === FEATURES.ONBOARD_PROFILES && fn === 6) {
      writtenSectors.push((payload[3] << 8) | payload[4]);
    }
    return origSend(reportId, payload);
  };

  await dev.initUserProfiles();

  // Directory 0x0000 MUST be written LAST!
  assert.equal(writtenSectors.at(-1), 0x0000);
  assert.deepEqual(writtenSectors, [1, 2, 3, 4, 5, 0]);
  assert.notEqual(await dev.userDirectory(), null);
  assert.equal(await dev.getCurrentProfile(), 0x0001);
  for (let s = 1; s <= 5; s++) {
    assert.equal(crcOk(await dev.readSector(s)), true);
  }
  await dev.close();
});

test("reloadCurrentProfile hops via another enabled slot or toggles Host/Onboard mode when only 1 slot is enabled", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);
  await dev.setCurrentDpiIndex(2);
  await dev.reloadCurrentProfile();
  assert.equal(await dev.getCurrentProfile(), 1);
  assert.equal(await dev.getCurrentDpiIndex(), 2);

  // Disable slot 2 so only slot 1 is enabled -> forces Host -> Onboard fallback reload
  const dir = await dev.userDirectory();
  dir.entries[1].enabled = false;
  await dev.writeSector(0, dir.encode(255));
  await dev.reloadCurrentProfile(1);
  assert.equal(await dev.getMode(), MODE_ONBOARD);
  assert.equal(await dev.getCurrentDpiIndex(), 1);

  await dev.close();
});

test("Full dumpBackup and restoreBackup round-trip reverts flash changes byte-for-byte", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  const backup = await dev.dumpBackup();
  const orig1 = await dev.readSector(1);
  const orig0 = await dev.readSector(0);

  // Mutate profile 1 and directory 0
  const p = await dev.readProfile(1);
  p.name = "Mutated";
  p.dpi[0] = 3200;
  await dev.writeProfile(1, p);
  const dir = await dev.userDirectory();
  dir.entries[2].enabled = true;
  await dev.writeSector(0, dir.encode(255));

  // Restore from serialized JSON backup
  const written = await dev.restoreBackup(JSON.stringify(backup));
  assert.deepEqual(written, [1, 0]); // profile sector 1 first, directory 0x0000 LAST!
  assert.equal(bytesEqual(await dev.readSector(1), orig1), true);
  assert.equal(bytesEqual(await dev.readSector(0), orig0), true);

  await dev.close();
});

test("decodeDeviceEvent decodes 0x8100 profile/DPI, 0x1004/0x1001 battery, and 0x1D4B wireless events", () => {
  // 0x8100 event 0: active profile changed
  assert.deepEqual(decodeDeviceEvent(FEATURES.ONBOARD_PROFILES, 0, [0x00, 0x02]), {
    type: "profileChanged",
    featureId: FEATURES.ONBOARD_PROFILES,
    eventId: 0,
    sector: 0x0002,
    isRom: false,
  });
  assert.deepEqual(decodeDeviceEvent(FEATURES.ONBOARD_PROFILES, 0, [0x01, 0x01]), {
    type: "profileChanged",
    featureId: FEATURES.ONBOARD_PROFILES,
    eventId: 0,
    sector: 0x0101,
    isRom: true,
  });
  // Transient 0x0000 sector still yields profileChanged (sector: null) so UI queries getCurrentProfile()
  assert.deepEqual(decodeDeviceEvent(FEATURES.ONBOARD_PROFILES, 0, [0x00, 0x00]), {
    type: "profileChanged",
    featureId: FEATURES.ONBOARD_PROFILES,
    eventId: 0,
    sector: null,
    isRom: false,
  });

  // 0x8100 event 1: active DPI stage changed
  assert.deepEqual(decodeDeviceEvent(FEATURES.ONBOARD_PROFILES, 1, [3]), {
    type: "dpiIndexChanged",
    featureId: FEATURES.ONBOARD_PROFILES,
    eventId: 1,
    dpiIndex: 3,
  });
  assert.equal(decodeDeviceEvent(FEATURES.ONBOARD_PROFILES, 1, [5]), null);

  // 0x1004 event 0: unified battery broadcast
  const batEv = decodeDeviceEvent(FEATURES.UNIFIED_BATTERY, 0, [84, 0x04, 1, 1]);
  assert.equal(batEv.type, "batteryChanged");
  assert.equal(batEv.battery.percent, 84);
  assert.equal(batEv.battery.charging, true);
  assert.equal(batEv.battery.status, "Charging");
  assert.equal(batEv.battery.externalPower, true);

  // 0x1001 event 0: legacy battery voltage broadcast (uses 13-point Li-Po curve)
  const voltEv = decodeDeviceEvent(FEATURES.BATTERY_VOLTAGE, 0, [0x10, 0x5a, 0x80]); // 4186 mV, charging
  assert.equal(voltEv.type, "batteryChanged");
  assert.equal(voltEv.battery.percent, 100);
  assert.equal(voltEv.battery.charging, true);

  // Verify 0x1001 Li-Po curve matches Logitech/Solaar breakpoints (e.g. 3922 mV -> 70%, not linear 61%)
  assert.equal(voltageMvToPercent(4186), 100);
  assert.equal(voltageMvToPercent(3922), 70);
  assert.equal(voltageMvToPercent(3859), 60);
  assert.equal(voltageMvToPercent(3811), 50);
  assert.equal(voltageMvToPercent(3717), 20);
  assert.equal(voltageMvToPercent(3500), 0);
  assert.equal(voltageMvToPercent(3956), 75); // midpoint interpolation between 3922 (70%) and 3989 (80%)

  const fullVolt = parseBatteryVoltageReply([0x0f, 0x52, 0x81]); // 3922 mV + external power + FULL flag
  assert.equal(fullVolt.full, true);
  assert.equal(fullVolt.charging, false);
  assert.equal(fullVolt.status, "Full");
  assert.equal(fullVolt.percent, 100);

  const disVolt = parseBatteryVoltageReply([0x0f, 0x52, 0x00]); // 3922 mV discharging
  assert.equal(disVolt.percent, 70);
  assert.equal(disVolt.voltageMv, 3922);
  assert.equal(disVolt.charging, false);
  assert.equal(disVolt.status, "Discharging");

  // 0x1D4B event 0: wireless reconnect / wake status
  assert.deepEqual(decodeDeviceEvent(FEATURES.WIRELESS_DEVICE_STATUS, 0, [0x00, 0x01, 0x01]), {
    type: "wirelessStatus",
    featureId: FEATURES.WIRELESS_DEVICE_STATUS,
    eventId: 0,
    status: 0x00,
    reconnected: true,
  });
  assert.equal(decodeDeviceEvent(FEATURES.WIRELESS_DEVICE_STATUS, 0, [0x02]).reconnected, false);
  assert.equal(decodeDeviceEvent(null, 0, [0x00]), null);
});

test("G502Device.onDeviceEvent delivers live unsolicited HID++ 2.0 events and unsubscribes cleanly", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);
  // Populate feature index table (as loadDeviceState does on connect)
  await dev.features();

  const received = [];
  const unsub = dev.onDeviceEvent((ev) => received.push(ev));

  virtual.emitEvent(FEATURES.ONBOARD_PROFILES, 0, [0x00, 0x02]); // Profile switch -> Slot 2
  virtual.emitEvent(FEATURES.ONBOARD_PROFILES, 1, [0x03]); // DPI switch -> Stage 4 (index 3)
  virtual.emitEvent(FEATURES.UNIFIED_BATTERY, 0, [91, 0x08, 1, 1]); // Battery 91% charging
  virtual.emitEvent(FEATURES.WIRELESS_DEVICE_STATUS, 0, [0x00, 0x01, 0x01]); // Wake / reconnect

  await new Promise((r) => setTimeout(r, 20));

  assert.equal(received.length, 4);
  assert.equal(received[0].type, "profileChanged");
  assert.equal(received[0].sector, 0x0002);
  assert.equal(received[1].type, "dpiIndexChanged");
  assert.equal(received[1].dpiIndex, 3);
  assert.equal(received[2].type, "batteryChanged");
  assert.equal(received[2].battery.percent, 91);
  assert.equal(received[2].battery.charging, true);
  assert.equal(received[3].type, "wirelessStatus");
  assert.equal(received[3].reconnected, true);

  // Normal HID++ request/reply still works alongside event stream
  assert.equal(await dev.getCurrentProfile(), 1);

  // Unsubscribing stops further delivery
  unsub();
  virtual.emitEvent(FEATURES.ONBOARD_PROFILES, 1, [0x01]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(received.length, 4);

  await dev.close();
});

test("DEV_MODE defaults to false for production builds", () => {
  assert.equal(DEV_MODE, false);
  assert.equal(isDevMode(), false);
});

test("All 8 simulator presets connect with accurate reduced/extended capabilities", async () => {
  assert.equal(SIMULATOR_PRESETS.length, 8);

  const expected = {
    "g502-x-lightspeed": { shape: "x", profiles: 5, sectorSize: 255, maxDpi: 44000, hasLod: false, hasModeStatus: true, rgbZones: 0, ledFeat: null, hasBattery: true, romOnly: false },
    "g502-hero": { shape: "hero", profiles: 5, sectorSize: 255, maxDpi: 25600, hasLod: false, hasModeStatus: false, rgbZones: 2, ledFeat: FEATURES.COLOR_LED_EFFECTS, hasBattery: false, romOnly: false },
    "g502-lightspeed": { shape: "hero", profiles: 5, sectorSize: 255, maxDpi: 25600, hasLod: false, hasModeStatus: false, rgbZones: 2, ledFeat: FEATURES.COLOR_LED_EFFECTS, hasBattery: true, romOnly: false },
    "g502-proteus-spectrum": { shape: "hero", profiles: 3, sectorSize: 256, maxDpi: 12000, hasLod: false, hasModeStatus: false, rgbZones: 2, ledFeat: FEATURES.COLOR_LED_EFFECTS, hasBattery: false, romOnly: false },
    "g502-proteus-core": { shape: "hero", profiles: 3, sectorSize: 256, maxDpi: 12000, hasLod: false, hasModeStatus: false, rgbZones: 2, ledFeat: FEATURES.LED_CONTROL, hasBattery: false, romOnly: false },
    "g502-x": { shape: "x", profiles: 5, sectorSize: 255, maxDpi: 25600, hasLod: false, hasModeStatus: false, rgbZones: 0, ledFeat: null, hasBattery: false, romOnly: false },
    "g502-x-plus": { shape: "x", profiles: 5, sectorSize: 255, maxDpi: 44000, hasLod: true, hasModeStatus: true, rgbZones: 1, ledFeat: FEATURES.RGB_EFFECTS, hasBattery: true, romOnly: false },
    "g502-x-rom": { shape: "x", profiles: 5, sectorSize: 255, maxDpi: 44000, hasLod: false, hasModeStatus: true, rgbZones: 0, ledFeat: null, hasBattery: true, romOnly: true },
  };

  for (const preset of SIMULATOR_PRESETS) {
    const dev = await G502Device.connect(createSimulatedDevice(preset.id));
    const info = await dev.onboardInfo();
    const dpi = await dev.readDpiInfo();
    const ms = await dev.readModeStatus();
    const ledFeat = await dev.ledFeature();
    const zones = await dev.ledZones();
    const bat = await dev.battery();
    const userDir = await dev.userDirectory();
    const exp = expected[preset.id];

    assert.equal(dev.modelInfo.shape, exp.shape, preset.id);
    assert.equal(info.profileCount, exp.profiles, preset.id);
    assert.equal(info.sectorSize, exp.sectorSize, preset.id);
    assert.equal(dpi.max, exp.maxDpi, preset.id);
    assert.equal(Boolean(dpi.hasLod), exp.hasLod, preset.id);
    assert.equal(Boolean(ms.supported), exp.hasModeStatus, preset.id);
    assert.equal(ledFeat, exp.ledFeat, preset.id);
    assert.equal(zones.length, exp.rgbZones, preset.id);
    assert.equal(Boolean(bat), exp.hasBattery, preset.id);
    assert.equal(userDir === null, exp.romOnly, preset.id);
    await dev.close();
  }
});

test("G502 X PLUS (0x8071 RGB Effects + format 5): onboard lighting, NvConfig startup toggle, safe SW control", async () => {
  const virtual = createVirtualG502XPlus();
  const dev = await G502Device.connect(virtual);

  assert.equal(dev.model, "G502 X PLUS");
  assert.equal(await dev.ledFeature(), FEATURES.RGB_EFFECTS);

  const zones = await dev.ledZones();
  assert.equal(zones.length, 1);
  assert.equal(zones[0].feature, FEATURES.RGB_EFFECTS);
  assert.deepEqual([...zones[0].effects.keys()], [0x00, 0x01, 0x0a, 0x03]);

  // Startup animation NvConfig toggle preserves existing NV colors
  const nvBefore = await dev.readStartupEffect8071();
  assert.equal(nvBefore.supported, true);
  assert.equal(nvBefore.enabled, true);
  await dev.setStartupEffect8071(false);
  const nvAfter = await dev.readStartupEffect8071();
  assert.equal(nvAfter.enabled, false);
  assert.equal(bytesEqual(nvAfter.rawColors, nvBefore.rawColors), true);

  // Onboard format-5 profile read/write with Color Wave + timers
  const p1 = await dev.readProfile(1);
  assert.equal(p1.layout8071, true);
  assert.equal(p1.getActive8071Led().effect, 0x0f);
  assert.equal(p1.getInactive8071Led().effect, 0x10);
  p1.setActive8071Led(LedEffect.wave(7000, 0x06, 70));
  p1.dimAfterSeconds = 300;
  p1.lightsOffAfterSeconds = 900;
  await dev.writeProfile(1, p1);
  const p1Read = await dev.readProfile(1);
  assert.equal(p1Read.getActive8071Led().effect, 0x04);
  assert.equal(p1Read.getActive8071Led().direction, 0x06);
  assert.equal(p1Read.getActive8071Led().brightness, 70);
  assert.equal(p1Read.dimAfterSeconds, 300);
  assert.equal(p1Read.lightsOffAfterSeconds, 900);

  // Live 0x8071 setLed claims SW control without forcing host mode, and profile switch releases it first
  await dev.setLed(0, LedEffect.breathing([0x11, 0x22, 0x33], 2000, 50, { layout8071: true }));
  assert.equal(virtual.led8071SwControl, true);
  assert.equal(virtual.mode, MODE_ONBOARD);
  assert.equal(virtual.led8071.zones[0].liveEffect.effectId, 0x0a);
  await dev.setCurrentProfile(2);
  assert.equal(virtual.led8071SwControl, false);
  assert.equal(virtual.currentProfile, 2);

  await dev.close();
});

test("G502 Proteus Core (0x1300 LedControl): monochrome blue LEDs enumerate, update, and release SW control", async () => {
  const virtual = createVirtualProteusCore();
  const dev = await G502Device.connect(virtual);

  assert.equal(dev.model, "G502 Proteus Core");
  assert.equal(await dev.ledFeature(), FEATURES.LED_CONTROL);

  const zones = await dev.ledZones();
  assert.equal(zones.length, 2);
  assert.equal(zones[0].ledType, 2); // DPI Indicator
  assert.equal(zones[1].ledType, 4); // G Logo
  assert.equal(zones[1].feature, FEATURES.LED_CONTROL);
  assert.equal(zones[1].monochrome, true);

  // Set G Logo LED to Breathing (50%, 3000ms) -> must release SW control back to firmware after write
  const updated = await dev.setLed1300State(1, { mode: LED_1300_MODES.BREATHING, brightness: 50, periodMs: 3000 });
  assert.equal(updated.mode, LED_1300_MODES.BREATHING);
  assert.equal(virtual.led1300SwControl, false);
  const reread = await dev.readLed1300State(1);
  assert.equal(reread.mode, LED_1300_MODES.BREATHING);
  assert.equal(reread.periodMs, 3000);
  assert.equal(reread.brightness, 50);

  // Set DPI LED Off -> still restores HW control
  await dev.setLed1300State(0, { mode: LED_1300_MODES.OFF });
  assert.equal(virtual.led1300SwControl, false);
  assert.equal((await dev.readLed1300State(0)).mode, LED_1300_MODES.OFF);

  await dev.close();
});

test("renderMouseSvg uses Logitech product photos and maps all 11 hotspots cleanly for both HERO and X shapes", () => {
  const heroAssign = renderMouseSvg({ shape: "hero", mode: "assign", positions: HERO_POSITIONS, selectedSlot: 5, hasRgb: true });
  assert.match(heroAssign, new RegExp(MOUSE_PHOTOS.hero.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal([...heroAssign.matchAll(/class="mouse-hotspot/g)].length, 11);

  const xAssign = renderMouseSvg({ shape: "x", mode: "assign", positions: X_POSITIONS, selectedSlot: 4, hasRgb: false });
  assert.match(xAssign, new RegExp(MOUSE_PHOTOS.x.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal([...xAssign.matchAll(/class="mouse-hotspot/g)].length, 11);
  assert.equal([...xAssign.matchAll(/class="led-glow-group/g)].length, 0);
  // On G502 X, onboard slot 4 maps to HERO spot 5 (Sniper G6)
  assert.match(xAssign, /data-slot="4" data-hero-slot="5"/);

  const xPlusLight = renderMouseSvg({
    shape: "x",
    mode: "light",
    positions: X_POSITIONS,
    hasRgb: true,
    leds: [LedEffect.wave(5000, 0x06, 100)],
    selectedZone: 0,
  });
  assert.equal([...xPlusLight.matchAll(/class="mouse-led-zone/g)].length, 1);
  assert.match(xPlusLight, /8-LED STRIP/);
  assert.match(xPlusLight, /stripWave-x-light/);
  assert.match(xPlusLight, /led-cycle-rev/);

  const heroLight = renderMouseSvg({
    shape: "hero",
    mode: "light",
    positions: HERO_POSITIONS,
    hasRgb: true,
    leds: [LedEffect.fixed([6, 214, 240]), LedEffect.fixed([255, 0, 128])],
    selectedZone: 1,
  });
  assert.equal([...heroLight.matchAll(/class="mouse-led-zone/g)].length, 2);
  assert.match(heroLight, /DPI LIGHTS/);
  assert.match(heroLight, /LOGO/);
  assert.equal([...heroLight.matchAll(/class="mouse-hotspot/g)].length, 0);
});

test("G502Device.connect aborts promptly via AbortSignal and closes transport", async () => {
  let closed = false;
  const silentHid = {
    vendorId: 0x046d,
    productId: 0xc547,
    productName: "USB Receiver",
    opened: false,
    collections: [{ usagePage: 0xff00, outputReports: [{ reportId: 0x10 }, { reportId: 0x11 }] }],
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
      closed = true;
    },
    addEventListener() {},
    removeEventListener() {},
    async sendReport() {},
  };

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  const start = Date.now();
  await assert.rejects(
    () => G502Device.connect(silentHid, { probeTimeout: 500, signal: ac.signal }),
    (err) => err?.name === "AbortError"
  );
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 400, `Expected fast abort (< 400ms), got ${elapsed}ms`);
  assert.equal(closed, true);
});

test("writeSector skips futile rollback and flags offline=true when mouse drops offline mid-write, then resumes cleanly", async () => {
  const virtual = createVirtualG502X();
  const dev = await G502Device.connect(virtual);

  const p = await dev.readProfile(1);
  p.dpi[0] = 650;

  let goOffline = true;
  let addrWriteCalls = 0;
  let chunkCalls = 0;
  const origSend = virtual.sendReport.bind(virtual);
  virtual.sendReport = async (reportId, payload) => {
    const feat = virtual.featureList[payload[1] - 1];
    const fn = (payload[2] >> 4) & 0x0f;
    if (feat?.id === FEATURES.ONBOARD_PROFILES && fn === 6) {
      addrWriteCalls += 1;
    }
    if (goOffline && feat?.id === FEATURES.ONBOARD_PROFILES && fn === 7) {
      chunkCalls += 1;
      if (chunkCalls === 3) {
        // Simulate mouse turned off mid-sector: receiver returns 0x8F 0x09 (resource error)
        const errFrame = new Uint8Array([payload[0], 0x8f, payload[1], payload[2], 0x09, 0x00]);
        virtual._dispatchInput(SHORT, errFrame);
        return;
      }
    }
    return origSend(reportId, payload);
  };

  await assert.rejects(
    () => dev.writeProfile(1, p),
    (err) => {
      assert.equal(err.offline, true);
      assert.equal(isLinkOfflineError(err), true);
      return true;
    }
  );
  // Must NOT attempt a rollback memoryAddrWrite (fn 6) to an offline mouse!
  assert.equal(addrWriteCalls, 1);

  // Mouse turns back on -> resuming the same write completes cleanly with verified CRC-16 read-back
  goOffline = false;
  await dev.writeProfile(1, p);
  assert.equal((await dev.readProfile(1)).dpi[0], 650);
  await dev.close();
});

test("APP_VERSION in src/config.js matches package.json and index.html fallback", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, pkg.version);
  assert.ok(html.includes(`>v${APP_VERSION}</a>`), `index.html version fallback must match v${APP_VERSION}`);
});

test("Format 10 G502 X PLUS: 0x8071 lighting + split X/Y DPI + removed-active-stage safeguard all work end-to-end", async () => {
  const virtual = createVirtualG502XPlus({ profileFormat: 10 });
  const dev = await G502Device.connect(virtual);

  const info = await dev.onboardInfo();
  assert.equal(info.profileFormat, 10);
  assert.equal(await dev.ledFeature(), FEATURES.RGB_EFFECTS);

  // readProfile enables BOTH layout8071 AND profileFormat=10 on Format 10 G502 X PLUS
  const p1 = await dev.readProfile(1);
  assert.equal(p1.layout8071, true);
  assert.equal(p1.hasSeparateDpiY, true);
  assert.equal(p1.getActive8071Led().effect, 0x0f);

  // Set stage 3 (currently active index 2) to split X=1500 / Y=1200 and reload -> live sensor reports X=1500, Y=1200!
  p1.setStageDpi(2, 1500, 1200);
  await dev.writeProfile(1, p1);
  await dev.reloadCurrentProfile();
  let liveDpi = await dev.readDpiInfo();
  assert.equal(await dev.getCurrentDpiIndex(), 2);
  assert.equal(liveDpi.dpiX, 1500);
  assert.equal(liveDpi.dpiY, 1200);

  // Now disable the currently active stage (index 2) and leave only stage 4 (index 3, X=2400, Y=1800) enabled!
  // reloadCurrentProfile MUST move firmware off the removed slot onto defaultDpiIndex (index 3), avoiding the 800 DPI fallback!
  const pSingle = await dev.readProfile(1);
  pSingle.setStageDpi(0, 0);
  pSingle.setStageDpi(1, 0);
  pSingle.setStageDpi(2, 0);
  pSingle.setStageDpi(3, 2400, 1800);
  pSingle.setStageDpi(4, 0);
  pSingle.defaultDpiIndex = 3;
  pSingle.shiftDpiIndex = 3;
  await dev.writeProfile(1, pSingle);
  await dev.reloadCurrentProfile();

  assert.equal(await dev.getCurrentDpiIndex(), 3);
  liveDpi = await dev.readDpiInfo();
  assert.equal(liveDpi.dpiX, 2400);
  assert.equal(liveDpi.dpiY, 1800);

  // Re-editing that lone stage (index 3, where dpiLevels().length === 1 < slot index 3!) keeps stage 3 active on reload!
  const pEdit = await dev.readProfile(1);
  pEdit.setStageDpi(3, 3000);
  await dev.writeProfile(1, pEdit);
  await dev.reloadCurrentProfile();
  assert.equal(await dev.getCurrentDpiIndex(), 3);
  liveDpi = await dev.readDpiInfo();
  assert.equal(liveDpi.dpiX, 3000);
  assert.equal(liveDpi.dpiY, 3000);

  await dev.close();
});

test("0x8090 ModeStatus: LIGHTFORCE & Gaming Surface masked writes preserve unrelated bits and reject invalid values", async () => {
  // Pure decoder/builder checks
  assert.deepEqual(decodeModeStatusBytes(0xa5, 0x58), {
    supported: true,
    status0: 0xa5,
    status1: 0x58,
    lightforce: 0,
    gamingSurface: 0,
    hasLightforce: true,
    hasGamingSurface: true,
  });
  assert.equal(decodeModeStatusBytes(0x00, 0x06).hasGamingSurface, false); // value 3 invalid
  assert.deepEqual([...buildModeStatusPayload({ lightforce: MODE_STATUS_LIGHTFORCE.HYBRID })], [0x00, 0x01, 0x00, 0x01]);
  assert.deepEqual([...buildModeStatusPayload({ gamingSurface: MODE_STATUS_GAMING_SURFACE.OFF })], [0x00, 0x04, 0x00, 0x06]);
  assert.throws(() => buildModeStatusPayload({}), /requires at least one setting/);
  assert.throws(() => buildModeStatusPayload({ lightforce: 2 }), /Invalid LIGHTFORCE/);
  assert.throws(() => buildModeStatusPayload({ gamingSurface: 3 }), /Invalid Gaming Surface/);

  // Live HID++ round-trip on virtual G502 X LIGHTSPEED with non-zero reserved bits
  const virtual = createVirtualG502X();
  virtual.modeStatus8090 = { status0: 0xa5, status1: 0x58 };
  const dev = await G502Device.connect(virtual);

  const initial = await dev.readModeStatus();
  assert.equal(initial.supported, true);
  assert.equal(initial.lightforce, MODE_STATUS_LIGHTFORCE.OPTICAL);
  assert.equal(initial.gamingSurface, MODE_STATUS_GAMING_SURFACE.AUTO);
  assert.equal(initial.status0, 0xa5);
  assert.equal(initial.status1, 0x58);

  const afterHybrid = await dev.setModeStatus({ lightforce: MODE_STATUS_LIGHTFORCE.HYBRID });
  assert.equal(afterHybrid.lightforce, MODE_STATUS_LIGHTFORCE.HYBRID);
  assert.equal(afterHybrid.gamingSurface, MODE_STATUS_GAMING_SURFACE.AUTO);
  assert.equal(afterHybrid.status0, 0xa5);
  assert.equal(afterHybrid.status1, 0x59);

  const afterOn = await dev.setModeStatus({ gamingSurface: MODE_STATUS_GAMING_SURFACE.ON });
  assert.equal(afterOn.lightforce, MODE_STATUS_LIGHTFORCE.HYBRID);
  assert.equal(afterOn.gamingSurface, MODE_STATUS_GAMING_SURFACE.ON);
  assert.equal(afterOn.status1, 0x5b);

  const afterOff = await dev.setModeStatus({ gamingSurface: MODE_STATUS_GAMING_SURFACE.OFF });
  assert.equal(afterOff.lightforce, MODE_STATUS_LIGHTFORCE.HYBRID);
  assert.equal(afterOff.gamingSurface, MODE_STATUS_GAMING_SURFACE.OFF);
  assert.equal(afterOff.status1, 0x5d);

  const afterReset = await dev.setModeStatus({
    lightforce: MODE_STATUS_LIGHTFORCE.OPTICAL,
    gamingSurface: MODE_STATUS_GAMING_SURFACE.AUTO,
  });
  assert.equal(afterReset.status0, 0xa5);
  assert.equal(afterReset.status1, 0x58);

  // Guard: capsByte bit 0x02 with count-from-one lod=0 reports hasLod=false
  virtual.dpi2202.capabilitiesByte = 0x0f;
  virtual.dpi2202.lod = 0;
  const dpiZeroLod = await dev.readDpiInfo();
  assert.equal(dpiZeroLod.hasLod, false);

  await dev.close();

  // Wired G502 X without 0x8090 cleanly reports supported=false and rejects writes
  const wired = await G502Device.connect(createSimulatedDevice("g502-x"));
  const wiredMs = await wired.readModeStatus();
  assert.equal(wiredMs.supported, false);
  await assert.rejects(() => wired.setModeStatus({ lightforce: 1 }), /does not expose ModeStatus/);
  await wired.close();
});
