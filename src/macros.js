/**
 * Logitech HID++ 2.0 Onboard Macro Format 1 codec, step compiler, flash allocator,
 * live keystroke normalizer, and local macro library persistence.
 *
 * Byte-exact match to cvuchener/hidpp, libratbag, and desktop g502-hub (`macro.py` / `macros.py`):
 * - Every G502 model (Proteus Core/Spectrum, HERO, LIGHTSPEED, G502 X / LIGHTSPEED / PLUS)
 *   reports `macroFormat === 1` in `0x8100 getDescription`.
 * - Each instruction's byte length is implied by `opcode & 0xE0`:
 *     0x00 -> 1 byte, 0x20 -> 2 bytes, 0x40 -> 3 bytes, 0x60 -> 5 bytes (0xFF END = 1 byte).
 * - Macro sectors live in flash after the user profile slots (typically sectors 6..15 on
 *   5-profile mice, 4..15 on 3-profile Proteus mice), padded with 0xFF and sealed with
 *   CRC-16/CCITT-FALSE in the last 2 bytes.
 */

import {
  CONSUMER,
  CONSUMER_LABELS,
  KEYS,
  MODIFIERS,
  consumerName,
  prettyCombo,
} from "./constants.js";
import { bytesToHex, crcOk, seal } from "./onboard.js";

export const MACRO_STORAGE_KEY = "g502-hub-web:macros:v1";
export const MAX_MACRO_STEPS = 4096;
export const MAX_DELAY_MS = 600_000;
export const MAX_GAP_MS = 10_000;
export const MIN_REPEAT_LOOP_MS = 20;
export const DEFAULT_REPEAT_DELAY_MS = 50;
export const MACRO_PLAYBACK_MODES = Object.freeze(["once", "while-held"]);

export function normalizeRepeatDelayMs(value, fallback = DEFAULT_REPEAT_DELAY_MS) {
  const num = Number(value);
  if (!Number.isFinite(num)) return Math.max(MIN_REPEAT_LOOP_MS, Math.min(MAX_DELAY_MS, Math.round(fallback)));
  return Math.max(MIN_REPEAT_LOOP_MS, Math.min(MAX_DELAY_MS, Math.round(num)));
}

export const MACRO_OPCODES = Object.freeze({
  0x00: "noop",
  0x01: "wait-release",
  0x02: "repeat-while-pressed",
  0x03: "repeat-forever",
  0x20: "wheel",
  0x21: "hwheel",
  0x40: "delay",
  0x41: "button-down",
  0x42: "button-up",
  0x43: "key-down",
  0x44: "key-up",
  0x45: "consumer-down",
  0x46: "consumer-up",
  0x60: "jump",
  0x61: "move",
  0xff: "end",
});

export const MACRO_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(MACRO_OPCODES).map(([op, name]) => [name, Number(op)]))
);

const STEP_LENGTH_BY_CLASS = Object.freeze({
  0x00: 1,
  0x20: 2,
  0x40: 3,
  0x60: 5,
});

export const MOUSE_BUTTON_LIST = Object.freeze([
  { num: 1, label: "Left click" },
  { num: 2, label: "Right click" },
  { num: 3, label: "Middle click" },
  { num: 4, label: "Back (Button 4)" },
  { num: 5, label: "Forward (Button 5)" },
  { num: 6, label: "Button 6" },
  { num: 7, label: "Button 7" },
  { num: 8, label: "Button 8" },
]);

export class MacroError extends Error {
  constructor(message) {
    super(message);
    this.name = "MacroError";
  }
}

export function stepLength(op) {
  if (op === 0xff) return 1;
  const len = STEP_LENGTH_BY_CLASS[op & 0xe0];
  if (!len) {
    throw new MacroError(`Unknown macro opcode class 0x${op.toString(16).toUpperCase().padStart(2, "0")}`);
  }
  return len;
}

function toSigned(val, bits) {
  const sign = 1 << (bits - 1);
  return val >= sign ? val - (1 << bits) : val;
}

// ---------------------------------------------------------------- Low-Level Bytecode Codec

