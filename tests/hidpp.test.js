import test from "node:test";
import assert from "node:assert/strict";

import {
  CORDED,
  DJ,
  ERR_BUSY,
  FREE_SW_IDS,
  HidppError,
  HidppTimeoutError,
  HidppTransport,
  LONG,
  SHORT,
  buildRequestFrame,
  isLinkOfflineError,
  isSupportedG502HidDevice,
  parseInputReport,
  probeDeviceIndex,
  rankWebHidDevices,
  webHidFilters,
} from "../src/hidpp.js";
import { createVirtualG502Hero, createVirtualG502X } from "./helpers/virtual-device.js";

/**
 * Minimal scripted mock WebHID HIDDevice for transport-level framing & SW-ID tests.
 */
class MockWebHidDevice {
  constructor({ productId = 0xc08b, onSend = null, collections = null } = {}) {
    this.vendorId = 0x046d;
    this.productId = productId;
    this.productName = "Mock G502";
    this.opened = false;
    this.collections = collections ?? [
      {
        usagePage: 0xff00,
        outputReports: [{ reportId: SHORT }, { reportId: LONG }],
      },
    ];
    this.sent = [];
    this._onSend = onSend;
    this._listeners = new Set();
  }

  addEventListener(type, fn) {
    if (type === "inputreport") this._listeners.add(fn);
  }

  removeEventListener(type, fn) {
    if (type === "inputreport") this._listeners.delete(fn);
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
  }

  emitInput(reportId, payloadWithoutReportId) {
    const arr = new Uint8Array(payloadWithoutReportId);
    const ev = {
      device: this,
      reportId,
      data: new DataView(arr.buffer, arr.byteOffset, arr.byteLength),
    };
    for (const fn of [...this._listeners]) fn(ev);
  }

  async sendReport(reportId, payload) {
    const copy = new Uint8Array(payload);
    this.sent.push({ reportId, payload: copy });
    if (this._onSend) {
      await this._onSend(reportId, copy, this);
    }
  }
}

test("WebHID buildRequestFrame omits reportId byte: 6B for short (0x10) and 19B for long (0x11)", () => {
  const shortFrame = buildRequestFrame(CORDED, 0x00, 0x01, 0x06, [0x00, 0x00, 0x5a]);
  assert.equal(shortFrame.reportId, SHORT);
  assert.equal(shortFrame.payload.length, 6);
  assert.deepEqual([...shortFrame.payload], [0xff, 0x00, 0x16, 0x00, 0x00, 0x5a]);

  const longFrame = buildRequestFrame(0x01, 0x0c, 0x05, 0x02, [0x00, 0x01, 0x00, 0x10]);
  assert.equal(longFrame.reportId, LONG);
  assert.equal(longFrame.payload.length, 19);
  assert.deepEqual([...longFrame.payload.subarray(0, 7)], [0x01, 0x0c, 0x52, 0x00, 0x01, 0x00, 0x10]);

  // forceLong upgrades <= 3 param requests to 19B 0x11
  const forced = buildRequestFrame(CORDED, 0x00, 0x01, 0x06, [0x00, 0x00, 0x5a], true);
  assert.equal(forced.reportId, LONG);
  assert.equal(forced.payload.length, 19);
});

