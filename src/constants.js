/**
 * Logitech G502 models, HID++ feature catalog, button maps, HID keys, and Linux udev rules.
 * Mirrors protocol constants from g502-hub (device.py, buttons.py, keys.py, udev.py).
 */

export const VID = 0x046d;
export const USAGE_PAGE = 0xff00;

export const HERO_POSITIONS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
// G502 X family maps onboard slots onto HERO physical spots:
// slot 4 = sniper (HERO 5), slot 5 = forward (HERO 4), slot 6 = tilt left (HERO 10),
// slot 7 = tilt right (HERO 9), slot 8 = G9 (HERO 8), slot 9 = G8 (HERO 7), slot 10 = G7 (HERO 6).
export const X_POSITIONS = Object.freeze([0, 1, 2, 3, 5, 4, 10, 9, 8, 7, 6]);

export const HERO_BUTTONS = Object.freeze([
  { heroSlot: 0, key: "g1", badge: "G1", short: "G1", name: "G1 · Left click", description: "Primary left click" },
  { heroSlot: 1, key: "g2", badge: "G2", short: "G2", name: "G2 · Right click", description: "Secondary right click" },
  { heroSlot: 2, key: "g3", badge: "G3", short: "G3", name: "G3 · Wheel click", description: "Middle scroll-wheel press" },
  { heroSlot: 3, key: "g4", badge: "G4", short: "G4", name: "G4 · Back", description: "Rear thumb button" },
  { heroSlot: 4, key: "g5", badge: "G5", short: "G5", name: "G5 · Forward", description: "Front thumb button" },
  { heroSlot: 5, key: "g6", badge: "G6", short: "G6", name: "G6 · Sniper", description: "Thumb DPI-shift / sniper paddle" },
  { heroSlot: 6, key: "g7", badge: "G7", short: "G7", name: "G7 · Behind G8", description: "Rear left-edge index button" },
  { heroSlot: 7, key: "g8", badge: "G8", short: "G8", name: "G8 · Front left", description: "Front left-edge index button" },
  { heroSlot: 8, key: "g9", badge: "G9", short: "G9", name: "G9 · Behind wheel", description: "Top profile-cycle button" },
  { heroSlot: 9, key: "tilt-right", badge: "›", short: "Tilt R", name: "Wheel tilt right", description: "Scroll wheel tilt right" },
  { heroSlot: 10, key: "tilt-left", badge: "‹", short: "Tilt L", name: "Wheel tilt left", description: "Scroll wheel tilt left" },
]);

export const LIGHTSPEED_RECEIVERS = Object.freeze({
  0xc539: "LIGHTSPEED (G502 LIGHTSPEED / G Pro)",
  0xc53a: "POWERPLAY Wireless Charging Pad",
  0xc53f: "LIGHTSPEED 1.1",
  0xc541: "LIGHTSPEED 1.6 (G915 2:1)",
  0xc543: "LIGHTSPEED 1.2",
  0xc545: "LIGHTSPEED 1.5 (G915 TKL / G715 2:1)",
  0xc547: "LIGHTSPEED 1.3 (G502 X / G515 / PRO X TKL 2:1)",
  0xc54d: "LIGHTSPEED 1.4 (Gen-2 / 2:1)",
});

export const X_RECEIVER_PIDS = Object.freeze([0xc547, 0xc53a, 0xc545, 0xc54d, 0xc541, 0xc543]);
export const LIGHTSPEED_GEN1_RECEIVER_PIDS = Object.freeze([0xc539, 0xc53a, 0xc53f]);

