/**
 * Onboard memory binary codecs for Logitech G502 mice (0x8100 profile formats 1-5 and 10/0x0A),
 * plus piecewise DPI range parsing (0x2201 / 0x2202), report-rate parsing (0x8060 / 0x8061),
 * and g502-hub-compatible backup & .g502profile import/export.
 *
 * Every decoder preserves the exact raw Uint8Array it read, and every encoder writes only its
 * known fields back on top of raw, so unknown/firmware-specific bytes survive untouched.
 */

import { APP_VERSION } from "./config.js";
import {
  CONSUMER_LABELS,
  comboName,
  consumerName,
  parseCombo,
  parseConsumer,
  prettyCombo,
} from "./constants.js";

export const BUTTON_SLOTS = 16;
export const FORMAT_10_BUTTON_SLOTS = 13;
export const FORMAT_10_DPI_Y_OFFSET = 0x56; // 86..95: 5 × u16LE Y-axis DPI on Format 10 (0x0A)
export const LED_BLOCK = 11;
export const NAME_UNITS = 24; // UTF-16LE code units (48 bytes)
export const ROM_BASE = 0x0100;
export const GHUB_DEFAULT_NAME = "PROFILE_NAME_DEFAULT";
export const SUPPORTED_PROFILE_FORMATS = new Set([1, 2, 3, 4, 5, 10]);

/**
 * Heuristic check for Format 10 (0x0A) sectors when `profileFormat` is not explicitly provided:
 * Format 10 leaves bytes 0x54..0x55 as 0xFF padding and stores 5 × u16LE Y-axis DPI values
 * at 0x56..0x5F (bytes 86..95), whereas formats 1-5 treat 0x54..0x5F as unused button slots 13..15.
 */
export function detectFormat10Sector(sectorData) {
  const data = sectorData instanceof Uint8Array ? sectorData : new Uint8Array(sectorData);
  if (data.length < FORMAT_10_DPI_Y_OFFSET + 10) return false;
  if (data[84] !== 0xff || data[85] !== 0xff) return false;
  for (let i = FORMAT_10_DPI_Y_OFFSET; i < FORMAT_10_DPI_Y_OFFSET + 10; i++) {
    if (data[i] !== 0xff) return true;
  }
  return false;
}

// ---------------------------------------------------------------- Byte helpers

export function bytesToHex(bytes, sep = "") {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    if (i > 0 && sep) out += sep;
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex).replace(/[^0-9a-fA-F]/g, "");
  if (clean.length % 2 !== 0) {
    throw new Error("Hex string must have even length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------- CRC-16/CCITT-FALSE

export function crc16(data, init = 0xffff) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let crc = init & 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
    }
    crc &= 0xffff;
  }
  return crc;
}

export function crcOk(sector) {
  const bytes = sector instanceof Uint8Array ? sector : new Uint8Array(sector);
  if (bytes.length < 2) return false;
  const computed = crc16(bytes.subarray(0, bytes.length - 2));
  const stored = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
  return computed === stored;
}

export function seal(sector) {
  const out = new Uint8Array(sector);
  if (out.length < 2) throw new Error("Sector too short to seal");
  const crc = crc16(out.subarray(0, out.length - 2));
  out[out.length - 2] = (crc >> 8) & 0xff;
  out[out.length - 1] = crc & 0xff;
  return out;
}

// ---------------------------------------------------------------- Bindings

export const SPECIAL = Object.freeze({
  0x00: "noop",
  0x01: "tilt-left",
  0x02: "tilt-right",
  0x03: "dpi-up",
  0x04: "dpi-down",
  0x05: "dpi-cycle",
  0x06: "dpi-default",
  0x07: "dpi-shift",
  0x08: "profile-next",
  0x09: "profile-prev",
  0x0a: "profile-cycle",
  0x0b: "gshift",
  0x0c: "battery",
  0x0d: "profile-select",
  0x0e: "mode-switch",
  0x0f: "host",
  0x10: "scroll-down",
  0x11: "scroll-up",
});

export const SPECIAL_CODES = Object.freeze(
  Object.fromEntries(Object.entries(SPECIAL).map(([k, v]) => [v, Number(k)]))
);

export const SPECIAL_LABELS = Object.freeze({
  noop: "Nothing",
  "tilt-left": "Scroll left",
  "tilt-right": "Scroll right",
  "dpi-up": "DPI up",
  "dpi-down": "DPI down",
  "dpi-cycle": "DPI cycle",
  "dpi-default": "DPI default",
  "dpi-shift": "DPI shift (sniper)",
  "profile-next": "Next profile",
  "profile-prev": "Previous profile",
  "profile-cycle": "Cycle profiles",
  gshift: "G-Shift",
  battery: "Battery status",
  "profile-select": "Select profile",
  "mode-switch": "Mode switch",
  host: "Host button",
  "scroll-down": "Scroll down",
  "scroll-up": "Scroll up",
});

export const MOUSE_BUTTON_NAMES = Object.freeze([
  "left",
  "right",
  "middle",
  "back",
  "forward",
  ...Array.from({ length: 11 }, (_, i) => `button${i + 6}`),
]);

export const MOUSE_BUTTON_LABELS = Object.freeze({
  0x0001: "Left click",
  0x0002: "Right click",
  0x0004: "Middle click",
  0x0008: "Back",
  0x0010: "Forward",
});

export class Binding {
  constructor(raw = new Uint8Array(0)) {
    this.raw = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
  }

  static decode(rawInput) {
    const raw = rawInput instanceof Uint8Array ? new Uint8Array(rawInput) : new Uint8Array(rawInput);
    if (raw.length !== 4) throw new Error(`Binding must be 4 bytes, got ${raw.length}`);
    const [b0, b1, b2, b3] = raw;
    if (b0 === 0xff && b1 === 0xff && b2 === 0xff && b3 === 0xff) {
      return new Unassigned(raw);
    }
    if (b0 === 0x80) {
      if (b1 === 0x00) return new Disabled(raw.subarray(2, 4), raw);
      if (b1 === 0x01) return new MouseButton((b2 << 8) | b3, raw);
      if (b1 === 0x02) return new Key(b2, b3, raw);
      if (b1 === 0x03) return new Consumer((b2 << 8) | b3, raw);
    } else if (b0 === 0x90) {
      return new Special(b1, b3, b2, raw);
    } else if (b0 < 0x80) {
      return new Macro(b1, (b2 << 8) | b3, b0, raw);
    }
    return new UnknownBinding(raw);
  }

