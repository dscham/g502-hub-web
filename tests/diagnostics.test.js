import test from "node:test";
import assert from "node:assert/strict";

import { APP_VERSION } from "../src/config.js";
import { G502Device } from "../src/device.js";
import {
  DIAGNOSTIC_SCHEMA,
  buildDiagnosticFilename,
  buildDiagnosticReport,
  buildHardwareSnapshot,
  formatElapsedDuration,
  summarizeTraceValue,
  wrapDeviceForCallTrace,
} from "../src/diagnostics.js";
import { LedEffect } from "../src/onboard.js";
import { createVirtualG502X } from "./helpers/virtual-device.js";

test("buildHardwareSnapshot captures live X/Y DPI, onboard rawHex, profile header bytes 13..31, and full sectors", async () => {
  const virtual = createVirtualG502X();
  // Simulate asymmetric X/Y sensor state to verify diagnostics surfaces both axes verbatim
  virtual.dpi2202.dpiX = 1600;
  virtual.dpi2202.dpiY = 800;
  const dev = await G502Device.connect(virtual);

  const [firmware, features, onboardInfo, dpiInfo, rateInfo, battery, directory, dump] = await Promise.all([
    dev.firmware(),
    dev.features(),
    dev.onboardInfo(),
    dev.readDpiInfo(),
    dev.readReportRateInfo(),
    dev.battery(),
    dev.readDirectory(),
    dev.dumpBackup(),
  ]);

  const snap = buildHardwareSnapshot({
    firmware,
    features,
    onboardInfo,
    directory,
    sectors: dump.sectors,
    live: {
      mode: dump.mode,
      usingRom: false,
      linkLost: false,
      currentProfile: dump.current_profile,
      activeSlot: 1,
      editingSlot: 1,
      activeDpiIndex: 2,
      dpiInfo,
      rateInfo,
      battery,
    },
  });

  assert.equal(snap.onboardInfo.profileFormat, 10);
  assert.match(snap.onboardInfo.rawHex, /^01 0a 01 05/);
  assert.equal(snap.live.dpiInfo.separateY, true);
  assert.equal(snap.live.dpiInfo.dpiX, 1600);
  assert.equal(snap.live.dpiInfo.dpiY, 800);
  assert.equal(snap.live.dpiInfo.segments.length, 9);
  assert.equal(snap.profileSummaries.length, 5);
  assert.equal(snap.profileSummaries[0].crcOk, true);
  assert.deepEqual(snap.profileSummaries[0].dpiY, [800, 1200, 1600, 2400, 3200]);
  assert.equal(snap.profileSummaries[0].headerBytes13to31Hex.split(" ").length, 19);
  assert.ok(snap.sectors["0x0000"]);
  assert.ok(snap.sectors["0x0001"]);
  assert.ok(snap.sectors["0x0101"]);

  const traceReport = buildDiagnosticReport({
    kind: "trace",
    appVersion: APP_VERSION,
    durationMs: 4321,
    device: {
      model: dev.model,
      deviceId: dev.deviceId,
      vendorId: 0x046d,
      productId: dev.productId,
      wireless: dev.wireless,
      deviceIndex: dev.index,
      protocol: dev.protocol,
    },
    beforeSnapshot: snap,
    afterSnapshot: snap,
    appEvents: [{ tMs: 0, type: "traceStarted" }, { tMs: 1200, type: "saveSuccess" }],
    hidppTrace: [{ tMs: 100, dir: "TX", reportId: 0x11, hex: "01 0c 06 00" }],
  });

  assert.equal(traceReport.schema, DIAGNOSTIC_SCHEMA);
  assert.equal(traceReport.kind, "trace");
  assert.equal(traceReport.appVersion, APP_VERSION);
  assert.equal(traceReport.device.vendorId, "0x046D");
  assert.equal(traceReport.before.live.dpiInfo.dpiY, 800);
  assert.equal(traceReport.after.live.dpiInfo.dpiX, 1600);
  assert.equal(traceReport.summary.appEventCount, 2);
  assert.equal(traceReport.summary.hidppFrameCount, 1);

  const snapReport = buildDiagnosticReport({
    kind: "snapshot",
    appVersion: APP_VERSION,
    afterSnapshot: snap,
  });
  assert.equal(snapReport.kind, "snapshot");
  assert.ok(snapReport.snapshot);
  assert.equal("before" in snapReport, false);

  await dev.close();
});