export const ALL_MODELS = Object.freeze([
  {
    name: "G502 HERO",
    deviceId: "046d:c08b",
    positions: HERO_POSITIONS,
    shape: "hero",
    hasRgb8070: true,
    lightingFeature: 0x8070,
    lightingSummary: "0x8070 RGB (2 zones)",
    sensorSummary: "HERO 25K (0x2201)",
    profilesSummary: "5 × 255 B (fmt 2)",
    batterySummary: "Wired",
    cable: [0xc08b],
    nodes: [],
    receivers: [],
    deviceName: "G502 HERO",
  },
  {
    name: "G502 Proteus Spectrum",
    deviceId: "046d:c332",
    positions: HERO_POSITIONS,
    shape: "hero",
    hasRgb8070: true,
    lightingFeature: 0x8070,
    lightingSummary: "0x8070 RGB (2 zones)",
    sensorSummary: "PMW3366 12K (0x2201)",
    profilesSummary: "3 × 256 B (fmt 2)",
    batterySummary: "Wired",
    cable: [0xc332],
    nodes: [],
    receivers: [],
    deviceName: "G502 Proteus Spectrum",
  },
  {
    name: "G502 Proteus Core",
    deviceId: "046d:c07d",
    positions: HERO_POSITIONS,
    shape: "hero",
    hasRgb8070: false,
    lightingFeature: 0x1300,
    lightingSummary: "0x1300 Blue LED (Logo & DPI)",
    sensorSummary: "PMW3366 12K (0x2201)",
    profilesSummary: "3 × 256 B (fmt 1)",
    batterySummary: "Wired",
    cable: [0xc07d],
    nodes: [],
    receivers: [],
    deviceName: "Tunable FPS Gaming Mouse G502",
  },
  {
    name: "G502 LIGHTSPEED",
    deviceId: "046d:c08d",
    positions: HERO_POSITIONS,
    shape: "hero",
    hasRgb8070: true,
    lightingFeature: 0x8070,
    lightingSummary: "0x8070 RGB (2 zones)",
    sensorSummary: "HERO 25K (0x2201)",
    profilesSummary: "5 × 255 B (fmt 3)",
    batterySummary: "0x1001 Voltage",
    cable: [0xc08d],
    nodes: [0x407f],
    receivers: LIGHTSPEED_GEN1_RECEIVER_PIDS,
    deviceName: "G502 LIGHTSPEED Wireless Gaming Mouse",
  },
  {
    name: "G502 X LIGHTSPEED",
    deviceId: "046d:c098",
    positions: X_POSITIONS,
    shape: "x",
    hasRgb8070: false,
    lightingFeature: null,
    lightingSummary: "None (hardware has no RGB)",
    sensorSummary: "HERO 25K/2 up to 44K (0x2201/0x2202)",
    profilesSummary: "5 × 255 B (fmt 3 / 10)",
    batterySummary: "0x1004 Unified",
    cable: [0xc098],
    nodes: [0x409f],
    receivers: X_RECEIVER_PIDS,
    deviceName: "G502 X LIGHTSPEED",
  },
  {
    name: "G502 X",
    deviceId: "046d:c099",
    positions: X_POSITIONS,
    shape: "x",
    hasRgb8070: false,
    lightingFeature: null,
    lightingSummary: "None (hardware has no RGB)",
    sensorSummary: "HERO 25K (0x2201)",
    profilesSummary: "5 × 255 B (fmt 4)",
    batterySummary: "Wired",
    cable: [0xc099],
    nodes: [],
    receivers: [],
    deviceName: "G502 X",
  },
  {
    name: "G502 X PLUS",
    deviceId: "046d:c095",
    positions: X_POSITIONS,
    shape: "x",
    hasRgb8070: false,
    lightingFeature: 0x8071,
    lightingSummary: "0x8071 Onboard RGB Strip + Timers",
    sensorSummary: "HERO 25K/2 up to 44K (0x2201/0x2202)",
    profilesSummary: "5 × 255 B (fmt 5 / 10)",
    batterySummary: "0x1004 Unified",
    cable: [0xc095],
    nodes: [0x4099],
    receivers: X_RECEIVER_PIDS,
    deviceName: "G502 X PLUS",
  },
]);

export const MODELS_BY_PID = new Map();
export const WIRELESS_NODE_PIDS = new Set();
export const RECEIVER_PIDS = new Set();
export const RECEIVERS = new Map(); // receiverPid -> Map(deviceName -> model)

for (const model of ALL_MODELS) {
  for (const pid of model.cable) MODELS_BY_PID.set(pid, model);
  for (const pid of model.nodes) {
    MODELS_BY_PID.set(pid, model);
    WIRELESS_NODE_PIDS.add(pid);
  }
  for (const rpid of model.receivers) {
    RECEIVER_PIDS.add(rpid);
    if (!RECEIVERS.has(rpid)) RECEIVERS.set(rpid, new Map());
    RECEIVERS.get(rpid).set(model.deviceName, model);
    // Also map shorter display name as fallback
    RECEIVERS.get(rpid).set(model.name, model);
  }
}

const MODELS_BY_NAME_LENGTH_DESC = Object.freeze(
  [...ALL_MODELS].sort((a, b) => b.name.length - a.name.length)
);

export function isG502DeviceName(reportedName) {
  if (!reportedName) return false;
  const lower = String(reportedName).toLowerCase();
  if (/\bg502\b/.test(lower)) return true;
  return ALL_MODELS.some(
    (m) => lower === m.deviceName.toLowerCase() || lower === m.name.toLowerCase()
  );
}