test("WebHID parseInputReport decodes replies, 0xFF/0x8F errors, and swId=0 events without reportId byte", () => {
  // Normal reply (19-byte payload without reportId)
  const replyPayload = new Uint8Array(19);
  replyPayload.set([0xff, 0x00, 0x16, 0x04, 0x02, 0x5a], 0);
  const parsed = parseInputReport(LONG, new DataView(replyPayload.buffer));
  assert.equal(parsed.kind, "reply");
  assert.equal(parsed.deviceIndex, 0xff);
  assert.equal(parsed.featureIndex, 0x00);
  assert.equal(parsed.fn, 1);
  assert.equal(parsed.swId, 6);
  assert.equal(parsed.params[0], 4);
  assert.equal(parsed.params[1], 2);

  // HID++ 2.0 error (0xFF)
  const err20 = new Uint8Array(19);
  err20.set([0xff, 0xff, 0x0c, 0x86, 0x04], 0);
  const pErr20 = parseInputReport(LONG, err20);
  assert.equal(pErr20.kind, "error");
  assert.equal(pErr20.receiver, false);
  assert.equal(pErr20.reqFeatureIndex, 0x0c);
  assert.equal(pErr20.reqFuncSw, 0x86);
  assert.equal(pErr20.errorCode, 0x04);

  // Receiver HID++ 1.0 error (0x8F) in short 6-byte payload
  const err10 = new Uint8Array([0x01, 0x8f, 0x0b, 0x26, 0x08, 0x00]);
  const pErr10 = parseInputReport(SHORT, err10);
  assert.equal(pErr10.kind, "error");
  assert.equal(pErr10.receiver, true);
  assert.equal(pErr10.errorCode, 0x08);

  // Unsolicited event (swId === 0)
  const evPayload = new Uint8Array(19);
  evPayload.set([0xff, 0x0d, 0x00, 0x00, 0x20], 0);
  const pEv = parseInputReport(LONG, evPayload);
  assert.equal(pEv.kind, "event");
  assert.equal(pEv.featureIndex, 0x0d);
  assert.equal(pEv.eventId, 0);
  assert.equal(pEv.params[1], 0x20);
});

test("SW-ID rotates across requests, stays constant across retries, and rejects stale replies (PR #26)", async () => {
  let reqCount = 0;
  const mock = new MockWebHidDevice({
    onSend: (reportId, payload, dev) => {
      reqCount += 1;
      const funcSw = payload[2];
      // First request attempt 1 -> ERR_BUSY; attempt 2 -> succeeds
      if (reqCount === 1) {
        const busy = new Uint8Array(19);
        busy.set([CORDED, 0xff, payload[1], funcSw, ERR_BUSY], 0);
        queueMicrotask(() => dev.emitInput(LONG, busy));
        return;
      }
      if (reqCount === 2) {
        const ok = new Uint8Array(19);
        ok.set([CORDED, payload[1], funcSw, 0xaa], 0);
        queueMicrotask(() => dev.emitInput(LONG, ok));
        return;
      }
      // Second request (reqCount === 3): first inject a STALE reply carrying the OLD swId,
      // followed by the real reply with the NEW swId!
      const staleSw = FREE_SW_IDS[0];
      const stale = new Uint8Array(19);
      stale.set([CORDED, payload[1], (payload[2] & 0xf0) | staleSw, 0xde, 0xad], 0);
      const fresh = new Uint8Array(19);
      fresh.set([CORDED, payload[1], funcSw, 0xbe, 0xef], 0);
      queueMicrotask(() => {
        dev.emitInput(LONG, stale);
        dev.emitInput(LONG, fresh);
      });
    },
  });

  const transport = new HidppTransport(mock, { index: CORDED, swStart: 0 });
  await transport.open();

  const r1 = await transport.request(12, 2, [], { retryDelayMs: 5 });
  assert.equal(r1[0], 0xaa);
  // Both attempts of request 1 MUST reuse FREE_SW_IDS[0]
  assert.equal(mock.sent.length, 2);
  assert.equal(mock.sent[0].payload[2] & 0x0f, FREE_SW_IDS[0]);
  assert.equal(mock.sent[1].payload[2] & 0x0f, FREE_SW_IDS[0]);

  // Request 2 MUST advance to FREE_SW_IDS[1] and ignore the stale reply with FREE_SW_IDS[0]
  const r2 = await transport.request(12, 2, [], { retryDelayMs: 5 });
  assert.equal(mock.sent[2].payload[2] & 0x0f, FREE_SW_IDS[1]);
  assert.equal(r2[0], 0xbe);
  assert.equal(r2[1], 0xef);

  await transport.close();
});