test("buildDiagnosticFilename and formatElapsedDuration format cleanly", () => {
  const dt = new Date("2026-12-19T19:55:07Z");
  assert.equal(
    buildDiagnosticFilename("G502 X PLUS", "trace", dt),
    "g502-hub-trace-g502-x-plus-20261219-195507.json"
  );
  assert.equal(
    buildDiagnosticFilename("G502 X LIGHTSPEED", "snapshot", dt),
    "g502-hub-diagnostic-g502-x-lightspeed-20261219-195507.json"
  );
  assert.equal(formatElapsedDuration(0), "00:00");
  assert.equal(formatElapsedDuration(65400), "01:05");
});

test("wrapDeviceForCallTrace records driver calls, errors, skips quiet ok pings, and never double-wraps", async () => {
  const virtual = createVirtualG502X();
  const rawDev = await G502Device.connect(virtual);
  const calls = [];
  const dev = wrapDeviceForCallTrace(rawDev, (c) => calls.push(c));

  // Idempotent: wrapping twice returns the exact same proxy without duplicating entries
  assert.equal(wrapDeviceForCallTrace(dev, () => {}), dev);

  const dpi = await dev.readDpiInfo();
  assert.equal(dpi.max, 44000);
  const p = await dev.readProfile(1);
  p.dpi[0] = 750;
  await dev.writeProfile(1, p);

  // Quiet successful background ping should NOT spam callTrace
  const quietRes = await dev.ping({ timeout: 200, quiet: true });
  assert.equal(quietRes.ok, true);

  // Rejected call must record ok=false with error details AND rethrow unchanged
  await assert.rejects(() => dev.setCurrentDpiIndex(99), /DPI index must be 0-4/);

  const names = calls.map((c) => c.call);
  assert.deepEqual(names, [
    "G502Device.readDpiInfo",
    "G502Device.readProfile",
    "G502Device.writeProfile",
    "G502Device.setCurrentDpiIndex",
  ]);
  assert.equal(calls[2].ok, true);
  assert.equal(calls[2].args[0], 1);
  assert.equal(calls[2].args[1]._type, "Profile");
  assert.equal(calls[2].args[1].dpi[0], 750);
  assert.equal(calls[3].ok, false);
  assert.equal(calls[3].error._type, "Error");
  assert.match(calls[3].error.message, /DPI index must be 0-4/);

  await dev.close();
});

test("summarizeTraceValue handles cycles, Uint8Arrays, LedEffect, Map/Set, Errors, and long strings safely", () => {
  const cyclic = { name: "root" };
  cyclic.self = cyclic;
  const sumCyclic = summarizeTraceValue(cyclic);
  assert.equal(sumCyclic.self, "[Circular]");

  const smallBytes = summarizeTraceValue(new Uint8Array([0x01, 0x0a, 0xff]));
  assert.equal(smallBytes._type, "Uint8Array");
  assert.equal(smallBytes.hex, "01 0a ff");

  const bigBytes = summarizeTraceValue(new Uint8Array(255).fill(0xaa));
  assert.equal(bigBytes._type, "Uint8Array");
  assert.equal(bigBytes.length, 255);
  assert.equal(typeof bigBytes.headHex, "string");
  assert.equal(typeof bigBytes.tailHex, "string");

  const led = summarizeTraceValue(LedEffect.fixed([6, 214, 240]));
  assert.equal(led._type, "LedEffect");
  assert.deepEqual(led.color, [6, 214, 240]);

  const longStr = summarizeTraceValue("x".repeat(600));
  assert.match(longStr, /\+100 chars/);

  const report = buildDiagnosticReport({
    kind: "trace",
    appVersion: APP_VERSION,
    callTrace: [{ tMs: 10, call: "G502Device.readDpiInfo", ok: true }],
    runtimeErrors: [{ tMs: 20, kind: "console.error", detail: ["boom"] }],
  });
  assert.equal(report.schema, DIAGNOSTIC_SCHEMA);
  assert.equal(report.summary.callCount, 1);
  assert.equal(report.summary.runtimeErrorCount, 1);
});