export function decodeMacroStep(data, offset = 0) {
  if (!data || offset >= data.length) {
    throw new MacroError("Unexpected end of macro sector");
  }
  const op = data[offset];
  const name = MACRO_OPCODES[op];
  if (!name) {
    throw new MacroError(`Unknown macro opcode 0x${op.toString(16).toUpperCase().padStart(2, "0")}`);
  }
  const len = stepLength(op);
  if (offset + len > data.length) {
    throw new MacroError(`Truncated macro instruction ${name} at offset ${offset}`);
  }
  if (op === 0x20 || op === 0x21) {
    return { op: name, amount: toSigned(data[offset + 1], 8), length: len };
  }
  if (op === 0x40) {
    return { op: name, ms: (data[offset + 1] << 8) | data[offset + 2], length: len };
  }
  if (op === 0x41 || op === 0x42) {
    return { op: name, mask: (data[offset + 1] << 8) | data[offset + 2], length: len };
  }
  if (op === 0x43 || op === 0x44) {
    return { op: name, modifiers: data[offset + 1], usage: data[offset + 2], length: len };
  }
  if (op === 0x45 || op === 0x46) {
    return { op: name, usage: (data[offset + 1] << 8) | data[offset + 2], length: len };
  }
  if (op === 0x60) {
    return {
      op: name,
      memType: data[offset + 1],
      page: data[offset + 2],
      offset: (data[offset + 3] << 8) | data[offset + 4],
      length: len,
    };
  }
  if (op === 0x61) {
    return {
      op: name,
      dx: toSigned((data[offset + 1] << 8) | data[offset + 2], 16),
      dy: toSigned((data[offset + 3] << 8) | data[offset + 4], 16),
      length: len,
    };
  }
  return { op: name, length: len };
}

export function encodeMacroStep(step) {
  const op = MACRO_NAMES[step.op];
  if (op === undefined) {
    throw new MacroError(`Unknown macro instruction "${step.op}"`);
  }
  if (op === 0x20 || op === 0x21) {
    return new Uint8Array([op, step.amount & 0xff]);
  }
  if (op === 0x40) {
    const ms = Math.max(0, Math.min(0xffff, Math.round(step.ms ?? 0)));
    return new Uint8Array([op, (ms >> 8) & 0xff, ms & 0xff]);
  }
  if (op === 0x41 || op === 0x42) {
    const mask = (step.mask ?? 0) & 0xffff;
    return new Uint8Array([op, (mask >> 8) & 0xff, mask & 0xff]);
  }
  if (op === 0x43 || op === 0x44) {
    return new Uint8Array([op, (step.modifiers ?? 0) & 0xff, (step.usage ?? 0) & 0xff]);
  }
  if (op === 0x45 || op === 0x46) {
    const u = (step.usage ?? 0) & 0xffff;
    return new Uint8Array([op, (u >> 8) & 0xff, u & 0xff]);
  }
  if (op === 0x60) {
    const off = (step.offset ?? 0) & 0xffff;
    return new Uint8Array([op, (step.memType ?? 0) & 0xff, (step.page ?? 0) & 0xff, (off >> 8) & 0xff, off & 0xff]);
  }
  if (op === 0x61) {
    const dx = (step.dx ?? 0) & 0xffff;
    const dy = (step.dy ?? 0) & 0xffff;
    return new Uint8Array([op, (dx >> 8) & 0xff, dx & 0xff, (dy >> 8) & 0xff, dy & 0xff]);
  }
  return new Uint8Array([op]);
}

