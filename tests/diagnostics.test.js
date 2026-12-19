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
} from "../src/diagnostics.js";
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