  static parse(text) {
    const norm = String(text).trim().toLowerCase();
    const colon = norm.indexOf(":");
    const kind = colon >= 0 ? norm.slice(0, colon) : norm;
    const arg = colon >= 0 ? norm.slice(colon + 1) : "";

    if (kind === "key") {
      const { modifiers, usage } = parseCombo(arg);
      return new Key(modifiers, usage);
    }
    if (kind === "media") {
      return new Consumer(parseConsumer(arg));
    }
    if (kind === "profile-select") {
      const slot = Number.parseInt(arg, 10);
      if (!Number.isFinite(slot) || slot < 1 || slot > 5) {
        throw new Error(`Invalid profile-select slot '${arg}'`);
      }
      return new Special(SPECIAL_CODES["profile-select"], slot);
    }
    const btnIdx = MOUSE_BUTTON_NAMES.indexOf(norm);
    if (btnIdx >= 0) {
      return new MouseButton(1 << btnIdx);
    }
    if (norm === "disabled") return new Disabled();
    if (norm === "unassigned") return new Unassigned();
    if (norm in SPECIAL_CODES) {
      return new Special(SPECIAL_CODES[norm]);
    }
    throw new Error(`unknown action '${text}'`);
  }

  equals(other) {
    if (!other || other.constructor !== this.constructor) return false;
    return bytesEqual(this.encode(), other.encode());
  }
}

export class MouseButton extends Binding {
  constructor(mask, raw) {
    super(raw);
    this.type = "mouse";
    this.mask = mask & 0xffff;
  }

  encode() {
    return new Uint8Array([0x80, 0x01, (this.mask >> 8) & 0xff, this.mask & 0xff]);
  }

  describe() {
    const names = [];
    for (let i = 0; i < 16; i++) {
      if (this.mask & (1 << i)) names.push(MOUSE_BUTTON_NAMES[i]);
    }
    return names.join("+") || "no button";
  }

  humanLabel() {
    if (MOUSE_BUTTON_LABELS[this.mask]) return MOUSE_BUTTON_LABELS[this.mask];
    return this.describe().replace(/button(\d+)/g, "Button $1");
  }
}

export class Key extends Binding {
  constructor(modifiers, usage, raw) {
    super(raw);
    this.type = "key";
    this.modifiers = modifiers & 0xff;
    this.usage = usage & 0xff;
  }

  encode() {
    return new Uint8Array([0x80, 0x02, this.modifiers, this.usage]);
  }

  describe() {
    return "key " + comboName(this.modifiers, this.usage);
  }

  humanLabel() {
    return prettyCombo(this.modifiers, this.usage);
  }
}

export class Consumer extends Binding {
  constructor(usage, raw) {
    super(raw);
    this.type = "consumer";
    this.usage = usage & 0xffff;
  }

  encode() {
    return new Uint8Array([0x80, 0x03, (this.usage >> 8) & 0xff, this.usage & 0xff]);
  }

  describe() {
    return "media " + consumerName(this.usage);
  }

  humanLabel() {
    const name = consumerName(this.usage);
    return CONSUMER_LABELS[name] ?? name;
  }
}

export class Special extends Binding {
  constructor(fn, arg = 0xff, reserved = 0xff, raw) {
    super(raw);
    this.type = "special";
    this.fn = fn & 0xff;
    this.arg = arg & 0xff;
    this.reserved = reserved & 0xff;
  }

  encode() {
    return new Uint8Array([0x90, this.fn, this.reserved, this.arg]);
  }

  describe() {
    const name = SPECIAL[this.fn] ?? `special-0x${this.fn.toString(16).toUpperCase().padStart(2, "0")}`;
    return this.fn === 0x0d ? `${name}:${this.arg}` : name;
  }

  humanLabel() {
    const name = SPECIAL[this.fn];
    if (name === "profile-select") return `Switch to profile ${this.arg}`;
    return SPECIAL_LABELS[name] ?? this.describe();
  }
}

export class Macro extends Binding {
  constructor(page, offset, head = 0x00, raw) {
    super(raw);
    this.type = "macro";
    this.page = page & 0xff;
    this.offset = offset & 0xffff;
    this.head = head & 0xff;
  }

  encode() {
    return new Uint8Array([this.head, this.page, (this.offset >> 8) & 0xff, this.offset & 0xff]);
  }

  describe() {
    return `macro @ sector ${this.page} offset ${this.offset}`;
  }

  humanLabel() {
    return `Macro (sector ${this.page})`;
  }
}

export class Disabled extends Binding {
  constructor(tail = new Uint8Array([0xff, 0xff]), raw) {
    super(raw);
    this.type = "disabled";
    this.tail = tail instanceof Uint8Array ? new Uint8Array(tail) : new Uint8Array(tail);
  }

  encode() {
    return new Uint8Array([0x80, 0x00, this.tail[0] ?? 0xff, this.tail[1] ?? 0xff]);
  }

  describe() {
    return "disabled";
  }

  humanLabel() {
    return "Disabled";
  }
}

export class Unassigned extends Binding {
  constructor(raw) {
    super(raw);
    this.type = "unassigned";
  }

  encode() {
    return new Uint8Array([0xff, 0xff, 0xff, 0xff]);
  }

  describe() {
    return "unassigned";
  }

  humanLabel() {
    return "Not set";
  }
}

export class UnknownBinding extends Binding {
  constructor(raw) {
    super(raw);
    this.type = "unknown";
  }

  encode() {
    return new Uint8Array(this.raw);
  }

  describe() {
    return "raw " + bytesToHex(this.raw, " ");
  }

  humanLabel() {
    return `Raw (${bytesToHex(this.raw, " ")})`;
  }
}

// ---------------------------------------------------------------- Lighting (11-byte LED blocks)

export const LED_EFFECTS = Object.freeze({
  0x00: "off",
  0x01: "fixed",
  0x03: "cycle",
  0x04: "wave",
  0x0a: "breathing",
  0x0c: "custom",
  0x0f: "pulsar-point",
  0x10: "neutron-null",
});