export function encodeMacroBytes(rawSteps) {
  const list = [...rawSteps];
  if (list.length === 0 || list[list.length - 1].op !== "end") {
    list.push({ op: "end" });
  }
  const parts = list.map((s) => encodeMacroStep(s));
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Decode a macro bytecode stream starting at `(page, offset)`, following cross-sector `jump`s.
 */
export function decodeMacroBytes(readSector, page, offset = 0) {
  const steps = [];
  const cache = new Map();
  let curPage = page;
  let curOff = offset;
  let guards = 0;

  while (guards < MAX_MACRO_STEPS) {
    guards += 1;
    if (!cache.has(curPage)) {
      const bytes = readSector(curPage);
      if (!bytes) throw new MacroError(`Missing macro sector ${curPage}`);
      cache.set(curPage, bytes);
    }
    const data = cache.get(curPage);
    const limit = Math.max(0, data.length - 2); // exclude 2-byte CRC
    if (curOff >= limit) {
      throw new MacroError(`Macro at sector ${curPage} ran past payload boundary without END`);
    }
    const step = decodeMacroStep(data.subarray(0, limit), curOff);
    if (step.op === "jump") {
      curPage = step.page;
      curOff = step.offset;
      continue;
    }
    steps.push(step);
    if (step.op === "end") {
      return steps;
    }
    curOff += step.length;
  }
  throw new MacroError("Macro did not terminate within maximum step limit");
}

export function describeRawOp(step) {
  switch (step.op) {
    case "key-down":
      return `↓ ${prettyCombo(step.modifiers, step.usage)}`;
    case "key-up":
      return `↑ ${prettyCombo(step.modifiers, step.usage)}`;
    case "button-down":
      return `↓ Mouse(0x${step.mask.toString(16)})`;
    case "button-up":
      return `↑ Mouse(0x${step.mask.toString(16)})`;
    case "consumer-down":
      return `↓ ${CONSUMER_LABELS[consumerName(step.usage)] ?? consumerName(step.usage)}`;
    case "consumer-up":
      return `↑ ${CONSUMER_LABELS[consumerName(step.usage)] ?? consumerName(step.usage)}`;
    case "delay":
      return `${step.ms} ms`;
    case "wheel":
      return `Wheel ${step.amount >= 0 ? "+" : ""}${step.amount}`;
    case "hwheel":
      return `Tilt ${step.amount >= 0 ? "+" : ""}${step.amount}`;
    case "move":
      return `Move (${step.dx}, ${step.dy})`;
    case "wait-release":
      return "WAIT RELEASE (0x01)";
    case "repeat-while-pressed":
      return "↻ REPEAT WHILE HELD (0x02)";
    case "repeat-forever":
      return "∞ REPEAT FOREVER (0x03)";
    case "end":
      return "END";
    default:
      return step.op;
  }
}

// ---------------------------------------------------------------- ASCII Text -> HID Usage Map (US QWERTY)

const SHIFT = MODIFIERS.lshift;
const CHAR_TO_HID = (() => {
  const map = new Map();
  for (let i = 0; i < 26; i++) {
    const ch = String.fromCharCode(97 + i);
    const usage = KEYS[ch];
    map.set(ch, [0, usage]);
    map.set(ch.toUpperCase(), [SHIFT, usage]);
  }
  const digits = [
    ["1", "!"],
    ["2", "@"],
    ["3", "#"],
    ["4", "$"],
    ["5", "%"],
    ["6", "^"],
    ["7", "&"],
    ["8", "*"],
    ["9", "("],
    ["0", ")"],
  ];
  for (const [plain, shifted] of digits) {
    const usage = KEYS[plain];
    map.set(plain, [0, usage]);
    map.set(shifted, [SHIFT, usage]);
  }
  const punct = [
    ["-", "_", "minus"],
    ["=", "+", "equal"],
    ["[", "{", "leftbrace"],
    ["]", "}", "rightbrace"],
    ["\\", "|", "backslash"],
    [";", ":", "semicolon"],
    ["'", '"', "apostrophe"],
    ["`", "~", "grave"],
    [",", "<", "comma"],
    [".", ">", "dot"],
    ["/", "?", "slash"],
  ];
  for (const [plain, shifted, name] of punct) {
    const usage = KEYS[name];
    map.set(plain, [0, usage]);
    map.set(shifted, [SHIFT, usage]);
  }
  map.set(" ", [0, KEYS.space]);
  map.set("\n", [0, KEYS.enter]);
  map.set("\t", [0, KEYS.tab]);
  return map;
})();

export function textToHidPairs(text) {
  const out = [];
  for (const ch of String(text ?? "")) {
    if (ch === "\r") continue;
    const hit = CHAR_TO_HID.get(ch);
    if (!hit) {
      throw new MacroError(`Character "${ch}" cannot be encoded as a hardware HID keystroke (ASCII only).`);
    }
    out.push({ modifiers: hit[0], usage: hit[1] });
  }
  return out;
}

// ---------------------------------------------------------------- High-Level Macro Model & Compilation

export function makeMacroId() {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `m-${Date.now().toString(36)}-${rand.slice(0, 6)}`;
}

export function normalizeMacroStep(step) {
  if (!step || typeof step !== "object") {
    throw new MacroError("Invalid macro step");
  }
  const kind = String(step.kind || "");
  switch (kind) {
    case "key":
    case "key-down":
    case "key-up": {
      const modifiers = Number(step.modifiers ?? 0) & 0xff;
      const usage = Number(step.usage ?? 0) & 0xff;
      if (!modifiers && !usage) throw new MacroError("Key step needs a key or modifier");
      const holdMs = kind === "key" ? Math.max(0, Math.min(MAX_DELAY_MS, Math.round(Number(step.holdMs ?? 0) || 0))) : 0;
      return kind === "key" ? { kind, modifiers, usage, holdMs } : { kind, modifiers, usage };
    }
    case "text": {
      const text = String(step.text ?? "");
      if (!text.length) throw new MacroError("Text step cannot be empty");
      textToHidPairs(text); // validate upfront
      return { kind, text };
    }
    case "delay": {
      const ms = Math.max(1, Math.min(MAX_DELAY_MS, Math.round(Number(step.ms ?? 50) || 50)));
      return { kind, ms };
    }
    case "click":
    case "button-down":
    case "button-up": {
      const button = Math.max(1, Math.min(16, Math.round(Number(step.button ?? 1) || 1)));
      const holdMs = kind === "click" ? Math.max(0, Math.min(MAX_DELAY_MS, Math.round(Number(step.holdMs ?? 0) || 0))) : 0;
      return kind === "click" ? { kind, button, holdMs } : { kind, button };
    }
    case "scroll":
    case "hscroll": {
      const amount = Math.max(-1000, Math.min(1000, Math.round(Number(step.amount ?? 1) || 0)));
      return { kind, amount };
    }
    case "move": {
      const dx = Math.max(-32767, Math.min(32767, Math.round(Number(step.dx ?? 0) || 0)));
      const dy = Math.max(-32767, Math.min(32767, Math.round(Number(step.dy ?? 0) || 0)));
      return { kind, dx, dy };
    }
    case "media": {
      const usage = Number(step.usage ?? CONSUMER["play-pause"]) & 0xffff;
      if (!usage) throw new MacroError("Media step needs a consumer usage code");
      return { kind, usage };
    }
    default:
      throw new MacroError(`Unsupported macro step kind "${kind}"`);
  }
}

function splitSignedChunks(val, maxAbs) {
  const out = [];
  let rem = Math.round(val);
  while (rem !== 0) {
    const chunk = Math.max(-maxAbs, Math.min(maxAbs, rem));
    out.push(chunk);
    rem -= chunk;
  }
  return out;
}

function pushDelayChunks(out, totalMs) {
  let rem = Math.max(0, Math.round(totalMs));
  while (rem > 0) {
    const chunk = Math.min(rem, 0xffff);
    out.push({ op: "delay", ms: chunk });
    rem -= chunk;
  }
}

export function compileMacroToRawSteps(macro) {
  const steps = Array.isArray(macro?.steps) ? macro.steps : [];
  const gapMs = Math.max(0, Math.min(MAX_GAP_MS, Math.round(Number(macro?.gapMs ?? 0) || 0)));
  const raw = [];

  for (let i = 0; i < steps.length; i++) {
    const s = normalizeMacroStep(steps[i]);
    if (i > 0 && gapMs > 0 && s.kind !== "delay" && steps[i - 1]?.kind !== "delay") {
      pushDelayChunks(raw, gapMs);
    }
    if (s.kind === "key") {
      raw.push({ op: "key-down", modifiers: s.modifiers, usage: s.usage });
      if (s.holdMs > 0) pushDelayChunks(raw, s.holdMs);
      raw.push({ op: "key-up", modifiers: s.modifiers, usage: s.usage });
    } else if (s.kind === "key-down" || s.kind === "key-up") {
      raw.push({ op: s.kind, modifiers: s.modifiers, usage: s.usage });
    } else if (s.kind === "text") {
      const pairs = textToHidPairs(s.text);
      for (let j = 0; j < pairs.length; j++) {
        if (j > 0 && gapMs > 0) pushDelayChunks(raw, gapMs);
        raw.push({ op: "key-down", modifiers: pairs[j].modifiers, usage: pairs[j].usage });
        raw.push({ op: "key-up", modifiers: pairs[j].modifiers, usage: pairs[j].usage });
      }
    } else if (s.kind === "delay") {
      pushDelayChunks(raw, s.ms);
    } else if (s.kind === "click") {
      const mask = 1 << (s.button - 1);
      raw.push({ op: "button-down", mask });
      if (s.holdMs > 0) pushDelayChunks(raw, s.holdMs);
      raw.push({ op: "button-up", mask });
    } else if (s.kind === "button-down" || s.kind === "button-up") {
      raw.push({ op: s.kind, mask: 1 << (s.button - 1) });
    } else if (s.kind === "scroll" || s.kind === "hscroll") {
      const op = s.kind === "scroll" ? "wheel" : "hwheel";
      for (const n of splitSignedChunks(s.amount, 127)) {
        raw.push({ op, amount: n });
      }
    } else if (s.kind === "move") {
      let dx = s.dx;
      let dy = s.dy;
      while (dx !== 0 || dy !== 0) {
        const sx = Math.max(-32767, Math.min(32767, dx));
        const sy = Math.max(-32767, Math.min(32767, dy));
        raw.push({ op: "move", dx: sx, dy: sy });
        dx -= sx;
        dy -= sy;
      }
    } else if (s.kind === "media") {
      raw.push({ op: "consumer-down", usage: s.usage });
      raw.push({ op: "consumer-up", usage: s.usage });
    }
  }

  const mode = macro?.mode === "while-held" ? "while-held" : "once";
  if (mode === "while-held" && raw.length > 0) {
    // Explicit locked repeat wait at end of cycle (min 20 ms) prevents USB HID flooding while held
    const repeatDelayMs = normalizeRepeatDelayMs(macro?.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS);
    pushDelayChunks(raw, repeatDelayMs);
    raw.push({ op: "repeat-while-pressed" });
  }
  return raw;
}

export function compileMacroBytecode(macro) {
  const rawSteps = compileMacroToRawSteps(macro);
  const bytes = encodeMacroBytes(rawSteps);
  return { rawSteps, bytes };
}

/**
 * Pack a macro into a complete CRC-16-sealed onboard flash sector (255 or 256 bytes).
 */
export function encodeMacroSector(macro, sectorSize = 255) {
  const capacity = sectorSize - 2;
  const { rawSteps, bytes } = compileMacroBytecode(macro);
  if (bytes.length > capacity) {
    throw new MacroError(
      `Macro is ${bytes.length} bytes — exceeds single-sector onboard limit of ${capacity} bytes.`
    );
  }
  const page = new Uint8Array(sectorSize).fill(0xff);
  page.set(bytes, 0);
  page[sectorSize - 2] = 0x00;
  page[sectorSize - 1] = 0x00;
  return {
    sectorBytes: seal(page),
    bytecode: bytes,
    rawSteps,
    capacity,
  };
}

export function blankSector(sectorSize = 255) {
  return new Uint8Array(sectorSize).fill(0xff);
}

export function isBlankSector(bytes) {
  if (!bytes || bytes.length === 0) return true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0xff) return false;
  }
  return true;
}