test("Receiver 0x8F error 0x08 (unknown device) is NOT treated as device ERR_BUSY and is NOT retried", async () => {
  const mock = new MockWebHidDevice({
    productId: 0xc547,
    onSend: (_reportId, payload, dev) => {
      const err10 = new Uint8Array([payload[0], 0x8f, payload[1], payload[2], 0x08, 0x00]);
      queueMicrotask(() => dev.emitInput(SHORT, err10));
    },
  });

  const transport = new HidppTransport(mock, { index: 1, swStart: 0 });
  await transport.open();

  await assert.rejects(
    () => transport.request(11, 2, [], { retries: 3, retryDelayMs: 5 }),
    (err) => {
      assert.ok(err instanceof HidppError);
      assert.equal(err.receiver, true);
      assert.equal(err.unreachable, true);
      assert.equal(err.means(ERR_BUSY), false);
      assert.match(err.message, /unknown device, from the receiver/);
      return true;
    }
  );
  // Must have been sent ONLY ONCE (no retries!)
  assert.equal(mock.sent.length, 1);

  await transport.close();
});

test("Unsolicited events (swId=0) are delivered to listeners while a request is in flight", async () => {
  const events = [];
  const mock = new MockWebHidDevice({
    onSend: (_reportId, payload, dev) => {
      const ev = new Uint8Array(19);
      ev.set([CORDED, 0x0c, 0x10, 0x03], 0); // event 1, swId 0 (DPI index changed to 3)
      const ok = new Uint8Array(19);
      ok.set([CORDED, payload[1], payload[2], 0x42], 0);
      queueMicrotask(() => {
        dev.emitInput(LONG, ev);
        dev.emitInput(LONG, ok);
      });
    },
  });

  const transport = new HidppTransport(mock, {
    index: CORDED,
    onEvent: (e) => events.push(e),
  });
  await transport.open();
  const reply = await transport.request(12, 4);
  assert.equal(reply[0], 0x42);
  assert.equal(events.length, 1);
  assert.equal(events[0].featureIndex, 0x0c);
  assert.equal(events[0].eventId, 1);
  assert.equal(events[0].params[0], 3);
  await transport.close();
});

test("probeDeviceIndex discovers receiver index 1..6, wireless child node index 1..6, and corded 0xFF", async () => {
  // 1. Behind LIGHTSPEED receiver 0xC547 at slot 3
  const vReceiver = createVirtualG502X({ productId: 0xc547, deviceIndex: 3 });
  const t1 = new HidppTransport(vReceiver);
  await t1.open();
  const p1 = await probeDeviceIndex(t1, { timeout: 100 });
  assert.equal(p1.index, 3);
  assert.equal(p1.name, "G502 X LIGHTSPEED");
  assert.equal(p1.wireless, true);
  await t1.close();

  // 2. Wireless child HID node 0x409F (no HID_PHYS in WebHID -> probes 1..6 starting at 1)
  const vNode = createVirtualG502X({ productId: 0x409f, deviceIndex: 2 });
  const t2 = new HidppTransport(vNode);
  await t2.open();
  const p2 = await probeDeviceIndex(t2, { timeout: 100 });
  assert.equal(p2.index, 2);
  assert.equal(p2.wireless, true);
  await t2.close();

  // 3. Corded G502 HERO 0xC08B at 0xFF
  const vCorded = createVirtualG502Hero();
  const t3 = new HidppTransport(vCorded);
  await t3.open();
  const p3 = await probeDeviceIndex(t3, { timeout: 100 });
  assert.equal(p3.index, CORDED);
  assert.equal(p3.wireless, false);
  await t3.close();
});

