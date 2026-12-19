/**
 * HID++ 2.0 transport over the browser WebHID API.
 *
 * Key WebHID framing details:
 * - device.sendReport(reportId, payload) sends the payload WITHOUT the reportId byte:
 *     0x10 (SHORT): 6 bytes  [deviceIndex, featureIndex, (fn << 4) | swId, p0, p1, p2]
 *     0x11 (LONG):  19 bytes [deviceIndex, featureIndex, (fn << 4) | swId, p0 .. p15]
 * - 'inputreport' events deliver event.reportId (0x10 or 0x11) and event.data (DataView)
 *   containing ONLY the payload WITHOUT the reportId byte.
 *
 * Software IDs rotate across FREE_SW_IDS per request (keeping the same ID across retries)
 * to reject stale replies, matching g502-hub PR #26.
 */

import {
  ALL_MODELS,
  FEATURES,
  MODELS_BY_PID,
  RECEIVER_PIDS,
  RECEIVERS,
  USAGE_PAGE,
  VID,
  WIRELESS_NODE_PIDS,
  isG502DeviceName,
} from "./constants.js";
import { bytesToHex } from "./onboard.js";

export const SHORT = 0x10;
export const LONG = 0x11;
export const DJ = 0x20;
// WebHID payload lengths EXCLUDING the reportId byte
export const PAYLOAD_SIZES = Object.freeze({
  [SHORT]: 6,
  [LONG]: 19,
});
export const CORDED = 0xff;

// Skips kernel (1), OpenRGB (7), libratbag (8), Solaar (B), and G HUB (D)
export const FREE_SW_IDS = Object.freeze([0x6, 0x2, 0x3, 0x4, 0x5, 0x9, 0xa, 0xc, 0xe, 0xf]);

export const ERRORS = Object.freeze({
  0x01: "unknown",
  0x02: "invalid argument",
  0x03: "out of range",
  0x04: "hardware error",
  0x05: "not allowed",
  0x06: "invalid feature index",
  0x07: "invalid function",
  0x08: "busy",
  0x09: "unsupported",
});

export const ERR_INVALID_ARGUMENT = 0x02;
export const ERR_OUT_OF_RANGE = 0x03;
export const ERR_HARDWARE = 0x04;
export const ERR_BUSY = 0x08;
export const ERR_UNSUPPORTED = 0x09;

// HID++ 1.0 receiver errors (sub-id 0x8F) have a separate numbering
export const RECEIVER_ERRORS = Object.freeze({
  0x01: "invalid sub-id",
  0x02: "invalid address",
  0x03: "invalid value",
  0x04: "connect fail",
  0x05: "too many devices",
  0x06: "already exists",
  0x07: "busy",
  0x08: "unknown device",
  0x09: "resource error",
  0x0a: "request unavailable",
  0x0b: "invalid parameter value",
  0x0c: "wrong PIN code",
});

export const UNREACHABLE_RECEIVER_CODES = new Set([0x04, 0x08, 0x09]);

export function isLinkOfflineError(err, _depth = 0) {
  if (!err || _depth > 4) return false;
  if (err.offline === true) return true;
  if (err instanceof HidppTimeoutError) return true;
  if (err instanceof HidppError && err.receiver && UNREACHABLE_RECEIVER_CODES.has(err.code)) return true;
  const msg = String(err.message || "");
  if (
    /not allowed|invalid state|disconnected|device.*closed|failed to write|transfer error|timeout waiting for hid\+\+|timed out|resource error, from the receiver|unknown device, from the receiver|connect fail, from the receiver/i.test(
      msg
    )
  ) {
    return true;
  }
  if (err.cause) return isLinkOfflineError(err.cause, _depth + 1);
  return false;
}

export class HidppError extends Error {
  constructor(code, featureIndex, fn, receiver = false) {
    const table = receiver ? RECEIVER_ERRORS : ERRORS;
    const label = table[code] ?? "?";
    const hex = code.toString(16).toUpperCase().padStart(2, "0");
    super(
      `HID++ error 0x${hex} (${label}${receiver ? ", from the receiver" : ""}) ` +
        `on feature index ${featureIndex} function ${fn}`
    );
    this.name = "HidppError";
    this.code = code;
    this.featureIndex = featureIndex;
    this.fn = fn;
    this.receiver = Boolean(receiver);
  }

  /** True only for the mouse's own HID++ 2.0 error code (not a receiver 1.0 error). */
  means(code) {
    return !this.receiver && this.code === code;
  }