export function resolveModel(productId, reportedName = null) {
  if (MODELS_BY_PID.has(productId)) {
    return MODELS_BY_PID.get(productId);
  }
  const byReceiver = RECEIVERS.get(productId);
  if (byReceiver) {
    if (reportedName) {
      if (byReceiver.has(reportedName)) return byReceiver.get(reportedName);
      const lower = reportedName.toLowerCase();
      const sorted = [...byReceiver.entries()].sort((a, b) => b[0].length - a[0].length);
      for (const [k, m] of sorted) {
        if (lower.includes(k.toLowerCase()) || k.toLowerCase().includes(lower)) {
          return m;
        }
      }
    }
    return byReceiver.values().next().value;
  }
  if (reportedName) {
    const lower = reportedName.toLowerCase();
    for (const m of MODELS_BY_NAME_LENGTH_DESC) {
      if (lower === m.deviceName.toLowerCase() || lower.includes(m.name.toLowerCase())) {
        return m;
      }
    }
  }
  return ALL_MODELS[0]; // fallback to HERO
}

export function buttonMetaForSlot(slot, positions = HERO_POSITIONS) {
  const heroSlot = slot >= 0 && slot < positions.length ? positions[slot] : -1;
  if (heroSlot >= 0 && heroSlot < HERO_BUTTONS.length) {
    return HERO_BUTTONS[heroSlot];
  }
  return {
    heroSlot: slot,
    key: `g${slot + 1}`,
    badge: `G${slot + 1}`,
    short: `G${slot + 1}`,
    name: `Button ${slot + 1}`,
    description: `Slot ${slot}`,
  };
}

// ---------------------------------------------------------------- HID++ Features

export const FEATURES = Object.freeze({
  ROOT: 0x0000,
  FEATURE_SET: 0x0001,
  FW_VERSION: 0x0003,
  DEVICE_NAME: 0x0005,
  DFU_CONTROL_SIGNED: 0x00c2,
  BATTERY_STATUS: 0x1000,
  BATTERY_VOLTAGE: 0x1001,
  UNIFIED_BATTERY: 0x1004,
  LED_CONTROL: 0x1300,
  WIRELESS_DEVICE_STATUS: 0x1d4b,
  ADJUSTABLE_DPI: 0x2201,
  EXTENDED_ADJUSTABLE_DPI: 0x2202,
  ADJUSTABLE_REPORT_RATE: 0x8060,
  EXTENDED_ADJUSTABLE_REPORT_RATE: 0x8061,
  COLOR_LED_EFFECTS: 0x8070,
  RGB_EFFECTS: 0x8071,
  PER_KEY_LIGHTING_V2: 0x8081,
  MODE_STATUS: 0x8090,
  ONBOARD_PROFILES: 0x8100,
  BUTTON_SPY: 0x8110,
});

export const LED_1300_TYPES = Object.freeze({
  1: "Battery LED",
  2: "DPI Indicator LEDs",
  3: "Profile LED",
  4: "G Logo LED",
  5: "Accent LED",
});

export const LED_1300_MODES = Object.freeze({
  OFF: 0x0001,
  ON: 0x0002,
  BLINK: 0x0004,
  TRAVEL: 0x0008,
  RAMP_UP: 0x0010,
  RAMP_DOWN: 0x0020,
  HEARTBEAT: 0x0040,
  BREATHING: 0x0080,
});