test("webHidFilters restricts picker strictly to G502 models & LIGHTSPEED receivers and ranks best-first", () => {
  const filters = webHidFilters();
  const pids = new Set(filters.map((f) => f.productId));
  assert.equal(filters.every((f) => f.vendorId === 0x046d && f.usagePage === 0xff00), true);
  // G502 X LIGHTSPEED cable, child node, and all known LIGHTSPEED / POWERPLAY receivers included
  assert.equal(pids.has(0xc098), true);
  assert.equal(pids.has(0x409f), true);
  for (const rpid of [0xc539, 0xc53a, 0xc53f, 0xc541, 0xc543, 0xc545, 0xc547, 0xc54d]) {
    assert.equal(pids.has(rpid), true, `missing LIGHTSPEED receiver 0x${rpid.toString(16)}`);
    assert.equal(isSupportedG502HidDevice({ vendorId: 0x046d, productId: rpid }), true);
  }
  // Unrelated Logitech receivers (Unifying / Bolt / Nano office) excluded from default filter
  for (const officePid of [0xc52b, 0xc531, 0xc532, 0xc534, 0xc548]) {
    assert.equal(pids.has(officePid), false);
    assert.equal(isSupportedG502HidDevice({ vendorId: 0x046d, productId: officePid }), false);
  }
  // Unlisted-receiver fallback exposes vendor-wide HID++ 0xFF00 filter
  assert.deepEqual(webHidFilters({ includeAllLogitech: true }), [{ vendorId: 0x046d, usagePage: 0xff00 }]);

  const longColl = [{ usagePage: 0xff00, outputReports: [{ reportId: LONG }] }];
  const shortColl = [{ usagePage: 0xff00, outputReports: [{ reportId: SHORT }] }];
  const ranked = rankWebHidDevices([
    { productId: 0xc547, collections: shortColl },
    { productId: 0xc547, collections: longColl },
    { productId: 0x409f, collections: longColl },
    { productId: 0xc098, collections: longColl },
  ]);
  assert.deepEqual(
    ranked.map((d) => [d.productId, d.collections === longColl]),
    [
      [0xc098, true],
      [0x409f, true],
      [0xc547, true],
      [0xc547, false],
    ]
  );
});

test("probeDeviceIndex skips paired non-G502 keyboards on 2:1 receivers and supports unlisted future receivers", async () => {
  const makeMultiDeviceReceiver = (productId, slots) =>
    new MockWebHidDevice({
      productId,
      onSend: (_reportId, payload, dev) => {
        const devIdx = payload[0];
        const featIdx = payload[1];
        const funcSw = payload[2];
        const fn = (funcSw >> 4) & 0x0f;
        const slot = slots[devIdx];
        if (!slot) {
          const err10 = new Uint8Array([devIdx, 0x8f, featIdx, funcSw, 0x08, 0x00]);
          queueMicrotask(() => dev.emitInput(SHORT, err10));
          return;
        }
        const reply = new Uint8Array(19);
        reply[0] = devIdx;
        reply[1] = featIdx;
        reply[2] = funcSw;
        if (featIdx === 0 && fn === 1) {
          reply.set([4, 2, payload[5] ?? 0], 3);
        } else if (featIdx === 0 && fn === 0) {
          const wanted = (payload[3] << 8) | payload[4];
          reply.set(wanted === 0x0005 ? [3, 0, 0] : [0, 0, 0], 3);
        } else if (featIdx === 3 && fn === 0) {
          reply[3] = slot.name.length;
        } else if (featIdx === 3 && fn === 1) {
          const enc = new TextEncoder().encode(slot.name);
          reply.set(enc.subarray(payload[3], payload[3] + 16), 3);
        }
        queueMicrotask(() => dev.emitInput(LONG, reply));
      },
    });

  // 1. 2:1 receiver (0xC545): slot 1 is G915 TKL keyboard, slot 2 is G502 X PLUS -> MUST pick slot 2!
  const rx2to1 = makeMultiDeviceReceiver(0xc545, {
    1: { name: "G915 TKL LIGHTSPEED Wireless RGB Mechanical Gaming Keyboard" },
    2: { name: "G502 X PLUS" },
  });
  const t1 = new HidppTransport(rx2to1);
  await t1.open();
  const p1 = await probeDeviceIndex(t1, { timeout: 100 });
  assert.equal(p1.index, 2);
  assert.equal(p1.name, "G502 X PLUS");
  await t1.close();

  // 2. 2:1 receiver where G502 is asleep and only G915 TKL keyboard answers -> MUST NOT connect to keyboard!
  const rxOnlyKbd = makeMultiDeviceReceiver(0xc545, {
    1: { name: "G915 TKL LIGHTSPEED" },
  });
  const t2 = new HidppTransport(rxOnlyKbd);
  await t2.open();
  await assert.rejects(() => probeDeviceIndex(t2, { timeout: 100 }), /G915 TKL LIGHTSPEED.*no awake G502/);
  await t2.close();

  // 3. Unlisted future receiver PID (0xC55F) -> probes 1..6 and identifies G502 X LIGHTSPEED cleanly
  const rxFuture = makeMultiDeviceReceiver(0xc55f, {
    1: { name: "G502 X LIGHTSPEED" },
  });
  const t3 = new HidppTransport(rxFuture);
  await t3.open();
  const p3 = await probeDeviceIndex(t3, { timeout: 100 });
  assert.equal(p3.index, 1);
  assert.equal(p3.name, "G502 X LIGHTSPEED");
  assert.equal(p3.wireless, true);
  await t3.close();
});