  get unreachable() {
    return this.receiver && UNREACHABLE_RECEIVER_CODES.has(this.code);
  }
}

export class HidppTimeoutError extends Error {
  constructor(featureIndex, fn) {
    super(`Timeout waiting for HID++ reply (feature index ${featureIndex}, function ${fn})`);
    this.name = "HidppTimeoutError";
    this.featureIndex = featureIndex;
    this.fn = fn;
  }
}

export class HidppEvent {
  constructor(deviceIndex, featureIndex, eventId, params) {
    this.deviceIndex = deviceIndex;
    this.featureIndex = featureIndex;
    this.eventId = eventId;
    this.params = new Uint8Array(params);
  }
}

/**
 * Build a WebHID HID++ 2.0 request frame: { reportId, payload }.
 * Payload intentionally omits reportId because WebHID sendReport(reportId, payload) takes it separately.
 */
export function buildRequestFrame(deviceIndex, featureIndex, fn, swId, params = [], forceLong = false) {
  const paramBytes = params instanceof Uint8Array ? params : Uint8Array.from(params);
  if (paramBytes.length > 16) {
    throw new Error(`HID++ request params too long (${paramBytes.length} > 16)`);
  }
  const reportId = !forceLong && paramBytes.length <= 3 ? SHORT : LONG;
  const payload = new Uint8Array(PAYLOAD_SIZES[reportId]);
  payload[0] = deviceIndex & 0xff;
  payload[1] = featureIndex & 0xff;
  payload[2] = ((fn & 0x0f) << 4) | (swId & 0x0f);
  payload.set(paramBytes, 3);
  return { reportId, payload };
}

/**
 * Decode a WebHID inputreport payload (DataView or Uint8Array, WITHOUT reportId byte).
 * Returns null if the report is not a valid HID++ 0x10/0x11 frame.
 */