export const FEATURE_NAMES = Object.freeze({
  0x0000: "Root",
  0x0001: "FeatureSet",
  0x0002: "FeatureInfo",
  0x0003: "DeviceFwVersion",
  0x0004: "DeviceUnitId",
  0x0005: "DeviceName",
  0x0006: "DeviceGroups",
  0x0007: "DeviceFriendlyName",
  0x0008: "KeepAlive",
  0x0011: "PropertyAccess",
  0x0020: "ConfigChange",
  0x0021: "CryptoId",
  0x0030: "TargetSoftware",
  0x00c0: "DfuControlLegacy",
  0x00c1: "DfuControlUnsigned",
  0x00c2: "DfuControlSigned",
  0x00c3: "DfuControl",
  0x00d0: "Dfu",
  0x1000: "BatteryStatus",
  0x1001: "BatteryVoltage",
  0x1004: "UnifiedBattery",
  0x1300: "LedControl",
  0x1801: "Internal0x1801",
  0x1802: "DeviceReset",
  0x1803: "Gpio",
  0x1805: "OobState",
  0x1806: "ConfigDeviceProps",
  0x1811: "Internal0x1811",
  0x1814: "ChangeHost",
  0x1815: "HostsInfo",
  0x1890: "RfTest",
  0x18a1: "LedTest",
  0x18b1: "Internal0x18B1",
  0x1b00: "ReprogControls",
  0x1b04: "ReprogControlsV4",
  0x1bc0: "ReportHidUsage",
  0x1c00: "PersistentRemappableAction",
  0x1d4b: "WirelessDeviceStatus",
  0x1df3: "EquadDjDebug",
  0x1e00: "EnableHiddenFeatures",
  0x1e22: "SpiDirectAccess",
  0x1eb0: "TdeAccess",
  0x1f20: "AdcMeasurement",
  0x2001: "LeftRightSwap",
  0x2100: "VerticalScrolling",
  0x2110: "SmartShift",
  0x2120: "HiResScrolling",
  0x2121: "HiResWheel",
  0x2130: "LowResWheel",
  0x2200: "MousePointer",
  0x2201: "AdjustableDpi",
  0x2202: "ExtendedAdjustableDpi",
  0x2205: "PointerSpeed",
  0x2230: "AngleSnapping",
  0x2240: "SurfaceTuning",
  0x2250: "XyStats",
  0x2251: "WheelStats",
  0x2400: "HybridTracking",
  0x8010: "GKey",
  0x8020: "MKeys",
  0x8030: "MacroRecord",
  0x8040: "BrightnessControl",
  0x8060: "AdjustableReportRate",
  0x8061: "ExtendedAdjustableReportRate",
  0x8070: "ColorLedEffects",
  0x8071: "RgbEffects",
  0x8080: "PerKeyLighting",
  0x8081: "PerKeyLightingV2",
  0x8090: "ModeStatus",
  0x8100: "OnboardProfiles",
  0x8110: "MouseButtonSpy",
  0x8111: "LatencyMonitoring",
  0x8120: "GamingAttachments",
});

export const FEATURE_TYPE_FLAGS = Object.freeze([
  [0x80, "obsolete"],
  [0x40, "hidden"],
  [0x20, "engineering"],
  [0x10, "manuf-deactivatable"],
  [0x08, "compliance-deactivatable"],
]);

/**
 * Safety guard: hidden engineering and DFU features must NEVER be invoked.
 */
export function isBlockedFeature(featureId) {
  const high = featureId & 0xff00;
  return (
    high === 0x1800 ||
    high === 0x1e00 ||
    featureId === 0x00c0 ||
    featureId === 0x00c1 ||
    featureId === 0x00c2 ||
    featureId === 0x00c3 ||
    featureId === 0x00d0
  );
}

// ---------------------------------------------------------------- HID Keys & Modifiers

export const MODIFIERS = Object.freeze({
  ctrl: 0x01,
  shift: 0x02,
  alt: 0x04,
  super: 0x08,
  rctrl: 0x10,
  rshift: 0x20,
  altgr: 0x40,
  rsuper: 0x80,
});

export const MODIFIER_LABELS = Object.freeze({
  0x01: "Ctrl",
  0x02: "Shift",
  0x04: "Alt",
  0x08: "Super",
  0x10: "RCtrl",
  0x20: "RShift",
  0x40: "AltGr",
  0x80: "RSuper",
});

export const MODIFIER_ALIASES = Object.freeze({
  control: "ctrl",
  lctrl: "ctrl",
  lshift: "shift",
  lalt: "alt",
  meta: "super",
  win: "super",
  gui: "super",
  lsuper: "super",
  ralt: "altgr",
});