export const LED_EFFECT_LABELS = Object.freeze({
  0x00: "Off",
  0x01: "Fixed",
  0x0a: "Breathing",
  0x03: "Color cycle",
  0x04: "Color wave",
  0x0f: "Pulsar Point",
  0x10: "Neutron Null",
  0x0c: "Custom animation",
});

export const WAVE_DIRECTIONS = Object.freeze({
  0x01: "Horizontal",
  0x06: "Reverse horizontal",
});

// Effects stored in slot 0 (all-LEDs slot) on 0x8071 / format-5 profiles (G502 X PLUS).
export const ALL_SLOT_EFFECTS = new Set([0x04, 0x0c, 0x0f, 0x10]);

// Standard G HUB inactivity timer presets (seconds; null encodes as 0xFFFF = Never).
export const INACTIVITY_TIMER_OPTIONS = Object.freeze([
  { label: "Never", seconds: null },
  { label: "1 min", seconds: 60 },
  { label: "2 min", seconds: 120 },
  { label: "5 min", seconds: 300 },
  { label: "10 min", seconds: 600 },
  { label: "15 min", seconds: 900 },
]);

function brightnessToIntensity(brightness, layout8071 = false) {
  const b = Math.round(Number(brightness));
  if (!Number.isFinite(b) || b < 1 || b > 100) {
    throw new Error("brightness must be 1-100");
  }
  if (layout8071) return b;
  return b === 100 ? 0 : b;
}

export class LedEffect {
  constructor({
    effect = 0x00,
    color = [0, 0, 0],
    periodMs = 0,
    intensity = 0,
    direction = 0x01,
    slot = 0,
    layout8071 = false,
    raw = new Uint8Array(0),
  } = {}) {
    this.effect = effect & 0xff;
    this.color = [color[0] & 0xff, color[1] & 0xff, color[2] & 0xff];
    this.periodMs = periodMs & 0xffff;
    this.intensity = intensity & 0xff; // 0 means 100% on 0x8070; 1-100 literal on 0x8071
    this.direction = direction & 0xff;
    this.slot = slot & 0xff;
    this.layout8071 = Boolean(layout8071);
    this.raw = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
  }

  static decode(rawInput, { layout8071 = false } = {}) {
    const raw = rawInput instanceof Uint8Array ? new Uint8Array(rawInput) : new Uint8Array(rawInput);
    const effect = raw[0];
    if (effect === 0x01) {
      return new LedEffect({ effect, color: [raw[1], raw[2], raw[3]], layout8071, raw });
    }
    if (effect === 0x0a) {
      return new LedEffect({
        effect,
        color: [raw[1], raw[2], raw[3]],
        periodMs: (raw[4] << 8) | raw[5],
        intensity: raw[7],
        layout8071,
        raw,
      });
    }
    if (effect === 0x03) {
      return new LedEffect({
        effect,
        periodMs: (raw[6] << 8) | raw[7],
        intensity: raw[8],
        layout8071,
        raw,
      });
    }
    if (effect === 0x04) {
      return new LedEffect({
        effect,
        periodMs: (raw[10] << 8) | raw[7],
        direction: raw[8] || 0x01,
        intensity: raw[9],
        layout8071,
        raw,
      });
    }
    if (effect === 0x0f || effect === 0x10) {
      return new LedEffect({
        effect,
        periodMs: (raw[6] << 8) | raw[7],
        intensity: raw[8],
        layout8071,
        raw,
      });
    }
    if (effect === 0x0c) {
      return new LedEffect({
        effect,
        slot: raw[1],
        periodMs: (raw[6] << 8) | raw[7],
        intensity: raw[8],
        layout8071,
        raw,
      });
    }
    return new LedEffect({ effect, layout8071, raw });
  }

  static for8071(effect) {
    if (!effect) return LedEffect.off({ layout8071: true });
    const keepRaw =
      effect.raw.length === LED_BLOCK &&
      effect.raw[0] === effect.effect &&
      (effect.effect === 0x0c || effect.effect === 0x0a);
    return new LedEffect({
      effect: effect.effect,
      color: effect.color,
      periodMs: effect.periodMs,
      intensity: effect.effect === 0x00 || effect.effect === 0x01 ? 0 : effect.brightness,
      direction: effect.direction || 0x01,
      slot: effect.slot ?? 0,
      layout8071: true,
      raw: keepRaw ? effect.raw : new Uint8Array(0),
    });
  }

  static off({ layout8071 = false } = {}) {
    return new LedEffect({ effect: 0x00, layout8071 });
  }

  static fixed(color, { layout8071 = false } = {}) {
    return new LedEffect({ effect: 0x01, color, layout8071 });
  }

  static breathing(color, periodMs = 8000, brightness = 100, { layout8071 = false } = {}) {
    return new LedEffect({
      effect: 0x0a,
      color,
      periodMs,
      intensity: brightnessToIntensity(brightness, layout8071),
      layout8071,
    });
  }

  static cycle(periodMs = 8000, brightness = 100, { layout8071 = false } = {}) {
    return new LedEffect({
      effect: 0x03,
      periodMs,
      intensity: brightnessToIntensity(brightness, layout8071),
      layout8071,
    });
  }

  static wave(periodMs = 5000, direction = 0x01, brightness = 100, { layout8071 = true } = {}) {
    return new LedEffect({
      effect: 0x04,
      periodMs,
      direction,
      intensity: brightnessToIntensity(brightness, layout8071),
      layout8071,
    });
  }

  static pulsarPoint(frameMs = 32, brightness = 100, { layout8071 = true } = {}) {
    return new LedEffect({
      effect: 0x0f,
      periodMs: frameMs,
      intensity: brightnessToIntensity(brightness, layout8071),
      layout8071,
    });
  }

  static neutronNull(frameMs = 32, brightness = 100, { layout8071 = true } = {}) {
    return new LedEffect({
      effect: 0x10,
      periodMs: frameMs,
      intensity: brightnessToIntensity(brightness, layout8071),
      layout8071,
    });
  }

  get brightness() {
    const v = this.intensity & 0xff;
    return v === 0 ? 100 : Math.min(100, Math.max(1, v));
  }

  get hexColor() {
    return "#" + bytesToHex(this.color);
  }