export function parseInputReport(reportId, data) {
  if (!(reportId in PAYLOAD_SIZES) && reportId !== DJ) return null;
  let bytes;
  if (data instanceof Uint8Array) {
    bytes = data;
  } else if (data && data.buffer instanceof ArrayBuffer) {
    bytes = new Uint8Array(data.buffer, data.byteOffset ?? 0, data.byteLength ?? data.buffer.byteLength);
  } else {
    return null;
  }
  if (bytes.length < 4) return null;

  const deviceIndex = bytes[0];
  const subId = bytes[1];
  const byte2 = bytes[2];
  const byte3 = bytes[3];

  // Logitech DJ report (0x20): subId 0x42 = device RF link connected / lost
  if (reportId === DJ) {
    if (subId === 0x42) {
      const connected = (byte2 & 0x01) === 0;
      return {
        kind: "link",
        reportId,
        deviceIndex,
        connected,
        reason: connected ? "reconnected" : "link_lost",
        raw: bytes,
      };
    }
    return null;
  }

  if (subId === 0xff || subId === 0x8f) {
    return {
      kind: "error",
      reportId,
      deviceIndex,
      receiver: subId === 0x8f,
      reqFeatureIndex: byte2,
      reqFuncSw: byte3,
      errorCode: bytes[4] ?? 0,
      raw: bytes,
    };
  }

  // HID++ 1.0 receiver notifications (subId 0x40..0x4F) arrive on SHORT (0x10)
  // and carry protocol/flags in byte2..byte3 rather than HID++ 2.0 (fn << 4 | swId).
  if (reportId === SHORT && subId === 0x41) {
    // DEVICE_CONNECTION: bit 6 (0x40) of flags (byte3) = LINK_NOT_ESTABLISHED
    const connected = byte2 === 0x02 ? true : (byte3 & 0x40) === 0;
    return {
      kind: "link",
      reportId,
      deviceIndex,
      connected,
      reason: connected ? "reconnected" : "link_lost",
      raw: bytes,
    };
  }
  if (reportId === SHORT && subId === 0x40 && byte2 === 0x02) {
    return {
      kind: "link",
      reportId,
      deviceIndex,
      connected: false,
      reason: "unpaired",
      raw: bytes,
    };
  }
  if (reportId === SHORT && subId === 0x4b && byte2 === 0x01) {
    return {
      kind: "link",
      reportId,
      deviceIndex,
      connected: true,
      reason: "powered_on",
      raw: bytes,
    };
  }

  const swId = byte2 & 0x0f;
  const fn = (byte2 >> 4) & 0x0f;
  const params = new Uint8Array(16);
  params.set(bytes.subarray(3, Math.min(bytes.length, 19)), 0);

  if (swId === 0) {
    return {
      kind: "event",
      reportId,
      deviceIndex,
      featureIndex: subId,
      eventId: fn,
      params,
      raw: bytes,
    };
  }

  return {
    kind: "reply",
    reportId,
    deviceIndex,
    featureIndex: subId,
    fn,
    swId,
    funcSw: byte2,
    params,
    raw: bytes,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function supportsShortOutputReport(hidDevice) {
  if (!hidDevice || !Array.isArray(hidDevice.collections) || hidDevice.collections.length === 0) {
    return true;
  }
  let hasShort = false;
  let hasLong = false;
  for (const col of hidDevice.collections) {
    if (col.usagePage !== USAGE_PAGE) continue;
    for (const rep of col.outputReports ?? []) {
      if (rep.reportId === SHORT) hasShort = true;
      if (rep.reportId === LONG) hasLong = true;
    }
  }
  if (!hasShort && hasLong) return false;
  return true;
}

export class HidppTransport {
  constructor(hidDevice, { index = CORDED, swStart = 0, onTrace = null, onEvent = null } = {}) {
    this.hidDevice = hidDevice;
    this.index = index;
    this._swIndex = ((swStart % FREE_SW_IDS.length) + FREE_SW_IDS.length) % FREE_SW_IDS.length;
    this._features = new Map([[FEATURES.ROOT, 0]]);
    this._pending = null;
    this._queue = Promise.resolve();
    this._closed = false;
    this._forceLong = !supportsShortOutputReport(hidDevice);
    this.events = [];
    this._maxEvents = 256;
    this._traceListeners = new Set();
    this._eventListeners = new Set();
    if (onTrace) this._traceListeners.add(onTrace);
    if (onEvent) this._eventListeners.add(onEvent);

    this._handleInputReport = this._handleInputReport.bind(this);
  }

  get vendorId() {
    return this.hidDevice.vendorId ?? VID;
  }

  get productId() {
    return this.hidDevice.productId ?? 0;
  }

  get productName() {
    return this.hidDevice.productName ?? "";
  }

  get isOpen() {
    return Boolean(this.hidDevice.opened) && !this._closed;
  }

  onTrace(listener) {
    this._traceListeners.add(listener);
    return () => this._traceListeners.delete(listener);
  }

  onEvent(listener) {
    this._eventListeners.add(listener);
    return () => this._eventListeners.delete(listener);
  }

  _emitTrace(dir, reportId, payload) {
    if (this._traceListeners.size === 0) return;
    const wire = new Uint8Array(1 + payload.length);
    wire[0] = reportId;
    wire.set(payload, 1);
    const entry = {
      ts: Date.now(),
      dir,
      reportId,
      payload: new Uint8Array(payload),
      hex: bytesToHex(wire, " "),
    };
    for (const fn of this._traceListeners) {
      try {
        fn(entry);
      } catch {
        // never let a trace callback break transport I/O
      }
    }
  }

  async open() {
    if (!this.hidDevice.opened) {
      await this.hidDevice.open();
    }
    this._closed = false;
    this._forceLong = !supportsShortOutputReport(this.hidDevice);
    this.hidDevice.addEventListener("inputreport", this._handleInputReport);
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    this.hidDevice.removeEventListener("inputreport", this._handleInputReport);
    if (this._pending) {
      const p = this._pending;
      this._pending = null;
      p.reject(new Error("HID++ transport closed"));
    }
    if (this.hidDevice.opened) {
      try {
        await this.hidDevice.close();
      } catch {
        // ignore close errors on already-disconnected device
      }
    }
  }

  setDeviceIndex(index) {
    if (this.index !== index) {
      this.index = index;
      this._features = new Map([[FEATURES.ROOT, 0]]);
    }
  }

  clearFeatureCache() {
    this._features = new Map([[FEATURES.ROOT, 0]]);
  }

  _handleInputReport(event) {
    const reportId = event.reportId;
    if (!(reportId in PAYLOAD_SIZES) && reportId !== DJ) return;
    const raw =
      event.data instanceof Uint8Array
        ? event.data
        : new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);

    const parsed = parseInputReport(reportId, raw);
    const suppressTrace =
      Boolean(this._pending?.quiet) &&
      parsed &&
      parsed.deviceIndex === this.index &&
      ((parsed.kind === "reply" &&
        parsed.featureIndex === this._pending.featureIndex &&
        parsed.funcSw === this._pending.funcSw) ||
        (parsed.kind === "error" &&
          parsed.reqFeatureIndex === this._pending.featureIndex &&
          parsed.reqFuncSw === this._pending.funcSw));

    if (!suppressTrace) {
      this._emitTrace("<", reportId, raw);
    }

    if (!parsed) return;
    if (parsed.deviceIndex !== this.index) return;

    if (parsed.kind === "link") {
      const ev = {
        kind: "link",
        deviceIndex: parsed.deviceIndex,
        connected: parsed.connected,
        reason: parsed.reason,
        timestamp: Date.now(),
        raw: parsed.raw,
      };
      for (const fn of this._eventListeners) {
        try {
          fn(ev);
        } catch {
          // ignore listener errors
        }
      }
      return;
    }

    if (this._pending) {
      const p = this._pending;
      if (
        parsed.kind === "error" &&
        parsed.reqFeatureIndex === p.featureIndex &&
        parsed.reqFuncSw === p.funcSw
      ) {
        this._pending = null;
        p.reject(new HidppError(parsed.errorCode, p.featureIndex, p.fn, parsed.receiver));
        return;
      }
      if (
        parsed.kind === "reply" &&
        parsed.featureIndex === p.featureIndex &&
        parsed.funcSw === p.funcSw
      ) {
        this._pending = null;
        p.resolve(parsed.params);
        return;
      }
    }

    if (parsed.kind === "event") {
      const ev = new HidppEvent(parsed.deviceIndex, parsed.featureIndex, parsed.eventId, parsed.params);
      if (this.events.length >= this._maxEvents) this.events.shift();
      this.events.push(ev);
      for (const fn of this._eventListeners) {
        try {
          fn(ev);
        } catch {
          // ignore listener errors
        }
      }
    }
  }

  /**
   * Send one HID++ 2.0 request and return the 16 parameter bytes of the reply.
   * Requests are serialized in FIFO order; SW ID rotates per request and stays constant across retries.
   */
  request(featureIndex, fn, params = [], { timeout = 1000, retries = 2, retryDelayMs = 15, quiet = false } = {}) {
    const run = () => this._executeRequest(featureIndex, fn, params, { timeout, retries, retryDelayMs, quiet });
    const next = this._queue.then(run, run);
    this._queue = next.catch(() => {});
    return next;
  }

  async _executeRequest(featureIndex, fn, params, { timeout, retries, retryDelayMs, quiet }) {
    if (this._closed) throw new Error("HID++ transport is closed");
    const swId = FREE_SW_IDS[this._swIndex];
    this._swIndex = (this._swIndex + 1) % FREE_SW_IDS.length;
    const funcSw = ((fn & 0x0f) << 4) | (swId & 0x0f);
    const { reportId, payload } = buildRequestFrame(
      this.index,
      featureIndex,
      fn,
      swId,
      params,
      this._forceLong
    );

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this._sendAndWait(reportId, payload, featureIndex, fn, funcSw, timeout, quiet);
      } catch (err) {
        const retryable =
          err instanceof HidppTimeoutError || (err instanceof HidppError && err.means(ERR_BUSY));
        if (!retryable || attempt === retries || this._closed) {
          throw err;
        }
        await sleep(retryDelayMs);
      }
    }
    throw new HidppTimeoutError(featureIndex, fn);
  }

  _sendAndWait(reportId, payload, featureIndex, fn, funcSw, timeoutMs, quiet = false) {
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      this._pending = {
        featureIndex,
        fn,
        funcSw,
        quiet: Boolean(quiet),
        resolve: (data) => {
          cleanup();
          resolve(data);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      };

      timer = setTimeout(() => {
        if (this._pending && this._pending.funcSw === funcSw && this._pending.featureIndex === featureIndex) {
          this._pending = null;
        }
        reject(new HidppTimeoutError(featureIndex, fn));
      }, timeoutMs);

      if (!quiet) {
        this._emitTrace(">", reportId, payload);
      }
      Promise.resolve()
        .then(() => this.hidDevice.sendReport(reportId, payload))
        .catch((err) => {
          if (this._pending && this._pending.funcSw === funcSw && this._pending.featureIndex === featureIndex) {
            this._pending = null;
          }
          cleanup();
          reject(err);
        });
    });
  }

  async featureIndex(featureId) {
    if (this._features.has(featureId)) {
      return this._features.get(featureId);
    }
    const reply = await this.request(0, 0, [(featureId >> 8) & 0xff, featureId & 0xff]);
    const idx = reply[0] || null;
    this._features.set(featureId, idx);
    return idx;
  }

  async protocolVersion(opts = {}) {
    const reply = await this.request(0, 1, [0x00, 0x00, 0x5a], opts);
    return { major: reply[0], minor: reply[1], ping: reply[2] };
  }

  async readDeviceName(opts = {}) {
    const idx = await this.featureIndex(FEATURES.DEVICE_NAME);
    if (idx === null) return null;
    const lenReply = await this.request(idx, 0, [], opts);
    const length = lenReply[0];
    const chunks = [];
    let collected = 0;
    while (collected < length) {
      const part = await this.request(idx, 1, [collected], opts);
      chunks.push(part);
      collected += part.length;
    }
    const raw = new Uint8Array(length);
    let offset = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, length - offset);
      raw.set(c.subarray(0, take), offset);
      offset += take;
    }
    return new TextDecoder("utf-8").decode(raw).replace(/\0+$/, "");
  }
}