/**
 * Collapse decoded raw macroFormat 1 opcodes into clean, editable high-level steps.
 */
export function highLevelStepsFromRaw(rawSteps) {
  const filtered = rawSteps.filter(
    (s) =>
      s.op !== "noop" &&
      s.op !== "end" &&
      s.op !== "wait-release" &&
      s.op !== "repeat-while-pressed" &&
      s.op !== "repeat-forever"
  );
  const out = [];
  for (let i = 0; i < filtered.length; i++) {
    const s = filtered[i];
    const nxt = filtered[i + 1] ?? null;
    const nxt2 = filtered[i + 2] ?? null;

    if (s.op === "key-down" || s.op === "key-up") {
      if (!s.modifiers && !s.usage) continue;
      if (s.op === "key-down" && nxt?.op === "key-up" && nxt.modifiers === s.modifiers && nxt.usage === s.usage) {
        out.push({ kind: "key", modifiers: s.modifiers, usage: s.usage, holdMs: 0 });
        i += 1;
        continue;
      }
      if (
        s.op === "key-down" &&
        nxt?.op === "delay" &&
        nxt2?.op === "key-up" &&
        nxt2.modifiers === s.modifiers &&
        nxt2.usage === s.usage
      ) {
        out.push({ kind: "key", modifiers: s.modifiers, usage: s.usage, holdMs: nxt.ms });
        i += 2;
        continue;
      }
      out.push({ kind: s.op, modifiers: s.modifiers, usage: s.usage });
      continue;
    }

    if (s.op === "delay") {
      if (s.ms > 0) out.push({ kind: "delay", ms: s.ms });
      continue;
    }

    if (s.op === "button-down" || s.op === "button-up") {
      const buttons = [];
      for (let b = 0; b < 16; b++) {
        if (s.mask & (1 << b)) buttons.push(b + 1);
      }
      const isTap = s.op === "button-down" && nxt?.op === "button-up" && nxt.mask === s.mask;
      const isHoldTap =
        s.op === "button-down" && nxt?.op === "delay" && nxt2?.op === "button-up" && nxt2.mask === s.mask;
      for (const button of buttons) {
        if (isTap) out.push({ kind: "click", button, holdMs: 0 });
        else if (isHoldTap) out.push({ kind: "click", button, holdMs: nxt.ms });
        else out.push({ kind: s.op, button });
      }
      if (isTap) i += 1;
      else if (isHoldTap) i += 2;
      continue;
    }

    if (s.op === "wheel" || s.op === "hwheel") {
      out.push({ kind: s.op === "wheel" ? "scroll" : "hscroll", amount: s.amount });
      continue;
    }

    if (s.op === "move") {
      out.push({ kind: "move", dx: s.dx, dy: s.dy });
      continue;
    }

    if (s.op === "consumer-down") {
      out.push({ kind: "media", usage: s.usage });
      if (nxt?.op === "consumer-up" && nxt.usage === s.usage) i += 1;
    }
  }
  return out;
}