  _encodedIntensity() {
    if (this.layout8071) {
      const v = this.intensity & 0xff;
      return v === 0 ? 100 : Math.min(100, Math.max(1, v));
    }
    return this.intensity & 0xff;
  }

  encode() {
    // Keep unknown bytes (e.g., breathing waveform byte 6) only while effect type is unchanged
    const same = this.raw.length === LED_BLOCK && this.raw[0] === this.effect;
    const out = same ? new Uint8Array(this.raw) : new Uint8Array(LED_BLOCK);
    out[0] = this.effect;
    if (this.effect === 0x01) {
      out[1] = this.color[0];
      out[2] = this.color[1];
      out[3] = this.color[2];
      if (this.layout8071 && !same) {
        out[4] = 0x02; // G HUB format-5 fixed ramp marker
      }
    } else if (this.effect === 0x0a) {
      out[1] = this.color[0];
      out[2] = this.color[1];
      out[3] = this.color[2];
      out[4] = (this.periodMs >> 8) & 0xff;
      out[5] = this.periodMs & 0xff;
      out[7] = this._encodedIntensity();
    } else if (this.effect === 0x03) {
      out[6] = (this.periodMs >> 8) & 0xff;
      out[7] = this.periodMs & 0xff;
      out[8] = this._encodedIntensity();
    } else if (this.effect === 0x04) {
      out[7] = this.periodMs & 0xff;
      out[8] = this.direction & 0xff;
      out[9] = this._encodedIntensity();
      out[10] = (this.periodMs >> 8) & 0xff;
    } else if (this.effect === 0x0f || this.effect === 0x10) {
      out[6] = (this.periodMs >> 8) & 0xff;
      out[7] = this.periodMs & 0xff;
      out[8] = this._encodedIntensity();
    }
    return out;
  }

  describe() {
    const name = LED_EFFECTS[this.effect] ?? `effect-0x${this.effect.toString(16).toUpperCase().padStart(2, "0")}`;
    if (this.effect === 0x01) return `${name} ${this.hexColor}`;
    if (this.effect === 0x0a) return `${name} ${this.hexColor} ${this.periodMs} ms ${this.brightness}%`;
    if (this.effect === 0x03) return `${name} ${this.periodMs} ms ${this.brightness}%`;
    if (this.effect === 0x04) {
      const dir = WAVE_DIRECTIONS[this.direction] ?? `dir-${this.direction}`;
      return `${name} ${this.periodMs} ms ${dir} ${this.brightness}%`;
    }
    if (this.effect === 0x0f || this.effect === 0x10) {
      const rate = this.periodMs ? `${this.periodMs} ms ` : "";
      return `${name} ${rate}${this.brightness}%`;
    }
    if (this.effect === 0x0c) {
      return `custom slot ${this.slot + 1} (${this.brightness}%)`;
    }
    return name;
  }

  equals(other) {
    if (!(other instanceof LedEffect)) return false;
    return bytesEqual(this.encode(), other.encode());
  }
}

// ---------------------------------------------------------------- Profile (255/256-byte sector)

function decodeUtf16LeName(raw) {
  let allFF = true;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== 0xff) {
      allFF = false;
      break;
    }
  }
  if (allFF) return null;

  const units = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const code = raw[i] | (raw[i + 1] << 8);
    if (code === 0) break;
    units.push(code);
  }
  return String.fromCharCode(...units);
}

function encodeUtf16LeName(name) {
  const out = new Uint8Array(2 * NAME_UNITS);
  if (name === null || name === undefined) {
    out.fill(0xff);
    return out;
  }
  const str = String(name);
  let len = Math.min(str.length, NAME_UNITS);
  // Don't split a UTF-16 surrogate pair at the 24-unit boundary
  if (len > 0 && len < str.length) {
    const last = str.charCodeAt(len - 1);
    if (last >= 0xd800 && last <= 0xdbff) len -= 1;
  }
  for (let i = 0; i < len; i++) {
    const unit = str.charCodeAt(i);
    out[i * 2] = unit & 0xff;
    out[i * 2 + 1] = (unit >> 8) & 0xff;
  }
  return out;
}

export class Profile {
  constructor({
    reportIntervalMs,
    defaultDpiIndex,
    shiftDpiIndex,
    dpi,
    dpiY = null,
    color,
    angleSnapping,
    dimAfterSeconds = null,
    lightsOffAfterSeconds = null,
    buttons,
    gshift,
    name,
    leds,
    altLeds,
    ledFlags = 0xff,
    layout8071 = false,
    profileFormat = null,
    raw,
  }) {
    this.reportIntervalMs = reportIntervalMs;
    this.defaultDpiIndex = defaultDpiIndex;
    this.shiftDpiIndex = shiftDpiIndex;
    this.dpi = [...dpi];
    this.dpiY = Array.isArray(dpiY) ? [...dpiY] : null;
    this.color = [...color];
    this.angleSnapping = angleSnapping;
    this.dimAfterSeconds = dimAfterSeconds;
    this.lightsOffAfterSeconds = lightsOffAfterSeconds;
    this.buttons = [...buttons];
    this.gshift = [...gshift];
    this.name = name; // null = default all-0xFF name
    this.leds = [...leds];
    this.altLeds = [...altLeds];
    this.ledFlags = ledFlags & 0xff;
    this.layout8071 = Boolean(layout8071);
    this.profileFormat = profileFormat ?? null;
    this.raw = new Uint8Array(raw);
  }

  get hasSeparateDpiY() {
    return this.profileFormat === 10;
  }

  effectiveDpiY(slot) {
    const x = this.dpi[slot];
    if (!x || x === 0xffff) return 0;
    if (this.hasSeparateDpiY && Array.isArray(this.dpiY)) {
      const y = this.dpiY[slot];
      if (y && y !== 0xffff) return y;
    }
    return x;
  }

  isDpiSplit(slot) {
    const x = this.dpi[slot];
    if (!x || x === 0xffff || !this.hasSeparateDpiY) return false;
    return this.effectiveDpiY(slot) !== x;
  }