const keysObj = {};
for (let i = 0; i < 26; i++) {
  keysObj[String.fromCharCode(97 + i)] = 0x04 + i;
}
for (let n = 1; n <= 9; n++) {
  keysObj[String(n)] = 0x1e + (n - 1);
}
keysObj["0"] = 0x27;
Object.assign(keysObj, {
  enter: 0x28,
  esc: 0x29,
  backspace: 0x2a,
  tab: 0x2b,
  space: 0x2c,
  minus: 0x2d,
  equal: 0x2e,
  leftbrace: 0x2f,
  rightbrace: 0x30,
  backslash: 0x31,
  semicolon: 0x33,
  apostrophe: 0x34,
  grave: 0x35,
  comma: 0x36,
  dot: 0x37,
  slash: 0x38,
  capslock: 0x39,
  printscreen: 0x46,
  scrolllock: 0x47,
  pause: 0x48,
  insert: 0x49,
  home: 0x4a,
  pageup: 0x4b,
  delete: 0x4c,
  end: 0x4d,
  pagedown: 0x4e,
  right: 0x4f,
  left: 0x50,
  down: 0x51,
  up: 0x52,
  numlock: 0x53,
  kpslash: 0x54,
  kpasterisk: 0x55,
  kpminus: 0x56,
  kpplus: 0x57,
  kpenter: 0x58,
  kpdot: 0x63,
  "102nd": 0x64,
  menu: 0x65,
});
for (let n = 1; n <= 12; n++) keysObj[`f${n}`] = 0x3a + (n - 1);
for (let n = 13; n <= 24; n++) keysObj[`f${n}`] = 0x68 + (n - 13);
for (let n = 1; n <= 9; n++) keysObj[`kp${n}`] = 0x59 + (n - 1);
keysObj["kp0"] = 0x62;

export const KEYS = Object.freeze(keysObj);

export const KEY_ALIASES = Object.freeze({
  return: "enter",
  escape: "esc",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  "-": "minus",
  "=": "equal",
  "[": "leftbrace",
  "]": "rightbrace",
  "\\": "backslash",
  ";": "semicolon",
  "'": "apostrophe",
  "`": "grave",
  ",": "comma",
  ".": "dot",
  "/": "slash",
  prtsc: "printscreen",
  application: "menu",
});

export const CONSUMER = Object.freeze({
  "play-pause": 0x00cd,
  "next-track": 0x00b5,
  "prev-track": 0x00b6,
  stop: 0x00b7,
  mute: 0x00e2,
  "volume-up": 0x00e9,
  "volume-down": 0x00ea,
  "brightness-up": 0x006f,
  "brightness-down": 0x0070,
  calculator: 0x0192,
  "file-browser": 0x0194,
  mail: 0x018a,
  "browser-home": 0x0223,
  "browser-back": 0x0224,
  "browser-forward": 0x0225,
  "browser-refresh": 0x0227,
  "browser-search": 0x0221,
});

export const CONSUMER_LABELS = Object.freeze({
  "play-pause": "Play / Pause",
  "next-track": "Next track",
  "prev-track": "Previous track",
  stop: "Stop",
  mute: "Mute",
  "volume-up": "Volume up",
  "volume-down": "Volume down",
  "brightness-up": "Brightness up",
  "brightness-down": "Brightness down",
  calculator: "Calculator",
  "file-browser": "File manager",
  mail: "Mail",
  "browser-home": "Browser home",
  "browser-back": "Browser back",
  "browser-forward": "Browser forward",
  "browser-refresh": "Browser refresh",
  "browser-search": "Browser search",
});

const KEY_NAMES_BY_USAGE = new Map(Object.entries(KEYS).map(([k, v]) => [v, k]));
const CONSUMER_NAMES_BY_USAGE = new Map(Object.entries(CONSUMER).map(([k, v]) => [v, k]));

export function keyName(usage) {
  return KEY_NAMES_BY_USAGE.get(usage) ?? `key-0x${usage.toString(16).toUpperCase().padStart(2, "0")}`;
}

export function modifierNames(mask) {
  const out = [];
  for (const [name, bit] of Object.entries(MODIFIERS)) {
    if (mask & bit) out.push(name);
  }
  return out;
}

export function comboName(modifiers, usage) {
  const parts = modifierNames(modifiers);
  if (usage) parts.push(keyName(usage));
  return parts.join("+") || "none";
}

export function prettyCombo(modifiers, usage) {
  const parts = [];
  for (const [bit, label] of Object.entries(MODIFIER_LABELS)) {
    if (modifiers & Number(bit)) parts.push(label);
  }
  if (usage) {
    const raw = keyName(usage);
    parts.push(raw.length === 1 ? raw.toUpperCase() : raw.replace(/^kp/, "Num ").replace(/^f(\d+)$/, "F$1").replace(/^\w/, (c) => c.toUpperCase()));
  }
  return parts.join(" + ") || "None";
}

export function consumerName(usage) {
  return CONSUMER_NAMES_BY_USAGE.get(usage) ?? `consumer-0x${usage.toString(16).toUpperCase().padStart(4, "0")}`;
}