function extractRepeatParts(rawSteps) {
  const steps = highLevelStepsFromRaw(rawSteps);
  const mode = rawSteps.some((s) => s.op === "repeat-while-pressed") ? "while-held" : "once";
  let repeatDelayMs = DEFAULT_REPEAT_DELAY_MS;
  if (mode === "while-held") {
    if (steps.length > 0 && steps[steps.length - 1].kind === "delay") {
      repeatDelayMs = normalizeRepeatDelayMs(steps.pop().ms, MIN_REPEAT_LOOP_MS);
    } else {
      repeatDelayMs = MIN_REPEAT_LOOP_MS;
    }
  }
  return { mode, repeatDelayMs, steps };
}

export function decodeOnboardMacro(readSector, page, offset = 0, { name = null } = {}) {
  const rawSteps = decodeMacroBytes(readSector, page, offset);
  const { mode, repeatDelayMs, steps } = extractRepeatParts(rawSteps);
  return {
    name: name || `Onboard Macro (Sector ${page})`,
    mode,
    repeatDelayMs,
    gapMs: 0,
    steps,
    rawSteps,
    page,
    offset,
  };
}

/**
 * Normalize live recorded key/mouse events into clean macro steps.
 * Each event: `{ timeMs, kind: "key" | "button", usage, modifiers, button, down }`.
 */