/**
 * Determine which device indices to probe for a given WebHID device, then locate the active G502.
 * - Behind a known LIGHTSPEED / POWERPLAY receiver (0xC539, 0xC53A, 0xC53F, 0xC541, 0xC543,
 *   0xC545, 0xC547, 0xC54D) or an unlisted Logitech receiver: probe indices 1..6 (and 0xFF for
 *   unlisted devices), verify DeviceName (0x0005) identifies a G502 so 2:1 paired keyboards
 *   (e.g. G915 TKL) or POWERPLAY pads are never mistakenly opened as a mouse.
 * - Wireless child HID collection (0x407F / 0x409F / 0x4099): probe 1..6 starting at 1
 *   (since WebHID doesn't expose Linux HID_PHYS), with 0xFF as last fallback.
 * - Corded mouse: try 0xFF first, then 1..6 as fallback.
 */
export async function probeDeviceIndex(transport, { timeout = 300, signal = null } = {}) {
  const pid = transport.productId;
  const isKnownModelPid = MODELS_BY_PID.has(pid);
  const isKnownReceiver = RECEIVER_PIDS.has(pid);
  const isWirelessNode = WIRELESS_NODE_PIDS.has(pid);
  const isReceiverOrUnlisted = isKnownReceiver || !isKnownModelPid;

  const checkAborted = () => {
    if (signal?.aborted) {
      const err = new Error("Connection cancelled");
      err.name = "AbortError";
      throw err;
    }
  };

  if (isReceiverOrUnlisted) {
    const knownNames = RECEIVERS.get(pid);
    const probeOrder = isKnownReceiver ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, CORDED];
    const nonG502Names = [];
    for (const idx of probeOrder) {
      checkAborted();
      transport.setDeviceIndex(idx);
      try {
        const ver = await transport.protocolVersion({ timeout, retries: 0 });
        checkAborted();
        if (ver.major < 2) continue;
        let name = null;
        try {
          name = await transport.readDeviceName({ timeout, retries: 0 });
        } catch {
          name = null;
        }
        checkAborted();
        const matchesKnown =
          Boolean(name) &&
          Boolean(knownNames) &&
          (knownNames.has(name) || [...knownNames.keys()].some((k) => name.toLowerCase().includes(k.toLowerCase())));
        if (matchesKnown || isG502DeviceName(name)) {
          return { index: idx, protocol: ver, name, wireless: idx !== CORDED };
        }
        if (name) {
          nonG502Names.push(name);
        }
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
        continue;
      }
    }
    if (nonG502Names.length > 0) {
      throw new Error(
        `Found ${nonG502Names.join(", ")} on this receiver, but no awake G502 mouse answered (indices 1–6). Move your G502 to wake it up and try again.`
      );
    }
    throw new Error(
      "No awake G502 answered behind this receiver (indices 1–6). Move the mouse to wake it up and try again."
    );
  }

  const order = isWirelessNode ? [1, 2, 3, 4, 5, 6, CORDED] : [CORDED, 1, 2, 3, 4, 5, 6];
  for (const idx of order) {
    checkAborted();
    transport.setDeviceIndex(idx);
    try {
      const ver = await transport.protocolVersion({ timeout, retries: 0 });
      checkAborted();
      if (ver.major >= 2) {
        let name = null;
        try {
          name = await transport.readDeviceName({ timeout, retries: 0 });
        } catch {
          name = transport.productName || null;
        }
        checkAborted();
        return { index: idx, protocol: ver, name, wireless: idx !== CORDED };
      }
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) throw err;
      continue;
    }
  }
  throw new Error(
    isWirelessNode
      ? "The wireless G502 didn't answer (indices 1–6). Move the mouse to wake it up and try again."
      : "No HID++ 2.0 G502 answered on this HID interface. Make sure you selected the Logitech HID++ interface."
  );
}