  /**
   * Update a DPI stage's X (and optionally independent Y) sensitivity.
   * On Format 10 (0x0A), linked edits (dpiY === null) update BOTH 0x03..0x0C (X) and 0x56..0x5F (Y)
   * so G HUB-populated Y values never stay stale; disabling a stage (dpiX === 0) leaves Y untouched.
   */
  setStageDpi(slot, dpiX, dpiY = null) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= 5) return;
    const x = (dpiX ?? 0) & 0xffff;
    this.dpi[slot] = x;
    if (this.hasSeparateDpiY) {
      if (!Array.isArray(this.dpiY)) {
        this.dpiY = this.dpi.map((v) => (v && v !== 0xffff ? v : 0xffff));
      }
      if (dpiY !== null && dpiY !== undefined) {
        this.dpiY[slot] = dpiY & 0xffff;
      } else if (x !== 0 && x !== 0xffff) {
        this.dpiY[slot] = x;
      }
    }
  }

  static decode(sectorData, { layout8071 = false, profileFormat = null } = {}) {
    const data = sectorData instanceof Uint8Array ? new Uint8Array(sectorData) : new Uint8Array(sectorData);
    if (data.length < 254) {
      throw new Error(`Profile sector too small (${data.length} bytes)`);
    }
    const isFormat10 = profileFormat === 10;
    const dpi = [];
    for (let i = 0; i < 5; i++) {
      dpi.push(data[3 + 2 * i] | (data[4 + 2 * i] << 8));
    }
    const dpiY = isFormat10
      ? Array.from(
          { length: 5 },
          (_, i) => data[FORMAT_10_DPI_Y_OFFSET + 2 * i] | (data[FORMAT_10_DPI_Y_OFFSET + 2 * i + 1] << 8)
        )
      : null;
    const slotCount = isFormat10 ? FORMAT_10_BUTTON_SLOTS : BUTTON_SLOTS;
    const buttons = [];
    const gshift = [];
    for (let i = 0; i < BUTTON_SLOTS; i++) {
      if (i < slotCount) {
        buttons.push(Binding.decode(data.subarray(32 + 4 * i, 36 + 4 * i)));
        gshift.push(Binding.decode(data.subarray(96 + 4 * i, 100 + 4 * i)));
      } else {
        buttons.push(new Unassigned());
        gshift.push(new Unassigned());
      }
    }
    const rawDim = data[28] | (data[29] << 8);
    const rawOff = data[30] | (data[31] << 8);
    return new Profile({
      reportIntervalMs: data[0],
      defaultDpiIndex: data[1],
      shiftDpiIndex: data[2],
      dpi,
      dpiY,
      color: [data[13], data[14], data[15]],
      angleSnapping: data[17],
      dimAfterSeconds: rawDim === 0xffff ? null : rawDim,
      lightsOffAfterSeconds: rawOff === 0xffff ? null : rawOff,
      buttons,
      gshift,
      name: decodeUtf16LeName(data.subarray(160, 208)),
      leds: [
        LedEffect.decode(data.subarray(208, 219), { layout8071 }),
        LedEffect.decode(data.subarray(219, 230), { layout8071 }),
      ],
      altLeds: [
        LedEffect.decode(data.subarray(230, 241), { layout8071 }),
        LedEffect.decode(data.subarray(241, 252), { layout8071 }),
      ],
      ledFlags: data[252],
      layout8071,
      profileFormat,
      raw: data,
    });
  }

  encode() {
    const out = new Uint8Array(this.raw);
    out[0] = this.reportIntervalMs & 0xff;
    out[1] = this.defaultDpiIndex & 0xff;
    out[2] = this.shiftDpiIndex & 0xff;
    for (let i = 0; i < 5; i++) {
      const val = (this.dpi[i] ?? 0) & 0xffff;
      out[3 + 2 * i] = val & 0xff;
      out[4 + 2 * i] = (val >> 8) & 0xff;
    }
    out[13] = (this.color[0] ?? 0xff) & 0xff;
    out[14] = (this.color[1] ?? 0xff) & 0xff;
    out[15] = (this.color[2] ?? 0xff) & 0xff;
    out[17] = this.angleSnapping & 0xff;
    const dimVal = this.dimAfterSeconds === null || this.dimAfterSeconds === undefined ? 0xffff : this.dimAfterSeconds & 0xffff;
    out[28] = dimVal & 0xff;
    out[29] = (dimVal >> 8) & 0xff;
    const offVal =
      this.lightsOffAfterSeconds === null || this.lightsOffAfterSeconds === undefined
        ? 0xffff
        : this.lightsOffAfterSeconds & 0xffff;
    out[30] = offVal & 0xff;
    out[31] = (offVal >> 8) & 0xff;
    const slotCount = this.hasSeparateDpiY ? FORMAT_10_BUTTON_SLOTS : BUTTON_SLOTS;
    for (let i = 0; i < slotCount; i++) {
      out.set(this.buttons[i].encode(), 32 + 4 * i);
      out.set(this.gshift[i].encode(), 96 + 4 * i);
    }
    if (this.hasSeparateDpiY && Array.isArray(this.dpiY)) {
      for (let i = 0; i < 5; i++) {
        const val = (this.dpiY[i] ?? 0xffff) & 0xffff;
        out[FORMAT_10_DPI_Y_OFFSET + 2 * i] = val & 0xff;
        out[FORMAT_10_DPI_Y_OFFSET + 2 * i + 1] = (val >> 8) & 0xff;
      }
    }
    out.set(encodeUtf16LeName(this.name), 160);
    const ledOffsets = [208, 219, 230, 241];
    const allLeds = [...this.leds, ...this.altLeds];
    for (let i = 0; i < 4; i++) {
      if (allLeds[i]) {
        out.set(allLeds[i].encode(), ledOffsets[i]);
      }
    }
    out[252] = this.ledFlags & 0xff;
    return seal(out);
  }

  /**
   * Format-5 (0x8071 / G502 X PLUS) active lighting slot reader.
   * Bit 0 of byte 252 selects slot 0 (all-LEDs: Wave, Pulsar Point, Custom) vs slot 1 (primary: Off, Fixed, Cycle, Breathing).
   */
  getActive8071Led() {
    const usesAll = (this.ledFlags & 0x01) !== 0;
    return (usesAll ? this.leds[0] : this.leds[1]) ?? LedEffect.off({ layout8071: true });
  }

  /**
   * Format-5 (0x8071 / G502 X PLUS) inactive (dim) lighting slot reader.
   * Bit 1 of byte 252 selects alt slot 0 (all-LEDs) vs alt slot 1 (primary).
   */
  getInactive8071Led() {
    const usesAll = (this.ledFlags & 0x02) !== 0;
    return (usesAll ? this.altLeds[0] : this.altLeds[1]) ?? LedEffect.off({ layout8071: true });
  }

  /**
   * Route an active 0x8071 effect into the G HUB-exact format-5 slot (0 = all-LEDs, 1 = primary)
   * and update byte 252 bit 0 accordingly, clearing the inactive counterpart slot to Off.
   */
  setActive8071Led(effect) {
    const eff = LedEffect.for8071(effect);
    const off = LedEffect.off({ layout8071: true });
    const baseFlags = this.ledFlags === 0xff ? 0x00 : this.ledFlags;
    if (ALL_SLOT_EFFECTS.has(eff.effect)) {
      this.leds[0] = eff;
      this.leds[1] = off;
      this.ledFlags = (baseFlags & ~0x01) | 0x01;
    } else {
      this.leds[0] = off;
      this.leds[1] = eff;
      this.ledFlags = baseFlags & ~0x01;
    }
  }

  /**
   * Route an inactive (dim) 0x8071 effect into alt slot 0 (all-LEDs) or alt slot 1 (primary)
   * and update byte 252 bit 1 accordingly.
   */
  setInactive8071Led(effect) {
    const eff = LedEffect.for8071(effect);
    const off = LedEffect.off({ layout8071: true });
    const baseFlags = this.ledFlags === 0xff ? 0x00 : this.ledFlags;
    if (ALL_SLOT_EFFECTS.has(eff.effect)) {
      this.altLeds[0] = eff;
      this.altLeds[1] = off;
      this.ledFlags = (baseFlags & ~0x02) | 0x02;
    } else {
      this.altLeds[0] = off;
      this.altLeds[1] = eff;
      this.ledFlags = baseFlags & ~0x02;
    }
  }

  clone() {
    return Profile.decode(this.encode(), {
      layout8071: this.layout8071,
      profileFormat: this.profileFormat,
    });
  }

  get label() {
    if (this.name === null || this.name === "" || this.name === GHUB_DEFAULT_NAME) {
      return null;
    }
    return this.name;
  }

  get reportRateHz() {
    return this.reportIntervalMs ? Math.floor(1000 / this.reportIntervalMs) : 0;
  }

  dpiLevels() {
    const out = [];
    for (let i = 0; i < this.dpi.length; i++) {
      const d = this.dpi[i];
      if (d !== 0 && d !== 0xffff) {
        out.push({ slot: i, dpi: d, dpiY: this.effectiveDpiY(i) });
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------- Profile Directory (sector 0x0000 / 0x0100)

export class DirEntry {
  constructor(sector, enabled, flag = 0x00) {
    this.sector = sector & 0xffff;
    this.enabled = Boolean(enabled);
    this.flag = flag & 0xff;
  }

  encode() {
    return new Uint8Array([
      (this.sector >> 8) & 0xff,
      this.sector & 0xff,
      this.enabled ? 1 : 0,
      this.flag,
    ]);
  }
}

export class Directory {
  constructor(entries, terminator = new Uint8Array([0xff, 0xff, 0x00, 0x00]), raw = new Uint8Array(0)) {
    this.entries = entries.map((e) => new DirEntry(e.sector, e.enabled, e.flag));
    this.terminator = new Uint8Array(terminator);
    this.raw = new Uint8Array(raw);
  }

  static decode(sectorData) {
    const data = sectorData instanceof Uint8Array ? new Uint8Array(sectorData) : new Uint8Array(sectorData);
    const body = data.subarray(0, data.length - 2);
    if (body.every((b) => b === 0x00) || body.every((b) => b === 0xff)) {
      return null;
    }
    const entries = [];
    for (let off = 0; off < data.length - 6; off += 4) {
      const sector = (data[off] << 8) | data[off + 1];
      if (sector === 0xffff) {
        return new Directory(entries, data.subarray(off, off + 4), data);
      }
      entries.push(new DirEntry(sector, Boolean(data[off + 2]), data[off + 3]));
    }
    throw new Error("profile directory has no terminator");
  }

  encode(size) {
    const out = this.raw.length === size ? new Uint8Array(this.raw) : new Uint8Array(size).fill(0xff);
    let oldEnd = 0;
    if (this.raw.length === size) {
      const prev = Directory.decode(out);
      if (prev) oldEnd = 4 * (prev.entries.length + 1);
    }
    let off = 0;
    for (const entry of this.entries) {
      out.set(entry.encode(), off);
      off += 4;
    }
    out.set(this.terminator.subarray(0, 4), off);
    off += 4;
    if (off < oldEnd) {
      out.fill(0xff, off, oldEnd);
    }
    return seal(out);
  }

  clone() {
    return new Directory(this.entries, this.terminator, this.raw);
  }
}

// ---------------------------------------------------------------- DPI Range Parsing (0x2201 & 0x2202)

/**
 * Parse a list of BE16 DPI descriptor words (already truncated before 0x0000).
 * Words with top 3 bits === 0b111 (0xE000 | step) define a range between their neighbours.
 * Supports single ranges (0x2201), chained piecewise ranges, disjoint piecewise ranges (0x2202),
 * and discrete DPI point lists.
 */
export function parseDpiWords(rawWords) {
  const words = [];
  for (const w of rawWords) {
    if (w === 0) break;
    words.push(w & 0xffff);
  }
  const segments = [];
  let i = 0;
  while (i < words.length) {
    const v = words[i];
    if ((v & 0xe000) === 0xe000) {
      i += 1;
      continue;
    }
    if (
      i + 2 < words.length &&
      (words[i + 1] & 0xe000) === 0xe000 &&
      (words[i + 2] & 0xe000) !== 0xe000
    ) {
      const step = Math.max(1, words[i + 1] & 0x1fff);
      const max = words[i + 2];
      segments.push({ min: v, max, step });
      // Chained range (next word is another 0xE000|step marker) vs disjoint range
      if (i + 3 < words.length && (words[i + 3] & 0xe000) === 0xe000) {
        i += 2;
      } else {
        i += 3;
      }
    } else {
      segments.push({ min: v, max: v, step: 1 });
      i += 1;
    }
  }
  if (segments.length === 0) {
    return { segments: [{ min: 100, max: 25600, step: 50 }], min: 100, max: 25600, step: 50, words };
  }
  const min = Math.min(...segments.map((s) => s.min));
  const max = Math.max(...segments.map((s) => s.max));
  return { segments, min, max, step: segments[0].step, words };
}

/**
 * Parse 0x2201 AdjustableDpi getSensorDpiList reply payload (bytes after the sensor byte,
 * i.e. reply.subarray(1)).
 */
export function parseDpiList2201(payload) {
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const words = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const w = (bytes[i] << 8) | bytes[i + 1];
    if (w === 0) break;
    words.push(w);
  }
  return parseDpiWords(words);
}

/**
 * Parse 0x2202 ExtendedAdjustableDpi getSensorDpiRanges multi-page stream.
 * Each page carries 13 payload bytes (reply[3..15]), so BE16 words straddle page boundaries!
 * Accepts either an array of 13-byte payload chunks or a single concatenated Uint8Array.
 */
export function parseDpiPages2202(pages) {
  let stream;
  if (pages instanceof Uint8Array) {
    stream = pages;
  } else {
    const total = pages.reduce((acc, p) => acc + p.length, 0);
    stream = new Uint8Array(total);
    let offset = 0;
    for (const p of pages) {
      stream.set(p, offset);
      offset += p.length;
    }
  }
  const words = [];
  for (let i = 0; i + 1 < stream.length; i += 2) {
    const w = (stream[i] << 8) | stream[i + 1];
    if (w === 0) break;
    words.push(w);
  }
  return parseDpiWords(words);
}

/**
 * Check if an accumulated 0x2202 byte stream already contains an aligned 0x0000 terminator.
 */
export function hasDpiTerminator(stream) {
  for (let i = 0; i + 1 < stream.length; i += 2) {
    if (stream[i] === 0 && stream[i + 1] === 0) return true;
  }
  return false;
}

/**
 * Encode BE16 DPI range words + 0x0000 terminator into 16-byte 0x2202 fn 2 replies
 * (3 header bytes [sensor, direction, page] + 13 payload bytes per page).
 */
export function encodeDpiWordsToPages2202(words, sensor = 0, direction = 0) {
  const stream = new Uint8Array((words.length + 1) * 2);
  for (let i = 0; i < words.length; i++) {
    stream[i * 2] = (words[i] >> 8) & 0xff;
    stream[i * 2 + 1] = words[i] & 0xff;
  }
  // Last two bytes are 0x00, 0x00 terminator
  const pageCount = Math.max(1, Math.ceil(stream.length / 13));
  const replies = [];
  for (let page = 0; page < pageCount; page++) {
    const reply = new Uint8Array(16);
    reply[0] = sensor & 0xff;
    reply[1] = direction & 0xff;
    reply[2] = page & 0xff;
    const chunk = stream.subarray(page * 13, Math.min(stream.length, (page + 1) * 13));
    reply.set(chunk, 3);
    replies.push(reply);
  }
  return replies;
}

/**
 * Snap an arbitrary numeric DPI value to the nearest valid value across piecewise segments.
 */
export function snapDpi(value, segments) {
  if (!segments || segments.length === 0) return Math.max(100, Math.round(value / 50) * 50);
  const v = Number(value);
  let best = segments[0].min;
  let bestDist = Infinity;

  for (const seg of segments) {
    const clamped = Math.min(seg.max, Math.max(seg.min, v));
    const step = Math.max(1, seg.step);
    const k = Math.round((clamped - seg.min) / step);
    const candidates = [seg.min + k * step];
    if (candidates[0] > seg.max) candidates[0] = seg.max;
    if (candidates[0] < seg.min) candidates[0] = seg.min;
    // Also consider seg.max directly in case (max - min) isn't divisible by step
    candidates.push(seg.max, seg.min);

    for (const c of candidates) {
      if (c < seg.min || c > seg.max) continue;
      const dist = Math.abs(c - v);
      if (dist < bestDist || (dist === bestDist && c > best)) {
        bestDist = dist;
        best = c;
      }
    }
  }
  return best;
}

/**
 * Step a DPI value up (+1) or down (-1) by one valid increment across piecewise segments.
 * Handles both chained segments (seg[i].max === seg[i+1].min) and disjoint segments.
 */
export function stepDpi(current, direction, segments) {
  if (!segments || segments.length === 0) {
    return Math.max(100, current + (direction >= 0 ? 50 : -50));
  }
  const sorted = [...segments].sort((a, b) => a.min - b.min || a.max - b.max);
  const cur = snapDpi(current, sorted);

  if (direction > 0) {
    for (const seg of sorted) {
      if (seg.max <= cur) continue;
      if (cur < seg.min) return seg.min;
      const step = Math.max(1, seg.step);
      return Math.min(seg.max, seg.min + (Math.floor((cur - seg.min) / step) + 1) * step);
    }
    return sorted[sorted.length - 1].max;
  }
  if (direction < 0) {
    for (let idx = sorted.length - 1; idx >= 0; idx--) {
      const seg = sorted[idx];
      if (seg.min >= cur) continue;
      if (cur > seg.max) return seg.max;
      const step = Math.max(1, seg.step);
      return seg.min + Math.floor((cur - seg.min - 1) / step) * step;
    }
    return sorted[0].min;
  }
  return cur;
}

export function stepForDpi(value, segments) {
  if (!segments || segments.length === 0) return 50;
  for (const seg of segments) {
    if (value >= seg.min && value <= seg.max) return seg.step;
  }
  return segments[0].step;
}

// ---------------------------------------------------------------- Report Rate Parsing (0x8060 & 0x8061)

export const EXTENDED_RATE_HZ = Object.freeze([125, 250, 500, 1000, 2000, 4000, 8000]);

/**
 * 0x8060 AdjustableReportRate getReportRateList: bit n => (n + 1) ms supported.
 */
export function parseReportIntervals8060(mask) {
  const intervalsMs = [];
  for (let n = 0; n < 8; n++) {
    if (mask & (1 << n)) intervalsMs.push(n + 1);
  }
  return intervalsMs;
}

/**
 * 0x8061 ExtendedAdjustableReportRate getActualReportRateList / getDeviceCapabilities:
 * 16-bit BE mask in reply[0..1] (where reply[1] carries bits 0..6: 125, 250, 500, 1000, 2000, 4000, 8000 Hz).
 */
export function parseReportRates8061(reply) {
  const bytes = reply instanceof Uint8Array ? reply : new Uint8Array(reply);
  const mask = ((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0);
  const rates = [];
  for (let idx = 0; idx < EXTENDED_RATE_HZ.length; idx++) {
    if (mask & (1 << idx)) {
      const hz = EXTENDED_RATE_HZ[idx];
      const intervalMs = hz <= 1000 ? Math.round(1000 / hz) : null;
      rates.push({ index: idx, hz, intervalMs });
    }
  }
  return { mask, rates };
}

export function hzToIntervalMs(hz) {
  if (hz <= 0 || hz > 1000) return null;
  return Math.round(1000 / hz);
}

export function intervalMsToHz(ms) {
  return ms > 0 ? Math.round(1000 / ms) : 0;
}

export function hzToExtendedRateIndex(hz) {
  return EXTENDED_RATE_HZ.indexOf(hz);
}

// ---------------------------------------------------------------- Backup & .g502profile Sharing

export const PROFILE_SHARE_FORMAT = "g502-hub-profile";
export const PROFILE_SHARE_VERSION = 1;

/**
 * Create a g502-hub-compatible full onboard memory backup JSON object.
 */
export function createBackupDocument({ name, firmware, mode, currentProfile, sectorSize, sectors }) {
  const sectorHex = {};
  const sortedKeys = [...sectors.keys()].sort((a, b) => a - b);
  for (const sector of sortedKeys) {
    const key = "0x" + sector.toString(16).toUpperCase().padStart(4, "0");
    sectorHex[key] = bytesToHex(sectors.get(sector));
  }
  return {
    created: new Date().toISOString(),
    name,
    firmware: [...firmware],
    mode,
    current_profile: currentProfile,
    sector_size: sectorSize,
    sectors: sectorHex,
  };
}

/**
 * Parse a g502-hub backup JSON string or object into { ...meta, sectors: Map<number, Uint8Array> }.
 */
export function parseBackupDocument(input) {
  const doc = typeof input === "string" ? JSON.parse(input) : input;
  if (!doc || typeof doc !== "object" || typeof doc.sectors !== "object") {
    throw new Error("Invalid backup file: missing sectors map");
  }
  const sectorSize = Number(doc.sector_size);
  if (!Number.isInteger(sectorSize) || sectorSize < 254 || sectorSize > 512) {
    throw new Error(`Invalid backup sector_size: ${doc.sector_size}`);
  }
  const sectors = new Map();
  for (const [k, hex] of Object.entries(doc.sectors)) {
    const num = Number.parseInt(k, 16);
    if (!Number.isInteger(num) || num < 0) {
      throw new Error(`Invalid sector key '${k}'`);
    }
    const bytes = hexToBytes(hex);
    if (bytes.length !== sectorSize) {
      throw new Error(`Sector ${k} length ${bytes.length} != sector_size ${sectorSize}`);
    }
    sectors.set(num, bytes);
  }
  return {
    created: doc.created ?? null,
    name: doc.name ?? "Unknown",
    firmware: Array.isArray(doc.firmware) ? doc.firmware : [],
    mode: doc.mode ?? 1,
    currentProfile: doc.current_profile ?? 1,
    sectorSize,
    sectors,
  };
}

export function exportSingleProfile(profile, deviceId) {
  const data = profile.encode();
  const levels = profile.dpiLevels();
  const defaultIdx = levels.findIndex((l) => l.slot === profile.defaultDpiIndex);
  const summary = {
    name: profile.name,
    report_rate_hz: profile.reportRateHz,
    dpi: levels.map((l) => l.dpi),
    ...(profile.hasSeparateDpiY ? { dpi_y: levels.map((l) => l.dpiY) } : {}),
    default_dpi_level: defaultIdx >= 0 ? defaultIdx + 1 : null,
    lighting: profile.leds.map((led) => led.describe()),
    buttons: profile.buttons.slice(0, 11).map((b) => b.describe()),
    gshift: profile.gshift.slice(0, 11).map((b) => b.describe()),
  };
  const doc = {
    format: PROFILE_SHARE_FORMAT,
    version: PROFILE_SHARE_VERSION,
    device: deviceId,
    app: `G502 Hub Web ${APP_VERSION}`,
    summary,
    sector: bytesToHex(data),
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

export function importSingleProfile(
  text,
  expectedDeviceId,
  sectorSize = 255,
  { layout8071 = false, profileFormat = null } = {}
) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not a valid profile JSON file (${e.message})`);
  }
  if (!doc || typeof doc !== "object" || doc.format !== PROFILE_SHARE_FORMAT) {
    throw new Error("Not a G502 Hub profile file");
  }
  if ((doc.version ?? 0) > PROFILE_SHARE_VERSION) {
    throw new Error("Made by a newer version of G502 Hub; update to import it");
  }
  if (expectedDeviceId && doc.device !== expectedDeviceId) {
    throw new Error(`Profile is for another mouse (${doc.device}), not this one (${expectedDeviceId})`);
  }
  if (typeof doc.sector !== "string") {
    throw new Error("Profile sector data is missing");
  }
  const data = hexToBytes(doc.sector);
  if (data.length !== sectorSize || !crcOk(data)) {
    throw new Error("Profile data is damaged (checksum mismatch)");
  }
  const effectiveFormat = profileFormat ?? (detectFormat10Sector(data) ? 10 : null);
  const profile = Profile.decode(data, { layout8071, profileFormat: effectiveFormat });
  const slotCount = profile.hasSeparateDpiY ? FORMAT_10_BUTTON_SLOTS : BUTTON_SLOTS;
  const notes = [];
  for (const [layer, bindings] of [
    ["", profile.buttons],
    ["G-Shift ", profile.gshift],
  ]) {
    for (let i = 0; i < slotCount; i++) {
      if (bindings[i] instanceof Macro) {
        bindings[i] = new Disabled();
        notes.push(`${layer}button ${i + 1} had a macro, which can't be shared, so it was disabled`);
      }
    }
  }
  return { profile, notes };
}