export function stepsFromRecording(events, { captureDelays = true, minDelayMs = 20, tapMs = 220 } = {}) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs);
  const steps = [];
  let heldMods = 0;
  let lastTime = null;

  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i];
    if (captureDelays && lastTime !== null) {
      const gap = Math.round(ev.timeMs - lastTime);
      if (gap >= minDelayMs) {
        steps.push({ kind: "delay", ms: Math.min(gap, MAX_DELAY_MS) });
      }
    }

    const nxt = sorted[i + 1] ?? null;

    if (ev.kind === "button") {
      const isTap = nxt && nxt.kind === "button" && !nxt.down && nxt.button === ev.button && nxt.timeMs - ev.timeMs < tapMs;
      if (ev.down && isTap) {
        steps.push({ kind: "click", button: ev.button, holdMs: 0 });
        lastTime = nxt.timeMs;
        i += 1;
        continue;
      }
      steps.push({ kind: ev.down ? "button-down" : "button-up", button: ev.button });
      lastTime = ev.timeMs;
      continue;
    }

    // Keyboard event
    const isModOnly = !ev.usage && Boolean(ev.modifiers);
    const effMods = isModOnly ? ev.modifiers : ev.modifiers & ~heldMods;
    if (isModOnly) {
      heldMods = ev.down ? heldMods | ev.modifiers : heldMods & ~ev.modifiers;
    }
    const isTap =
      ev.down &&
      nxt &&
      nxt.kind === "key" &&
      !nxt.down &&
      nxt.usage === ev.usage &&
      (ev.usage ? true : nxt.modifiers === ev.modifiers) &&
      nxt.timeMs - ev.timeMs < tapMs;

    if (isTap) {
      steps.push({ kind: "key", modifiers: effMods, usage: ev.usage, holdMs: 0 });
      if (isModOnly) heldMods &= ~ev.modifiers;
      lastTime = nxt.timeMs;
      i += 1;
      continue;
    }

    steps.push({ kind: ev.down ? "key-down" : "key-up", modifiers: effMods, usage: ev.usage });
    lastTime = ev.timeMs;
  }

  return steps;
}