export function isWebHidSupported() {
  return typeof navigator !== "undefined" && Boolean(navigator.hid) && typeof navigator.hid.requestDevice === "function";
}

/**
 * Explicit WebHID chooser filters for all supported G502 models (cable, wireless child nodes,
 * and LIGHTSPEED / POWERPLAY receivers) on the HID++ vendor usage page (0xFF00).
 * Filtering by exact productId hides unrelated Logitech Unifying/Bolt/older receivers (e.g. c52b,
 * c534, c548) and non-G502 mice/keyboards in the default browser device picker.
 *
 * Pass `{ includeAllLogitech: true }` to fall back to any Logitech HID++ 0xFF00 interface
 * (useful if Logitech ships a newer LIGHTSPEED receiver PID not yet listed).
 */
export function webHidFilters({ includeAllLogitech = false } = {}) {
  if (includeAllLogitech) {
    return [{ vendorId: VID, usagePage: USAGE_PAGE }];
  }
  const pids = new Set();
  for (const model of ALL_MODELS) {
    for (const pid of model.cable) pids.add(pid);
    for (const pid of model.nodes) pids.add(pid);
    for (const pid of model.receivers) pids.add(pid);
  }
  return [...pids].map((productId) => ({
    vendorId: VID,
    productId,
    usagePage: USAGE_PAGE,
  }));
}