test("parseInputReport decodes HID++ 1.0 (0x41/0x40/0x4B) and DJ (0x20 0x42) wireless link notifications and quiet pings", async () => {
  // HID++ 1.0 0x41 DEVICE_CONNECTION: flags bit 6 (0x40) = LINK_NOT_ESTABLISHED (mouse turned off)
  const linkLost = parseInputReport(SHORT, new Uint8Array([0x01, 0x41, 0x0e, 0x60, 0x9f, 0x40]));
  assert.equal(linkLost.kind, "link");
  assert.equal(linkLost.deviceIndex, 1);
  assert.equal(linkLost.connected, false);
  assert.equal(linkLost.reason, "link_lost");

  // HID++ 1.0 0x41 DEVICE_CONNECTION: flags bit 6 clear = link established (mouse turned back on)
  const linkUp = parseInputReport(SHORT, new Uint8Array([0x01, 0x41, 0x0e, 0x20, 0x9f, 0x40]));
  assert.equal(linkUp.kind, "link");
  assert.equal(linkUp.connected, true);
  assert.equal(linkUp.reason, "reconnected");

  // DJ 0x20 0x42 CONNECTED: byte2 bit 0 set = disconnected, clear = connected
  const djOff = parseInputReport(DJ, new Uint8Array([0x01, 0x42, 0x01, 0x00, 0x00, 0x00]));
  assert.equal(djOff.kind, "link");
  assert.equal(djOff.connected, false);
  const djOn = parseInputReport(DJ, new Uint8Array([0x01, 0x42, 0x00, 0x00, 0x00, 0x00]));
  assert.equal(djOn.kind, "link");
  assert.equal(djOn.connected, true);

  // isLinkOfflineError classifies timeouts, receiver unreachable errors, wrapped causes, and offline flags
  assert.equal(isLinkOfflineError(new HidppTimeoutError(0, 1)), true);
  assert.equal(isLinkOfflineError(new HidppError(0x09, 0, 1, true)), true); // receiver resource error
  assert.equal(isLinkOfflineError(new HidppError(0x08, 0, 1, true)), true); // receiver unknown device
  assert.equal(isLinkOfflineError(new Error("wrapped", { cause: new HidppTimeoutError(12, 7) })), true);
  assert.equal(isLinkOfflineError(new Error("HID++ error 0x09 (resource error, from the receiver) on feature index 12 function 7")), true);
  assert.equal(isLinkOfflineError(Object.assign(new Error("custom"), { offline: true })), true);
  assert.equal(isLinkOfflineError(new HidppError(0x02, 12, 5, false)), false); // normal invalid arg
  assert.equal(isLinkOfflineError(new Error("Sector data must be 255 bytes")), false);

  // Transport forwards link events and suppresses trace frames for quiet background pings
  const traces = [];
  const linkEvents = [];
  const mock = new MockWebHidDevice({
    productId: 0xc547,
    onSend: (_reportId, payload, dev) => {
      const reply = new Uint8Array(19);
      reply.set([payload[0], payload[1], payload[2], 4, 2, payload[5] ?? 0], 0);
      queueMicrotask(() => dev.emitInput(LONG, reply));
    },
  });
  const transport = new HidppTransport(mock, {
    index: 1,
    onTrace: (t) => traces.push(t),
    onEvent: (e) => linkEvents.push(e),
  });
  await transport.open();

  await transport.protocolVersion({ timeout: 100, retries: 0, quiet: true });
  assert.equal(traces.length, 0);

  mock.emitInput(SHORT, new Uint8Array([0x01, 0x41, 0x0e, 0x60, 0x9f, 0x40]));
  assert.equal(linkEvents.length, 1);
  assert.equal(linkEvents[0].kind, "link");
  assert.equal(linkEvents[0].connected, false);
  await transport.close();
});