export function describeStep(step) {
  if (!step) return "";
  const holdSuffix = step.holdMs > 0 ? ` (hold ${step.holdMs} ms)` : "";
  switch (step.kind) {
    case "key":
      return `Press ${prettyCombo(step.modifiers, step.usage)}${holdSuffix}`;
    case "key-down":
      return `Hold ${prettyCombo(step.modifiers, step.usage)}`;
    case "key-up":
      return `Release ${prettyCombo(step.modifiers, step.usage)}`;
    case "text":
      return `Type "${step.text}"`;
    case "delay":
      return `Wait ${step.ms >= 1000 ? `${(step.ms / 1000).toFixed(step.ms % 1000 === 0 ? 0 : 2)} s` : `${step.ms} ms`}`;
    case "click": {
      const btn = MOUSE_BUTTON_LIST.find((b) => b.num === step.button)?.label ?? `Button ${step.button}`;
      return `${btn}${holdSuffix}`;
    }
    case "button-down": {
      const btn = MOUSE_BUTTON_LIST.find((b) => b.num === step.button)?.label ?? `Button ${step.button}`;
      return `Hold ${btn}`;
    }
    case "button-up": {
      const btn = MOUSE_BUTTON_LIST.find((b) => b.num === step.button)?.label ?? `Button ${step.button}`;
      return `Release ${btn}`;
    }
    case "scroll":
      return `Scroll ${step.amount >= 0 ? "up" : "down"} ${Math.abs(step.amount)}`;
    case "hscroll":
      return `Scroll ${step.amount >= 0 ? "right" : "left"} ${Math.abs(step.amount)}`;
    case "move":
      return `Move (${step.dx}, ${step.dy})`;
    case "media": {
      const k = consumerName(step.usage);
      return CONSUMER_LABELS[k] ?? k;
    }
    default:
      return step.kind;
  }
}

export function summarizeMacroSector(sectorBytes) {
  if (!sectorBytes || isBlankSector(sectorBytes)) return "Blank (free)";
  if (!crcOk(sectorBytes)) return `Raw / non-macro data (${sectorBytes.length} B)`;
  try {
    const rawSteps = decodeMacroBytes(() => sectorBytes, 0, 0);
    const high = highLevelStepsFromRaw(rawSteps);
    if (high.length === 0) return "Empty macro (END)";
    const preview = high
      .slice(0, 3)
      .map((s) => describeStep(s))
      .join(" → ");
    const extra = high.length > 3 ? ` +${high.length - 3} more` : "";
    const repeatTag = rawSteps.some((s) => s.op === "repeat-while-pressed") ? " · ↻ while held" : "";
    const byteLen = encodeMacroBytes(rawSteps).length;
    return `${preview}${extra}${repeatTag} (${byteLen} B)`;
  } catch {
    return `Unknown flash data (${bytesToHex(sectorBytes.subarray(0, 6), " ")}…)`;
  }
}

// ---------------------------------------------------------------- Flash Sector Pool & Allocation

/**
 * Determine which sectors belong to the macro pool (all user sectors after the profile slots).
 */
export function macroPoolRange(info, directory = null) {
  const profileCount = info?.profileCount ?? 5;
  const sectorCount = info?.sectorCount ?? 16;
  let maxProfileSector = profileCount;
  if (directory?.entries) {
    for (const e of directory.entries) {
      if (e.sector > 0 && e.sector < 0x0100 && e.sector > maxProfileSector) {
        maxProfileSector = e.sector;
      }
    }
  }
  const first = maxProfileSector + 1;
  const last = sectorCount - 1;
  const sectors = [];
  for (let s = first; s <= last; s++) sectors.push(s);
  return { first, last, sectors };
}

/**
 * Find every `(slot, layer, buttonIdx)` binding across all loaded profiles pointing to `sector`.
 */
export function macroReferences(profilesMap, sector) {
  const refs = [];
  if (!profilesMap) return refs;
  const entries = profilesMap instanceof Map ? profilesMap.entries() : Object.entries(profilesMap);
  for (const [slotKey, profile] of entries) {
    if (!profile) continue;
    const slot = Number(slotKey);
    const layers = [
      { layer: 0, arr: profile.buttons },
      { layer: 1, arr: profile.gshift },
    ];
    for (const { layer, arr } of layers) {
      for (let i = 0; i < arr.length; i++) {
        const b = arr[i];
        if (b && b.type === "macro" && b.page === sector) {
          refs.push({ slot, layer, buttonIdx: i, offset: b.offset });
        }
      }
    }
  }
  return refs;
}