export function parseCombo(text) {
  let mods = 0;
  let usage = 0;
  for (let part of text.toLowerCase().trim().split("+")) {
    part = part.trim();
    if (!part) continue;
    part = MODIFIER_ALIASES[part] ?? part;
    if (part in MODIFIERS) {
      mods |= MODIFIERS[part];
      continue;
    }
    part = KEY_ALIASES[part] ?? part;
    if (!(part in KEYS)) {
      throw new Error(`unknown key '${part}'`);
    }
    if (usage) {
      throw new Error(`'${text}' has more than one non-modifier key`);
    }
    usage = KEYS[part];
  }
  return { modifiers: mods, usage };
}

export function parseConsumer(text) {
  const k = text.toLowerCase().trim();
  if (!(k in CONSUMER)) {
    throw new Error(`unknown media key '${text}'`);
  }
  return CONSUMER[k];
}

// Browser KeyboardEvent.code -> HID Usage (page 0x07) for live key-combo recording
const domCodeToHidObj = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  CapsLock: 0x39,
  PrintScreen: 0x46,
  ScrollLock: 0x47,
  Pause: 0x48,
  Insert: 0x49,
  Home: 0x4a,
  PageUp: 0x4b,
  Delete: 0x4c,
  End: 0x4d,
  PageDown: 0x4e,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  NumLock: 0x53,
  NumpadDivide: 0x54,
  NumpadMultiply: 0x55,
  NumpadSubtract: 0x56,
  NumpadAdd: 0x57,
  NumpadEnter: 0x58,
  NumpadDecimal: 0x63,
  IntlBackslash: 0x64,
  ContextMenu: 0x65,
  Numpad0: 0x62,
};
for (let i = 0; i < 26; i++) {
  domCodeToHidObj[`Key${String.fromCharCode(65 + i)}`] = 0x04 + i;
}
for (let n = 1; n <= 9; n++) {
  domCodeToHidObj[`Digit${n}`] = 0x1e + (n - 1);
  domCodeToHidObj[`Numpad${n}`] = 0x59 + (n - 1);
}
domCodeToHidObj["Digit0"] = 0x27;
for (let n = 1; n <= 12; n++) domCodeToHidObj[`F${n}`] = 0x3a + (n - 1);
for (let n = 13; n <= 24; n++) domCodeToHidObj[`F${n}`] = 0x68 + (n - 13);

export const DOM_CODE_TO_HID = Object.freeze(domCodeToHidObj);

export const DOM_MODIFIER_CODES = Object.freeze({
  ControlLeft: 0x01,
  ShiftLeft: 0x02,
  AltLeft: 0x04,
  MetaLeft: 0x08,
  ControlRight: 0x10,
  ShiftRight: 0x20,
  AltRight: 0x40,
  MetaRight: 0x80,
});

// ---------------------------------------------------------------- Linux udev rules (exact g502-hub output)

export function generateUdevRules() {
  const unique = (arr) => [...new Set(arr)];
  const hex4 = (n) => n.toString(16).padStart(4, "0");
  const HEX4 = (n) => n.toString(16).toUpperCase().padStart(4, "0");
  const usbLine = (pid) =>
    `KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="${hex4(VID)}", ATTRS{idProduct}=="${hex4(pid)}", TAG+="uaccess"`;
  const nodeLine = (pid) =>
    `KERNEL=="hidraw*", SUBSYSTEM=="hidraw", KERNELS=="0003:${HEX4(VID)}:${HEX4(pid)}.*", TAG+="uaccess"`;

  const cables = unique(ALL_MODELS.flatMap((m) => m.cable));
  const nodes = unique(ALL_MODELS.flatMap((m) => m.nodes));
  const receivers = unique(ALL_MODELS.flatMap((m) => m.receivers));

  return [
    "# Give the logged-in user access to the HID++ channel of the Logitech G502 HERO, G502 Proteus",
    "# Spectrum, G502 Proteus Core, G502 LIGHTSPEED, G502 X LIGHTSPEED, G502 X and G502 X PLUS, so",
    "# g502-hub can configure the mouse without root. Made from g502hub/device.py by `python3 -m",
    "# g502hub.udev`.",
    "# Mice on their cable",
    ...cables.map(usbLine),
    "# Wireless mice through any receiver (their own, a POWERPLAY mousepad's...): the kernel",
    "# gives each one a node of its own, under a HID device named after the mouse's id.",
    ...nodes.map(nodeLine),
    "# Their receivers, for kernels that give the mouse no node of its own.",
    ...receivers.map(usbLine),
    "# Let it create the virtual keyboard that plays macros run by the app",
    "# (the same rule Steam ships for its controllers).",
    'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"',
    "",
  ].join("\n");
}