export function isSupportedG502HidDevice(device) {
  if (!device || device.vendorId !== VID) return false;
  return MODELS_BY_PID.has(device.productId) || RECEIVER_PIDS.has(device.productId);
}

export function hasHidppLongReport(device) {
  return (device?.collections ?? []).some(
    (c) => c.usagePage === USAGE_PAGE && (c.outputReports ?? []).some((r) => r.reportId === LONG)
  );
}

/**
 * Rank WebHID candidate interfaces:
 *   1. Prefer collections exposing HID++ long output report 0x11 on usage page 0xFF00.
 *   2. Prefer corded G502 cables -> wireless child nodes -> LIGHTSPEED receivers.
 */
export function rankWebHidDevices(devices) {
  const priority = (d) => {
    const longScore = hasHidppLongReport(d) ? 0 : 10;
    if (MODELS_BY_PID.has(d.productId) && !WIRELESS_NODE_PIDS.has(d.productId)) return longScore + 0; // cable
    if (WIRELESS_NODE_PIDS.has(d.productId)) return longScore + 1; // wireless child node
    if (RECEIVER_PIDS.has(d.productId)) return longScore + 2; // receiver
    return longScore + 3;
  };
  return [...(devices ?? [])].sort((a, b) => priority(a) - priority(b));
}

/**
 * Return already-permitted G502 WebHID devices remembered by the browser, ranked best-first.
 */
export async function getPermittedWebHidDevices() {
  if (!isWebHidSupported() || typeof navigator.hid.getDevices !== "function") {
    return [];
  }
  const devices = await navigator.hid.getDevices();
  return rankWebHidDevices(devices.filter((d) => isSupportedG502HidDevice(d)));
}

/**
 * Open browser WebHID chooser filtered to supported G502 models and their LIGHTSPEED receivers
 * on HID++ usage page 0xFF00 (or all Logitech HID++ devices when `includeAllLogitech` is true).
 * Returns ranked matching HIDDevice list (empty if cancelled).
 */
export async function requestWebHidDevices({ includeAllLogitech = false } = {}) {
  if (!isWebHidSupported()) {
    throw new Error("WebHID is not supported in this browser. Use Chromium, Chrome, Vivaldi, Edge, or Brave.");
  }
  const devices = await navigator.hid.requestDevice({
    filters: webHidFilters({ includeAllLogitech }),
  });
  if (!devices || devices.length === 0) {
    return [];
  }
  return rankWebHidDevices(devices);
}

export async function requestWebHidDevice(options = {}) {
  const ranked = await requestWebHidDevices(options);
  return ranked[0] ?? null;
}