/**
 * Classify each sector in the macro pool as "free", "macro", or "unknown".
 */
export function inspectMacroPool(sectorMap, profilesMap, macroLibrary = null, deviceId = null) {
  const ownership = deviceId && macroLibrary?.sectorMap?.[deviceId] ? macroLibrary.sectorMap[deviceId] : {};
  const sectorToMacroId = new Map();
  for (const [mid, sec] of Object.entries(ownership)) {
    sectorToMacroId.set(Number(sec), mid);
  }

  const out = [];
  const sorted = [...sectorMap.entries()].sort((a, b) => a[0] - b[0]);
  for (const [sector, bytes] of sorted) {
    const refs = macroReferences(profilesMap, sector);
    const ownedMacroId = sectorToMacroId.get(sector) ?? null;
    if (isBlankSector(bytes)) {
      out.push({ sector, kind: "free", refs, ownedMacroId, bytes, decoded: null, byteLength: 0 });
      continue;
    }
    let decoded = null;
    let byteLength = 0;
    if (crcOk(bytes)) {
      try {
        const rawSteps = decodeMacroBytes((p) => sectorMap.get(p), sector, 0);
        const { mode, repeatDelayMs, steps } = extractRepeatParts(rawSteps);
        decoded = {
          rawSteps,
          steps,
          mode,
          repeatDelayMs,
        };
        byteLength = encodeMacroBytes(rawSteps).length;
      } catch {
        decoded = null;
      }
    }
    if (decoded || refs.length > 0 || ownedMacroId) {
      out.push({ sector, kind: "macro", refs, ownedMacroId, bytes, decoded, byteLength });
    } else {
      // Non-blank sector with unknown contents (e.g. G HUB custom RGB animation slot): NEVER overwrite!
      out.push({ sector, kind: "unknown", refs, ownedMacroId: null, bytes, decoded: null, byteLength: bytes.length });
    }
  }
  return out;
}

/**
 * Pick a safe target sector for a macro:
 * 1. Reuse the sector already assigned to this macroId on this mouse (if still in pool).
 * 2. Otherwise pick the first completely blank (all-0xFF), unreferenced sector in the pool.
 * Never overwrites unknown non-blank flash sectors!
 */
export function allocateMacroSector({ sectorMap, profilesMap, ownedMap = {}, macroId }) {
  if (macroId && ownedMap[macroId] !== undefined) {
    const existing = Number(ownedMap[macroId]);
    if (sectorMap.has(existing)) return existing;
  }
  const claimed = new Set(Object.values(ownedMap).map((n) => Number(n)));
  const sortedSectors = [...sectorMap.keys()].sort((a, b) => a - b);
  for (const sec of sortedSectors) {
    if (claimed.has(sec)) continue;
    const bytes = sectorMap.get(sec);
    if (isBlankSector(bytes) && macroReferences(profilesMap, sec).length === 0) {
      return sec;
    }
  }
  throw new MacroError("No free macro sectors left in onboard flash — delete or clear an unused macro first.");
}

// ---------------------------------------------------------------- Local Library Storage

function defaultStorage() {
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function loadMacroLibrary(storage = defaultStorage()) {
  const empty = { macros: [], sectorMap: {} };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(MACRO_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    const macros = Array.isArray(parsed?.macros)
      ? parsed.macros
          .filter((m) => m && typeof m.id === "string" && typeof m.name === "string" && Array.isArray(m.steps))
          .map((m) => ({
            id: m.id,
            name: m.name,
            mode: m.mode === "while-held" ? "while-held" : "once",
            repeatDelayMs: normalizeRepeatDelayMs(m.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS),
            gapMs: Math.max(0, Math.min(MAX_GAP_MS, Number(m.gapMs ?? 0) || 0)),
            steps: m.steps,
            updatedAt: m.updatedAt || null,
          }))
      : [];
    const sectorMap =
      parsed?.sectorMap && typeof parsed.sectorMap === "object" && !Array.isArray(parsed.sectorMap)
        ? parsed.sectorMap
        : {};
    return { macros, sectorMap };
  } catch {
    return empty;
  }
}

export function saveMacroLibrary(lib, storage = defaultStorage()) {
  if (!storage) return lib;
  try {
    storage.setItem(MACRO_STORAGE_KEY, JSON.stringify({ macros: lib.macros ?? [], sectorMap: lib.sectorMap ?? {} }));
  } catch {
    // ignore private-mode or quota errors
  }
  return lib;
}
