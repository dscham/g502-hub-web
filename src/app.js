/**
 * G502 Hub Web — Main browser application controller (zero build step, pure ES modules).
 */

import {
  ALL_MODELS,
  CONSUMER,
  CONSUMER_LABELS,
  DOM_CODE_TO_HID,
  DOM_MODIFIER_CODES,
  FEATURES,
  HERO_BUTTONS,
  HERO_POSITIONS,
  KEYS,
  LED_1300_MODES,
  LIGHTSPEED_RECEIVERS,
  MODIFIERS,
  MODIFIER_LABELS,
  buttonMetaForSlot,
  generateUdevRules,
} from "./constants.js";
import {
  G502Device,
  MODE_ONBOARD,
  MODE_STATUS_GAMING_SURFACE,
  MODE_STATUS_LIGHTFORCE,
  ROM,
} from "./device.js";
import { DJ, getPermittedWebHidDevices, isLinkOfflineError, isWebHidSupported, requestWebHidDevices } from "./hidpp.js";
import {
  Consumer,
  DirEntry,
  Directory,
  Disabled,
  INACTIVITY_TIMER_OPTIONS,
  Key,
  LED_EFFECT_LABELS,
  LedEffect,
  Macro,
  MouseButton,
  Profile,
  SPECIAL,
  SPECIAL_LABELS,
  Special,
  Unassigned,
  WAVE_DIRECTIONS,
  bytesEqual,
  bytesToHex,
  crcOk,
  exportSingleProfile,
  hzToIntervalMs,
  importSingleProfile,
  intervalMsToHz,
  parseBackupDocument,
  seal,
  snapDpi,
  stepDpi,
  stepForDpi,
} from "./onboard.js";
import { renderMouseSvg } from "./svg-mouse.js";
import { APP_VERSION, isDevMode } from "./config.js";
import { createSoundEngine } from "./sound.js";
import { SIMULATOR_PRESETS, createSimulatedDevice } from "./simulator.js";
import {
  BACKUP_PAGE_SIZES,
  buildPatchedBackupDocument,
  buildUrlViewParams,
  computeDetailedChanges,
  computeSelectiveRevertSectors,
  deleteSavedBackup,
  deleteSavedBackups,
  diffBackupDocuments,
  estimateBackupStorageBytes,
  filterRecords,
  formatByteSize,
  getLatestBackupForDevice,
  loadSavedBackups,
  loadUserSettings,
  paginateBackups,
  parseUrlViewParams,
  renameSavedBackup,
  saveBackupEntry,
  saveUserSettings,
} from "./backups.js";
import {
  DEFAULT_REPEAT_DELAY_MS,
  MIN_REPEAT_LOOP_MS,
  MOUSE_BUTTON_LIST,
  allocateMacroSector,
  blankSector,
  compileMacroBytecode,
  describeRawOp,
  describeStep,
  encodeMacroSector,
  inspectMacroPool,
  isBlankSector,
  loadMacroLibrary,
  macroPoolRange,
  macroReferences,
  makeMacroId,
  normalizeRepeatDelayMs,
  saveMacroLibrary,
  stepsFromRecording,
} from "./macros.js";
import {
  MAX_RECORDED_APP_EVENTS,
  MAX_RECORDED_CALLS,
  MAX_RECORDED_ERRORS,
  MAX_RECORDED_TRACE_FRAMES,
  buildDiagnosticFilename,
  buildDiagnosticReport,
  buildHardwareSnapshot,
  formatElapsedDuration,
  summarizeTraceValue,
  wrapDeviceForCallTrace,
} from "./diagnostics.js";

const initialUrlView = parseUrlViewParams(typeof location !== "undefined" ? location.search : "");
const initialUrlHasExplicitTab =
  typeof location !== "undefined" &&
  new URLSearchParams(location.search).has("tab") &&
  initialUrlView.tab !== "about";
const initialUserSettings = loadUserSettings();
const sound = createSoundEngine({
  enabled: initialUserSettings.soundEnabled,
  hapticsEnabled: initialUserSettings.soundHaptics,
  connectionEnabled: initialUserSettings.soundConnection,
});
const AUTO_SAVE_DEBOUNCE_MS = 700;
const AUTO_CONNECT_TIMEOUT_MS = 5000;
const OFFLINE_BANNER_DELAY_MS = 3500;
const STAGE_COLORS = ["#38bdf8", "#06d6f0", "#10b981", "#f59e0b", "#f43f5e"];
const COLOR_SWATCHES = ["#06d6f0", "#0088ff", "#10b981", "#f59e0b", "#f43f5e", "#a855f7", "#ffffff", "#ff6b00"];
const TAB_META = Object.freeze({
  about: { index: "00", title: "About", eyebrow: "// 00 · OVERVIEW & PROTOCOL", glyph: "◈", watermark: "ABOUT" },
  sensitivity: { index: "01", title: "Sensitivity", eyebrow: "// 01 · SENSOR & DPI CURVE", glyph: "◎", watermark: "SENSITIVITY" },
  assignments: { index: "02", title: "Assignments", eyebrow: "// 02 · BUTTON MATRIX & G-SHIFT", glyph: "⊞", watermark: "ASSIGNMENTS" },
  macros: { index: "03", title: "Macros", eyebrow: "// 03 · ONBOARD MACRO BYTECODE", glyph: "⟐", watermark: "MACROS" },
  lighting: { index: "04", title: "Lighting", eyebrow: "// 04 · OPTICAL & RGB TELEMETRY", glyph: "✦", watermark: "LIGHTING" },
  profiles: { index: "05", title: "Profiles", eyebrow: "// 05 · ONBOARD MEMORY SLOTS", glyph: "▤", watermark: "PROFILES" },
  global: { index: "06", title: "Global", eyebrow: "// 06 · DEVICE-WIDE HARDWARE & NVM", glyph: "⚙", watermark: "GLOBAL" },
  changes: { index: "07", title: "Changes", eyebrow: "// 07 · LIVE DIFF & SELECTIVE REVERT", glyph: "±", watermark: "CHANGES" },
  backups: { index: "08", title: "Backups", eyebrow: "// 08 · FLASH SNAPSHOT ARCHIVE", glyph: "⛁", watermark: "BACKUPS" },
  diagnostics: { index: "09", title: "Diagnostics", eyebrow: "// 09 · HID++ PROTOCOL & MATRIX", glyph: "⌘", watermark: "DIAGNOSTICS" },
});

const PROFILE_SCOPED_TABS = new Set(["sensitivity", "assignments", "macros", "lighting"]);

function defaultModeStatus() {
  return {
    supported: false,
    status0: 0,
    status1: 0,
    lightforce: null,
    gamingSurface: null,
    hasLightforce: false,
    hasGamingSurface: false,
  };
}

const FW_PREFIX_HELP = Object.freeze({
  MPM: "Mouse Main Firmware (active application firmware running on wireless/HERO 2 mice)",
  U1: "USB Main Firmware (active application firmware running on wired Logitech mice)",
  BL1: "Bootloader Firmware (recovery/update loader — normally inactive during regular use)",
  BOT: "Bootloader Firmware (recovery/update loader — normally inactive during regular use)",
  RQM: "LIGHTSPEED Receiver Firmware (radio dongle firmware)",
  RQ: "Wireless Receiver Firmware",
  SEN: "Optical Sensor Firmware",
});

const FEATURE_FLAG_HELP = Object.freeze({
  obsolete: "Deprecated HID++ feature retained for backward compatibility.",
  hidden: "Software-hidden feature not intended for standard user configuration.",
  internal: "Internal Logitech engineering/factory feature.",
  deactivatable: "Feature that can be temporarily deactivated by firmware.",
});

function primaryFirmwareEntity(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const populated = list.filter((f) => !f.isEmpty);
  const src = populated.length > 0 ? populated : list;
  return (
    src.find((f) => f.type === "main" && f.active) ??
    src.find((f) => f.active) ??
    src.find((f) => f.type === "main") ??
    src[0]
  );
}

function describeFirmwareEntity(f) {
  if (!f) return "";
  const prefixDesc = FW_PREFIX_HELP[f.prefix] ?? `${f.prefix || "Entity"} (${f.type}) firmware`;
  const activeTxt = f.active ? "currently running" : "inactive standby";
  return `${f.label} — ${prefixDesc}.\nVersion ${f.version}, build B${f.build} (${f.type}, ${activeTxt}).`;
}

function describeRawBindingHelp(binding) {
  const hex = bytesToHex(binding?.encode() ?? [0xff, 0xff, 0xff, 0xff], " ");
  if (binding instanceof Disabled) {
    return `Raw onboard flash bytes (${hex}): 0x80 0x00 FF FF tells the mouse firmware to suppress output completely when pressed.`;
  }
  if (!binding || binding instanceof Unassigned) {
    return `Raw onboard flash bytes (${hex}): FF FF FF FF marks an unassigned slot. On G-Shift layers, unassigned falls back to the Normal layer binding.`;
  }
  return `Raw 4-byte onboard flash encoding (${hex}) stored verbatim inside the profile sector for "${binding.humanLabel()}".`;
}

function helpIcon(text, label = "More information") {
  if (!text) return "";
  return `<button type="button" class="help-icon" aria-label="${esc(label)}" data-help="${esc(text)}">?</button>`;
}

function initHelpTooltips() {
  const tip = $("#ui-tooltip");
  if (!tip) return;
  let activeEl = null;

  const position = (target) => {
    const rect = target.getBoundingClientRect();
    const pad = 10;
    tip.style.left = "0px";
    tip.style.top = "0px";
    const tRect = tip.getBoundingClientRect();
    let left = rect.left;
    if (left + tRect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - tRect.width - pad);
    }
    let top = rect.bottom + 8;
    if (top + tRect.height > window.innerHeight - pad) {
      top = Math.max(pad, rect.top - tRect.height - 8);
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };

  const show = (target) => {
    const text = target?.getAttribute("data-help");
    if (!text) return;
    activeEl = target;
    tip.textContent = text;
    tip.hidden = false;
    position(target);
  };

  const hide = () => {
    activeEl = null;
    tip.hidden = true;
  };

  document.addEventListener("mouseover", (e) => {
    const target = e.target?.closest?.("[data-help]");
    if (!target) {
      if (activeEl) hide();
      return;
    }
    if (target !== activeEl) show(target);
  });

  document.addEventListener("mouseout", (e) => {
    if (!activeEl) return;
    const related = e.relatedTarget?.closest?.("[data-help]");
    if (!related || related !== activeEl) hide();
  });

  document.addEventListener("focusin", (e) => {
    const target = e.target?.closest?.("[data-help]");
    if (target) show(target);
  });

  document.addEventListener("focusout", () => hide());
  window.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
}
const UDEV_INSTALL_CMD =
  `sudo tee /etc/udev/rules.d/70-g502-hub.rules >/dev/null <<'EOF'\n${generateUdevRules()}EOF\nsudo udevadm control --reload-rules && sudo udevadm trigger`;

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

// ---------------------------------------------------------------- Application State

const state = {
  dev: null,
  connected: false,
  busy: false,

  // Device metadata
  name: "",
  firmware: [],
  features: [],
  info: null,
  mode: MODE_ONBOARD,
  battery: null,
  dpiInfo: null,
  rateInfo: null,
  ledFeature: null,
  ledZones: [],
  startupEffect8071: { supported: false, enabled: false },
  modeStatus: defaultModeStatus(),
  busyLabel: "",

  // Onboard memory state
  usingRom: false,
  directory: null,
  originalDirectoryBytes: null,
  activeSlot: 1,
  activeDpiIndex: null,
  editingSlot: 1,
  profiles: new Map(),           // slot (1..N) -> Profile
  originalProfileBytes: new Map(), // slot (1..N) -> Uint8Array
  emptySlots: new Set(),         // slots with erased/bad-CRC user flash
  romProfiles: [],               // factory ROM Profile[]
  macroSectors: new Map(),       // sector -> Uint8Array (spare flash sectors N+1..sectorCount-1)
  macroLibrary: loadMacroLibrary(),
  selectedMacroId: null,
  recordingMacro: false,
  macroCaptureDelays: true,
  _macroRecEvents: [],
  _macroRecCleanup: null,

  // Page-load backup tracking, browser backups, session Undo stack, & Changes view state
  pageLoadBackedUpDevices: new Set(),
  latestBackupDoc: null,
  savedBackups: loadSavedBackups(),
  undoStack: [],
  offlineBackupsOpen: initialUrlView.tab === "backups",

  backupQuery: initialUrlView.tab === "backups" ? initialUrlView.query : "",
  backupSource: initialUrlView.tab === "backups" ? initialUrlView.source : "all",
  backupPage: initialUrlView.tab === "backups" ? initialUrlView.page : 1,
  backupPageSize: initialUrlView.tab === "backups" ? initialUrlView.pageSize : 10,
  backupFilterDeviceOnly: initialUrlView.tab === "backups" ? initialUrlView.deviceOnly : false,
  selectedBackupIds: new Set(),
  lastCheckedBackupId: null,

  changesQuery: initialUrlView.tab === "changes" ? initialUrlView.query : "",
  changesPage: initialUrlView.tab === "changes" ? initialUrlView.page : 1,
  changesPageSize: initialUrlView.tab === "changes" ? initialUrlView.pageSize : 10,
  selectedChangeIds: new Set(),
  lastCheckedChangeId: null,

  // Auto-save, tactile audio & offline nav state (persisted in localStorage)
  autoSave: initialUserSettings.autoSave,
  soundEnabled: initialUserSettings.soundEnabled,
  soundHaptics: initialUserSettings.soundHaptics,
  soundConnection: initialUserSettings.soundConnection,
  hideOfflineNav: initialUserSettings.hideOfflineNav,
  autoSaveTimer: null,
  savedBadgeTimer: null,
  saveStatus: "idle",            // "idle" | "pending" | "saving" | "saved" | "error"
  savedLabel: "",
  lastEditReason: null,

  // UI view state
  activeTab: initialUrlView.tab,
  lastConnectedTab: "sensitivity",
  _wasPagesEnabled: false,
  _hasExplicitInitialTab: initialUrlHasExplicitTab,
  _pendingEnableSwipe: false,
  _cancelPageSwipe: null,
  selectedSlot: 5,               // default selected button slot on Assignments
  hoveredSlot: null,
  gshiftLayer: false,
  editorCategory: "mouse",
  recordingKey: false,
  selectedZone: 0,
  syncLedZones: false,
  isDraggingDpi: false,
  ludicrousDpi: false,
  splitDpiStages: new Set(),     // `${slot}:${stageIdx}` expanded in Split X/Y UI

  // Connection & simulator state
  connecting: null,              // null | "auto" | "manual"
  connectingPhase: "",
  autoConnectNote: null,
  linkLost: false,
  linkLostReason: "",
  offlineBannerVisible: false,
  _offlineBannerTimer: null,
  interruptedOps: [],            // [{ key, label, phase: "interrupted"|"queued", interruptedAt, run }]
  resumingOp: null,              // null | { label, index, total, showBanner }
  _resumeInFlight: false,
  suppressAutoSaveOnReconnect: false,
  wakeListening: false,
  _connectSeq: 0,
  _connectAbort: null,
  _wakeCleanups: [],
  _wakeStopPromise: Promise.resolve(),
  _linkWatchdogTimer: null,
  _linkPingInFlight: false,
  _linkMisses: 0,
  simulatedPresetId: null,
  selectedSimPresetId: SIMULATOR_PRESETS[0].id,
  _virtualHidDevice: null,
  _simStorage: createMemoryStorage(),

  // Live HID++ traffic trace, call log, error log & diagnostic session recorder
  traceEnabled: true,
  traceLog: [],
  appActivityLog: [],
  recentCallLog: [],
  recentRuntimeErrors: [],
  diagRecording: null,
  _diagRecTimer: null,
  _capturingDiagSnapshot: false,
  _runtimeErrorHooksInstalled: false,
  _unsubTrace: null,
  _unsubDeviceEvents: null,
  _liveSyncSeq: 0,
};

// ---------------------------------------------------------------- DOM Helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(message, kind = "info", durationMs = 4200) {
  const stack = $("#toast-stack");
  const el = document.createElement("div");
  el.className = `toast is-${kind}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 200ms ease";
    setTimeout(() => el.remove(), 220);
  }, durationMs);
}

async function copyText(text, label = "Copied to clipboard") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, "success");
  } catch {
    toast("Clipboard write blocked — select and copy manually.", "error");
  }
}

function downloadJson(filename, textOrObj) {
  const text = typeof textOrObj === "string" ? textOrObj : JSON.stringify(textOrObj, null, 2) + "\n";
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showModal(html, onBind) {
  const backdrop = $("#modal-backdrop");
  const dialog = $("#modal-dialog");
  dialog.innerHTML = html;
  backdrop.hidden = false;
  const close = () => {
    backdrop.hidden = true;
    dialog.innerHTML = "";
  };
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  if (onBind) onBind(dialog, close);
}

// ---------------------------------------------------------------- Dirty Tracking & Profile Helpers

function currentProfile() {
  return state.profiles.get(state.editingSlot) ?? null;
}

function slotDisplayName(slot) {
  const p = state.profiles.get(slot);
  const label = p?.label;
  return label ? `Slot ${slot} · ${label}` : `Profile ${slot}`;
}

function isSlotDirty(slot) {
  const p = state.profiles.get(slot);
  const orig = state.originalProfileBytes.get(slot);
  if (!p || !orig) return false;
  if (state.emptySlots.has(slot)) return false;
  return !bytesEqual(p.encode(), orig);
}

function isDirectoryDirty() {
  if (!state.directory || !state.originalDirectoryBytes || !state.info) return false;
  return !bytesEqual(state.directory.encode(state.info.sectorSize), state.originalDirectoryBytes);
}

function dirtySlots() {
  const out = [];
  if (!state.info) return out;
  for (let s = 1; s <= state.info.profileCount; s++) {
    if (isSlotDirty(s)) out.push(s);
  }
  return out;
}

function hasUnsavedChanges() {
  return isDirectoryDirty() || dirtySlots().length > 0;
}

function is8071LightingDevice() {
  return state.ledFeature === FEATURES.RGB_EFFECTS || state.info?.profileFormat === 5;
}

function supportsSeparateDpiY() {
  return state.info?.profileFormat === 10;
}

function decodeProfile(raw) {
  return Profile.decode(raw, {
    layout8071: is8071LightingDevice(),
    profileFormat: state.info?.profileFormat ?? null,
  });
}

function previewLedsForSvg(profile) {
  if (!state.ledZones.length) return [];
  if (state.ledFeature === FEATURES.RGB_EFFECTS) {
    return [profile ? profile.getActive8071Led() : LedEffect.off({ layout8071: true })];
  }
  if (state.ledFeature === FEATURES.LED_CONTROL) {
    const cyan = [0, 184, 255];
    const toPreview = (zone) => {
      const st = zone?.state;
      if (!st || st.mode === LED_1300_MODES.OFF) return LedEffect.off();
      if (st.mode === LED_1300_MODES.BREATHING) {
        return LedEffect.breathing(cyan, st.periodMs || 4000, st.brightness || 100);
      }
      return LedEffect.fixed(cyan);
    };
    const dpiZone = state.ledZones.find((z) => z.ledType === 2) ?? state.ledZones[0];
    const logoZone = state.ledZones.find((z) => z.ledType === 4) ?? state.ledZones[1];
    return [toPreview(dpiZone), toPreview(logoZone)];
  }
  return profile?.leds ?? [];
}

function ensureSlotSeeded(slot) {
  if (!state.emptySlots.has(slot)) return;
  const romSrc = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
  if (romSrc) {
    state.profiles.set(slot, decodeProfile(seal(romSrc.raw)));
  }
  state.emptySlots.delete(slot);
}

function findDirectoryEntry(slot) {
  const entries = state.directory?.entries;
  if (!entries) return null;
  const targetSector = state.usingRom ? ROM + slot : slot;
  return entries.find((e) => e.sector === targetSector) ?? null;
}

function ensureDirectoryEntry(slot, { defaultEnabled = false } = {}) {
  if (!state.directory || !state.info) return null;
  const existing = findDirectoryEntry(slot);
  if (existing) return existing;
  const flag = state.directory.entries[0]?.flag ?? 0x00;
  const bySector = new Map(state.directory.entries.map((e) => [e.sector, e]));
  const normalized = [];
  for (let s = 1; s <= state.info.profileCount; s++) {
    const found = bySector.get(s);
    if (found) {
      normalized.push(found);
      bySector.delete(s);
    } else {
      normalized.push(new DirEntry(s, s === slot ? defaultEnabled : false, flag));
    }
  }
  for (const extra of bySector.values()) {
    normalized.push(extra);
  }
  state.directory.entries = normalized;
  return findDirectoryEntry(slot);
}

function hasGlobalSettings() {
  if (!state.connected) return false;
  return Boolean(
    state.modeStatus?.hasLightforce ||
      state.modeStatus?.hasGamingSurface ||
      state.dpiInfo?.hasLod ||
      state.startupEffect8071?.supported
  );
}

function clearAutoSaveTimers() {
  if (state.autoSaveTimer) {
    clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = null;
  }
  if (state.savedBadgeTimer) {
    clearTimeout(state.savedBadgeTimer);
    state.savedBadgeTimer = null;
  }
}

function activeBackupStorage() {
  return state.simulatedPresetId ? state._simStorage : undefined;
}

function getLiveChangesState() {
  if (!state.connected || !state.info) {
    return { baselineEntry: null, liveDoc: null, diff: { items: [], changedSectorCount: 0, isIdentical: true } };
  }
  const baselineEntry = getLatestBackupForDevice(state.savedBackups, {
    deviceId: state.dev?.deviceId ?? null,
    sectorSize: state.info.sectorSize,
  });
  const liveDoc = buildCurrentLiveBackupDoc();
  if (!baselineEntry || !liveDoc) {
    return { baselineEntry, liveDoc, diff: { items: [], changedSectorCount: 0, isIdentical: true } };
  }
  const diff = computeDetailedChanges(baselineEntry.backup, liveDoc, {
    deviceId: state.dev?.deviceId ?? null,
    positions: state.dev?.modelInfo?.positions ?? null,
    profileFormat: state.info?.profileFormat ?? null,
  });
  return { baselineEntry, liveDoc, diff };
}

function updateTabBadges() {
  const macrosBadge = $("#macros-tab-count");
  if (macrosBadge) {
    const devId = currentMacroDeviceKey();
    const onboardCount = state.connected
      ? inspectMacroPool(state.macroSectors, state.profiles, state.macroLibrary, devId).filter((s) => s.kind === "macro")
          .length
      : 0;
    macrosBadge.textContent = String(onboardCount);
    macrosBadge.hidden = onboardCount === 0;
  }

  const backupsBadge = $("#backups-tab-count");
  if (backupsBadge) {
    const count = state.savedBackups.length;
    backupsBadge.textContent = String(count);
    backupsBadge.hidden = count === 0;
  }

  const changesBadge = $("#changes-tab-count");
  if (changesBadge) {
    const changeCount = state.connected ? getLiveChangesState().diff.items.length : 0;
    changesBadge.textContent = String(changeCount);
    changesBadge.hidden = changeCount === 0;
  }

  const undoBtn = $("#btn-undo");
  if (undoBtn) {
    const canUndo = state.connected && state.undoStack.length > 0;
    undoBtn.hidden = !canUndo;
    undoBtn.disabled = state.busy;
    if (canUndo) {
      const top = state.undoStack[state.undoStack.length - 1];
      undoBtn.title = `Undo: ${top.label} (Ctrl+Z)`;
    }
  }

  const welcomeBackupsBtn = $("#welcome-offline-backups");
  if (welcomeBackupsBtn) {
    welcomeBackupsBtn.textContent =
      state.savedBackups.length > 0 ? `Saved Backups (${state.savedBackups.length})` : "Saved Backups";
  }
}

function syncUrlParams({ push = false } = {}) {
  if (typeof window === "undefined" || typeof history === "undefined" || typeof location === "undefined") return;
  const effectiveTab = !state.connected && state.offlineBackupsOpen ? "backups" : state.activeTab;
  const qs =
    effectiveTab === "changes"
      ? buildUrlViewParams({
          tab: "changes",
          query: state.changesQuery,
          page: state.changesPage,
          pageSize: state.changesPageSize,
        })
      : buildUrlViewParams({
          tab: effectiveTab,
          query: state.backupQuery,
          source: state.backupSource,
          page: state.backupPage,
          pageSize: state.backupPageSize,
          deviceOnly: state.backupFilterDeviceOnly,
        });
  const nextUrl = `${location.pathname}${qs}${location.hash}`;
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  if (nextUrl === currentUrl) return;
  try {
    if (push) history.pushState(null, "", nextUrl);
    else history.replaceState(null, "", nextUrl);
  } catch {
    // ignore restricted history environments
  }
}

function cancelPageSwipe() {
  if (typeof state._cancelPageSwipe === "function") {
    const fn = state._cancelPageSwipe;
    state._cancelPageSwipe = null;
    fn();
  }
}

function playPagesEnabledTransition(outgoingEl, outgoingTop = 0) {
  cancelPageSwipe();
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const workspaceEl = $("#workspace-view");
  const sidebarNav = $(".sidebar-nav");
  if (!workspaceEl) return;

  if (outgoingEl && outgoingEl !== workspaceEl) {
    outgoingEl.hidden = false;
    outgoingEl.style.top = `${outgoingTop}px`;
    outgoingEl.classList.add("is-swipe-exiting");
  }
  workspaceEl.classList.remove("is-swipe-entering");
  void workspaceEl.offsetWidth;
  workspaceEl.classList.add("is-swipe-entering");

  if (sidebarNav) {
    sidebarNav.classList.remove("is-pages-enabling");
    void sidebarNav.offsetWidth;
    sidebarNav.classList.add("is-pages-enabling");
  }

  let done = false;
  let timer = null;
  const cleanup = () => {
    if (done) return;
    done = true;
    if (timer !== null) clearTimeout(timer);
    if (state._cancelPageSwipe === cleanup) state._cancelPageSwipe = null;
    if (outgoingEl && outgoingEl !== workspaceEl) {
      outgoingEl.classList.remove("is-swipe-exiting");
      outgoingEl.style.top = "";
      // Re-hide only if we are still showing the workspace
      if (state.connected && state.activeTab !== "about") {
        outgoingEl.hidden = true;
      }
    }
    workspaceEl.classList.remove("is-swipe-entering");
    if (sidebarNav) sidebarNav.classList.remove("is-pages-enabling");
  };

  state._cancelPageSwipe = cleanup;
  timer = setTimeout(cleanup, 540);
}

function setActiveTab(tab, { pushHistory = true } = {}) {
  cancelPageSwipe();
  stopMacroRecording({ discard: true, rerender: false });
  const prevTab = state.activeTab;
  state.activeTab = tab;
  if (tab && tab !== "about") state.lastConnectedTab = tab;
  state.recordingKey = false;
  if (prevTab !== tab) logAppActivity("tabChange", { from: prevTab, to: tab });
  syncUrlParams({ push: pushHistory });
  renderAll();
}

const ACTIVITY_BARS_HTML = `<span class="activity-bars" aria-hidden="true"><i></i><i></i><i></i></span>`;

const READONLY_CONTROL_IDS = new Set([
  "chk-trace-on",
  "btn-trace-clear",
  "btn-trace-copy",
  "btn-copy-udev-rule",
  "btn-copy-udev-cmd",
  "backup-search-input",
  "backup-search-clear",
  "backup-source-select",
  "backup-pagesize-select",
  "chk-backup-device-only",
  "changes-search-input",
  "changes-search-clear",
  "changes-pagesize-select",
  "btn-goto-changes",
  "btn-goto-backups",
  "btn-goto-global",
]);

function syncBusyUi() {
  const shell = $("#app");
  if (shell) {
    shell.classList.toggle("is-busy", state.busy);
    shell.setAttribute("aria-busy", state.busy ? "true" : "false");
  }

  // Lock or restore updating controls cleanly without clobbering pre-existing disabled states
  const scopes = [
    $("#topbar-profile-bar"),
    $("#sidebar-profile-select-wrap"),
    $("#autosave-controls"),
    $("#dirty-controls"),
    $("#tab-panel"),
    $("#banner-area"),
    $("#dev-sim-host"),
  ].filter(Boolean);

  if (state.busy) {
    for (const el of [$("#btn-undo"), $("#btn-connect"), $("#btn-disconnect")]) {
      if (el && !el.disabled) {
        el.dataset.busyLocked = "1";
        el.disabled = true;
      }
    }
    for (const scope of scopes) {
      for (const el of $$("button, input, select", scope)) {
        if (
          el.classList.contains("help-icon") ||
          el.classList.contains("info-tip") ||
          el.classList.contains("page-btn") ||
          READONLY_CONTROL_IDS.has(el.id) ||
          el.dataset.downloadBackup ||
          el.dataset.exportSlot
        ) {
          continue;
        }
        if (!el.disabled) {
          el.dataset.busyLocked = "1";
          el.disabled = true;
        }
      }
    }
  } else {
    for (const el of $$("[data-busy-locked]")) {
      el.disabled = false;
      delete el.dataset.busyLocked;
    }
  }

  renderSaveStatusPill();
}

function setBusy(busy, label = "Saving…") {
  state.busy = Boolean(busy);
  state.busyLabel = state.busy ? label : "";
  syncBusyUi();
}

function renderSaveStatusPill() {
  const pill = $("#save-status-pill");
  if (!pill) return;
  if (!state.connected) {
    pill.hidden = true;
    pill.removeAttribute("title");
    return;
  }
  if (state.resumingOp) {
    pill.hidden = false;
    pill.className = "save-status-pill is-saving";
    pill.title = `Automatically resuming: ${state.resumingOp.label}`;
    pill.innerHTML = `${ACTIVITY_BARS_HTML}<span>Resuming…</span>`;
  } else if (state.busy || state.saveStatus === "saving") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saving";
    pill.removeAttribute("title");
    pill.innerHTML = `${ACTIVITY_BARS_HTML}<span>${esc(state.busyLabel || "Saving…")}</span>`;
  } else if (state.linkLost && state.interruptedOps.length > 0) {
    const hasInterrupted = state.interruptedOps.some((o) => o.phase === "interrupted");
    pill.hidden = false;
    pill.className = "save-status-pill is-pending";
    pill.title = state.interruptedOps.map((o) => o.label).join(" · ");
    pill.textContent = hasInterrupted ? "Interrupted · Waiting" : "Queued · Offline";
  } else if (state.saveStatus === "pending" && state.autoSave && !state.usingRom) {
    pill.hidden = false;
    pill.className = "save-status-pill is-pending";
    pill.removeAttribute("title");
    pill.textContent = state.isDraggingDpi ? "Release to save…" : "Pending save…";
  } else if (state.saveStatus === "saved") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saved";
    pill.removeAttribute("title");
    pill.textContent = state.savedLabel || "✓ Saved to mouse";
  } else if (state.saveStatus === "error") {
    pill.hidden = false;
    pill.className = "save-status-pill is-error";
    pill.removeAttribute("title");
    pill.textContent = "Save failed";
  } else {
    pill.hidden = true;
    pill.removeAttribute("title");
  }
}

function scheduleAutoSave(delayMs = AUTO_SAVE_DEBOUNCE_MS) {
  if (!state.connected || !state.autoSave || state.usingRom || state.linkLost || state.isDraggingDpi || !hasUnsavedChanges()) {
    return;
  }
  if (state.autoSaveTimer) clearTimeout(state.autoSaveTimer);
  if (state.savedBadgeTimer) {
    clearTimeout(state.savedBadgeTimer);
    state.savedBadgeTimer = null;
  }
  state.saveStatus = "pending";
  renderSaveStatusPill();
  state.autoSaveTimer = setTimeout(() => {
    state.autoSaveTimer = null;
    if (state.connected && state.autoSave && !state.usingRom && !state.isDraggingDpi && !state.busy && hasUnsavedChanges()) {
      saveChangesToMouse({ auto: true });
    }
  }, delayMs);
}

function updateDirtyHeader({ edited = true, reason = null } = {}) {
  const dirty = hasUnsavedChanges();
  if (edited) {
    state.suppressAutoSaveOnReconnect = false;
  }
  if (edited && reason) {
    state.lastEditReason = reason;
    logAppActivity("edit", { slot: state.editingSlot, reason });
  }
  if (edited && dirty && (state.saveStatus === "saved" || state.saveStatus === "error")) {
    state.saveStatus = "idle";
    state.savedLabel = "";
  }

  const showManualControls =
    state.connected && dirty && (!state.autoSave || state.saveStatus === "error" || state.usingRom || state.suppressAutoSaveOnReconnect);
  $("#dirty-controls").hidden = !showManualControls;
  if (showManualControls) {
    const count = dirtySlots().length + (isDirectoryDirty() ? 1 : 0);
    $("#dirty-badge").textContent =
      state.saveStatus === "error"
        ? `Auto-save failed (${count} pending)`
        : `${count} pending flash ${count === 1 ? "write" : "writes"}`;
    const saveBtn = $("#btn-save");
    if (saveBtn && !state.busy) {
      saveBtn.innerHTML =
        state.saveStatus === "error"
          ? `<span class="btn-icon">↻</span> Retry Save`
          : `<span class="btn-icon">⇪</span> Save to Mouse`;
    }
  }

  if (edited && dirty && state.autoSave && !state.usingRom) {
    if (state.isDraggingDpi) {
      if (state.autoSaveTimer) {
        clearTimeout(state.autoSaveTimer);
        state.autoSaveTimer = null;
      }
      state.saveStatus = "pending";
    } else if (state.linkLost) {
      queuePendingAutoSaveWhileOffline();
    } else if (!state.busy) {
      scheduleAutoSave();
    }
  } else if (!dirty) {
    if (state.saveStatus === "pending") {
      if (state.autoSaveTimer) {
        clearTimeout(state.autoSaveTimer);
        state.autoSaveTimer = null;
      }
      state.saveStatus = "idle";
    }
    if (state.interruptedOps.some((o) => o.key === "save")) {
      removeInterruptedOpByKey("save");
    }
  }

  renderSaveStatusPill();
}

// ---------------------------------------------------------------- Connection Lifecycle

function logAppActivity(type, detail = null) {
  const now = Date.now();
  const entry = {
    ts: new Date(now).toISOString(),
    type,
    ...(detail ? { detail } : {}),
  };
  state.appActivityLog.push(entry);
  if (state.appActivityLog.length > 200) state.appActivityLog.shift();

  const rec = state.diagRecording;
  if (rec) {
    if (rec.appEvents.length < MAX_RECORDED_APP_EVENTS) {
      rec.appEvents.push({
        tMs: now - rec.startedAtMs,
        type,
        ...(detail ? { detail } : {}),
      });
    } else {
      rec.truncatedAppEvents += 1;
    }
    syncDiagRecordingUi();
  }
}

function stopDiagRecTimer() {
  if (state._diagRecTimer !== null) {
    clearInterval(state._diagRecTimer);
    state._diagRecTimer = null;
  }
}

function recordCallEntry(entry) {
  if (!entry || state._capturingDiagSnapshot) return;
  const tsMs = typeof entry.ts === "number" ? entry.ts : Date.now();
  const rollingEntry = {
    ts: new Date(tsMs).toISOString(),
    call: entry.call,
    args: entry.args ?? [],
    durationMs: entry.durationMs ?? 0,
    ok: Boolean(entry.ok),
    ...(entry.ok ? { result: entry.result ?? null } : { error: entry.error ?? null }),
  };
  state.recentCallLog.push(rollingEntry);
  if (state.recentCallLog.length > 150) state.recentCallLog.shift();

  const rec = state.diagRecording;
  if (rec) {
    if (rec.callTrace.length < MAX_RECORDED_CALLS) {
      rec.callTrace.push({
        tMs: tsMs - rec.startedAtMs,
        call: entry.call,
        args: entry.args ?? [],
        durationMs: entry.durationMs ?? 0,
        ok: Boolean(entry.ok),
        ...(entry.ok ? { result: entry.result ?? null } : { error: entry.error ?? null }),
      });
    } else {
      rec.truncatedCalls += 1;
    }
    syncDiagRecordingUi();
  }
}

function recordRuntimeError(kind, payload) {
  const now = Date.now();
  const summarized = summarizeTraceValue(payload);
  state.recentRuntimeErrors.push({
    ts: new Date(now).toISOString(),
    kind,
    detail: summarized,
  });
  if (state.recentRuntimeErrors.length > 100) state.recentRuntimeErrors.shift();

  const rec = state.diagRecording;
  if (rec) {
    if (rec.runtimeErrors.length < MAX_RECORDED_ERRORS) {
      rec.runtimeErrors.push({
        tMs: now - rec.startedAtMs,
        kind,
        detail: summarized,
      });
    } else {
      rec.truncatedErrors += 1;
    }
    syncDiagRecordingUi();
  }
}

function installRuntimeErrorHooks() {
  if (state._runtimeErrorHooksInstalled || typeof window === "undefined") return;
  state._runtimeErrorHooksInstalled = true;

  window.addEventListener("error", (ev) => {
    recordRuntimeError("window.error", {
      message: ev.message,
      filename: ev.filename,
      lineno: ev.lineno,
      colno: ev.colno,
      error: ev.error ?? null,
    });
  });

  window.addEventListener("unhandledrejection", (ev) => {
    recordRuntimeError("unhandledrejection", ev.reason ?? "Unknown rejection");
  });

  if (typeof console !== "undefined") {
    const origError = console.error?.bind(console);
    const origWarn = console.warn?.bind(console);
    if (origError) {
      console.error = (...args) => {
        recordRuntimeError("console.error", args);
        return origError(...args);
      };
    }
    if (origWarn) {
      console.warn = (...args) => {
        recordRuntimeError("console.warn", args);
        return origWarn(...args);
      };
    }
  }
}

function syncDiagRecordingUi() {
  const rec = state.diagRecording;
  const pill = $("#diag-rec-pill");
  const pillLabel = $("#diag-rec-pill-label");
  if (pill) {
    const active = Boolean(rec && state.connected);
    pill.hidden = !active;
    if (active && pillLabel) {
      pillLabel.textContent = `REC ${formatElapsedDuration(Date.now() - rec.startedAtMs)} · Stop & Save`;
    }
  }
  const stats = $("#diag-rec-stats");
  if (stats && rec) {
    const errPart = rec.runtimeErrors.length > 0 ? ` · ${rec.runtimeErrors.length} errors` : "";
    stats.textContent = `Recording ${formatElapsedDuration(Date.now() - rec.startedAtMs)} · ${rec.callTrace.length} calls · ${rec.appEvents.length} events · ${rec.hidppTrace.length} HID++ frames${errPart}`;
  }
}

function currentDiagnosticDeviceMeta() {
  const dev = state.dev;
  return {
    model: dev?.model ?? null,
    reportedName: state.name || dev?.reportedName || null,
    deviceId: dev?.deviceId ?? null,
    vendorId: dev?.transport?.hidDevice?.vendorId ?? 0x046d,
    productId: dev?.productId ?? null,
    wireless: Boolean(dev?.wireless),
    deviceIndex: dev?.index ?? null,
    protocol: dev?.protocol ?? null,
    simulated: Boolean(state.simulatedPresetId),
  };
}

function currentEnvironmentMeta() {
  return {
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
    platform: typeof navigator !== "undefined" ? navigator.platform : null,
    language: typeof navigator !== "undefined" ? navigator.language : null,
  };
}

async function captureLiveHardwareSnapshot({ fresh = true } = {}) {
  let dpiInfo = state.dpiInfo;
  let rateInfo = state.rateInfo;
  let mode = state.mode;
  let currentProfileSector = findDirectoryEntry(state.activeSlot)?.sector ?? state.activeSlot;
  let activeDpiIndex = state.activeDpiIndex;
  let battery = state.battery;
  let modeStatus = state.modeStatus;
  let sectors = buildCurrentLiveBackupDoc()?.sectors ?? {};
  let warning = null;

  if (fresh && state.dev && !state.linkLost) {
    state._capturingDiagSnapshot = true;
    try {
      const [liveDpi, liveRate, liveMode, liveProf, liveDpiIdx, liveBat, liveModeStatus, dumpDoc] = await Promise.all([
        state.dev.readDpiInfo().catch(() => null),
        state.dev.readReportRateInfo().catch(() => null),
        state.dev.getMode().catch(() => null),
        state.dev.getCurrentProfile().catch(() => null),
        state.dev.getCurrentDpiIndex().catch(() => null),
        state.dev.battery().catch(() => null),
        state.dev.readModeStatus().catch(() => null),
        state.dev.dumpBackup().catch(() => null),
      ]);
      if (liveDpi) {
        dpiInfo = liveDpi;
        state.dpiInfo = liveDpi;
      }
      if (liveRate) rateInfo = liveRate;
      if (liveMode !== null) mode = liveMode;
      if (liveProf !== null) currentProfileSector = liveProf;
      if (Number.isInteger(liveDpiIdx)) activeDpiIndex = liveDpiIdx;
      if (liveBat) battery = liveBat;
      if (liveModeStatus) {
        modeStatus = liveModeStatus;
        state.modeStatus = liveModeStatus;
      }
      if (dumpDoc?.sectors) {
        sectors = dumpDoc.sectors;
      } else {
        warning = "Could not dump all live flash sectors; included cached sector map.";
      }
    } catch (err) {
      warning = `Live read failed (${err.message}); included cached state.`;
    } finally {
      state._capturingDiagSnapshot = false;
    }
  } else if (state.linkLost) {
    warning = "Mouse was offline during capture; included cached device state and sectors.";
  }

  return buildHardwareSnapshot({
    firmware: state.firmware,
    features: state.features,
    onboardInfo: state.info,
    directory: state.directory,
    layout8071: is8071LightingDevice(),
    sectors,
    warning,
    live: {
      mode,
      usingRom: state.usingRom,
      linkLost: state.linkLost,
      currentProfile: currentProfileSector,
      activeSlot: state.activeSlot,
      editingSlot: state.editingSlot,
      activeDpiIndex,
      dpiInfo,
      rateInfo,
      battery,
      ledFeature: state.ledFeature,
      ledZones: state.ledZones,
      startupEffect8071: state.startupEffect8071,
      modeStatus,
    },
  });
}

async function startDiagnosticRecording() {
  if (!state.connected || !state.dev || state.busy || state.diagRecording) return;
  setBusy(true, "Preparing trace…");
  try {
    const beforeSnapshot = await captureLiveHardwareSnapshot({ fresh: true });
    const startedAtMs = Date.now();
    state.diagRecording = {
      startedAtMs,
      startedAtIso: new Date(startedAtMs).toISOString(),
      beforeSnapshot,
      callTrace: [],
      appEvents: [{ tMs: 0, type: "traceStarted", detail: { tab: state.activeTab } }],
      runtimeErrors: [],
      hidppTrace: [],
      truncatedCalls: 0,
      truncatedAppEvents: 0,
      truncatedErrors: 0,
      truncatedTraceFrames: 0,
    };
    stopDiagRecTimer();
    state._diagRecTimer = setInterval(syncDiagRecordingUi, 1000);
    syncDiagRecordingUi();
    toast("Diagnostic trace recording started — reproduce the issue, then click Stop & Save.", "info", 5000);
  } finally {
    setBusy(false);
    renderAll();
  }
}

async function stopDiagnosticRecording({ download = true } = {}) {
  const rec = state.diagRecording;
  if (!rec) return;
  if (!download) {
    stopDiagRecTimer();
    state.diagRecording = null;
    syncDiagRecordingUi();
    toast("Diagnostic trace discarded.", "info", 2400);
    if (state.activeTab === "diagnostics") renderDiagnosticsTab($("#tab-panel"));
    return;
  }
  if (state.busy) {
    toast("Wait for the current mouse operation to finish before stopping the trace.", "info", 3000);
    return;
  }

  stopDiagRecTimer();
  const endedAtMs = Date.now();
  const endedAtIso = new Date(endedAtMs).toISOString();
  rec.appEvents.push({ tMs: endedAtMs - rec.startedAtMs, type: "traceStopped", detail: { tab: state.activeTab } });
  // Detach active recorder before final snapshot read so snapshot reads don't flood the trace
  state.diagRecording = null;
  syncDiagRecordingUi();

  setBusy(true, "Capturing trace…");
  try {
    const afterSnapshot = await captureLiveHardwareSnapshot({ fresh: true });
    const report = buildDiagnosticReport({
      kind: "trace",
      appVersion: APP_VERSION,
      startedAt: rec.startedAtIso,
      endedAt: endedAtIso,
      durationMs: endedAtMs - rec.startedAtMs,
      environment: currentEnvironmentMeta(),
      device: currentDiagnosticDeviceMeta(),
      beforeSnapshot: rec.beforeSnapshot,
      afterSnapshot,
      callTrace: rec.callTrace,
      appEvents: rec.appEvents,
      runtimeErrors: rec.runtimeErrors,
      hidppTrace: rec.hidppTrace,
      truncatedCalls: rec.truncatedCalls,
      truncatedAppEvents: rec.truncatedAppEvents,
      truncatedErrors: rec.truncatedErrors,
      truncatedTraceFrames: rec.truncatedTraceFrames,
    });
    const filename = buildDiagnosticFilename(state.dev?.model, "trace", new Date(endedAtMs));
    downloadJson(filename, report);
    toast(
      `Downloaded ${filename} (${rec.callTrace.length} calls, ${rec.appEvents.length} events, ${rec.hidppTrace.length} HID++ frames).`,
      "success",
      5000
    );
  } finally {
    setBusy(false);
    renderAll();
  }
}

async function downloadDiagnosticSnapshotNow() {
  if (!state.connected || !state.dev || state.busy) return;
  setBusy(true, "Capturing report…");
  try {
    const now = new Date();
    const snapshot = await captureLiveHardwareSnapshot({ fresh: true });
    const recentCalls = state.recentCallLog.map((c) => ({ ...c }));
    const recentEvents = state.appActivityLog.map((ev) => ({ ...ev }));
    const recentErrors = state.recentRuntimeErrors.map((e) => ({ ...e }));
    const recentTrace = state.traceLog.map((e) => ({
      ts: new Date(e.ts).toISOString(),
      dir: e.dir,
      reportId: e.reportId ?? null,
      hex: e.hex,
    }));
    const report = buildDiagnosticReport({
      kind: "snapshot",
      appVersion: APP_VERSION,
      startedAt: now.toISOString(),
      endedAt: now.toISOString(),
      durationMs: 0,
      environment: currentEnvironmentMeta(),
      device: currentDiagnosticDeviceMeta(),
      afterSnapshot: snapshot,
      callTrace: recentCalls,
      appEvents: recentEvents,
      runtimeErrors: recentErrors,
      hidppTrace: recentTrace,
    });
    const filename = buildDiagnosticFilename(state.dev?.model, "snapshot", now);
    downloadJson(filename, report);
    toast(`Downloaded diagnostic snapshot ${filename}.`, "success", 4500);
  } finally {
    setBusy(false);
    renderAll();
  }
}

function attachTraceListener(dev) {
  if (state._unsubTrace) state._unsubTrace();
  state._unsubTrace = dev.transport.onTrace((entry) => {
    const rec = state.diagRecording;
    if (rec) {
      if (rec.hidppTrace.length < MAX_RECORDED_TRACE_FRAMES) {
        rec.hidppTrace.push({
          tMs: Date.now() - rec.startedAtMs,
          dir: entry.dir,
          reportId: entry.reportId ?? null,
          hex: entry.hex,
        });
      } else {
        rec.truncatedTraceFrames += 1;
      }
    }
    if (!state.traceEnabled) return;
    state.traceLog.push(entry);
    if (state.traceLog.length > 500) state.traceLog.shift();
    if (state.activeTab === "diagnostics") {
      appendTraceLine(entry);
    }
  });
}

function resolveSlotForSector(sector) {
  if (!state.info || !sector) return null;
  if (state.usingRom || sector >= ROM) {
    const romIdx = sector >= ROM ? sector - ROM : sector;
    if (romIdx >= 1 && romIdx <= state.info.profileCount) return romIdx;
    return null;
  }
  if (sector >= 1 && sector <= state.info.profileCount) return sector;
  if (state.directory) {
    const foundIdx = state.directory.entries.findIndex((e) => e.sector === sector);
    if (foundIdx >= 0) return foundIdx + 1;
  }
  return null;
}

function activeMouseDpiPair() {
  const activeProfile = state.profiles.get(state.activeSlot);
  if (activeProfile && Number.isInteger(state.activeDpiIndex) && state.activeDpiIndex >= 0 && state.activeDpiIndex <= 4) {
    const stageVal = activeProfile.dpi[state.activeDpiIndex];
    if (stageVal && stageVal !== 0xffff) {
      return { dpiX: stageVal, dpiY: activeProfile.effectiveDpiY(state.activeDpiIndex) };
    }
  }
  const dpiX = state.dpiInfo?.dpiX ?? null;
  const dpiY = state.dpiInfo?.dpiY ?? dpiX;
  return { dpiX, dpiY };
}

function activeMouseDpiValue() {
  return activeMouseDpiPair().dpiX;
}

function pulseElement(el) {
  if (!el) return;
  el.classList.remove("is-hw-pulse");
  void el.offsetWidth;
  el.classList.add("is-hw-pulse");
}

function renderLiveDpiPill({ pulse = false } = {}) {
  const dpiPill = $("#dpi-pill");
  if (!dpiPill) return;
  if (!state.connected) {
    dpiPill.hidden = true;
    return;
  }
  const { dpiX, dpiY } = activeMouseDpiPair();
  const stageNum =
    Number.isInteger(state.activeDpiIndex) && state.activeDpiIndex >= 0 && state.activeDpiIndex <= 4
      ? state.activeDpiIndex + 1
      : null;
  if (!dpiX && stageNum === null) {
    dpiPill.hidden = true;
    return;
  }
  dpiPill.hidden = false;
  const isSplit = Boolean(dpiX && dpiY && dpiX !== dpiY);
  const dpiText = dpiX
    ? isSplit
      ? `${dpiX.toLocaleString()}×${dpiY.toLocaleString()} DPI`
      : `${dpiX.toLocaleString()} DPI`
    : "DPI";
  const stageText = stageNum !== null ? ` · S${stageNum}` : "";
  const dpiHelp = `Live hardware sensor reading on ${slotDisplayName(state.activeSlot)}${
    stageNum !== null ? ` — active DPI stage S${stageNum} of 5` : ""
  }${
    dpiX
      ? isSplit
        ? ` (X: ${dpiX.toLocaleString()} DPI · Y: ${dpiY.toLocaleString()} DPI)`
        : ` (${dpiX.toLocaleString()} DPI)`
      : ""
  }. Updates automatically when you press DPI buttons on the mouse.`;
  dpiPill.innerHTML = `<span class="meta-pill-text"><span class="live-dot" aria-hidden="true"></span>${esc(dpiText)}${esc(stageText)}</span>${helpIcon(dpiHelp, "About live DPI indicator")}`;
  dpiPill.removeAttribute("title");
  dpiPill.removeAttribute("data-help");
  if (pulse) pulseElement(dpiPill);
}

function syncSensitivityLiveIndicators() {
  if (state.activeTab !== "sensitivity") return;
  const panel = $("#tab-panel");
  if (!panel) return;
  const isLiveProfile = state.editingSlot === state.activeSlot;

  for (const handle of $$(".dpi-handle", panel)) {
    const idx = Number(handle.dataset.stage);
    handle.classList.toggle("is-live-stage", isLiveProfile && state.activeDpiIndex === idx);
  }
  for (const el of $$("[data-link-stage], [data-link-path]", panel)) {
    const idx = Number(el.dataset.linkStage ?? el.dataset.linkPath);
    el.classList.toggle("is-live-stage", isLiveProfile && state.activeDpiIndex === idx);
  }
  for (const row of $$("[data-stage-row]", panel)) {
    const idx = Number(row.dataset.stageRow);
    const active = isLiveProfile && state.activeDpiIndex === idx;
    row.classList.toggle("is-live-stage", active);
    const badge = $(`[data-live-badge="${idx}"]`, row);
    if (badge) badge.hidden = !active;
  }
}

function isEditingTextInput() {
  const el = document.activeElement;
  if (!el || !$("#tab-panel")?.contains(el)) return false;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName === "INPUT") {
    const t = (el.type || "text").toLowerCase();
    return t !== "checkbox" && t !== "radio" && t !== "range" && t !== "button" && t !== "submit" && t !== "color";
  }
  return false;
}

async function syncLiveDeviceStatus({ followProfile = true } = {}) {
  if (!state.dev || !state.connected || state.busy) return;
  const seq = ++state._liveSyncSeq;
  try {
    const [sector, dpiIdx, bat] = await Promise.all([
      state.dev.getCurrentProfile().catch(() => null),
      state.dev.getCurrentDpiIndex().catch(() => null),
      state.dev.battery().catch(() => null),
    ]);
    if (seq !== state._liveSyncSeq || !state.connected) return;

    let profileChanged = false;
    if (sector) {
      const slot = resolveSlotForSector(sector);
      if (slot && slot !== state.activeSlot) {
        state.activeSlot = slot;
        profileChanged = true;
        if (followProfile && !isSlotDirty(state.editingSlot) && !state.recordingKey && !state.recordingMacro && !state.isDraggingDpi && !isEditingTextInput()) {
          state.editingSlot = slot;
        }
      }
    }
    if (Number.isInteger(dpiIdx) && dpiIdx >= 0 && dpiIdx <= 4) {
      state.activeDpiIndex = dpiIdx;
      const { dpiX, dpiY } = activeMouseDpiPair();
      if (dpiX && state.dpiInfo) {
        state.dpiInfo.dpiX = dpiX;
        state.dpiInfo.dpiY = dpiY ?? dpiX;
      }
    }
    if (bat) {
      state.battery = bat;
    }

    renderHeader();
    if (profileChanged) {
      updateTopbarAndMasthead({ showOfflineBackups: false, showAbout: state.activeTab === "about" });
      pulseElement($(".quick-profile-select"));
      pulseElement($("#dpi-pill"));
    }
    if (profileChanged && !state.isDraggingDpi && !isEditingTextInput()) {
      renderActiveTab();
    } else {
      syncSensitivityLiveIndicators();
    }
  } catch {
    // ignore transient wake-up sync errors
  }
}

function clearOfflineBannerTimer() {
  if (state._offlineBannerTimer !== null) {
    clearTimeout(state._offlineBannerTimer);
    state._offlineBannerTimer = null;
  }
}

function scheduleOfflineBanner() {
  if (state.offlineBannerVisible || state._offlineBannerTimer !== null) return;
  state._offlineBannerTimer = setTimeout(() => {
    state._offlineBannerTimer = null;
    if (!state.connected || !state.linkLost) return;
    state.offlineBannerVisible = true;
    sound.playChime("disconnect");
    renderBanners();
  }, OFFLINE_BANNER_DELAY_MS);
}

function removeInterruptedOpByKey(key) {
  const before = state.interruptedOps.length;
  state.interruptedOps = state.interruptedOps.filter((o) => o.key !== key);
  if (state.interruptedOps.length !== before) {
    renderBanners();
    renderSaveStatusPill();
  }
}

function clearInterruptedOps({ cancelled = false } = {}) {
  const count = state.interruptedOps.length;
  const hadSave = state.interruptedOps.some((o) => o.key === "save");
  state.interruptedOps = [];
  if (cancelled && hadSave && hasUnsavedChanges()) {
    state.suppressAutoSaveOnReconnect = true;
  }
  if (cancelled && count > 0) {
    toast(
      count === 1 ? "Cancelled pending operation." : `Cancelled ${count} pending operations.`,
      "info",
      2800
    );
  }
  renderHeader();
  renderBanners();
  updateDirtyHeader({ edited: false });
}

function upsertInterruptedOp({ key, label, phase = "interrupted", run }) {
  const idx = state.interruptedOps.findIndex((o) => o.key === key);
  const entry = {
    key,
    label,
    phase,
    interruptedAt: Date.now(),
    run,
  };
  if (idx >= 0) {
    if (state.interruptedOps[idx].phase === "interrupted") {
      entry.phase = "interrupted";
    }
    state.interruptedOps[idx] = entry;
    return { existed: true, entry };
  }
  state.interruptedOps.push(entry);
  return { existed: false, entry };
}

function requeueInterruptedOpsAtFront(ops) {
  const existingKeys = new Set(state.interruptedOps.map((o) => o.key));
  const toPrepend = [];
  for (const op of ops) {
    if (!existingKeys.has(op.key)) {
      toPrepend.push({ ...op, phase: "interrupted", interruptedAt: Date.now() });
      existingKeys.add(op.key);
    }
  }
  if (toPrepend.length > 0) {
    state.interruptedOps = [...toPrepend, ...state.interruptedOps];
  }
}

function recordInterruptedOp({ key, label, phase = "interrupted", run, silentToast = false }) {
  const wasOffline = state.linkLost;
  const { existed } = upsertInterruptedOp({ key, label, phase, run });
  if (!wasOffline) {
    setLinkLost(true, "interrupted", { silentToast: true });
  }
  if (!silentToast && !(phase === "queued" && existed)) {
    const model = state.dev?.model || "mouse";
    const msg =
      phase === "interrupted"
        ? `Operation interrupted (${label}) — will resume automatically when ${model} reconnects.`
        : `Mouse is offline — queued "${label}". Will run automatically when ${model} reconnects.`;
    toast(msg, "info", 4800);
  }
  renderHeader();
  renderBanners();
  renderSaveStatusPill();
}

function queuePendingAutoSaveWhileOffline() {
  if (!state.connected || !state.autoSave || state.usingRom || !state.linkLost || !hasUnsavedChanges()) return;
  const slotsToWrite = dirtySlots();
  const dirChanged = isDirectoryDirty();
  if (slotsToWrite.length === 0 && !dirChanged) return;
  const label = describeSavedChanges(slotsToWrite, dirChanged, state.lastEditReason);
  recordInterruptedOp({
    key: "save",
    label: `Save: ${label}`,
    phase: "queued",
    run: (opts) => saveChangesToMouse({ auto: true, ...opts }),
  });
}

async function resumeInterruptedOperations({ showBanner = false } = {}) {
  if (!state.connected || !state.dev || state.linkLost || state._resumeInFlight) return;
  if (state.interruptedOps.length === 0) return;

  state._resumeInFlight = true;
  const queue = state.interruptedOps.splice(0, state.interruptedOps.length);
  const total = queue.length;
  const completedLabels = [];
  const model = state.dev?.model || "mouse";

  toast(
    total === 1
      ? `Reconnected to ${model} — automatically resuming: ${queue[0].label}…`
      : `Reconnected to ${model} — automatically resuming ${total} operations…`,
    "info",
    4000
  );

  try {
    // Give wireless mouse MCU/flash a brief settle beat after radio link-up before writing sectors
    if (state.dev?.wireless && !state.simulatedPresetId) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (!state.connected || !state.dev) return;
      if (state.linkLost) {
        requeueInterruptedOpsAtFront(queue);
        return;
      }
    }

    for (let i = 0; i < queue.length; i++) {
      const op = queue[i];
      if (!state.connected || !state.dev) return;
      if (state.linkLost) {
        requeueInterruptedOpsAtFront(queue.slice(i));
        toast(
          `Connection lost again — "${op.label}" interrupted. Will retry automatically when ${model} reconnects.`,
          "info",
          4800
        );
        return;
      }
      state.resumingOp = { label: op.label, index: i + 1, total, showBanner };
      renderBanners();
      renderSaveStatusPill();

      let result = "failed";
      try {
        result = await op.run({ resuming: true });
      } catch (err) {
        if (isLinkOfflineError(err)) {
          setLinkLost(true, "interrupted", { silentToast: true });
          result = "offline";
        } else {
          toast(`Auto-resume failed (${op.label}): ${err.message}`, "error", 6500);
          result = "failed";
        }
      }

      if (result === "offline" || state.linkLost) {
        requeueInterruptedOpsAtFront(queue.slice(i));
        toast(
          `Connection lost again — "${op.label}" interrupted. Will retry automatically when ${model} reconnects.`,
          "info",
          4800
        );
        return;
      }
      if (result === "ok") {
        completedLabels.push(op.label);
      }
    }

    if (completedLabels.length > 0 && state.connected && !state.linkLost) {
      const summary =
        completedLabels.length === 1
          ? completedLabels[0]
          : `${completedLabels.length} operations (${completedLabels.join(", ")})`;
      toast(`Resumed & completed: ${summary}`, "success", 4200);

      state.saveStatus = "saved";
      state.savedLabel = "✓ Resumed";
      if (state.savedBadgeTimer) clearTimeout(state.savedBadgeTimer);
      state.savedBadgeTimer = setTimeout(() => {
        state.savedBadgeTimer = null;
        if (state.saveStatus === "saved") {
          state.saveStatus = "idle";
          state.savedLabel = "";
          renderSaveStatusPill();
        }
      }, 2800);
    }
  } finally {
    state.resumingOp = null;
    state._resumeInFlight = false;
    renderHeader();
    renderBanners();
    renderSaveStatusPill();
    if (state.connected && !state.linkLost) {
      syncLiveDeviceStatus();
      if (state.autoSave && !state.usingRom && hasUnsavedChanges() && !state.busy && !state.suppressAutoSaveOnReconnect) {
        scheduleAutoSave(300);
      }
    }
  }
}

function stopLinkWatchdog() {
  if (state._linkWatchdogTimer !== null) {
    clearTimeout(state._linkWatchdogTimer);
    state._linkWatchdogTimer = null;
  }
  state._linkPingInFlight = false;
  state._linkMisses = 0;
}

function setLinkLost(lost, reason = "", { silentToast = false } = {}) {
  const next = Boolean(lost);
  const changed = next !== state.linkLost;
  state.linkLost = next;
  state.linkLostReason = next ? reason : "";
  const shell = $("#app");
  if (shell) shell.classList.toggle("is-offline", next);

  if (!changed) return;
  logAppActivity("linkState", { linkLost: next, reason: reason || null });

  if (next) {
    clearAutoSaveTimers();
    if (state.saveStatus === "pending") state.saveStatus = "idle";
    state.offlineBannerVisible = false;
    clearOfflineBannerTimer();
    scheduleOfflineBanner();
    if (!silentToast) {
      toast(
        `${state.dev?.model || "Mouse"} connection lost — turn it back on or wiggle to wake. Waiting to reconnect…`,
        "info",
        4200
      );
    }
    renderHeader();
    renderBanners();
    updateDirtyHeader({ edited: false });
    scheduleLinkWatchdog(2500);
  } else {
    const hadVisibleBanner = state.offlineBannerVisible;
    clearOfflineBannerTimer();
    state.offlineBannerVisible = false;
    state._linkMisses = 0;
    if (hadVisibleBanner) {
      sound.playChime("connect");
    }
    renderHeader();
    updateDirtyHeader({ edited: false });

    if (state.interruptedOps.length > 0) {
      renderBanners();
      resumeInterruptedOperations({ showBanner: hadVisibleBanner });
    } else {
      renderBanners();
      toast(`Reconnected to ${state.dev?.model || "mouse"}!`, "success", 3200);
      syncLiveDeviceStatus();
      if (state.autoSave && !state.usingRom && hasUnsavedChanges() && !state.busy && !state.suppressAutoSaveOnReconnect) {
        scheduleAutoSave(250);
      }
    }
    scheduleLinkWatchdog(5000);
  }
}

async function checkDeviceLink({ manual = false } = {}) {
  if (!state.connected || !state.dev || state.simulatedPresetId) return true;
  if (state.busy || state.isDraggingDpi || state._linkPingInFlight || state._resumeInFlight) return !state.linkLost;
  state._linkPingInFlight = true;
  try {
    const res = await state.dev.ping({ timeout: manual ? 600 : 450, quiet: !manual });
    if (!state.connected || !state.dev) return false;
    if (res.ok) {
      state._linkMisses = 0;
      if (state.linkLost) {
        setLinkLost(false);
      } else if (manual) {
        toast(`${state.dev.model} link is active.`, "success", 2200);
      }
      return true;
    }
    const isReceiverOffline = Boolean(res.error?.receiver && (res.error.code === 0x04 || res.error.code === 0x08 || res.error.code === 0x09));
    state._linkMisses += 1;
    if (isReceiverOffline || state._linkMisses >= 2 || manual) {
      if (!state.linkLost) {
        setLinkLost(true, isReceiverOffline ? "off" : "timeout");
      } else if (manual) {
        toast("Mouse still didn't answer — make sure it's switched on and wiggle it to wake.", "info", 3800);
      }
    }
    return false;
  } finally {
    state._linkPingInFlight = false;
  }
}

function scheduleLinkWatchdog(delayMs = null) {
  if (state._linkWatchdogTimer !== null) {
    clearTimeout(state._linkWatchdogTimer);
    state._linkWatchdogTimer = null;
  }
  if (!state.connected || !state.dev || (!state.dev.wireless && !state.linkLost) || state.simulatedPresetId) return;
  const ms = delayMs ?? (state.linkLost ? 3000 : 5000);
  state._linkWatchdogTimer = setTimeout(async () => {
    state._linkWatchdogTimer = null;
    if (!state.connected || !state.dev || (!state.dev.wireless && !state.linkLost) || state.simulatedPresetId) return;
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      await checkDeviceLink({ manual: false });
    }
    scheduleLinkWatchdog();
  }, ms);
}

function applyLiveProfileSwitch(newSlot, { dpiIndex = null, skipDpiRead = false } = {}) {
  const prevEditing = state.editingSlot;
  state.activeSlot = newSlot;

  const canFollow =
    !isSlotDirty(state.editingSlot) &&
    !state.busy &&
    !state.recordingKey &&
    !state.recordingMacro &&
    !state.isDraggingDpi &&
    !isEditingTextInput();
  if (canFollow) {
    state.editingSlot = newSlot;
  }

  const nextProfile = state.profiles.get(newSlot);
  if (Number.isInteger(dpiIndex) && dpiIndex >= 0 && dpiIndex <= 4) {
    state.activeDpiIndex = dpiIndex;
  } else if (nextProfile && Number.isInteger(nextProfile.defaultDpiIndex)) {
    state.activeDpiIndex = nextProfile.defaultDpiIndex;
  }
  const { dpiX, dpiY } = activeMouseDpiPair();
  if (dpiX && state.dpiInfo) {
    state.dpiInfo.dpiX = dpiX;
    state.dpiInfo.dpiY = dpiY ?? dpiX;
  }

  renderHeader();
  updateTopbarAndMasthead({ showOfflineBackups: false, showAbout: state.activeTab === "about" });
  pulseElement($(".quick-profile-select"));
  pulseElement($("#dpi-pill"));

  if (
    (state.editingSlot !== prevEditing || state.activeTab === "profiles") &&
    !state.isDraggingDpi &&
    !isEditingTextInput()
  ) {
    renderActiveTab();
  } else {
    syncSensitivityLiveIndicators();
  }

  // Confirm exact active DPI stage from the mouse after profile switch
  if (!skipDpiRead && !state.busy && state.dev) {
    const seq = ++state._liveSyncSeq;
    state.dev
      .getCurrentDpiIndex()
      .then((idx) => {
        if (seq !== state._liveSyncSeq || !state.connected) return;
        if (Number.isInteger(idx) && idx >= 0 && idx <= 4) {
          state.activeDpiIndex = idx;
          const pair = activeMouseDpiPair();
          if (pair.dpiX && state.dpiInfo) {
            state.dpiInfo.dpiX = pair.dpiX;
            state.dpiInfo.dpiY = pair.dpiY ?? pair.dpiX;
          }
          renderLiveDpiPill();
          syncSensitivityLiveIndicators();
        }
      })
      .catch(() => {});
  }
}

function handleDeviceEvent(ev) {
  if (!state.connected || !state.dev) return;
  logAppActivity("deviceEvent", {
    type: ev.type,
    ...(ev.sector !== undefined ? { sector: ev.sector } : {}),
    ...(ev.dpiIndex !== undefined ? { dpiIndex: ev.dpiIndex } : {}),
    ...(ev.connected !== undefined ? { connected: ev.connected, reason: ev.reason } : {}),
    ...(ev.battery ? { batteryPercent: ev.battery.percent, voltageMv: ev.battery.voltageMv ?? null } : {}),
  });

  if (ev.type === "linkChanged") {
    if (!ev.connected) {
      setLinkLost(true, ev.reason || "off", { silentToast: state.busy });
    } else if (state.linkLost) {
      setLinkLost(false);
    } else {
      syncLiveDeviceStatus();
    }
    return;
  }

  // Any live HID++ 2.0 event from the mouse confirms the wireless link is back online
  if (state.linkLost) {
    setLinkLost(false);
  }

  if (ev.type === "profileChanged") {
    const newSlot = ev.sector ? resolveSlotForSector(ev.sector) : null;
    if (!newSlot) {
      syncLiveDeviceStatus({ followProfile: true });
      return;
    }
    applyLiveProfileSwitch(newSlot);
    return;
  }

  if (ev.type === "dpiIndexChanged") {
    state.activeDpiIndex = ev.dpiIndex;
    const { dpiX, dpiY } = activeMouseDpiPair();
    if (dpiX && state.dpiInfo) {
      state.dpiInfo.dpiX = dpiX;
      state.dpiInfo.dpiY = dpiY ?? dpiX;
    }
    renderLiveDpiPill({ pulse: true });
    syncSensitivityLiveIndicators();
    // Many Logitech mice emit 0x8100 Event 1 (dpiIndexChanged) when cycling onboard profiles
    // (sometimes without a non-zero Event 0). Confirm current profile just like Solaar does.
    if (!state.busy) {
      const seq = ++state._liveSyncSeq;
      state.dev
        .getCurrentProfile()
        .then((sector) => {
          if (seq !== state._liveSyncSeq || !state.connected || !sector) return;
          const resolvedSlot = resolveSlotForSector(sector);
          if (resolvedSlot && resolvedSlot !== state.activeSlot) {
            applyLiveProfileSwitch(resolvedSlot, { dpiIndex: ev.dpiIndex, skipDpiRead: true });
          }
        })
        .catch(() => {});
    }
    if (state.diagRecording && !state.busy) {
      state.dev
        .readDpiInfo()
        .then((hwDpi) => {
          state.dpiInfo = hwDpi;
          logAppActivity("hwDpiAfterStageChange", {
            dpiIndex: ev.dpiIndex,
            dpiX: hwDpi.dpiX,
            dpiY: hwDpi.dpiY,
            lod: hwDpi.lod,
          });
        })
        .catch(() => {});
    }
    return;
  }

  if (ev.type === "batteryChanged") {
    state.battery = ev.battery;
    renderHeader();
    pulseElement($("#battery-pill"));
    return;
  }

  if (ev.type === "wirelessStatus" && ev.reconnected) {
    syncLiveDeviceStatus();
  }
}

function attachDeviceEventListener(dev) {
  if (state._unsubDeviceEvents) state._unsubDeviceEvents();
  state._unsubDeviceEvents = dev.onDeviceEvent(handleDeviceEvent);
}

async function loadDeviceState(dev, { isPageLoad = false } = {}) {
  clearAutoSaveTimers();
  clearOfflineBannerTimer();
  stopLinkWatchdog();
  const tracedDev = wrapDeviceForCallTrace(dev, recordCallEntry);
  state.dev = tracedDev;
  state.connected = true;
  state.linkLost = false;
  state.linkLostReason = "";
  state.offlineBannerVisible = false;
  const shell = $("#app");
  if (shell) shell.classList.remove("is-offline");
  state.offlineBackupsOpen = false;
  if (isPageLoad) {
    stopDiagRecTimer();
    state.diagRecording = null;
    state.latestBackupDoc = null;
    state.undoStack = [];
    state.interruptedOps = [];
    state.resumingOp = null;
    state._resumeInFlight = false;
    state.suppressAutoSaveOnReconnect = false;
  }
  state.saveStatus = "idle";
  state.savedLabel = "";
  state.lastEditReason = null;
  state.traceLog = [];
  state.activeDpiIndex = null;
  state.isDraggingDpi = false;
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  attachTraceListener(dev);
  attachDeviceEventListener(dev);

  const [name, firmware, features, info, mode, dpiInfo, rateInfo, ledFeature, ledZones, battery, modeStatus] = await Promise.all([
    dev.name(),
    dev.firmware().catch(() => []),
    dev.features().catch(() => []),
    dev.onboardInfo(),
    dev.getMode().catch(() => MODE_ONBOARD),
    dev.readDpiInfo(),
    dev.readReportRateInfo(),
    dev.ledFeature().catch(() => null),
    dev.ledZones().catch(() => []),
    dev.battery().catch(() => null),
    dev.readModeStatus().catch(() => defaultModeStatus()),
  ]);

  state.name = name;
  state.firmware = firmware;
  state.features = features;
  state.info = info;
  state.mode = mode;
  state.dpiInfo = dpiInfo;
  state.rateInfo = rateInfo;
  state.ledFeature = ledFeature;
  state.ledZones = ledZones;
  state.battery = battery;
  state.modeStatus = modeStatus ?? defaultModeStatus();
  state.startupEffect8071 =
    ledFeature === FEATURES.RGB_EFFECTS
      ? await dev.readStartupEffect8071().catch(() => ({ supported: false, enabled: false }))
      : { supported: false, enabled: false };

  // Read ROM profiles first so we always have factory defaults available
  state.romProfiles = [];
  for (let r = 1; r <= Math.max(1, info.romProfileCount); r++) {
    try {
      const romBytes = await dev.readSector(ROM + r);
      state.romProfiles.push(decodeProfile(romBytes));
    } catch {
      break;
    }
  }

  // Read user directory or detect fresh ROM-only mouse
  const userDir = await dev.userDirectory();
  state.usingRom = userDir === null;
  const dir = userDir ?? (await dev.readDirectory());
  state.directory = dir ? dir.clone() : null;
  state.originalDirectoryBytes = userDir ? userDir.encode(info.sectorSize) : null;

  // Read active profile sector & active DPI stage index
  let currentSector = 1;
  try {
    currentSector = await dev.getCurrentProfile();
  } catch {
    currentSector = dir?.entries[0]?.sector ?? 1;
  }
  let currentDpiIdx = null;
  try {
    const idx = await dev.getCurrentDpiIndex();
    if (Number.isInteger(idx) && idx >= 0 && idx <= 4) {
      currentDpiIdx = idx;
    }
  } catch {
    // ignore if firmware doesn't support getCurrentDpiIndex
  }

  state.profiles = new Map();
  state.originalProfileBytes = new Map();
  state.emptySlots = new Set();
  state.splitDpiStages = new Set();

  if (state.usingRom) {
    for (let slot = 1; slot <= info.profileCount; slot++) {
      const romP = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
      if (romP) {
        const copy = decodeProfile(romP.raw);
        state.profiles.set(slot, copy);
        state.originalProfileBytes.set(slot, new Uint8Array(romP.raw));
      }
    }
    const romIdx = currentSector >= ROM ? currentSector - ROM : 1;
    state.activeSlot = Math.max(1, Math.min(info.profileCount, romIdx));
  } else {
    for (let slot = 1; slot <= info.profileCount; slot++) {
      const entry = findDirectoryEntry(slot);
      const sector = entry?.sector ?? slot;
      const raw = await dev.readSector(sector);
      state.originalProfileBytes.set(slot, new Uint8Array(raw));
      if (crcOk(raw)) {
        state.profiles.set(slot, decodeProfile(raw));
      } else {
        state.emptySlots.add(slot);
        // Display factory ROM defaults for preview until edited/activated
        const romFallback = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
        state.profiles.set(slot, romFallback ? decodeProfile(romFallback.raw) : decodeProfile(raw));
      }
    }
    state.activeSlot = resolveSlotForSector(currentSector) ?? 1;
  }

  // Read onboard macro flash pool (sectors after user profiles) and sync existing macros into library
  state.macroLibrary = loadMacroLibrary(activeBackupStorage());
  state.macroSectors = new Map();
  const pool = macroPoolRange(info, state.directory);
  for (const sec of pool.sectors) {
    try {
      const raw = await dev.readSector(sec);
      state.macroSectors.set(sec, new Uint8Array(raw));
    } catch {
      // tolerate firmware with fewer readable auxiliary sectors
    }
  }
  syncOnboardMacrosIntoLibrary();

  const pagesJustEnabled = !state._wasPagesEnabled;
  if (pagesJustEnabled) {
    state._wasPagesEnabled = true;
    if (!(isPageLoad && state._hasExplicitInitialTab)) {
      state.activeTab = "sensitivity";
      state.lastConnectedTab = "sensitivity";
    }
    state._hasExplicitInitialTab = false;
    state._pendingEnableSwipe = true;
  }

  state.editingSlot = state.activeSlot;
  state.activeDpiIndex = currentDpiIdx ?? state.profiles.get(state.activeSlot)?.defaultDpiIndex ?? 0;
  if (state.ledZones.length === 0 && state.activeTab === "lighting") {
    state.activeTab = "sensitivity";
  }
  if (!hasGlobalSettings() && state.activeTab === "global") {
    state.activeTab = "sensitivity";
  }
  if (pagesJustEnabled) {
    syncUrlParams({ push: false });
  }
  // Pick a sensible default selected button slot (sniper/G6)
  state.selectedSlot = dev.modelInfo.positions.indexOf(5);
  if (state.selectedSlot < 0) state.selectedSlot = 0;

  // Capture a full g502-hub backup once per page load (deduplicated against the latest backup for this mouse)
  if (isPageLoad) {
    await capturePageLoadBackup(dev);
  } else {
    try {
      state.latestBackupDoc = await dev.dumpBackup();
    } catch {
      // keep existing baseline doc if dump fails
    }
  }

  renderAll();
  syncDiagRecordingUi();
  logAppActivity("deviceLoaded", {
    model: dev.model,
    profileFormat: info.profileFormat,
    sectorSize: info.sectorSize,
    usingRom: state.usingRom,
    dpiFeature: dpiInfo?.featureName ?? null,
    dpiX: dpiInfo?.dpiX ?? null,
    dpiY: dpiInfo?.dpiY ?? null,
    separateY: Boolean(dpiInfo?.separateY),
    activeSlot: state.activeSlot,
    activeDpiIndex: state.activeDpiIndex,
  });
  scheduleLinkWatchdog(5000);
}

function stopWakeReconnectListener() {
  state.wakeListening = false;
  const cleanups = state._wakeCleanups.splice(0, state._wakeCleanups.length);
  if (cleanups.length === 0) return state._wakeStopPromise;
  const p = Promise.all(
    cleanups.map(async (fn) => {
      try {
        await fn();
      } catch {
        // ignore cleanup errors
      }
    })
  );
  state._wakeStopPromise = state._wakeStopPromise.then(() => p, () => p);
  return state._wakeStopPromise;
}

async function startWakeReconnectListener(hidDevices, expectedSeq) {
  await stopWakeReconnectListener();
  if (!Array.isArray(hidDevices) || hidDevices.length === 0) return;
  if (state.connected || state.connecting || expectedSeq !== state._connectSeq) return;

  let attached = 0;
  for (const hidDevice of hidDevices) {
    if (state.connected || state.connecting || expectedSeq !== state._connectSeq) break;
    try {
      const wasOpened = Boolean(hidDevice.opened);
      if (!wasOpened) {
        await hidDevice.open();
      }
      if (state.connected || state.connecting || expectedSeq !== state._connectSeq) {
        if (!wasOpened && hidDevice.opened && state.dev?.transport?.hidDevice !== hidDevice) {
          await hidDevice.close().catch(() => {});
        }
        break;
      }

      let triggered = false;
      const onWakeReport = async (ev) => {
        if (triggered) return;
        if (ev.reportId !== 0x10 && ev.reportId !== 0x11 && ev.reportId !== DJ) return;
        if (state.connected || state.connecting) return;
        triggered = true;
        await stopWakeReconnectListener();
        tryAutoConnectWebHid();
      };

      hidDevice.addEventListener("inputreport", onWakeReport);
      attached += 1;
      state._wakeCleanups.push(async () => {
        hidDevice.removeEventListener("inputreport", onWakeReport);
        if (hidDevice.opened && state.dev?.transport?.hidDevice !== hidDevice) {
          await hidDevice.close().catch(() => {});
        }
      });
    } catch {
      // ignore devices that cannot be opened passively right now
    }
  }

  if (attached > 0 && !state.connected && !state.connecting && expectedSeq === state._connectSeq) {
    state.wakeListening = true;
    syncConnectingUi();
  }
}

function cancelPendingConnection() {
  state._connectSeq += 1;
  stopWakeReconnectListener();
  if (state._connectAbort) {
    try {
      state._connectAbort.abort();
    } catch {
      // ignore
    }
    state._connectAbort = null;
  }
  if (state.connected && !state.info && state.dev) {
    const partial = state.dev;
    state.dev = null;
    state.connected = false;
    partial.close().catch(() => {});
  }
  state.connecting = null;
  state.connectingPhase = "";
  syncConnectingUi();
}

function setConnectingState(mode, phase = "") {
  state.connecting = mode;
  state.connectingPhase = phase;
  if (mode) state.autoConnectNote = null;
  syncConnectingUi();
}

function syncConnectingUi() {
  const shell = $("#app");
  if (shell) {
    shell.classList.toggle("is-connecting", Boolean(state.connecting));
  }

  const strip = $("#welcome-connect-status");
  if (strip) {
    if (state.connected) {
      strip.hidden = true;
      strip.innerHTML = "";
    } else if (state.connecting) {
      strip.hidden = false;
      strip.className = "connect-status-strip";
      const label =
        state.connectingPhase ||
        (state.connecting === "auto"
          ? "Auto-connecting to remembered mouse… (wiggle wireless mouse if asleep)"
          : "Connecting to mouse over WebHID…");
      strip.innerHTML = `
        <span class="connect-status-main">${ACTIVITY_BARS_HTML}<span>${esc(label)}</span></span>
        ${state.connecting === "auto" ? `<button type="button" class="connect-status-cancel" id="btn-cancel-autoconnect">Cancel</button>` : ""}
      `;
      const cancelBtn = $("#btn-cancel-autoconnect", strip);
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          state.autoConnectNote = null;
          cancelPendingConnection();
        };
      }
    } else if (state.wakeListening || state.autoConnectNote) {
      strip.hidden = false;
      strip.className = "connect-status-strip is-muted";
      const msg = state.wakeListening
        ? "Waiting for remembered mouse — wiggle or click it to wake and auto-connect."
        : state.autoConnectNote;
      strip.innerHTML = `
        <span class="connect-status-main">${state.wakeListening ? `<span class="wake-listen-dot" aria-hidden="true"></span>` : ""}<span>${esc(msg)}</span></span>
        <button type="button" class="connect-status-cancel" id="btn-retry-autoconnect">Try again</button>
      `;
      const retryBtn = $("#btn-retry-autoconnect", strip);
      if (retryBtn) {
        retryBtn.onclick = async () => {
          await stopWakeReconnectListener();
          state.autoConnectNote = null;
          tryAutoConnectWebHid();
        };
      }
    } else {
      strip.hidden = true;
      strip.innerHTML = "";
    }
  }

  const welcomeBtn = $("#welcome-connect");
  if (welcomeBtn) {
    if (state.connected) {
      welcomeBtn.disabled = false;
      welcomeBtn.textContent = "Return to Configuration →";
    } else if (state.connecting === "manual") {
      welcomeBtn.disabled = true;
      welcomeBtn.innerHTML = `${ACTIVITY_BARS_HTML} Connecting…`;
    } else {
      welcomeBtn.disabled = false;
      welcomeBtn.textContent = "Connect G502 via WebHID";
    }
  }

  const welcomeHints = $("#welcome-connect-hints");
  if (welcomeHints) {
    welcomeHints.hidden = state.connected;
  }

  renderHeader();
}

async function connectFirstResponding(
  hidDevices,
  { silent = false, signal = null, seq = null, deadlineMs = null, onPhase = null } = {}
) {
  let lastErr = null;
  for (let i = 0; i < hidDevices.length; i++) {
    if (signal?.aborted || (seq !== null && seq !== state._connectSeq)) {
      return null;
    }
    if (deadlineMs !== null && Date.now() >= deadlineMs) {
      break;
    }
    const hidDevice = hidDevices[i];
    const probeTimeout =
      deadlineMs !== null ? Math.max(120, Math.min(350, deadlineMs - Date.now())) : 350;
    try {
      const dev = await G502Device.connect(hidDevice, { probeTimeout, signal });
      if (signal?.aborted || (seq !== null && seq !== state._connectSeq)) {
        await dev.close().catch(() => {});
        return null;
      }
      if (onPhase) onPhase(`Found ${dev.model} — reading onboard profiles…`);
      await loadDeviceState(dev, { isPageLoad: true });
      sound.playChime("connect");
      return dev;
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted || (seq !== null && seq !== state._connectSeq)) {
        return null;
      }
      lastErr = err;
    }
  }
  if (!silent && lastErr) {
    throw lastErr;
  }
  return null;
}

async function connectWebHid({ includeAllLogitech = false } = {}) {
  try {
    // Keep requestWebHidDevices() synchronously inside the user gesture (no await before it)
    cancelPendingConnection();
    const hidDevices = await requestWebHidDevices({ includeAllLogitech });
    if (!hidDevices.length) return; // user cancelled chooser
    await stopWakeReconnectListener();
    const seq = ++state._connectSeq;
    const ac = new AbortController();
    state._connectAbort = ac;
    if (state.dev) await disconnectDevice(true, { switching: true });
    setConnectingState("manual", "Connecting to mouse over WebHID…");
    const dev = await connectFirstResponding(hidDevices, {
      signal: ac.signal,
      seq,
      onPhase: (msg) => {
        if (seq === state._connectSeq) setConnectingState("manual", msg);
      },
    });
    if (seq === state._connectSeq) {
      state._connectAbort = null;
      setConnectingState(null);
    }
    if (dev) {
      syncUrlParams({ push: false });
      toast(`Connected to ${dev.model} (HID++ ${dev.protocol.major}.${dev.protocol.minor})`, "success");
    } else if (!state.connected) {
      state._wasPagesEnabled = false;
    }
  } catch (err) {
    if (!state.connected) state._wasPagesEnabled = false;
    state._connectAbort = null;
    setConnectingState(null);
    toast(err.message || String(err), "error", 6500);
  }
}

async function tryAutoConnectWebHid() {
  if (!isWebHidSupported() || state.connected || state.connecting) return;
  await stopWakeReconnectListener();
  let permitted = [];
  try {
    permitted = await getPermittedWebHidDevices();
  } catch {
    return;
  }
  if (!permitted.length || state.connected || state.connecting) return;

  const seq = ++state._connectSeq;
  const ac = new AbortController();
  state._connectAbort = ac;
  let timedOut = false;
  let shouldListenForWake = false;
  const deadlineMs = Date.now() + AUTO_CONNECT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    if (seq === state._connectSeq && state.connecting === "auto") {
      timedOut = true;
      ac.abort();
    }
  }, AUTO_CONNECT_TIMEOUT_MS);

  setConnectingState("auto", "Auto-connecting to remembered mouse… (wiggle wireless mouse if asleep)");

  try {
    const dev = await connectFirstResponding(permitted, {
      silent: true,
      signal: ac.signal,
      seq,
      deadlineMs,
      onPhase: (msg) => {
        // Mouse answered — stop the probe timeout so profile reading completes cleanly
        clearTimeout(timer);
        if (seq === state._connectSeq) setConnectingState("auto", msg);
      },
    });
    if (seq !== state._connectSeq) return;
    if (dev) {
      state.autoConnectNote = null;
      syncUrlParams({ push: false });
      toast(`Auto-connected to ${dev.model} (HID++ ${dev.protocol.major}.${dev.protocol.minor})`, "success");
    } else if (timedOut || !ac.signal.aborted) {
      state.autoConnectNote = "Remembered mouse didn't answer — wiggle or click it to wake, or click Connect.";
      shouldListenForWake = true;
    }
  } catch {
    if (seq === state._connectSeq && !ac.signal.aborted) {
      state.autoConnectNote = "Remembered mouse didn't answer — wiggle or click it to wake, or click Connect.";
      shouldListenForWake = true;
    }
  } finally {
    clearTimeout(timer);
    if (seq === state._connectSeq) {
      state._connectAbort = null;
      state.connecting = null;
      state.connectingPhase = "";
      syncConnectingUi();
      if (shouldListenForWake && !state.connected) {
        startWakeReconnectListener(permitted, seq);
      }
    }
  }
}

async function disconnectDevice(silent = false, { switching = false } = {}) {
  cancelPageSwipe();
  clearAutoSaveTimers();
  clearOfflineBannerTimer();
  stopLinkWatchdog();
  stopDiagRecTimer();
  state.diagRecording = null;
  state.recentCallLog = [];
  syncDiagRecordingUi();
  state.linkLost = false;
  state.linkLostReason = "";
  state.offlineBannerVisible = false;
  state.interruptedOps = [];
  state.resumingOp = null;
  state._resumeInFlight = false;
  state.suppressAutoSaveOnReconnect = false;
  state.savedLabel = "";
  const shell = $("#app");
  if (shell) shell.classList.remove("is-offline");
  state.autoConnectNote = null;
  await stopWakeReconnectListener();
  if (state._unsubTrace) {
    state._unsubTrace();
    state._unsubTrace = null;
  }
  if (state._unsubDeviceEvents) {
    state._unsubDeviceEvents();
    state._unsubDeviceEvents = null;
  }
  if (state.dev) {
    try {
      await state.dev.close();
    } catch {
      // ignore
    }
  }
  state.dev = null;
  state.connected = false;
  if (!switching) {
    state._wasPagesEnabled = false;
    state._pendingEnableSwipe = false;
  }
  state.modeStatus = defaultModeStatus();
  state.startupEffect8071 = { supported: false, enabled: false };
  state.simulatedPresetId = null;
  state._virtualHidDevice = null;
  state.activeDpiIndex = null;
  state.isDraggingDpi = false;
  state.saveStatus = "idle";
  state.lastEditReason = null;
  state.latestBackupDoc = null;
  state.undoStack = [];
  state.selectedChangeIds.clear();
  state.lastCheckedChangeId = null;
  state.profiles.clear();
  state.originalProfileBytes.clear();
  state.emptySlots.clear();
  state.splitDpiStages.clear();
  state.macroSectors.clear();
  stopMacroRecording({ discard: true, rerender: false });
  if (!silent) toast("Disconnected from mouse.", "info");
  renderAll();
}

// ---------------------------------------------------------------- Safe Flash Write Pipeline

function formatRelativeTime(iso) {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 15) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

function formatLocalTimestamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "Unknown date";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function describeSavedChanges(slotsToWrite, dirChanged, explicitReason) {
  if (explicitReason) return explicitReason;
  const parts = [];
  if (slotsToWrite.length === 1) {
    const s = slotsToWrite[0];
    const p = state.profiles.get(s);
    const dpis = p
      ? p
          .dpiLevels()
          .map((l) => (l.dpiY !== l.dpi ? `${l.dpi}×${l.dpiY}` : String(l.dpi)))
          .join("/")
      : "";
    parts.push(`Updated ${slotDisplayName(s)}${p ? ` (${p.reportRateHz} Hz${dpis ? `, DPI ${dpis}` : ""})` : ""}`);
  } else if (slotsToWrite.length > 1) {
    parts.push(`Updated Slots ${slotsToWrite.join(", ")}`);
  }
  if (dirChanged) {
    parts.push(slotsToWrite.length ? "+ profile cycle order" : "Updated profile cycle slots");
  }
  return parts.join(" ") || "Onboard profile update";
}

function buildCurrentLiveBackupDoc() {
  if (!state.info) return null;
  const activeSector = findDirectoryEntry(state.activeSlot)?.sector ?? state.activeSlot;
  if (state.latestBackupDoc) {
    const patchMap = new Map();
    if (state.originalDirectoryBytes) patchMap.set(0x0000, state.originalDirectoryBytes);
    for (const [slot, bytes] of state.originalProfileBytes.entries()) {
      const sector = findDirectoryEntry(slot)?.sector ?? slot;
      patchMap.set(sector, bytes);
    }
    for (const [sector, bytes] of state.macroSectors.entries()) {
      patchMap.set(sector, bytes);
    }
    return buildPatchedBackupDocument(state.latestBackupDoc, {
      updatedSectors: patchMap,
      currentProfile: activeSector,
      mode: state.mode,
      name: state.name || state.dev?.model,
      firmware: state.firmware.map((e) => e.label),
    });
  }
  const sectors = {};
  if (state.originalDirectoryBytes) {
    sectors["0x0000"] = bytesToHex(state.originalDirectoryBytes);
  }
  for (const [slot, bytes] of state.originalProfileBytes.entries()) {
    const sector = findDirectoryEntry(slot)?.sector ?? slot;
    sectors["0x" + sector.toString(16).toUpperCase().padStart(4, "0")] = bytesToHex(bytes);
  }
  for (const [sector, bytes] of state.macroSectors.entries()) {
    sectors["0x" + sector.toString(16).toUpperCase().padStart(4, "0")] = bytesToHex(bytes);
  }
  return {
    created: new Date().toISOString(),
    name: state.name || state.dev?.model || "Logitech G502",
    firmware: state.firmware.map((e) => e.label),
    mode: state.mode,
    current_profile: activeSector,
    sector_size: state.info.sectorSize,
    sectors,
  };
}

function pushUndoSnapshot(label) {
  const doc = buildCurrentLiveBackupDoc();
  if (!doc) return;
  state.undoStack.push({ label: label || "Last change", backupDoc: doc });
  if (state.undoStack.length > 25) state.undoStack.shift();
  updateTabBadges();
}

async function performUndo({ resuming = false } = {}) {
  if (!state.dev || !state.connected || state.busy || state.undoStack.length === 0) return "skipped";
  const nextStep = state.undoStack[state.undoStack.length - 1];
  const opLabel = `Undo: ${nextStep.label}`;
  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: "undo",
        label: opLabel,
        phase: "queued",
        run: (opts) => performUndo(opts),
      });
    }
    return "offline";
  }

  const step = state.undoStack.pop();
  clearAutoSaveTimers();
  setBusy(true, "Undoing…");
  updateTabBadges();
  try {
    const written = await state.dev.restoreBackup(step.backupDoc);
    await loadDeviceState(state.dev, { isPageLoad: false });
    if (!resuming) {
      toast(
        written.length > 0 ? `Undid: ${step.label}` : "Mouse flash already matches previous state.",
        "info",
        2800
      );
    }
    return "ok";
  } catch (err) {
    state.undoStack.push(step);
    if (isLinkOfflineError(err)) {
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: "undo",
          label: opLabel,
          phase: "interrupted",
          run: (opts) => performUndo(opts),
        });
      }
      return "offline";
    }
    toast(`Undo failed: ${err.message}`, "error", 6000);
    return "failed";
  } finally {
    setBusy(false);
    renderAll();
  }
}

function updateLiveBackupDocWithSectors(updatedSectors) {
  if (!state.latestBackupDoc) return;
  const activeSector = findDirectoryEntry(state.activeSlot)?.sector ?? state.activeSlot;
  state.latestBackupDoc = buildPatchedBackupDocument(state.latestBackupDoc, {
    updatedSectors: updatedSectors ?? new Map(),
    currentProfile: activeSector,
    mode: state.mode,
    name: state.name || state.dev?.model,
    firmware: state.firmware.map((e) => e.label),
  });
}

async function capturePageLoadBackup(dev) {
  if (!dev || !state.info) return;
  const devKey = `${dev.deviceId || dev.model}:${state.info.sectorSize}`;
  try {
    const doc = await dev.dumpBackup();
    state.latestBackupDoc = doc;
    if (state.pageLoadBackedUpDevices.has(devKey)) return;
    state.pageLoadBackedUpDevices.add(devKey);

    const hasExisting = Boolean(
      getLatestBackupForDevice(state.savedBackups, {
        deviceId: dev.deviceId,
        sectorSize: state.info.sectorSize,
      })
    );
    const { entry, entries, deduplicated } = saveBackupEntry(
      {
        backup: doc,
        deviceId: dev.deviceId,
        deviceName: state.name || dev.model || doc.name,
        source: hasExisting ? "load" : "initial",
        name: hasExisting ? "Session Load" : "Original (Initial)",
        dedupeWithLatest: true,
      },
      activeBackupStorage()
    );
    state.savedBackups = entries;
    updateTabBadges();
    if (!deduplicated) {
      toast(
        hasExisting
          ? `Saved page-load backup (${entry.sectorCount} sectors)`
          : `Captured initial backup (${entry.sectorCount} sectors)`,
        "info",
        2800
      );
    }
  } catch (err) {
    toast(`Could not capture page-load backup: ${err.message}`, "error", 5000);
  }
}

async function initializeUserFlashFromRom({ resuming = false } = {}) {
  if (!state.dev || !state.usingRom || state.busy) return "skipped";
  const opLabel = "Initialize user flash from factory ROM";
  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: "init-rom",
        label: opLabel,
        phase: "queued",
        run: (opts) => initializeUserFlashFromRom(opts),
      });
    }
    return "offline";
  }
  setBusy(true, "Initializing flash…");
  renderBanners();
  let pushedUndo = false;
  try {
    pushUndoSnapshot(opLabel);
    pushedUndo = true;
    await state.dev.initUserProfiles();
    await loadDeviceState(state.dev, { isPageLoad: false });
    if (!resuming) {
      toast("Factory ROM profiles copied to writable user flash!", "success", 5000);
    }
    return "ok";
  } catch (err) {
    if (pushedUndo) state.undoStack.pop();
    if (isLinkOfflineError(err)) {
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: "init-rom",
          label: opLabel,
          phase: "interrupted",
          run: (opts) => initializeUserFlashFromRom(opts),
        });
      }
      return "offline";
    }
    toast(`Initialization failed: ${err.message}`, "error", 6000);
    return "failed";
  } finally {
    setBusy(false);
    renderAll();
  }
}

async function saveChangesToMouse({ auto = false, resuming = false } = {}) {
  if (!state.dev || state.busy) return "skipped";
  if (state.autoSaveTimer) {
    clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = null;
  }
  if (state.usingRom) {
    if (!auto && !resuming) toast("Initialize writable user profiles first before saving.", "error");
    return "skipped";
  }
  const slotsToWrite = dirtySlots();
  let dirChanged = isDirectoryDirty();
  if (slotsToWrite.length === 0 && !dirChanged) {
    if (!auto && !resuming) toast("No unsaved changes.", "info");
    return "skipped";
  }

  const editReason = state.lastEditReason;
  const changeLabel = describeSavedChanges(slotsToWrite, dirChanged, editReason);
  const opLabel = `Save: ${changeLabel}`;

  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: "save",
        label: opLabel,
        phase: "queued",
        run: (opts) => saveChangesToMouse({ auto: true, ...opts }),
      });
    }
    return "offline";
  }

  state.lastEditReason = null;
  state.suppressAutoSaveOnReconnect = false;
  pushUndoSnapshot(changeLabel);

  state.saveStatus = "saving";
  state.savedLabel = "";
  logAppActivity("saveStart", { auto, resuming, slots: slotsToWrite, dirChanged, label: changeLabel });
  setBusy(true, "Saving to mouse…");
  const saveBtn = $("#btn-save");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = `${ACTIVITY_BARS_HTML} Writing &amp; verifying…`;
  }

  let succeeded = false;
  let result = "failed";
  try {
    const updatedSectors = new Map();
    for (const slot of slotsToWrite) {
      let entry = findDirectoryEntry(slot);
      if (!entry) {
        entry = ensureDirectoryEntry(slot, { defaultEnabled: false });
        dirChanged = true;
      }
      const sector = entry?.sector ?? slot;
      const profile = state.profiles.get(slot);
      const encoded = profile.encode();
      await state.dev.writeProfile(sector, profile);
      state.originalProfileBytes.set(slot, encoded);
      updatedSectors.set(sector, encoded);
    }

    if (dirChanged) {
      const dirBytes = state.directory.encode(state.info.sectorSize);
      await state.dev.writeSector(0x0000, dirBytes);
      state.originalDirectoryBytes = dirBytes;
      updatedSectors.set(0x0000, dirBytes);
      // If the active slot was just disabled, move the mouse onto the first enabled slot
      let activeEntry = findDirectoryEntry(state.activeSlot);
      if (!activeEntry || !activeEntry.enabled) {
        const firstEnabled = state.directory.entries.find((e) => e.enabled);
        if (firstEnabled) {
          const fallbackSlot = resolveSlotForSector(firstEnabled.sector) ?? firstEnabled.sector;
          if (state.editingSlot === state.activeSlot) state.editingSlot = fallbackSlot;
          state.activeSlot = fallbackSlot;
          activeEntry = firstEnabled;
        }
      }
      const activeSector = activeEntry?.sector ?? state.activeSlot;
      await state.dev.setCurrentProfile(activeSector);
    }

    // Reload when the active profile OR the directory changed so firmware re-parses the new cycle table immediately
    if ((slotsToWrite.includes(state.activeSlot) || dirChanged) && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
      try {
        let idx = await state.dev.getCurrentDpiIndex();
        const activeProf = state.profiles.get(state.activeSlot);
        if (activeProf && Number.isInteger(idx) && idx >= 0 && idx <= 4) {
          const activeVal = activeProf.dpi[idx];
          if (!activeVal || activeVal === 0xffff) {
            // Safeguard: never leave firmware parked on a disabled DPI stage (which falls back to 800 DPI)
            const levels = activeProf.dpiLevels();
            const fallback = levels.some((l) => l.slot === activeProf.defaultDpiIndex)
              ? activeProf.defaultDpiIndex
              : levels[0]?.slot;
            if (Number.isInteger(fallback)) {
              await state.dev.setCurrentDpiIndex(fallback);
              idx = fallback;
            }
          }
          state.activeDpiIndex = idx;
        }
      } catch {
        // ignore
      }
      const { dpiX, dpiY } = activeMouseDpiPair();
      if (dpiX && state.dpiInfo) {
        state.dpiInfo.dpiX = dpiX;
        state.dpiInfo.dpiY = dpiY ?? dpiX;
      }
      if (state.diagRecording) {
        try {
          const hwDpi = await state.dev.readDpiInfo();
          state.dpiInfo = hwDpi;
          logAppActivity("postSaveLiveDpi", {
            dpiX: hwDpi.dpiX,
            dpiY: hwDpi.dpiY,
            defaultX: hwDpi.defaultX,
            defaultY: hwDpi.defaultY,
            lod: hwDpi.lod,
            separateY: hwDpi.separateY,
          });
        } catch {
          // ignore
        }
      }
    }

    updateLiveBackupDocWithSectors(updatedSectors);
    updateTabBadges();

    succeeded = true;
    result = "ok";
    logAppActivity("saveSuccess", { auto, resuming, slots: slotsToWrite, dirChanged });
    state.saveStatus = "saved";
    state.savedLabel = resuming ? "✓ Resumed" : "✓ Saved to mouse";
    if (state.savedBadgeTimer) clearTimeout(state.savedBadgeTimer);
    state.savedBadgeTimer = setTimeout(() => {
      state.savedBadgeTimer = null;
      if (state.saveStatus === "saved") {
        state.saveStatus = "idle";
        state.savedLabel = "";
        renderSaveStatusPill();
      }
    }, 2600);

    if (!auto && !resuming) {
      const totalSectors = slotsToWrite.length + (dirChanged ? 1 : 0);
      toast(
        `Saved ${totalSectors} ${totalSectors === 1 ? "sector" : "sectors"} to onboard flash!`,
        "success",
        3800
      );
    }
  } catch (err) {
    state.undoStack.pop();
    logAppActivity("saveError", { message: err.message, offline: isLinkOfflineError(err) });
    if (isLinkOfflineError(err)) {
      result = "offline";
      state.lastEditReason = editReason;
      state.saveStatus = "idle";
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: "save",
          label: opLabel,
          phase: "interrupted",
          run: (opts) => saveChangesToMouse({ auto: true, ...opts }),
        });
      }
    } else {
      result = "failed";
      state.saveStatus = "error";
      toast(`Save failed: ${err.message}`, "error", 7500);
    }
  } finally {
    setBusy(false);
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<span class="btn-icon">⇪</span> Save to Mouse`;
    }
    renderHeader();
    renderBanners();
    updateTabBadges();
    updateDirtyHeader({ edited: false });
    if (!isEditingTextInput() && !state.isDraggingDpi) {
      if (state.activeTab === "changes" || state.activeTab === "backups" || state.activeTab === "profiles" || !auto) {
        renderActiveTab();
      } else {
        syncSensitivityLiveIndicators();
      }
    }
    // Flush any edits made while the previous write was in flight
    if (succeeded && state.autoSave && !state.usingRom && !state.linkLost && hasUnsavedChanges()) {
      scheduleAutoSave();
    }
  }
  return result;
}

async function applySelectiveRevertItems(baselineEntry, items, { label = null, resuming = false } = {}) {
  if (!state.dev || !state.info || !baselineEntry || !items || items.length === 0 || state.busy) return "skipped";
  const liveDoc = buildCurrentLiveBackupDoc();
  if (!liveDoc) return "skipped";

  let plan;
  try {
    plan = computeSelectiveRevertSectors(baselineEntry.backup, liveDoc, items, {
      deviceId: state.dev?.deviceId ?? null,
      profileFormat: state.info?.profileFormat ?? null,
    });
  } catch (err) {
    toast(err.message, "error", 6500);
    return "failed";
  }

  if (plan.sectorsToWrite.length === 0) {
    if (!resuming) toast("Selected items already match the latest backup.", "info", 2600);
    return "skipped";
  }

  const undoLabel =
    label || (items.length === 1 ? `Revert ${items[0].description}` : `Revert ${items.length} changes`);

  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: "revert",
        label: undoLabel,
        phase: "queued",
        run: (opts) => applySelectiveRevertItems(baselineEntry, items, { label, ...opts }),
      });
    }
    return "offline";
  }

  pushUndoSnapshot(undoLabel);

  clearAutoSaveTimers();
  setBusy(true, "Reverting changes…");
  updateTabBadges();
  try {
    const activeSector = findDirectoryEntry(state.activeSlot)?.sector ?? state.activeSlot;
    let touchedActive = false;
    let wroteDir = false;

    for (const { sector, data, allowBadCrc } of plan.sectorsToWrite) {
      await state.dev.writeSector(sector, data, { allowBadCrc });
      if (sector === 0x0000) wroteDir = true;
      if (sector === activeSector) touchedActive = true;
    }

    if (wroteDir) {
      const nextDir = Directory.decode(plan.sectorsToWrite.find((s) => s.sector === 0x0000).data);
      if (nextDir) {
        const targetSec =
          nextDir.entries.find((e) => e.sector === activeSector && e.enabled)?.sector ??
          nextDir.entries.find((e) => e.enabled)?.sector ??
          1;
        await state.dev.setCurrentProfile(targetSec);
      }
      if (state.mode === MODE_ONBOARD) {
        await state.dev.reloadCurrentProfile();
      }
    } else if (touchedActive && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
    }

    for (const it of items) {
      state.selectedChangeIds.delete(it.id);
    }
    await loadDeviceState(state.dev, { isPageLoad: false });
    if (!resuming) {
      toast(
        items.length === 1
          ? `Reverted ${items[0].scopeLabel} · ${items[0].fieldLabel} → ${items[0].beforeText}`
          : `Reverted ${items.length} changes back to "${baselineEntry.name}"!`,
        "success",
        3600
      );
    }
    return "ok";
  } catch (err) {
    state.undoStack.pop();
    logAppActivity("revertError", { message: err.message, offline: isLinkOfflineError(err) });
    if (isLinkOfflineError(err)) {
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: "revert",
          label: undoLabel,
          phase: "interrupted",
          run: (opts) => applySelectiveRevertItems(baselineEntry, items, { label, ...opts }),
        });
      }
      return "offline";
    }
    toast(`Revert failed: ${err.message}`, "error", 6500);
    return "failed";
  } finally {
    setBusy(false);
    renderAll();
  }
}

function revertChanges() {
  if (!state.info) return;
  clearAutoSaveTimers();
  state.saveStatus = "idle";
  state.savedLabel = "";
  state.lastEditReason = null;
  state.suppressAutoSaveOnReconnect = false;
  removeInterruptedOpByKey("save");
  if (state.originalDirectoryBytes) {
    const dir = Directory.decode(state.originalDirectoryBytes);
    if (dir) state.directory = dir;
  }
  for (let slot = 1; slot <= state.info.profileCount; slot++) {
    const orig = state.originalProfileBytes.get(slot);
    if (!orig) continue;
    if (crcOk(orig) || state.usingRom) {
      state.profiles.set(slot, decodeProfile(orig));
    } else {
      state.emptySlots.add(slot);
      const rom = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
      state.profiles.set(slot, rom ? decodeProfile(rom.raw) : decodeProfile(orig));
    }
  }
  toast("Reverted unsaved edits.", "info");
  renderAll();
}

async function applyBackupToMouse(backupDoc, { title = "Apply Backup to Mouse", label = "backup", resuming = false } = {}) {
  if (!state.dev || !state.info || state.busy) return "skipped";
  const opLabel = `Apply backup "${label}"`;
  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: "backup-apply",
        label: opLabel,
        phase: "queued",
        run: (opts) => applyBackupToMouse(backupDoc, { title, label, ...opts }),
      });
    }
    return "offline";
  }

  clearAutoSaveTimers();
  pushUndoSnapshot(`${title}: ${label}`);
  setBusy(true, "Applying backup…");
  try {
    const written = await state.dev.restoreBackup(backupDoc);
    await loadDeviceState(state.dev, { isPageLoad: false });
    state.selectedChangeIds.clear();
    if (!resuming) {
      toast(
        written.length > 0
          ? `Applied (${written.length} ${written.length === 1 ? "sector" : "sectors"} updated & verified)!`
          : "Mouse onboard memory already matches this backup.",
        "success",
        4500
      );
    }
    return "ok";
  } catch (err) {
    state.undoStack.pop();
    logAppActivity("backupApplyError", { message: err.message, offline: isLinkOfflineError(err) });
    if (isLinkOfflineError(err)) {
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: "backup-apply",
          label: opLabel,
          phase: "interrupted",
          run: (opts) => applyBackupToMouse(backupDoc, { title, label, ...opts }),
        });
      }
      return "offline";
    }
    toast(`Apply failed: ${err.message}`, "error", 7000);
    return "failed";
  } finally {
    setBusy(false);
    renderAll();
  }
}

function confirmAndApplyBackup(backupDoc, { title = "Apply Backup to Mouse", label = "backup", confirmLabel = "Apply to Mouse" } = {}) {
  if (!state.dev || !state.info) {
    toast("Connect your mouse first to apply a backup.", "error");
    return;
  }
  let parsed;
  try {
    parsed = parseBackupDocument(backupDoc);
  } catch (err) {
    toast(`Invalid backup data: ${err.message}`, "error", 6000);
    return;
  }
  if (parsed.sectorSize !== state.info.sectorSize) {
    toast(`Sector size mismatch: backup has ${parsed.sectorSize} B, mouse has ${state.info.sectorSize} B`, "error", 6000);
    return;
  }

  const liveDoc = buildCurrentLiveBackupDoc();
  const diff = liveDoc
    ? diffBackupDocuments(liveDoc, backupDoc, {
        deviceId: state.dev.deviceId,
        positions: state.dev.modelInfo.positions,
      })
    : { changes: [], changedSectorCount: 0, isIdentical: false };

  const diffHtml = diff.isIdentical
    ? `<div class="diff-preview-box"><div class="diff-preview-same">No flash differences detected — mouse onboard memory already matches this snapshot.</div></div>`
    : diff.changes.length > 0
    ? `
      <div class="diff-preview-box">
        <div class="diff-preview-head">Changes to apply (${diff.changes.length})</div>
        <ul class="diff-preview-list">
          ${diff.changes.map((c) => `<li>${esc(c)}</li>`).join("")}
        </ul>
      </div>
    `
    : `<div class="diff-preview-box"><div class="diff-preview-same">${diff.changedSectorCount} user ${diff.changedSectorCount === 1 ? "sector" : "sectors"} differ from current mouse flash.</div></div>`;

  showModal(
    `
      <h3>${esc(title)}</h3>
      <p style="color:var(--text-1);margin:8px 0 0">
        Target: <strong>${esc(label)}</strong> · ${esc(parsed.name)} (${esc(formatLocalTimestamp(parsed.created))}).
        Only changed sectors are written, with directory <code>0x0000</code> last and CRC-16 read-back verification.
      </p>
      ${diffHtml}
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="modal-confirm">${esc(confirmLabel)}</button>
      </div>
    `,
    (dialog, close) => {
      $("#modal-cancel", dialog).onclick = close;
      $("#modal-confirm", dialog).onclick = async () => {
        $("#modal-confirm", dialog).disabled = true;
        $("#modal-confirm", dialog).innerHTML = `${ACTIVITY_BARS_HTML} Applying &amp; verifying…`;
        if (state.linkLost) {
          close();
          await applyBackupToMouse(backupDoc, { title, label });
          return;
        }
        await applyBackupToMouse(backupDoc, { title, label });
        close();
      };
    }
  );
}

async function connectSimulatedModel(presetId = state.selectedSimPresetId) {
  if (!isDevMode()) return;
  try {
    const preset = SIMULATOR_PRESETS.find((p) => p.id === presetId) ?? SIMULATOR_PRESETS[0];
    if (state.dev) await disconnectDevice(true, { switching: true });
    state.selectedSimPresetId = preset.id;
    const virtualHid = createSimulatedDevice(preset.id);
    const dev = await G502Device.connect(virtualHid);
    state.simulatedPresetId = preset.id;
    state._virtualHidDevice = virtualHid;
    await loadDeviceState(dev, { isPageLoad: true });
    sound.playChime("connect");
    toast(`Simulated ${preset.name} connected (Dev Mode)`, "info", 2600);
  } catch (err) {
    if (!state.connected) state._wasPagesEnabled = false;
    toast(`Simulator failed: ${err.message}`, "error", 5000);
  }
}

function renderDevSimBar() {
  const host = $("#dev-sim-host");
  if (!host) return;
  if (!isDevMode()) {
    host.innerHTML = "";
    return;
  }
  const activePreset = SIMULATOR_PRESETS.find((p) => p.id === (state.simulatedPresetId || state.selectedSimPresetId)) ?? SIMULATOR_PRESETS[0];
  const isSimConnected = Boolean(state.connected && state.simulatedPresetId && state._virtualHidDevice);

  host.innerHTML = `
    <div class="dev-sim-bar">
      <div class="btn-row" style="gap:10px;flex-wrap:wrap">
        <span class="dev-sim-badge">DEV MODE</span>
        <select id="dev-sim-preset" class="dev-sim-select" aria-label="Simulated G502 model">
          ${SIMULATOR_PRESETS.map(
            (p) =>
              `<option value="${esc(p.id)}" ${p.id === activePreset.id ? "selected" : ""}>${esc(p.name)} — ${esc(p.summary)}</option>`
          ).join("")}
        </select>
        <button type="button" class="btn btn-primary btn-sm" id="btn-dev-sim-connect" ${state.busy ? "disabled" : ""}>
          ${isSimConnected ? "Reload Model" : "Connect Simulated"}
        </button>
      </div>
      <div class="btn-row">
        ${
          isSimConnected
            ? `
              <button type="button" class="btn btn-ghost btn-sm" id="btn-dev-sim-dpi" title="Fire unsolicited 0x8100 DPI-stage event">
                Sim DPI+
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-dev-sim-profile" title="Fire unsolicited 0x8100 Profile-switch event">
                Sim Profile+
              </button>
            `
            : `<span class="dev-sim-note">Simulate all 7 G502 models &amp; photo overlays without hardware</span>`
        }
      </div>
    </div>
  `;

  const sel = $("#dev-sim-preset", host);
  sel.onchange = () => {
    state.selectedSimPresetId = sel.value;
    if (isSimConnected) {
      connectSimulatedModel(sel.value);
    }
  };
  $("#btn-dev-sim-connect", host).onclick = () => connectSimulatedModel(sel.value);

  const simDpiBtn = $("#btn-dev-sim-dpi", host);
  if (simDpiBtn) {
    simDpiBtn.onclick = () => {
      const vh = state._virtualHidDevice;
      const p = state.profiles.get(state.activeSlot);
      if (!vh || !p) return;
      const levels = p.dpiLevels();
      if (levels.length === 0) return;
      const curPos = levels.findIndex((l) => l.slot === state.activeDpiIndex);
      const nextSlot = levels[(curPos + 1) % levels.length].slot;
      vh.currentDpiIndex = nextSlot;
      vh.emitEvent(FEATURES.ONBOARD_PROFILES, 1, [nextSlot]);
    };
  }

  const simProfBtn = $("#btn-dev-sim-profile", host);
  if (simProfBtn) {
    simProfBtn.onclick = () => {
      const vh = state._virtualHidDevice;
      if (!vh || !state.directory) return;
      const enabled = state.directory.entries.filter((e) => e.enabled);
      if (enabled.length < 2) return;
      const curIdx = enabled.findIndex((e) => e.sector === vh.currentProfile);
      const nextSec = enabled[(curIdx + 1) % enabled.length].sector;
      vh.currentProfile = nextSec;
      const nextSlot = resolveSlotForSector(nextSec);
      const nextProf = nextSlot ? state.profiles.get(nextSlot) : null;
      if (nextProf && Number.isInteger(nextProf.defaultDpiIndex)) {
        vh.currentDpiIndex = nextProf.defaultDpiIndex;
      }
      vh.emitEvent(FEATURES.ONBOARD_PROFILES, 0, [(nextSec >> 8) & 0xff, nextSec & 0xff]);
    };
  }
}

// ---------------------------------------------------------------- Top-Level Render

function setSidebarOpen(open) {
  const sidebar = $("#sidebar");
  const backdrop = $("#sidebar-backdrop");
  if (!sidebar || !backdrop) return;
  sidebar.classList.toggle("is-open", Boolean(open));
  backdrop.hidden = !open;
}

function updateTopbarAndMasthead({ showOfflineBackups, showAbout }) {
  const crumbIndex = $("#topbar-crumb-index");
  const crumbTitle = $("#topbar-crumb-title");

  if (!state.connected) {
    if (crumbIndex) crumbIndex.textContent = showOfflineBackups ? "// 08" : "// 00";
    if (crumbTitle) crumbTitle.textContent = showOfflineBackups ? "Backups · Offline" : "About";
    return;
  }

  if (showAbout) {
    if (crumbIndex) crumbIndex.textContent = "// 00";
    if (crumbTitle) crumbTitle.textContent = "About";
    return;
  }

  const meta = TAB_META[state.activeTab] ?? TAB_META.sensitivity;
  if (crumbIndex) crumbIndex.textContent = `// ${meta.index}`;
  if (crumbTitle) crumbTitle.textContent = meta.title;

  const wm = $("#masthead-watermark");
  const eyebrow = $("#masthead-eyebrow");
  const title = $("#masthead-title");
  const glyph = $("#masthead-glyph");
  const metaHost = $("#masthead-meta");

  if (wm) wm.textContent = meta.watermark;
  if (eyebrow) eyebrow.textContent = meta.eyebrow;
  if (title) title.textContent = meta.title;
  if (glyph) glyph.textContent = meta.glyph;
  if (metaHost && state.dev) {
    const isProfileScoped = PROFILE_SCOPED_TABS.has(state.activeTab);
    const slotTxt = isProfileScoped && state.info ? slotDisplayName(state.editingSlot) : "";
    const connMode = state.dev.wireless ? "LIGHTSPEED" : "USB WIRED";
    const scopeChip = isProfileScoped
      ? slotTxt
        ? `<span class="masthead-chip">SLOT <strong>${esc(slotTxt)}</strong></span>`
        : ""
      : state.activeTab === "global"
      ? `<span class="masthead-chip is-global">SCOPE <strong>DEVICE-WIDE · NVM</strong></span>`
      : state.activeTab === "profiles" && state.info
      ? `<span class="masthead-chip is-global">SCOPE <strong>ALL ${state.info.profileCount} SLOTS</strong></span>`
      : `<span class="masthead-chip is-global">SCOPE <strong>DEVICE-WIDE</strong></span>`;
    metaHost.innerHTML = `
      <span class="masthead-chip">DEVICE <strong>${esc(state.dev.model)}</strong></span>
      <span class="masthead-chip">LINK <strong>${esc(connMode)}</strong></span>
      ${scopeChip}
    `;
  }
}

function renderAll() {
  renderDevSimBar();
  renderHeader();
  renderBanners();
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  updateTabBadges();

  const welcomeEl = $("#welcome-view");
  const offlineBackupsEl = $("#offline-backups-view");
  const workspaceEl = $("#workspace-view");
  const wantEnableSwipe = Boolean(state._pendingEnableSwipe && state.connected && state.activeTab !== "about");
  let swipeOutgoingEl = null;
  let swipeOutgoingTop = 0;
  if (wantEnableSwipe) {
    swipeOutgoingEl = !welcomeEl.hidden
      ? welcomeEl
      : !offlineBackupsEl.hidden
      ? offlineBackupsEl
      : null;
    if (swipeOutgoingEl) {
      swipeOutgoingTop = swipeOutgoingEl.offsetTop;
    }
    state._pendingEnableSwipe = false;
  }

  const showOfflineBackups = !state.connected && state.offlineBackupsOpen;
  const showAbout = state.connected ? state.activeTab === "about" : !showOfflineBackups;
  welcomeEl.hidden = !showAbout;
  offlineBackupsEl.hidden = !showOfflineBackups;
  workspaceEl.hidden = !state.connected || showAbout;

  const aboutBtn = $("#nav-btn-about");
  const configLabel = $("#sidebar-config-label");
  if (aboutBtn) {
    aboutBtn.classList.toggle("is-active", showAbout);
    aboutBtn.setAttribute("aria-current", showAbout ? "page" : "false");
  }
  if (configLabel) {
    configLabel.textContent = state.connected ? "// CONFIGURATION" : "// DEVICE MODULES (OFFLINE)";
  }

  const welcomeBtn = $("#welcome-connect");
  if (welcomeBtn) {
    if (state.connected) {
      welcomeBtn.disabled = false;
      welcomeBtn.textContent = "Return to Configuration →";
    } else if (state.connecting === "manual") {
      welcomeBtn.disabled = true;
      welcomeBtn.innerHTML = `${ACTIVITY_BARS_HTML} Connecting…`;
    } else {
      welcomeBtn.disabled = false;
      welcomeBtn.textContent = "Connect G502 via WebHID";
    }
  }
  const welcomeHints = $("#welcome-connect-hints");
  if (welcomeHints) {
    welcomeHints.hidden = state.connected;
  }

  updateTopbarAndMasthead({ showOfflineBackups, showAbout });

  const profileScopeBox = $("#sidebar-profile-scope");
  const configGroup = $("#sidebar-group-config");
  const offlineToggleRow = $("#sidebar-offline-toggle-row");
  const hideOfflineChk = $("#chk-hide-offline-nav");
  if (offlineToggleRow) offlineToggleRow.hidden = state.connected;
  if (hideOfflineChk) hideOfflineChk.checked = Boolean(state.hideOfflineNav);

  if (!state.connected) {
    const hideLocked = Boolean(state.hideOfflineNav);
    if (configGroup) configGroup.hidden = hideLocked;
    if (profileScopeBox) {
      profileScopeBox.classList.add("is-offline");
      profileScopeBox.classList.remove("is-scope-active");
    }
    for (const btn of $$(".tab-btn")) {
      const isBackups = btn.dataset.tab === "backups";
      btn.hidden = hideLocked && !isBackups;
      btn.disabled = !isBackups;
      btn.classList.toggle("is-locked", !isBackups);
      const active = isBackups && showOfflineBackups;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.title = isBackups ? "Open Offline Backups Manager" : "Connect a G502 mouse to access";
    }
    if (showOfflineBackups) {
      renderBackupsTab($("#offline-backups-panel"), { offline: true });
    } else {
      renderWelcomePreview();
    }
    return;
  }

  if (configGroup) configGroup.hidden = false;

  // Hide Lighting / Global tabs cleanly when device has none of those capabilities
  const hasLighting = state.ledZones.length > 0;
  const showGlobal = hasGlobalSettings();
  if (!showGlobal && state.activeTab === "global") {
    state.activeTab = "sensitivity";
    syncUrlParams({ push: false });
    updateTopbarAndMasthead({ showOfflineBackups, showAbout });
  }
  if (!hasLighting && state.activeTab === "lighting") {
    state.activeTab = "sensitivity";
    syncUrlParams({ push: false });
    updateTopbarAndMasthead({ showOfflineBackups, showAbout });
  }

  if (profileScopeBox) {
    profileScopeBox.classList.remove("is-offline");
    profileScopeBox.classList.toggle("is-scope-active", !showAbout && PROFILE_SCOPED_TABS.has(state.activeTab));
  }

  for (const btn of $$(".tab-btn")) {
    const isLighting = btn.dataset.tab === "lighting";
    const isGlobal = btn.dataset.tab === "global";
    btn.hidden = (isLighting && !hasLighting) || (isGlobal && !showGlobal);
    btn.disabled = false;
    btn.classList.remove("is-locked");
    btn.removeAttribute("title");
    const active = !showAbout && btn.dataset.tab === state.activeTab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }

  if (showAbout) {
    renderWelcomePreview();
    return;
  }

  renderActiveTab();

  if (wantEnableSwipe) {
    playPagesEnabledTransition(swipeOutgoingEl, swipeOutgoingTop);
  }
}

function renderHeader() {
  const pill = $("#device-status-pill");
  const label = $("#device-status-label");
  const profileBar = $("#topbar-profile-bar");
  const btnConnect = $("#btn-connect");
  const btnDisconnect = $("#btn-disconnect");
  const batPill = $("#battery-pill");
  const fwPill = $("#firmware-pill");
  const autoSaveBox = $("#autosave-controls");
  const hideOfflineChk = $("#chk-hide-offline-nav");
  if (hideOfflineChk) {
    hideOfflineChk.checked = state.hideOfflineNav;
    hideOfflineChk.onchange = () => {
      state.hideOfflineNav = hideOfflineChk.checked;
      saveUserSettings({ hideOfflineNav: state.hideOfflineNav });
      renderAll();
    };
  }

  const autoSaveChk = $("#chk-auto-save");
  const autoSaveLabel = $("#autosave-label");

  if (autoSaveChk) autoSaveChk.checked = state.autoSave;
  if (autoSaveLabel) autoSaveLabel.classList.toggle("is-default", state.autoSave);

  const statusHelp = $("#device-status-help");
  if (!state.connected || !state.info) {
    if (state.connecting) {
      pill.className = "device-pill is-connecting";
      label.innerHTML = `${ACTIVITY_BARS_HTML} ${esc(
        state.connecting === "auto" ? "Auto-connecting…" : "Connecting…"
      )}`;
    } else {
      pill.className = "device-pill is-disconnected";
      label.textContent = "No mouse connected";
    }
    pill.removeAttribute("data-help");
    if (statusHelp) {
      statusHelp.hidden = true;
      statusHelp.removeAttribute("data-help");
    }
    profileBar.hidden = true;
    const selOffline = $("#header-profile-select");
    if (selOffline) {
      selOffline.disabled = true;
      selOffline.innerHTML = `<option>No mouse connected</option>`;
    }
    const scopeBadgeOffline = $("#profile-scope-badge");
    if (scopeBadgeOffline) {
      scopeBadgeOffline.className = "profile-scope-badge";
      scopeBadgeOffline.textContent = "OFFLINE";
    }
    btnDisconnect.hidden = true;
    if (btnConnect) {
      if (state.connecting === "manual") {
        btnConnect.disabled = true;
        btnConnect.innerHTML = `${ACTIVITY_BARS_HTML} Connecting…`;
      } else {
        btnConnect.disabled = false;
        btnConnect.textContent = "Connect Mouse";
      }
      btnConnect.className = "btn btn-primary sidebar-action-btn";
    }
    if (autoSaveBox) autoSaveBox.hidden = true;
    $("#dirty-controls").hidden = true;
    renderLiveDpiPill();
    renderSaveStatusPill();
    return;
  }

  if (autoSaveBox) autoSaveBox.hidden = false;
  if (btnConnect) {
    btnConnect.textContent = "Switch Mouse";
    btnConnect.className = "btn btn-secondary sidebar-action-btn";
  }

  const connTag = state.dev.wireless ? `Wireless #${state.dev.index}` : "USB Wired";
  if (state.linkLost) {
    pill.className = "device-pill is-offline";
    pill.removeAttribute("data-help");
    if (statusHelp) {
      statusHelp.hidden = false;
      const pendingNote =
        state.interruptedOps.length > 0
          ? ` Pending auto-resume: ${state.interruptedOps.map((o) => o.label).join("; ")}.`
          : "";
      statusHelp.setAttribute(
        "data-help",
        `${state.dev.model} stopped answering over ${connTag} (turned off, asleep, or out of range). Turn the mouse on or wiggle it to reconnect automatically.${pendingNote}`
      );
    }
    label.textContent = `Connection lost · ${state.dev.model}`;
  } else {
    pill.className = "device-pill is-connected";
    pill.removeAttribute("data-help");
    if (statusHelp) {
      statusHelp.hidden = false;
      statusHelp.setAttribute(
        "data-help",
        state.dev.wireless
          ? `Connected over LIGHTSPEED wireless receiver at HID++ device slot #${state.dev.index} (receivers address paired devices at slots 1–6).`
          : "Connected directly over USB cable (HID++ corded device index 0xFF)."
      );
    }
    label.textContent = `${state.dev.model} · ${connTag}`;
  }
  profileBar.hidden = false;
  btnDisconnect.hidden = false;

  const sel = $("#header-profile-select");
  if (sel) {
    sel.disabled = false;
    sel.innerHTML = "";
    for (let s = 1; s <= state.info.profileCount; s++) {
      const opt = document.createElement("option");
      opt.value = String(s);
      const entry = findDirectoryEntry(s);
      const activeMark = s === state.activeSlot ? " ★" : "";
      const disabledMark = !state.usingRom && (!entry || !entry.enabled) ? " (off)" : "";
      const dirtyMark = isSlotDirty(s) ? " •" : "";
      opt.textContent = `${slotDisplayName(s)}${activeMark}${disabledMark}${dirtyMark}`;
      if (s === state.editingSlot) opt.selected = true;
      sel.appendChild(opt);
    }
  }
  const scopeBadge = $("#profile-scope-badge");
  if (scopeBadge) {
    const isLiveEditing = state.editingSlot === state.activeSlot;
    scopeBadge.className = `profile-scope-badge ${isLiveEditing ? "is-live" : "is-preview"}`;
    scopeBadge.textContent = isLiveEditing ? "● LIVE" : `SLOT ${state.editingSlot}`;
  }

  renderLiveDpiPill();

  if (state.battery) {
    batPill.hidden = false;
    batPill.removeAttribute("title");
    batPill.removeAttribute("data-help");
    const voltNote = state.battery.voltageMv
      ? ` (${state.battery.voltageMv.toLocaleString()} mV via 0x1001 Li-Po curve)`
      : "";
    const batHelp = `Battery level: ${state.battery.percent}% — ${state.battery.status}${voltNote}. Reported live by the mouse over HID++ battery telemetry.`;
    batPill.innerHTML = `<span class="meta-pill-text">${state.battery.charging ? "⚡" : "🔋"} ${state.battery.percent}%</span>${helpIcon(batHelp, "About battery telemetry")}`;
  } else {
    batPill.hidden = true;
    batPill.innerHTML = "";
  }

  const primaryFw = primaryFirmwareEntity(state.firmware);
  if (primaryFw) {
    fwPill.hidden = false;
    fwPill.removeAttribute("title");
    fwPill.removeAttribute("data-help");
    const populatedFw = state.firmware.filter((f) => !f.isEmpty);
    const emptyFwCount = state.firmware.length - populatedFw.length;
    const allEntities = populatedFw
      .map((f) => `• ${f.label} (${FW_PREFIX_HELP[f.prefix]?.split(" (")[0] ?? f.type}${f.active ? ", active" : ""})`)
      .join("\n");
    const emptyNote = emptyFwCount > 0 ? `\n(${emptyFwCount} unused firmware table slots omitted)` : "";
    const fwHelp = `${describeFirmwareEntity(primaryFw)}${populatedFw.length > 1 ? `\n\nFirmware entities (0x0003):\n${allEntities}${emptyNote}` : ""}`;
    fwPill.innerHTML = `<span class="meta-pill-text">${esc(primaryFw.label)}</span>${helpIcon(fwHelp, "About firmware version")}`;
  } else {
    fwPill.hidden = true;
    fwPill.innerHTML = "";
  }

  updateDirtyHeader({ edited: false });
}

function renderBanners() {
  const area = $("#banner-area");
  const items = [];

  if (state.connected && state.resumingOp?.showBanner) {
    const r = state.resumingOp;
    const stepTag = r.total > 1 ? ` (${r.index}/${r.total})` : "";
    items.push(`
      <div class="banner banner-resuming" role="status">
        <div class="banner-resuming-body">
          ${ACTIVITY_BARS_HTML}
          <div>
            <strong>Reconnected to ${esc(state.dev?.model || "Mouse")} — Automatically Resuming${stepTag}</strong>
            <div class="banner-op-detail">${esc(r.label)}</div>
          </div>
        </div>
      </div>
    `);
  } else if (state.connected && state.linkLost && state.offlineBannerVisible) {
    const ops = state.interruptedOps;
    const hasOps = ops.length > 0;
    const hasInterrupted = ops.some((o) => o.phase === "interrupted");
    const heading = hasOps
      ? hasInterrupted
        ? `Operation Interrupted — ${state.dev?.model || "Mouse"} is offline.`
        : `Connection Lost — ${ops.length === 1 ? "1 Operation Queued" : `${ops.length} Operations Queued`}.`
      : `Connection Lost — ${state.dev?.model || "Mouse"} is offline or asleep.`;
    const opListHtml = hasOps
      ? `<div class="banner-op-list">${ops
          .map(
            (o, idx) =>
              `<div class="banner-op-item"><span class="banner-op-tag">${
                o.phase === "interrupted" ? "INTERRUPTED" : "QUEUED"
              }</span><span>${ops.length > 1 ? `${idx + 1}. ` : ""}${esc(o.label)}</span></div>`
          )
          .join("")}</div>`
      : "";
    const subtext = hasOps
      ? "Turn the mouse back on or wiggle it to wake up — G502 Hub Web will reconnect and resume automatically."
      : "Turn the mouse back on or wiggle it to wake up — G502 Hub Web will reconnect automatically. Hardware writes will queue until the link returns.";

    items.push(`
      <div class="banner banner-offline" role="alert">
        <div class="banner-offline-main">
          <strong>${esc(heading)}</strong> ${esc(subtext)}
          ${opListHtml}
        </div>
        <div class="btn-row" style="flex:none">
          <button type="button" class="btn btn-primary btn-sm" data-action="check-link">
            ${hasOps ? "Reconnect &amp; Resume" : "Reconnect Now"}
          </button>
          ${
            hasOps
              ? `<button type="button" class="btn btn-secondary btn-sm" data-action="cancel-interrupted">
                  ${ops.length === 1 ? "Cancel Operation" : "Cancel Operations"}
                </button>`
              : ""
          }
          <button type="button" class="btn btn-ghost btn-sm" data-action="disconnect-offline">
            Disconnect
          </button>
        </div>
      </div>
    `);
  }

  if (state.connected && state.usingRom) {
    items.push(`
      <div class="banner banner-warn">
        <div>
          <strong>Factory ROM Profiles Active:</strong>
          This mouse's user flash directory (<code>0x0000</code>) has never been written. Initialize writable user profiles
          to copy factory ROM slots into user flash safely (writing directory <code>0x0000</code> last).
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-action="init-rom" ${state.busy ? "disabled" : ""}>
          ${state.busy ? "Initializing…" : "Initialize User Profiles"}
        </button>
      </div>
    `);
  }

  area.innerHTML = items.join("");
  const checkBtn = $('[data-action="check-link"]', area);
  if (checkBtn) checkBtn.onclick = () => checkDeviceLink({ manual: true });
  const cancelOpsBtn = $('[data-action="cancel-interrupted"]', area);
  if (cancelOpsBtn) cancelOpsBtn.onclick = () => clearInterruptedOps({ cancelled: true });
  const discBtn = $('[data-action="disconnect-offline"]', area);
  if (discBtn) discBtn.onclick = () => disconnectDevice(false);
  const initBtn = $('[data-action="init-rom"]', area);
  if (initBtn) initBtn.onclick = () => initializeUserFlashFromRom();
}

function renderWelcomePreview() {
  const host = $("#welcome-mouse-preview");
  if (!host.dataset.rendered) {
    host.innerHTML = renderMouseSvg({
      shape: "hero",
      mode: "plain",
      positions: HERO_POSITIONS,
      hasRgb: true,
      leds: [LedEffect.breathing([6, 214, 240], 4500, 100), LedEffect.breathing([6, 214, 240], 4500, 100)],
    });
    host.dataset.rendered = "1";
  }
  $("#webhid-warning").hidden = isWebHidSupported();
  $("#welcome-udev-code").textContent = generateUdevRules();
}

function renderActiveTab() {
  const panel = $("#tab-panel");
  switch (state.activeTab) {
    case "sensitivity":
      renderSensitivityTab(panel);
      break;
    case "assignments":
      renderAssignmentsTab(panel);
      break;
    case "macros":
      renderMacrosTab(panel);
      break;
    case "lighting":
      renderLightingTab(panel);
      break;
    case "profiles":
      renderProfilesTab(panel);
      break;
    case "global":
      renderGlobalTab(panel);
      break;
    case "changes":
      renderChangesTab(panel);
      break;
    case "backups":
      renderBackupsTab(panel, { offline: false });
      break;
    case "diagnostics":
      renderDiagnosticsTab(panel);
      break;
  }
  if (state.busy) syncBusyUi();
}

// ---------------------------------------------------------------- TAB 1: SENSITIVITY

function dpiToLogPercent(dpi, min, max) {
  const lo = Math.log(Math.max(1, min));
  const hi = Math.log(Math.max(min + 1, max));
  const val = Math.log(Math.min(max, Math.max(min, dpi)));
  return ((val - lo) / (hi - lo)) * 100;
}

function logPercentToDpi(pct, min, max) {
  const clamped = Math.min(100, Math.max(0, pct));
  const lo = Math.log(Math.max(1, min));
  const hi = Math.log(Math.max(min + 1, max));
  return Math.exp(lo + (clamped / 100) * (hi - lo));
}

function factoryDefaultDpiStops(min, max, segments) {
  const romStops = state.romProfiles[0]?.dpiLevels().map((l) => l.dpi) ?? [];
  const raw = romStops.length > 0 ? romStops : [400, 800, 1600, 3200, 6400];
  return [...new Set(raw.map((v) => snapDpi(v, segments)).filter((v) => v >= min && v <= max))];
}

function buildDpiVernierTicks(min, max, segments, majorTicks, defaultStops) {
  // Stepped DPI ruler aligned directly to the mouse sensor's hardware step segments:
  //   - Generates clean human stepped stops scaling with each sensor band (~10x fine HERO 2 steps,
  //     always exact multiples of the sensor's hardware step so values like 113 DPI never appear on the slider).
  //   - Every stepped stop renders as a tick mark on the rail AND acts as an exact drag detent stop!
  //   - Tiers:
  //       4 = mouse's 5 factory-default ROM DPI stops (strongest cyan + caps)
  //       3 = labeled anchor landmarks (100, 200, 400, 800, 1.6k, 3.2k, 6.4k, 12.8k, 25.6k, 44k)
  //       2 = major round stops (200, 500, 1000, 1200, 2000, 2400, 4000, 5000, 8000, 10k, 16k, 20k, 32k)
  //       1 = intermediate landmarks (150, 300, 600, 700, 900, 1400, 1800, 2800, 3600, 4400, 5600, 6000, ...)
  //       0 = every remaining stepped slider stop
  const tierMap = new Map();
  const addStop = (rawVal, tier) => {
    const val = snapDpi(rawVal, segments);
    if (val < min || val > max) return;
    const prev = tierMap.get(val);
    if (prev === undefined || tier > prev) tierMap.set(val, tier);
  };

  // Build stepped stops scaled cleanly with the sensor's hardware steps per band
  const sliderBands = [
    [100, 200, 10],
    [200, 500, 20],
    [500, 1000, 50],
    [1000, 2000, 100],
    [2000, 5000, 200],
    [5000, 6400, 200],
    [6400, 10000, 400],
    [10000, 20000, 1000],
    [20000, 32000, 1000],
    [32000, 44000, 2000],
  ];

  for (const [bandLo, bandHi, targetStep] of sliderBands) {
    const lo = Math.max(min, bandLo);
    const hi = Math.min(max, bandHi);
    if (lo > hi) continue;
    const hwStep = stepForDpi(lo, segments);
    // Always use an exact multiple of the sensor's hardware step in this band
    const effectiveStep = Math.max(hwStep, Math.ceil(targetStep / hwStep) * hwStep);
    const first = Math.ceil(lo / effectiveStep) * effectiveStep;
    for (let v = first; v <= hi; v += effectiveStep) {
      addStop(v, 0);
    }
  }

  // Tier 1: intermediate logical landmarks
  for (const v of [
    150, 300, 600, 700, 900, 1400, 1800, 2800, 3600, 4400, 4800, 5600, 6000, 7200, 8800, 9600, 12000, 14000, 18000,
    24000, 28000, 36000, 40000,
  ]) {
    addStop(v, 1);
  }

  // Tier 2: round landmark stops
  for (const v of [200, 500, 1000, 1200, 2000, 2400, 4000, 5000, 8000, 10000, 16000, 20000, 32000]) {
    addStop(v, 2);
  }

  // Tier 3: labeled anchor marks
  for (const v of majorTicks) {
    addStop(v, 3);
  }

  // Tier 4: the mouse's 5 factory-default ROM DPI stops
  for (const v of defaultStops) {
    addStop(v, 4);
  }

  // Deduplicate ultra-close stops (e.g. 12800 vs 13000 in Ludicrous mode) keeping the higher-tier stop
  const sorted = [...tierMap.entries()]
    .map(([dpi, tier]) => ({ dpi, tier, pct: dpiToLogPercent(dpi, min, max) }))
    .sort((a, b) => a.pct - b.pct);

  const kept = [];
  const minVisualGapPct = 0.52;
  for (const item of sorted) {
    const prev = kept[kept.length - 1];
    if (prev && item.pct - prev.pct < minVisualGapPct) {
      if (item.tier > prev.tier) kept[kept.length - 1] = item;
    } else {
      kept.push(item);
    }
  }
  return kept;
}

const SENSIBLE_MAX_DPI = 6400;

function renderSensitivityTab(panel) {
  const profile = currentProfile();
  const { min, max: sensorMax, segments, hasLod } = state.dpiInfo;
  const hasSeparateY = supportsSeparateDpiY();

  // Normal rail covers the sensible 100 – 6,400 DPI range; Ludicrous Mode unlocks the full sensor ceiling
  const hasLudicrousRange = sensorMax > SENSIBLE_MAX_DPI;
  const profileHasHighDpi = profile.dpiLevels().some((l) => l.dpi > SENSIBLE_MAX_DPI || l.dpiY > SENSIBLE_MAX_DPI);
  if (profileHasHighDpi && hasLudicrousRange) {
    state.ludicrousDpi = true;
  }
  const ludicrousActive = hasLudicrousRange && state.ludicrousDpi;
  const max = ludicrousActive ? sensorMax : Math.min(sensorMax, SENSIBLE_MAX_DPI);

  const anchorCandidates = ludicrousActive
    ? [100, 400, 800, 1600, 3200, 6400, 12800, 25600, 44000]
    : [100, 200, 400, 800, 1600, 3200, 6400];
  const ticks = anchorCandidates.filter((t) => t >= min && t <= max);
  if (!ticks.includes(min)) ticks.unshift(min);
  if (!ticks.includes(max)) ticks.push(max);
  const defaultStops = factoryDefaultDpiStops(min, max, segments);
  const defaultStopSet = new Set(defaultStops);
  const vernierTicks = buildDpiVernierTicks(min, max, segments, ticks, defaultStops);

  const isLiveProfile = state.editingSlot === state.activeSlot;

  // Order stage cards left-to-right to match the slider (ascending DPI, disabled stages at the right end)
  const orderedStages = profile.dpi
    .map((val, i) => {
      const enabled = val !== 0 && val !== 0xffff;
      const valY = enabled ? profile.effectiveDpiY(i) : 0;
      const splitKey = `${state.editingSlot}:${i}`;
      const isSplit = hasSeparateY && enabled && (profile.isDpiSplit(i) || state.splitDpiStages.has(splitKey));
      return { val, valY, i, enabled, isSplit };
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.enabled && b.enabled && a.val !== b.val) return a.val - b.val;
      return a.i - b.i;
    });

  const LINK_CLOSED_SVG = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true"><rect x="5.2" y="1.4" width="5.6" height="5.8" rx="2.6"/><rect x="5.2" y="8.8" width="5.6" height="5.8" rx="2.6"/><line x1="8" y1="6.1" x2="8" y2="9.9"/></svg>`;
  const LINK_BROKEN_SVG = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true"><path d="M5.2 6V3.9a2.8 2.8 0 0 1 5.6 0V6"/><path d="M5.2 10v2.1a2.8 2.8 0 0 0 5.6 0V10"/><line x1="1.8" y1="8" x2="3.8" y2="8"/><line x1="12.2" y1="8" x2="14.2" y2="8"/></svg>`;

  const buildCouplerPath = (pctX, pctY, split) => {
    const x1 = (pctX * 10).toFixed(2);
    const x2 = (pctY * 10).toFixed(2);
    if (!split) return `M ${x1} 0 L ${x1} 44`;
    return `M ${x1} 0 C ${x1} 22, ${x2} 22, ${x2} 44`;
  };

  const enabledStages = orderedStages.filter((s) => s.enabled);

  const handlesXHtml = enabledStages
    .map(({ val, valY, i, isSplit }) => {
      const pct = dpiToLogPercent(val, min, max).toFixed(2);
      const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
      const tags = [
        i === profile.defaultDpiIndex ? "★" : "",
        i === profile.shiftDpiIndex ? "⌖" : "",
      ]
        .filter(Boolean)
        .join("");
      const axisTitle = hasSeparateY
        ? isSplit
          ? `Stage ${i + 1} X: ${val} DPI (Y: ${valY} DPI — split)`
          : `Stage ${i + 1}: ${val} DPI (X & Y linked)`
        : `Stage ${i + 1}: ${val} DPI`;
      return `
        <div class="dpi-handle ${hasSeparateY ? "is-axis-x" : ""} ${isLiveStage ? "is-live-stage" : ""} ${isSplit ? "is-split-xy" : ""}" data-stage="${i}" data-axis="${hasSeparateY ? "x" : "both"}" data-tags="${esc(tags)}" style="left:${pct}%;--handle-color:${STAGE_COLORS[i]};" title="${axisTitle}${isLiveStage ? " · Active on mouse" : ""}">
          ${i + 1}
          <span class="dpi-handle-tip">${val}${tags ? " " + tags : ""}</span>
        </div>
      `;
    })
    .join("");

  const handlesYHtml = hasSeparateY
    ? enabledStages
        .map(({ val, valY, i, isSplit }) => {
          const pctY = dpiToLogPercent(valY, min, max).toFixed(2);
          const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
          const showYTip = isSplit && valY !== val;
          return `
            <div class="dpi-handle is-axis-y ${isLiveStage ? "is-live-stage" : ""} ${isSplit ? "is-split-xy" : ""}" data-stage="${i}" data-axis="y" style="left:${pctY}%;--handle-color:${STAGE_COLORS[i]};" title="Stage ${i + 1} Y: ${valY} DPI (${isSplit ? `split from X: ${val}` : "linked with X"})${isLiveStage ? " · Active on mouse" : ""}">
              ${i + 1}
              <span class="dpi-handle-tip is-bottom ${showYTip ? "is-visible" : ""}">${valY}</span>
            </div>
          `;
        })
        .join("")
    : "";

  const linkPathsHtml = hasSeparateY
    ? enabledStages
        .map(({ val, valY, i, isSplit }) => {
          const pctX = dpiToLogPercent(val, min, max);
          const pctY = dpiToLogPercent(valY, min, max);
          const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
          const d = buildCouplerPath(pctX, pctY, isSplit);
          return `<path class="dpi-link-path ${isSplit ? "is-broken" : "is-linked"} ${isLiveStage ? "is-live-stage" : ""}" data-link-path="${i}" style="--handle-color:${STAGE_COLORS[i]};" d="${d}" vector-effect="non-scaling-stroke" />`;
        })
        .join("")
    : "";

  const evalCouplerPoint = (pctX, pctY, t) => {
    const u = 1 - t;
    const x = u * u * u * pctX + 3 * u * u * t * pctX + 3 * u * t * t * pctY + t * t * t * pctY;
    const yPx = 3 * u * u * t * 22 + 3 * u * t * t * 22 + t * t * t * 44;
    return { leftPct: x, topPct: (yPx / 44) * 100 };
  };

  const linkButtonsHtml = hasSeparateY
    ? (() => {
        const placed = [];
        // Place linked stages first at t=0.5, then split stages picking the clearest point along their Bezier curve
        const orderedForLink = [
          ...enabledStages.filter((s) => !s.isSplit),
          ...enabledStages.filter((s) => s.isSplit),
        ];
        const posByStage = new Map();
        for (const s of orderedForLink) {
          const pctX = dpiToLogPercent(s.val, min, max);
          const pctY = dpiToLogPercent(s.valY, min, max);
          let chosen = { leftPct: (pctX + pctY) / 2, topPct: 50 };
          if (s.isSplit && placed.length > 0) {
            const minClearance = (pt) =>
              Math.min(
                ...placed.map((p) =>
                  Math.hypot(pt.leftPct - p.leftPct, (pt.topPct - p.topPct) * 0.08)
                )
              );
            if (minClearance(chosen) < 3.6) {
              const candidates = [0.24, 0.76, 0.34, 0.66].map((t) => evalCouplerPoint(pctX, pctY, t));
              for (const cand of candidates) {
                if (minClearance(cand) > minClearance(chosen)) chosen = cand;
              }
            }
          }
          placed.push(chosen);
          posByStage.set(s.i, chosen);
        }

        return enabledStages
          .map(({ val, valY, i, isSplit }) => {
            const pos = posByStage.get(i) ?? { leftPct: dpiToLogPercent(val, min, max), topPct: 50 };
            const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
            const label = isSplit
              ? `Stage ${i + 1} split (X: ${val} / Y: ${valY} DPI) — click to re-link Y to X`
              : `Stage ${i + 1} linked (${val} DPI) — click to unlink & split X/Y`;
            return `
              <button
                type="button"
                class="dpi-link-btn ${isSplit ? "is-broken" : "is-linked"} ${isLiveStage ? "is-live-stage" : ""}"
                data-link-stage="${i}"
                style="left:${pos.leftPct.toFixed(2)}%;top:${pos.topPct.toFixed(1)}%;--handle-color:${STAGE_COLORS[i]};"
                ${state.usingRom ? "disabled" : ""}
                title="${label}"
                aria-label="${label}"
                aria-pressed="${isSplit ? "true" : "false"}"
              >${isSplit ? LINK_BROKEN_SVG : LINK_CLOSED_SVG}</button>
            `;
          })
          .join("");
      })()
    : "";

  // Bidirectional symmetric half-heights around y=17 (center of 34px SVG):
  //   T0: 3.5 -> T1: 5.5 -> T2: 8 -> T3: 10.5 -> T4 (5 factory defaults): 14.5 + top/bottom caps
  const tierHalfLen = [3.5, 5.5, 8, 10.5, 14.5];
  const railTicksHtml = vernierTicks
    .map(({ pct, tier }) => {
      const half = tierHalfLen[tier] ?? 3.5;
      const x = `${pct.toFixed(3)}%`;
      const y1 = (17 - half).toFixed(1);
      const y2 = (17 + half).toFixed(1);
      const line = `<line class="tick-t${tier}" data-tick-pct="${pct.toFixed(3)}" x1="${x}" x2="${x}" y1="${y1}" y2="${y2}" />`;
      if (tier === 4) {
        return `${line}<circle class="tick-default-cap" cx="${x}" cy="${y1}" r="1.5" /><circle class="tick-default-cap" cx="${x}" cy="${y2}" r="1.5" />`;
      }
      return line;
    })
    .join("");

  const ticksHtml = ticks
    .map((t) => {
      const pct = dpiToLogPercent(t, min, max).toFixed(2);
      const label = t >= 1000 ? `${t / 1000}k` : String(t);
      return `<span class="dpi-tick" style="left:${pct}%">${label}</span>`;
    })
    .join("");

  const enabledCount = profile.dpiLevels().length;
  const stagesHtml = orderedStages
    .map(({ val, valY, i, enabled, isSplit }) => {
      const isDefault = profile.defaultDpiIndex === i;
      const isSniper = profile.shiftDpiIndex === i;
      const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
      const stepX = enabled ? stepForDpi(val, segments) : stepForDpi(800, segments);
      const stepY = enabled ? stepForDpi(valY, segments) : stepX;
      const stepLabel = isSplit && stepX !== stepY ? `step X:${stepX} · Y:${stepY}` : `step ${stepX} DPI`;
      const canSwitchLiveStage = enabled && isLiveProfile && state.mode === MODE_ONBOARD;
      const stageDpiDesc = hasSeparateY && valY !== val ? `X ${val} / Y ${valY} DPI` : `${val} DPI`;

      const stepperBlock = isSplit
        ? `
          <div class="dpi-axis-stack">
            <div class="dpi-axis-row">
              <span class="dpi-axis-tag is-x" title="Horizontal (X-axis) DPI">X</span>
              <div class="dpi-stepper">
                <button type="button" data-dpi-step="-1" data-axis="x" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Decrease X by ${stepX} DPI">−</button>
                <input type="number" data-dpi-input="${i}" data-axis="x" value="${val}" min="${min}" max="${sensorMax}" ${state.usingRom ? "disabled" : ""} aria-label="Stage ${i + 1} X DPI" />
                <button type="button" data-dpi-step="1" data-axis="x" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Increase X by ${stepX} DPI">+</button>
              </div>
            </div>
            <div class="dpi-axis-row">
              <span class="dpi-axis-tag is-y" title="Vertical (Y-axis) DPI">Y</span>
              <div class="dpi-stepper">
                <button type="button" data-dpi-step="-1" data-axis="y" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Decrease Y by ${stepY} DPI">−</button>
                <input type="number" data-dpi-input="${i}" data-axis="y" value="${valY}" min="${min}" max="${sensorMax}" ${state.usingRom ? "disabled" : ""} aria-label="Stage ${i + 1} Y DPI" />
                <button type="button" data-dpi-step="1" data-axis="y" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Increase Y by ${stepY} DPI">+</button>
              </div>
            </div>
          </div>
        `
        : `
          <div class="dpi-stepper">
            <button type="button" data-dpi-step="-1" data-axis="both" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Decrease by ${stepX} DPI">−</button>
            <input type="number" data-dpi-input="${i}" data-axis="both" value="${val}" min="${min}" max="${sensorMax}" ${state.usingRom ? "disabled" : ""} aria-label="Stage ${i + 1} DPI" />
            <button type="button" data-dpi-step="1" data-axis="both" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Increase by ${stepX} DPI">+</button>
          </div>
        `;

      const splitToggleHtml = hasSeparateY
        ? `
          <div class="dpi-stage-xy-toggle ${isSplit ? "is-active" : ""}">
            <span>Split X/Y</span>
            <label class="switch" title="${
              isSplit
                ? `Link X and Y DPI back together on Stage ${i + 1} (sets Y = ${val} DPI)`
                : `Set independent horizontal (X) and vertical (Y) DPI on Stage ${i + 1}`
            }">
              <input type="checkbox" data-split-xy="${i}" ${isSplit ? "checked" : ""} ${state.usingRom ? "disabled" : ""} />
              <span class="switch-slider"></span>
            </label>
          </div>
        `
        : "";

      return `
        <div class="dpi-stage-card ${enabled ? "" : "is-disabled"} ${isLiveStage ? "is-live-stage" : ""} ${isSplit ? "is-split-xy" : ""}" data-stage-row="${i}">
          <div class="dpi-stage-card-head">
            <div class="dpi-stage-id">
              <button
                type="button"
                class="stage-dot ${canSwitchLiveStage ? "is-clickable" : ""}"
                data-activate-stage="${i}"
                style="background:${enabled ? STAGE_COLORS[i] : "#334155"}"
                ${!enabled ? "disabled" : ""}
                title="${
                  canSwitchLiveStage
                    ? `Click to switch mouse to Stage ${i + 1} (${stageDpiDesc})`
                    : enabled
                    ? `Activate Slot ${state.editingSlot} on the mouse to switch DPI stages`
                    : `Stage ${i + 1} disabled`
                }"
              >${i + 1}</button>
              <span class="live-stage-pill" data-live-badge="${i}" ${isLiveStage ? "" : "hidden"}>● Active</span>
            </div>
            ${
              enabled
                ? `
                  <button
                    type="button"
                    class="dpi-stage-toggle is-disable"
                    data-toggle-stage="${i}"
                    ${state.usingRom || enabledCount <= 1 ? "disabled" : ""}
                    title="${enabledCount <= 1 ? "At least 1 DPI stage must remain enabled" : `Disable Stage ${i + 1}`}"
                  >
                    <span aria-hidden="true">✕</span> Disable
                  </button>
                `
                : `<span class="dpi-stage-off-tag">OFF</span>`
            }
          </div>
          ${
            enabled
              ? `
                ${splitToggleHtml}
                ${stepperBlock}
                <div class="dpi-stage-meta">
                  ${stepLabel}${helpIcon("Hardware sensor DPI granularity at this range. HERO 2 uses finer steps at low DPI (e.g. 5 DPI) and wider steps at very high DPI.", "About DPI step size")}
                </div>
                <div class="dpi-stage-chips">
                  <button type="button" class="chip-toggle ${isDefault ? "is-default" : ""}" data-set-default="${i}" ${state.usingRom ? "disabled" : ""} title="Default DPI stage when profile loads">
                    ★ Default
                  </button>
                  <button type="button" class="chip-toggle ${isSniper ? "is-sniper" : ""}" data-set-sniper="${i}" ${state.usingRom ? "disabled" : ""} title="DPI Shift (Sniper) target stage">
                    ⌖ Sniper
                  </button>
                </div>
              `
              : `
                <div class="dpi-stage-off-body">
                  <div class="dpi-stage-off">Stage ${i + 1} off</div>
                  <button
                    type="button"
                    class="dpi-stage-toggle is-enable"
                    data-toggle-stage="${i}"
                    ${state.usingRom ? "disabled" : ""}
                    title="Enable Stage ${i + 1}"
                  >
                    + Enable Stage
                  </button>
                </div>
              `
          }
        </div>
      `;
    })
    .join("");

  // Polling rate pills
  const rateHzList = state.rateInfo?.hzList ?? [125, 250, 500, 1000];
  const currentProfileHz = profile.reportRateHz;
  const rateButtonsHtml = rateHzList
    .map((hz) => {
      const ms = hzToIntervalMs(hz);
      const isSelected = ms !== null ? profile.reportIntervalMs === ms : false;
      const disabled = state.usingRom || ms === null;
      return `
        <button type="button" class="seg-btn ${isSelected ? "is-active" : ""}" data-rate-hz="${hz}" ${disabled ? "disabled" : ""}
          title="${ms === null ? "Sub-1ms rates are not storable in onboard profile byte 0 (1–8 ms)" : `${hz} Hz (${ms} ms)`}">
          ${hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}
        </button>
      `;
    })
    .join("");

  const piecewiseTableHtml =
    segments.length > 1
      ? `
        <details style="margin-top:14px">
          <summary style="cursor:pointer;color:var(--text-2);font-size:12px">
            View piecewise DPI step table (${segments.length} segments)
          </summary>
          <table class="data-table" style="margin-top:10px">
            <thead><tr><th>Range (DPI)</th><th>Step Increment</th></tr></thead>
            <tbody>
              ${segments
                .map(
                  (s) =>
                    `<tr><td class="mono">${s.min.toLocaleString()} – ${s.max.toLocaleString()}</td><td class="mono">${s.step} DPI</td></tr>`
                )
                .join("")}
            </tbody>
          </table>
        </details>
      `
      : "";

  const globalSensorNames = [];
  if (state.modeStatus?.hasGamingSurface) globalSensorNames.push("Gaming Surface Mode");
  if (hasLod) globalSensorNames.push("Lift-Off Distance");
  const globalSensorHintHtml =
    globalSensorNames.length > 0
      ? `
      <div class="global-redirect-row">
        <div>
          <strong>${esc(globalSensorNames.join(" & "))}</strong> — device-wide sensor settings shared across all profiles.
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-global">
          06 Global →
        </button>
      </div>
    `
      : "";

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card">
        <div class="card-head">
          <div>
            <h3>DPI Stages — ${esc(slotDisplayName(state.editingSlot))}</h3>
            <p class="card-sub">
              Logarithmic track (${min.toLocaleString()} – ${max.toLocaleString()} DPI${
                hasLudicrousRange && !ludicrousActive ? ` · sensor max ${sensorMax.toLocaleString()}` : ""
              }, piecewise snapping via <code>${esc(state.dpiInfo.featureName)}</code>${helpIcon("Logitech HID++ 2.0 sensor feature used to query valid DPI steps and apply live sensor sensitivity.", "About DPI feature")}${
                hasSeparateY
                  ? ` · independent X/Y per stage${helpIcon("Format 10 onboard flash stores separate horizontal (X at 0x03–0x0C) and vertical (Y at 0x56–0x5F) DPI per stage. Flip Split X/Y on any stage to decouple them; linked edits always keep both axes in sync.", "About independent X/Y DPI")}`
                  : ""
              }). Drag handles or edit stages below; click a stage badge on the active profile to switch to it.
            </p>
          </div>
        </div>

        <div class="dpi-track-wrap ${hasSeparateY ? "is-dual-axis" : ""}">
          <div class="dpi-track-header">
            <div class="dpi-scale-readout">
              RAIL SCALE: <strong>${min.toLocaleString()} – ${max.toLocaleString()} DPI</strong>
              ${ludicrousActive ? `<span style="color:var(--amber);margin-left:8px">// LUDICROUS</span>` : ""}
              ${
                hasSeparateY
                  ? `<span class="dpi-dual-hint">// CLICK LINK TO SPLIT X/Y</span>`
                  : ""
              }
            </div>
            ${
              hasLudicrousRange
                ? `
                  <div class="dpi-ludicrous-toggle ${ludicrousActive ? "is-active" : ""}">
                    <span>Ludicrous DPI (${sensorMax >= 1000 ? `${(sensorMax / 1000).toFixed(sensorMax % 1000 === 0 ? 0 : 1)}K` : sensorMax})</span>
                    <label class="switch" title="${
                      profileHasHighDpi
                        ? "A DPI stage in this profile exceeds 6,400 DPI — lower it first to return to the 100–6,400 scale"
                        : `Expand slider beyond 6,400 DPI up to ${sensorMax.toLocaleString()} DPI`
                    }">
                      <input type="checkbox" id="chk-ludicrous-dpi" ${ludicrousActive ? "checked" : ""} ${
                        profileHasHighDpi ? "disabled" : ""
                      } />
                      <span class="switch-slider"></span>
                    </label>
                    ${helpIcon(
                      `Normal mode focuses the slider on the sensible 100 – 6,400 DPI range for finer visual spacing. Toggle Ludicrous Mode to unlock the full sensor ceiling (${sensorMax.toLocaleString()} DPI). Slider drags click cleanly onto sensor-scaled steps; hold Shift while dragging for raw single-step hardware precision.`,
                      "About Ludicrous DPI mode"
                    )}
                  </div>
                `
                : ""
            }
          </div>
          ${
            hasSeparateY
              ? `
                <div class="dpi-dual-grid">
                  <div class="dpi-rail-axis-label is-x" title="Horizontal (X-axis) DPI rail">X</div>
                  <div class="dpi-track is-axis-x" id="dpi-track-x" data-track-axis="x">
                    <div class="dpi-track-rail is-axis-x" id="dpi-track-rail-x" data-rail-axis="x">
                      <div class="dpi-rail-glow is-axis-x" data-rail-glow="x" aria-hidden="true"></div>
                      <svg class="dpi-rail-svg is-axis-x" width="100%" height="34" aria-hidden="true">${railTicksHtml}</svg>
                      <div class="dpi-hover-cursor is-axis-x" data-hover-cursor="x" aria-hidden="true">
                        <span class="dpi-hover-tip" data-hover-tip="x"></span>
                      </div>
                      ${handlesXHtml}
                    </div>
                  </div>

                  <div class="dpi-rail-link-gutter" aria-hidden="true" title="Click any stage link to couple or decouple X & Y">
                    <span>⇄</span>
                  </div>
                  <div class="dpi-link-layer" id="dpi-link-layer">
                    <svg class="dpi-link-svg" viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden="true">${linkPathsHtml}</svg>
                    ${linkButtonsHtml}
                  </div>

                  <div class="dpi-rail-axis-label is-y" title="Vertical (Y-axis) DPI rail">Y</div>
                  <div class="dpi-track is-axis-y" id="dpi-track-y" data-track-axis="y">
                    <div class="dpi-track-rail is-axis-y" id="dpi-track-rail-y" data-rail-axis="y">
                      <div class="dpi-rail-glow is-axis-y" data-rail-glow="y" aria-hidden="true"></div>
                      <svg class="dpi-rail-svg is-axis-y" width="100%" height="34" aria-hidden="true">${railTicksHtml}</svg>
                      <div class="dpi-hover-cursor is-axis-y" data-hover-cursor="y" aria-hidden="true">
                        <span class="dpi-hover-tip is-bottom" data-hover-tip="y"></span>
                      </div>
                      ${handlesYHtml}
                    </div>
                  </div>

                  <div class="dpi-rail-ruler-spacer" aria-hidden="true"></div>
                  <div class="dpi-ticks">${ticksHtml}</div>
                </div>
              `
              : `
                <div class="dpi-track" id="dpi-track" data-track-axis="both">
                  <div class="dpi-track-rail" id="dpi-track-rail" data-rail-axis="both">
                    <div class="dpi-rail-glow" data-rail-glow="both" aria-hidden="true"></div>
                    <svg class="dpi-rail-svg" width="100%" height="34" aria-hidden="true">${railTicksHtml}</svg>
                    <div class="dpi-hover-cursor" data-hover-cursor="both" aria-hidden="true">
                      <span class="dpi-hover-tip" data-hover-tip="both"></span>
                    </div>
                    ${handlesXHtml}
                  </div>
                </div>
                <div class="dpi-ticks">${ticksHtml}</div>
              `
          }
        </div>

        <div class="dpi-stages-grid">${stagesHtml}</div>
        ${piecewiseTableHtml}
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h3>Polling Rate</h3>
              <p class="card-sub">
                Saved in profile byte 0 (${currentProfileHz} Hz / ${profile.reportIntervalMs} ms)${helpIcon("Byte 0 of each onboard profile sector stores the USB/wireless polling interval in milliseconds (1 ms = 1000 Hz, 2 ms = 500 Hz, 4 ms = 250 Hz, 8 ms = 125 Hz).", "About profile byte 0")} · Feature <code>${esc(state.rateInfo.featureName)}</code>${helpIcon("Logitech HID++ 2.0 feature used to query supported USB/LIGHTSPEED polling rates.", "About report rate feature")}
              </p>
            </div>
          </div>
          <div class="segmented">${rateButtonsHtml}</div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3>Sensor Tracking Options</h3>
              <p class="card-sub">Onboard profile tracking settings preserved byte-for-byte.</p>
            </div>
          </div>
          <div class="switch-row">
            <div>
              <strong>Angle Snapping</strong>
              <div style="font-size:12px;color:var(--text-2)">Straightens near-horizontal and near-vertical cursor motion</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="chk-angle-snap" ${profile.angleSnapping === 1 ? "checked" : ""} ${state.usingRom ? "disabled" : ""} />
              <span class="switch-slider"></span>
            </label>
          </div>
          ${globalSensorHintHtml}
        </div>
      </div>
    </div>
  `;

  // Bind Sensitivity events
  const applyDpiChange = (stageIdx, rawValue, { axis = "both", rerender = true } = {}) => {
    if (state.usingRom || state.busy) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    const snapped = snapDpi(rawValue, segments);
    let reason;
    if (hasSeparateY && axis === "y") {
      p.setStageDpi(stageIdx, p.dpi[stageIdx], snapped);
      reason = `DPI Stage ${stageIdx + 1} Y → ${snapped} DPI (X: ${p.dpi[stageIdx]}) on ${slotDisplayName(state.editingSlot)}`;
    } else if (hasSeparateY && axis === "x") {
      const keepY = p.effectiveDpiY(stageIdx);
      p.setStageDpi(stageIdx, snapped, keepY);
      reason = `DPI Stage ${stageIdx + 1} X → ${snapped} DPI (Y: ${keepY}) on ${slotDisplayName(state.editingSlot)}`;
    } else {
      p.setStageDpi(stageIdx, snapped);
      reason = `DPI Stage ${stageIdx + 1} → ${snapped} DPI on ${slotDisplayName(state.editingSlot)}`;
    }
    updateDirtyHeader({ edited: true, reason });
    if (rerender) renderSensitivityTab(panel);
  };

  // Draggable handles on log-scale rail(s) + live hover rail glow, reticle, snapped DPI tooltip, vernier wave & live X/Y linkage
  const tierBaseWidth = [0.65, 0.8, 0.95, 1.15, 1.65];

  // Stepped slider snapping during drag: locks crisply onto the nearest rail step (scaled to sensor steps).
  // Holding Shift while dragging bypasses the stepped stops for raw 1-step sensor precision.
  const resolveDraggedStep = (pct, { bypassSteps = false } = {}) => {
    if (bypassSteps || vernierTicks.length === 0) {
      const raw = logPercentToDpi(pct, min, max);
      const snapped = snapDpi(raw, segments);
      return { dpi: snapped, pct: dpiToLogPercent(snapped, min, max), tier: 0 };
    }
    let best = vernierTicks[0];
    let bestDist = Math.abs(pct - best.pct);
    for (let i = 1; i < vernierTicks.length; i++) {
      const d = Math.abs(pct - vernierTicks[i].pct);
      if (d < bestDist) {
        bestDist = d;
        best = vernierTicks[i];
      }
    }
    return best;
  };

  // Build controller for each rail ("both" on formats 1-5; "x" + "y" on format 10)
  const railControllers = new Map();
  for (const trackEl of $$(".dpi-track[data-track-axis]", panel)) {
    const axisKey = trackEl.dataset.trackAxis;
    const railEl = $(`[data-rail-axis="${axisKey}"]`, trackEl);
    const glowEl = $(`[data-rail-glow="${axisKey}"]`, railEl);
    const cursorEl = $(`[data-hover-cursor="${axisKey}"]`, railEl);
    const tipEl = $(`[data-hover-tip="${axisKey}"]`, railEl);
    const isAmber = axisKey === "y";
    const tickLines = $$(".dpi-rail-svg line[data-tick-pct]", railEl).map((el) => {
      const tierMatch = el.getAttribute("class")?.match(/tick-t(\d)/);
      const tier = tierMatch ? Number(tierMatch[1]) : 0;
      return {
        el,
        pct: Number(el.dataset.tickPct),
        baseWidth: tierBaseWidth[tier] ?? 0.65,
      };
    });
    const handleEls = $$(".dpi-handle", railEl);

    const updateRailLighting = (pct) => {
      const t = Math.min(1, Math.max(0, pct / 100));
      const intensity = 0.44 + Math.pow(t, 1.15) * 0.56;
      if (glowEl) {
        glowEl.style.setProperty("--hover-x", `${pct.toFixed(2)}%`);
        glowEl.style.setProperty("--hover-intensity", intensity.toFixed(3));
        glowEl.classList.add("is-visible");
      }
      const radiusPct = 4.8;
      for (const item of tickLines) {
        const dist = Math.abs(item.pct - pct);
        if (dist < radiusPct) {
          const factor = Math.cos((dist / radiusPct) * (Math.PI / 2));
          const scaleY = (1 + factor * 0.38).toFixed(3);
          const widthPx = (item.baseWidth + factor * 0.52).toFixed(2);
          const tickAlpha = Math.min(0.98, (0.48 + t * 0.46) * (0.65 + factor * 0.48)).toFixed(2);
          item.el.style.transform = `scaleY(${scaleY})`;
          item.el.style.strokeWidth = `${widthPx}px`;
          item.el.style.stroke = isAmber
            ? `rgba(251, 191, 36, ${tickAlpha})`
            : `rgba(74, 224, 248, ${tickAlpha})`;
        } else {
          if (item.el.style.transform) item.el.style.transform = "";
          if (item.el.style.strokeWidth) item.el.style.strokeWidth = "";
          if (item.el.style.stroke) item.el.style.stroke = "";
        }
      }
    };

    const clearHoverWave = () => {
      if (glowEl) glowEl.classList.remove("is-visible");
      if (cursorEl) cursorEl.classList.remove("is-visible");
      for (const item of tickLines) {
        if (item.el.style.transform) item.el.style.transform = "";
        if (item.el.style.strokeWidth) item.el.style.strokeWidth = "";
        if (item.el.style.stroke) item.el.style.stroke = "";
      }
    };

    if (trackEl && railEl && cursorEl && tipEl) {
      let lastHoverTickDpi = null;
      trackEl.addEventListener("pointermove", (ev) => {
        if (state.busy) {
          lastHoverTickDpi = null;
          clearHoverWave();
          return;
        }
        if (state.isDraggingDpi) return;
        const onHandle = Boolean(ev.target?.closest?.(".dpi-handle"));
        const rect = railEl.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = Math.min(100, Math.max(0, ((ev.clientX - rect.left) / rect.width) * 100));
        const { dpi: previewDpi, pct: previewPct, tier: previewTier } = resolveDraggedStep(pct, {
          bypassSteps: ev.shiftKey,
        });

        updateRailLighting(pct);

        const cursorPx = (pct / 100) * rect.width;
        const nearStage =
          onHandle ||
          handleEls.some((h) => {
            const hRect = h.getBoundingClientRect();
            const hCenter = hRect.left - rect.left + hRect.width / 2;
            return Math.abs(cursorPx - hCenter) < 48;
          });

        if (nearStage) {
          lastHoverTickDpi = null;
          cursorEl.classList.remove("is-visible");
        } else {
          if (lastHoverTickDpi !== null && previewDpi !== lastHoverTickDpi) {
            sound.playRailTick({ t: previewPct / 100, tier: previewTier, mode: "hover" });
          }
          lastHoverTickDpi = previewDpi;
          cursorEl.style.left = `${pct.toFixed(2)}%`;
          const isDef = defaultStopSet.has(previewDpi);
          const stepHere = stepForDpi(previewDpi, segments);
          const axisPrefix = hasSeparateY ? `<span class="dpi-hover-tip-axis">${axisKey.toUpperCase()}</span> ` : "";
          tipEl.innerHTML = `${axisPrefix}${previewDpi.toLocaleString()} DPI<span class="dpi-hover-tip-sub">${
            isDef ? "DEFAULT" : `±${stepHere}`
          }</span>`;
          cursorEl.classList.add("is-visible");
        }
      });

      trackEl.addEventListener("pointerleave", () => {
        lastHoverTickDpi = null;
        if (!state.isDraggingDpi) clearHoverWave();
      });
    }

    railControllers.set(axisKey, { trackEl, railEl, cursorEl, updateRailLighting, clearHoverWave });
  }

  const clearAllHoverWaves = () => {
    for (const ctrl of railControllers.values()) ctrl.clearHoverWave();
  };

  // Shared helper to toggle a stage between Linked (X=Y) and Split (independent X/Y)
  const toggleStageSplit = (stageIdx, wantSplit, { playToggleSound = false } = {}) => {
    if (state.usingRom || state.busy || !hasSeparateY) return;
    const splitKey = `${state.editingSlot}:${stageIdx}`;
    if (playToggleSound) {
      sound.playButtonClick(wantSplit ? "toggleOn" : "toggleOff");
    }
    if (wantSplit) {
      state.splitDpiStages.add(splitKey);
    } else {
      state.splitDpiStages.delete(splitKey);
      const p = currentProfile();
      if (p.isDpiSplit(stageIdx)) {
        ensureSlotSeeded(state.editingSlot);
        const xVal = p.dpi[stageIdx];
        p.setStageDpi(stageIdx, xVal, xVal);
        updateDirtyHeader({
          edited: true,
          reason: `Linked X/Y DPI on Stage ${stageIdx + 1} (${xVal} DPI) on ${slotDisplayName(state.editingSlot)}`,
        });
      }
    }
    renderSensitivityTab(panel);
  };

  // Synchronized hover highlight across X handle, Y handle, coupler curve, linkage button & stage card
  if (hasSeparateY) {
    const setStageHover = (stageIdx, on) => {
      for (const el of $$(
        `.dpi-handle[data-stage="${stageIdx}"], [data-link-stage="${stageIdx}"], [data-link-path="${stageIdx}"]`,
        panel
      )) {
        el.classList.toggle("is-stage-hover", on);
      }
    };
    for (const el of $$(".dpi-handle[data-stage], [data-link-stage], .dpi-stage-card[data-stage-row]", panel)) {
      const idx = Number(el.dataset.stage ?? el.dataset.linkStage ?? el.dataset.stageRow);
      el.addEventListener("pointerenter", () => setStageHover(idx, true));
      el.addEventListener("pointerleave", () => setStageHover(idx, false));
    }
    for (const linkBtn of $$("[data-link-stage]", panel)) {
      linkBtn.onclick = () => {
        const idx = Number(linkBtn.dataset.linkStage);
        const p = currentProfile();
        const currentlySplit = p.isDpiSplit(idx) || state.splitDpiStages.has(`${state.editingSlot}:${idx}`);
        toggleStageSplit(idx, !currentlySplit, { playToggleSound: true });
      };
    }
  }

  for (const handle of $$(".dpi-handle", panel)) {
    handle.addEventListener("pointerdown", (e) => {
      if (state.usingRom || state.busy) return;
      clearAllHoverWaves();
      e.preventDefault();
      const stageIdx = Number(handle.dataset.stage);
      const handleAxis = handle.dataset.axis || "both"; // "both" | "x" | "y"
      const activeCtrl = railControllers.get(handleAxis) ?? railControllers.get("both");
      const otherCtrl = hasSeparateY ? railControllers.get(handleAxis === "x" ? "y" : "x") : null;
      if (!activeCtrl) return;

      handle.setPointerCapture(e.pointerId);
      handle.classList.add("is-dragging");
      state.isDraggingDpi = true;

      const xHandle = hasSeparateY ? $(`.dpi-handle[data-stage="${stageIdx}"][data-axis="x"]`, panel) : handle;
      const yHandle = hasSeparateY ? $(`.dpi-handle[data-stage="${stageIdx}"][data-axis="y"]`, panel) : null;
      const xTip = xHandle ? $(".dpi-handle-tip", xHandle) : null;
      const yTip = yHandle ? $(".dpi-handle-tip", yHandle) : null;
      const xTags = xHandle?.dataset.tags ? ` ${xHandle.dataset.tags}` : "";
      const linkPath = hasSeparateY ? $(`[data-link-path="${stageIdx}"]`, panel) : null;
      const linkBtn = hasSeparateY ? $(`[data-link-stage="${stageIdx}"]`, panel) : null;

      const pNow = currentProfile();
      const stageSplit =
        hasSeparateY && (pNow.isDpiSplit(stageIdx) || state.splitDpiStages.has(`${state.editingSlot}:${stageIdx}`));
      const coupled = hasSeparateY && !stageSplit;

      const xInput =
        $(`[data-dpi-input="${stageIdx}"][data-axis="x"]`, panel) ?? $(`[data-dpi-input="${stageIdx}"]`, panel);
      const yInput = $(`[data-dpi-input="${stageIdx}"][data-axis="y"]`, panel);

      if (coupled) {
        xHandle?.classList.add("is-coupled-dragging");
        yHandle?.classList.add("is-coupled-dragging");
        linkBtn?.classList.add("is-coupled-dragging");
      } else if (hasSeparateY) {
        linkBtn?.classList.add("is-coupled-dragging");
      }

      const lockedX = pNow.dpi[stageIdx];
      const lockedY = pNow.effectiveDpiY(stageIdx);
      const lockedXPct = dpiToLogPercent(lockedX, min, max);
      const lockedYPct = dpiToLogPercent(lockedY, min, max);

      let lastSnapped = handleAxis === "y" ? lockedY : lockedX;
      let movedDuringDrag = false;
      const startPct = dpiToLogPercent(lastSnapped, min, max);
      activeCtrl.updateRailLighting(startPct);
      if (coupled && otherCtrl) otherCtrl.updateRailLighting(startPct);
      sound.playRailTick({ t: startPct / 100, tier: 2, mode: "grab" });

      const onMove = (ev) => {
        const rect = activeCtrl.railEl.getBoundingClientRect();
        const pct = Math.min(100, Math.max(0, ((ev.clientX - rect.left) / rect.width) * 100));
        const { dpi: snapped, pct: snappedPct, tier } = resolveDraggedStep(pct, { bypassSteps: ev.shiftKey });
        activeCtrl.updateRailLighting(snappedPct);
        if (coupled && otherCtrl) otherCtrl.updateRailLighting(snappedPct);
        handle.classList.toggle("is-detent", tier >= 3);

        if (snapped !== lastSnapped) {
          lastSnapped = snapped;
          movedDuringDrag = true;
          sound.playRailTick({ t: snappedPct / 100, tier, mode: "drag" });

          ensureSlotSeeded(state.editingSlot);
          const p = currentProfile();

          if (!hasSeparateY) {
            handle.style.left = `${snappedPct.toFixed(2)}%`;
            if (xTip) xTip.textContent = `${snapped}${xTags}`;
            if (xInput) xInput.value = String(snapped);
            p.setStageDpi(stageIdx, snapped);
          } else if (coupled) {
            // Linked on dual rails: move BOTH X & Y handles + unbroken coupler in lockstep
            if (xHandle) xHandle.style.left = `${snappedPct.toFixed(2)}%`;
            if (yHandle) yHandle.style.left = `${snappedPct.toFixed(2)}%`;
            if (xTip) xTip.textContent = `${snapped}${xTags}`;
            if (yTip) {
              yTip.textContent = String(snapped);
              yTip.classList.remove("is-visible");
            }
            if (linkBtn) linkBtn.style.left = `${snappedPct.toFixed(2)}%`;
            if (linkPath) linkPath.setAttribute("d", buildCouplerPath(snappedPct, snappedPct, false));
            if (xInput) xInput.value = String(snapped);
            p.setStageDpi(stageIdx, snapped);
          } else if (handleAxis === "x") {
            // Split X drag: move X handle + curve X end while Y stays parked
            if (xHandle) xHandle.style.left = `${snappedPct.toFixed(2)}%`;
            if (xTip) xTip.textContent = `${snapped}${xTags}`;
            if (yTip) yTip.classList.toggle("is-visible", snapped !== lockedY);
            if (linkBtn) {
              linkBtn.style.left = `${((snappedPct + lockedYPct) / 2).toFixed(2)}%`;
              linkBtn.style.top = "50%";
            }
            if (linkPath) linkPath.setAttribute("d", buildCouplerPath(snappedPct, lockedYPct, true));
            if (xInput) xInput.value = String(snapped);
            p.setStageDpi(stageIdx, snapped, lockedY);
          } else {
            // Split Y drag: move Y handle + curve Y end while X stays parked
            if (yHandle) yHandle.style.left = `${snappedPct.toFixed(2)}%`;
            if (yTip) {
              yTip.textContent = String(snapped);
              yTip.classList.toggle("is-visible", snapped !== lockedX);
            }
            if (linkBtn) {
              linkBtn.style.left = `${((lockedXPct + snappedPct) / 2).toFixed(2)}%`;
              linkBtn.style.top = "50%";
            }
            if (linkPath) linkPath.setAttribute("d", buildCouplerPath(lockedXPct, snappedPct, true));
            if (yInput) yInput.value = String(snapped);
            p.setStageDpi(stageIdx, lockedX, snapped);
          }
          updateDirtyHeader();
        }
      };

      const onUp = () => {
        state.isDraggingDpi = false;
        handle.classList.remove("is-dragging", "is-detent");
        xHandle?.classList.remove("is-coupled-dragging");
        yHandle?.classList.remove("is-coupled-dragging");
        linkBtn?.classList.remove("is-coupled-dragging");
        clearAllHoverWaves();
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        if (movedDuringDrag) {
          sound.playRailTick({ t: dpiToLogPercent(lastSnapped, min, max) / 100, tier: 1, mode: "release" });
          const reason = !stageSplit
            ? `DPI Stage ${stageIdx + 1} → ${lastSnapped} DPI on ${slotDisplayName(state.editingSlot)}`
            : handleAxis === "y"
            ? `DPI Stage ${stageIdx + 1} Y → ${lastSnapped} DPI (X: ${lockedX}) on ${slotDisplayName(state.editingSlot)}`
            : `DPI Stage ${stageIdx + 1} X → ${lastSnapped} DPI (Y: ${lockedY}) on ${slotDisplayName(state.editingSlot)}`;
          updateDirtyHeader({ edited: true, reason });
        }
        renderSensitivityTab(panel);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  }

  const ludicrousChk = $("#chk-ludicrous-dpi", panel);
  if (ludicrousChk) {
    ludicrousChk.onchange = () => {
      if (profileHasHighDpi && !ludicrousChk.checked) {
        ludicrousChk.checked = true;
        return;
      }
      state.ludicrousDpi = ludicrousChk.checked;
      renderSensitivityTab(panel);
    };
  }

  for (const chk of $$("[data-split-xy]", panel)) {
    chk.onchange = () => {
      const stageIdx = Number(chk.dataset.splitXy);
      toggleStageSplit(stageIdx, chk.checked);
    };
  }

  for (const btn of $$("[data-dpi-step]", panel)) {
    btn.onclick = () => {
      const stageIdx = Number(btn.dataset.stage);
      const dir = Number(btn.dataset.dpiStep);
      const axis = btn.dataset.axis || "both";
      const p = currentProfile();
      const baseVal = axis === "y" ? p.effectiveDpiY(stageIdx) : p.dpi[stageIdx];
      const next = stepDpi(baseVal, dir, segments);
      applyDpiChange(stageIdx, next, { axis });
    };
  }

  for (const input of $$("[data-dpi-input]", panel)) {
    input.onchange = () => {
      const stageIdx = Number(input.dataset.dpiInput);
      const axis = input.dataset.axis || "both";
      const num = Number(input.value);
      if (Number.isFinite(num) && num > 0) {
        applyDpiChange(stageIdx, num, { axis });
      }
    };
  }

  for (const btn of $$("[data-set-default]", panel)) {
    btn.onclick = () => {
      ensureSlotSeeded(state.editingSlot);
      const nextDef = Number(btn.dataset.setDefault);
      currentProfile().defaultDpiIndex = nextDef;
      updateDirtyHeader({ edited: true, reason: `Default DPI → Stage ${nextDef + 1} on ${slotDisplayName(state.editingSlot)}` });
      renderSensitivityTab(panel);
    };
  }

  for (const btn of $$("[data-set-sniper]", panel)) {
    btn.onclick = () => {
      ensureSlotSeeded(state.editingSlot);
      const nextShift = Number(btn.dataset.setSniper);
      currentProfile().shiftDpiIndex = nextShift;
      updateDirtyHeader({ edited: true, reason: `Sniper Shift → Stage ${nextShift + 1} on ${slotDisplayName(state.editingSlot)}` });
      renderSensitivityTab(panel);
    };
  }

  for (const btn of $$("[data-toggle-stage]", panel)) {
    btn.onclick = () => {
      ensureSlotSeeded(state.editingSlot);
      const p = currentProfile();
      const idx = Number(btn.dataset.toggleStage);
      const enabled = p.dpi[idx] !== 0 && p.dpi[idx] !== 0xffff;
      if (enabled) {
        if (p.dpiLevels().length <= 1) return;
        state.splitDpiStages.delete(`${state.editingSlot}:${idx}`);
        p.setStageDpi(idx, 0);
        const firstActive = p.dpiLevels()[0].slot;
        if (p.defaultDpiIndex === idx) p.defaultDpiIndex = firstActive;
        if (p.shiftDpiIndex === idx) p.shiftDpiIndex = firstActive;
      } else {
        const prevDpi = p.dpiLevels().at(-1)?.dpi ?? 800;
        p.setStageDpi(idx, snapDpi(Math.min(max, prevDpi * 2), segments));
      }
      updateDirtyHeader({
        edited: true,
        reason: `${enabled ? "Disabled" : "Enabled"} DPI Stage ${idx + 1} on ${slotDisplayName(state.editingSlot)}`,
      });
      renderSensitivityTab(panel);
    };
  }

  for (const btn of $$("[data-activate-stage]", panel)) {
    btn.onclick = async () => {
      const idx = Number(btn.dataset.activateStage);
      const p = currentProfile();
      const dpi = p.dpi[idx];
      const dpiY = p.effectiveDpiY(idx);
      if (!dpi || dpi === 0xffff) return;
      if (state.editingSlot !== state.activeSlot) {
        toast(`Slot ${state.editingSlot} is not active on the mouse — activate it in Profiles first to switch live DPI stages.`, "info", 3800);
        return;
      }
      const dpiLabel = hasSeparateY && dpiY !== dpi ? `${dpi}×${dpiY} DPI` : `${dpi} DPI`;
      const opLabel = `Switch active DPI → Stage ${idx + 1} (${dpiLabel})`;
      const runSwitch = async ({ resuming = false } = {}) => {
        if (!state.dev || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "dpi-stage", label: opLabel, phase: "queued", run: runSwitch });
          }
          return "offline";
        }
        try {
          await state.dev.setCurrentDpiIndex(idx);
          state.activeDpiIndex = idx;
          if (state.dpiInfo) {
            state.dpiInfo.dpiX = dpi;
            state.dpiInfo.dpiY = dpiY;
          }
          renderLiveDpiPill({ pulse: true });
          syncSensitivityLiveIndicators();
          if (!resuming) toast(`Active DPI → Stage ${idx + 1} (${dpiLabel})`, "info", 2000);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "dpi-stage", label: opLabel, phase: "interrupted", run: runSwitch });
            }
            return "offline";
          }
          toast(`Could not switch DPI stage: ${err.message}`, "error", 4500);
          return "failed";
        }
      };
      await runSwitch();
    };
  }

  for (const btn of $$("[data-rate-hz]", panel)) {
    btn.onclick = () => {
      const hz = Number(btn.dataset.rateHz);
      const ms = hzToIntervalMs(hz);
      if (!ms) return;
      ensureSlotSeeded(state.editingSlot);
      currentProfile().reportIntervalMs = ms;
      updateDirtyHeader({ edited: true, reason: `Polling rate → ${hz} Hz on ${slotDisplayName(state.editingSlot)}` });
      renderSensitivityTab(panel);
    };
  }

  const snapChk = $("#chk-angle-snap", panel);
  if (snapChk) {
    snapChk.onchange = () => {
      ensureSlotSeeded(state.editingSlot);
      currentProfile().angleSnapping = snapChk.checked ? 1 : 0;
      updateDirtyHeader({
        edited: true,
        reason: `Angle snapping ${snapChk.checked ? "enabled" : "disabled"} on ${slotDisplayName(state.editingSlot)}`,
      });
    };
  }

  const gotoGlobalBtn = $("#btn-goto-global", panel);
  if (gotoGlobalBtn) {
    gotoGlobalBtn.onclick = () => setActiveTab("global");
  }
}

// ---------------------------------------------------------------- TAB 2: ASSIGNMENTS

function categoryForBinding(b) {
  if (!b) return "disabled";
  if (b.type === "mouse") return "mouse";
  if (b.type === "key") return "key";
  if (b.type === "consumer") return "media";
  if (b.type === "special") return "special";
  if (b.type === "macro") return "macro";
  return "disabled";
}

function friendlyBindingLabel(b) {
  if (!b) return "Not set";
  if (b instanceof Macro) {
    const m = findMacroBySector(b.page);
    return m ? `Macro: ${m.name}` : `Macro (Sec ${b.page})`;
  }
  return b.humanLabel();
}

function renderAssignmentsTab(panel) {
  const profile = currentProfile();
  const positions = state.dev.modelInfo.positions;
  const layerBindings = state.gshiftLayer ? profile.gshift : profile.buttons;
  const selectedBinding = layerBindings[state.selectedSlot];
  const selectedMeta = buttonMetaForSlot(state.selectedSlot, positions);

  // Build rows sorted in intuitive physical HERO order (G1..G9, Tilt R, Tilt L)
  const orderedSlots = HERO_BUTTONS.map((hb) => {
    const slot = positions.indexOf(hb.heroSlot);
    return { slot: slot >= 0 ? slot : hb.heroSlot, meta: hb };
  });

  const rowsHtml = orderedSlots
    .map(({ slot, meta }) => {
      const b = layerBindings[slot];
      const isSelected = slot === state.selectedSlot;
      const tip = `${meta.name} (Hardware slot ${slot} — ${meta.description})`;
      const compactName = meta.name.replace(/^G\d+\s*·\s*/i, "");
      return `
        <div class="button-row ${isSelected ? "is-selected" : ""} ${state.gshiftLayer ? "is-gshift" : ""}" data-row-slot="${slot}" title="${esc(tip)}">
          <span class="btn-badge">${esc(meta.badge)}</span>
          <span class="button-row-name">${esc(compactName)}</span>
          <span class="binding-pill kind-${b?.type ?? "unassigned"}">${esc(friendlyBindingLabel(b))}</span>
        </div>
      `;
    })
    .join("");

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
    mode: "assign",
    positions,
    selectedSlot: state.selectedSlot,
    hoveredSlot: state.hoveredSlot,
    bindings: layerBindings,
    gshiftActive: state.gshiftLayer,
    hasRgb: state.ledZones.length > 0,
    leds: previewLedsForSvg(profile),
  });

  const editorHtml = renderBindingEditorHtml(selectedMeta, selectedBinding);

  panel.innerHTML = `
    <div class="assignments-layout">
      <div class="card mouse-stage-card">
        <div class="segmented" style="width:100%;justify-content:center">
          <button type="button" class="seg-btn ${!state.gshiftLayer ? "is-active" : ""}" data-layer="normal" style="flex:1">
            Normal Layer
          </button>
          <button type="button" class="seg-btn ${state.gshiftLayer ? "is-active-purple" : ""}" data-layer="gshift" style="flex:1" ${
            !state.info.hasGshift ? "disabled" : ""
          }>
            G-Shift Layer
          </button>
        </div>

        <div id="assignments-svg-host" style="width:100%">${svgHtml}</div>

        <div style="font-size:12px;color:var(--text-2);text-align:center">
          Click any button on the mouse or in the table to remap it.
          ${state.gshiftLayer ? `<br /><span style="color:#d8b4fe">Active while holding any button bound to <strong>G-Shift</strong>.</span>` : ""}
        </div>
      </div>

      <div class="stack-lg">
        <div class="card assignments-panel-card">
          <div class="card-head">
            <div>
              <h3>Button Assignments — ${esc(slotDisplayName(state.editingSlot))}</h3>
              <p class="card-sub">
                Model layout: <code>${esc(state.dev.model)}</code> (${positions === HERO_POSITIONS ? "HERO slot map" : "G502 X slot map"}${helpIcon(positions === HERO_POSITIONS ? "HERO / LIGHTSPEED / Proteus flash button slot ordering (slots 0–10 map to physical G1–G9 and wheel tilts)." : "G502 X family flash button slot ordering: swaps several hardware slot indices (G5/G6/G7/G8/wheel tilts) compared to older HERO models.", "About button slot map")})
              </p>
            </div>
            <span class="slot-tag">${state.gshiftLayer ? "G-SHIFT LAYER" : "PRIMARY LAYER"}</span>
          </div>
          <div class="button-table">${rowsHtml}</div>
          ${editorHtml}
        </div>
      </div>
    </div>
  `;

  bindAssignmentsEvents(panel);
}

function renderBindingEditorHtml(meta, binding) {
  const cat = state.editorCategory;
  const boundMacro = binding instanceof Macro ? findMacroBySector(binding.page) : null;
  const macroNotice =
    binding instanceof Macro && cat !== "macro"
      ? `<div class="alert alert-warn" style="margin-top:0;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
           <span>This button runs onboard <strong>${esc(boundMacro ? boundMacro.name : binding.describe())}</strong> (sector ${binding.page}).</span>
           <button type="button" class="btn btn-secondary btn-sm" data-open-macro-id="${esc(boundMacro?.id ?? "")}" data-open-macro-sec="${binding.page}">Edit Macro →</button>
         </div>`
      : "";

  let bodyHtml = "";

  if (cat === "mouse") {
    const choices = [
      [0x0001, "Left click (Button 1)"],
      [0x0002, "Right click (Button 2)"],
      [0x0004, "Middle click (Button 3)"],
      [0x0008, "Back (Button 4)"],
      [0x0010, "Forward (Button 5)"],
      [0x0020, "Mouse Button 6"],
      [0x0040, "Mouse Button 7"],
      [0x0080, "Mouse Button 8"],
    ];
    bodyHtml = `
      <div class="choice-grid">
        ${choices
          .map(
            ([mask, label]) => `
            <button type="button" class="choice-btn ${
              binding instanceof MouseButton && binding.mask === mask ? "is-active" : ""
            }" data-bind-mouse="${mask}" ${state.usingRom ? "disabled" : ""}>
              ${esc(label)}
            </button>
          `
          )
          .join("")}
      </div>
    `;
  } else if (cat === "key") {
    const mods = binding instanceof Key ? binding.modifiers : 0;
    const usage = binding instanceof Key ? binding.usage : 0;
    const keyEntries = Object.entries(KEYS).sort((a, b) => a[1] - b[1]);
    bodyHtml = `
      <div class="key-recorder ${state.recordingKey ? "is-recording" : ""}" id="key-recorder" tabindex="0">
        <div>
          <div style="font-weight:700;font-size:13px">
            ${state.recordingKey ? "Listening… press any key or shortcut now" : "Click to record keyboard shortcut"}
          </div>
          <div style="font-size:12px;color:var(--text-2)">
            Current: <strong class="mono" style="color:var(--accent)">${
              binding instanceof Key ? esc(binding.humanLabel()) : "None"
            }</strong>
          </div>
        </div>
        <span class="btn btn-secondary btn-sm">${state.recordingKey ? "Cancel (Esc)" : "Record Keys"}</span>
      </div>

      <div style="font-size:11.5px;color:var(--text-2);margin-bottom:6px">Modifiers</div>
      <div class="mod-grid">
        ${Object.entries(MODIFIERS)
          .map(([name, bit]) => {
            const on = Boolean(mods & bit);
            return `
              <button type="button" class="choice-btn ${on ? "is-active" : ""}" style="padding:6px 10px"
                data-toggle-mod="${bit}" ${state.usingRom ? "disabled" : ""}>
                ${esc(MODIFIER_LABELS[bit] ?? name)}
              </button>
            `;
          })
          .join("")}
      </div>

      <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end">
        <div>
          <label style="display:block;font-size:11.5px;color:var(--text-2);margin-bottom:5px" for="sel-hid-key">
            HID Key (includes F13–F24 &amp; Numpad)
          </label>
          <select id="sel-hid-key" class="field-select" ${state.usingRom ? "disabled" : ""}>
            <option value="0">(Modifier only — no main key)</option>
            ${keyEntries
              .map(
                ([k, u]) =>
                  `<option value="${u}" ${usage === u ? "selected" : ""}>${esc(k.toUpperCase())} (0x${u
                    .toString(16)
                    .toUpperCase()
                    .padStart(2, "0")})</option>`
              )
              .join("")}
          </select>
        </div>
        <button type="button" class="btn btn-accent" id="btn-apply-key" ${state.usingRom ? "disabled" : ""}>Apply Key</button>
      </div>
    `;
  } else if (cat === "media") {
    bodyHtml = `
      <div class="choice-grid">
        ${Object.entries(CONSUMER)
          .map(
            ([name, usage]) => `
            <button type="button" class="choice-btn ${
              binding instanceof Consumer && binding.usage === usage ? "is-active" : ""
            }" data-bind-consumer="${usage}" ${state.usingRom ? "disabled" : ""}>
              ${esc(CONSUMER_LABELS[name] ?? name)}
            </button>
          `
          )
          .join("")}
      </div>
    `;
  } else if (cat === "special") {
    const specialList = [
      0x07, 0x0b, 0x03, 0x04, 0x05, 0x06,
      0x0a, 0x08, 0x09,
      0x01, 0x02, 0x11, 0x10,
      0x0c, 0x0e, 0x0f, 0x00,
    ];
    const currentSelectArg = binding?.type === "special" && binding.fn === 0x0d ? binding.arg : 1;
    bodyHtml = `
      <div class="choice-grid" style="margin-bottom:12px">
        ${specialList
          .map((code) => {
            const name = SPECIAL[code];
            const active = binding?.type === "special" && binding.fn === code;
            return `
              <button type="button" class="choice-btn ${active ? "is-active" : ""}" data-bind-special="${code}" ${
              state.usingRom ? "disabled" : ""
            }>
                ${esc(SPECIAL_LABELS[name] ?? name)}
              </button>
            `;
          })
          .join("")}
      </div>
      <div class="switch-row">
        <div>
          <strong>Switch directly to Profile Slot</strong>
          <div style="font-size:12px;color:var(--text-2)">Special function <code>0x0D</code> (profile-select)${helpIcon("Logitech HID++ onboard button special code 0x0D: jumps directly to a specific onboard profile slot (1–5) instead of cycling.", "About 0x0D")}</div>
        </div>
        <div class="btn-row">
          ${Array.from({ length: state.info.profileCount }, (_, i) => i + 1)
            .map(
              (s) => `
              <button type="button" class="btn btn-sm ${
                binding?.type === "special" && binding.fn === 0x0d && currentSelectArg === s ? "btn-primary" : "btn-secondary"
              }" data-bind-profile-select="${s}" ${state.usingRom ? "disabled" : ""}>
                #${s}
              </button>
            `
            )
            .join("")}
        </div>
      </div>
    `;
  } else if (cat === "macro") {
    const devId = currentMacroDeviceKey();
    const owned = devId ? state.macroLibrary.sectorMap[devId] ?? {} : {};
    const list = state.macroLibrary.macros;
    const rows =
      list.length > 0
        ? list
            .map((m) => {
              const sec = owned[m.id] !== undefined ? Number(owned[m.id]) : null;
              const isAssignedHere = binding instanceof Macro && sec !== null && binding.page === sec;
              let byteSummary = "";
              try {
                const { bytes } = compileMacroBytecode(m);
                byteSummary = `${m.steps.length} step${m.steps.length === 1 ? "" : "s"} · ${bytes.length} B`;
              } catch {
                byteSummary = `${m.steps.length} steps`;
              }
              return `
                <div class="macro-picker-row ${isAssignedHere ? "is-active" : ""}">
                  <div style="min-width:0">
                    <div style="font-weight:600;font-size:13px;color:var(--text-0)">${esc(m.name)}</div>
                    <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-2)">
                      ${esc(byteSummary)} · ${sec !== null ? `Onboard Sector ${sec}` : "Draft (flashes on assign)"}
                    </div>
                  </div>
                  <div class="btn-row">
                    <button type="button" class="btn btn-sm ${isAssignedHere ? "btn-primary" : "btn-secondary"}" data-bind-macro-id="${esc(m.id)}" ${
                      state.usingRom || state.busy || m.steps.length === 0 ? "disabled" : ""
                    }>
                      ${isAssignedHere ? "Assigned ✓" : sec !== null ? "Assign" : "Flash & Assign"}
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" data-open-macro-id="${esc(m.id)}">Edit</button>
                  </div>
                </div>
              `;
            })
            .join("")
        : `<p style="font-size:12px;color:var(--text-2);margin:0 0 12px">No onboard macros yet. Create and record hardware macros in the <strong>Macros</strong> tab — they run directly in mouse flash with no background software.</p>`;

    bodyHtml = `
      <div class="macro-picker-list">${rows}</div>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-macros">Open Macro Editor →</button>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="btn-row">
        <button type="button" class="btn ${binding instanceof Disabled ? "btn-primary" : "btn-secondary"}" data-bind-disabled="1" ${
      state.usingRom ? "disabled" : ""
    }>
          Disable Button (<code>80 00 FF FF</code>)
        </button>
        <button type="button" class="btn ${binding instanceof Unassigned ? "btn-primary" : "btn-secondary"}" data-bind-unassigned="1" ${
      state.usingRom ? "disabled" : ""
    }>
          Unassigned / Pass-through (<code>FF FF FF FF</code>)
        </button>
        ${helpIcon("Raw 4-byte onboard flash codes:\n• 80 00 FF FF — explicitly disables the button (blocks output).\n• FF FF FF FF — leaves the slot unassigned (on G-Shift layers, falls back to the Normal layer binding).", "About Disable and Unassigned flash codes")}
      </div>
      <p style="font-size:12px;color:var(--text-2);margin:10px 0 0">
        On G-Shift layers, <strong>Unassigned</strong> falls back to the button's Normal action, while <strong>Disabled</strong> blocks output completely.
      </p>
    `;
  }

  return `
    <div class="editor-panel ${state.gshiftLayer ? "is-gshift" : ""}">
      <div class="card-head" style="margin-bottom:12px">
        <div>
          <h3>Edit ${esc(meta.name)} <span style="color:var(--text-2);font-weight:500">(${state.gshiftLayer ? "G-Shift" : "Normal"})</span></h3>
          <p class="card-sub">Current: <strong>${esc(friendlyBindingLabel(binding))}</strong> · Raw: <code>${bytesToHex(
            binding?.encode() ?? [0xff, 0xff, 0xff, 0xff],
            " "
          )}</code>${helpIcon(describeRawBindingHelp(binding), "About raw binding bytes")}</p>
        </div>
      </div>
      ${macroNotice}
      <div class="segmented" style="margin-bottom:14px">
        ${[
          ["mouse", "Mouse"],
          ["key", "Keyboard"],
          ["media", "Media"],
          ["special", "Logitech Special"],
          ["macro", "Macro"],
          ["disabled", "Disable / Clear"],
        ]
          .map(
            ([id, label]) =>
              `<button type="button" class="seg-btn ${cat === id ? "is-active" : ""}" data-editor-cat="${id}">${label}</button>`
          )
          .join("")}
      </div>
      ${bodyHtml}
    </div>
  `;
}

function setSelectedButtonBinding(newBinding) {
  if (state.usingRom || state.busy) return;
  ensureSlotSeeded(state.editingSlot);
  const p = currentProfile();
  if (state.gshiftLayer) {
    p.gshift[state.selectedSlot] = newBinding;
  } else {
    p.buttons[state.selectedSlot] = newBinding;
  }
  state.recordingKey = false;
  const btnMeta = buttonMetaForSlot(state.selectedSlot, state.dev.modelInfo.positions);
  updateDirtyHeader({
    edited: true,
    reason: `${btnMeta.short}${state.gshiftLayer ? " (G-Shift)" : ""} → ${newBinding.describe()} on ${slotDisplayName(state.editingSlot)}`,
  });
  renderAssignmentsTab($("#tab-panel"));
}

function bindAssignmentsEvents(panel) {
  for (const btn of $$("[data-layer]", panel)) {
    btn.onclick = () => {
      state.gshiftLayer = btn.dataset.layer === "gshift";
      state.recordingKey = false;
      const p = currentProfile();
      const b = (state.gshiftLayer ? p.gshift : p.buttons)[state.selectedSlot];
      state.editorCategory = categoryForBinding(b);
      renderAssignmentsTab(panel);
    };
  }

  const selectSlot = (slot) => {
    state.selectedSlot = slot;
    state.recordingKey = false;
    const p = currentProfile();
    const b = (state.gshiftLayer ? p.gshift : p.buttons)[slot];
    state.editorCategory = categoryForBinding(b);
    renderAssignmentsTab(panel);
  };

  for (const hs of $$(".mouse-hotspot", panel)) {
    const slot = Number(hs.dataset.slot);
    hs.onclick = () => selectSlot(slot);
    hs.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectSlot(slot);
      }
    };
    hs.onmouseenter = () => {
      const row = $(`[data-row-slot="${slot}"]`, panel);
      if (row) row.style.borderColor = "var(--accent)";
    };
    hs.onmouseleave = () => {
      const row = $(`[data-row-slot="${slot}"]`, panel);
      if (row) row.style.borderColor = "";
    };
  }

  for (const row of $$("[data-row-slot]", panel)) {
    const slot = Number(row.dataset.rowSlot);
    row.onclick = () => selectSlot(slot);
    row.onmouseenter = () => {
      const hs = $(`.mouse-hotspot[data-slot="${slot}"]`, panel);
      if (hs) hs.classList.add("is-hovered");
    };
    row.onmouseleave = () => {
      const hs = $(`.mouse-hotspot[data-slot="${slot}"]`, panel);
      if (hs) hs.classList.remove("is-hovered");
    };
  }

  for (const btn of $$("[data-editor-cat]", panel)) {
    btn.onclick = () => {
      state.editorCategory = btn.dataset.editorCat;
      state.recordingKey = false;
      renderAssignmentsTab(panel);
    };
  }

  for (const btn of $$("[data-bind-mouse]", panel)) {
    btn.onclick = () => setSelectedButtonBinding(new MouseButton(Number(btn.dataset.bindMouse)));
  }

  for (const btn of $$("[data-bind-consumer]", panel)) {
    btn.onclick = () => setSelectedButtonBinding(new Consumer(Number(btn.dataset.bindConsumer)));
  }

  for (const btn of $$("[data-bind-special]", panel)) {
    btn.onclick = () => {
      const code = Number(btn.dataset.bindSpecial);
      // Preserve G502 X style 0x00/0x00 or HERO 0xFF/0xFF tail from existing special if same format
      const p = currentProfile();
      const existing = (state.gshiftLayer ? p.gshift : p.buttons)[state.selectedSlot];
      const rsv = existing?.type === "special" ? existing.reserved : 0xff;
      const arg = existing?.type === "special" && existing.fn !== 0x0d ? existing.arg : 0xff;
      setSelectedButtonBinding(new Special(code, arg, rsv));
    };
  }

  for (const btn of $$("[data-bind-profile-select]", panel)) {
    btn.onclick = () => {
      const targetSlot = Number(btn.dataset.bindProfileSelect);
      setSelectedButtonBinding(new Special(0x0d, targetSlot, 0xff));
    };
  }

  const disBtn = $("[data-bind-disabled]", panel);
  if (disBtn) disBtn.onclick = () => setSelectedButtonBinding(new Disabled());

  const unasBtn = $("[data-bind-unassigned]", panel);
  if (unasBtn) unasBtn.onclick = () => setSelectedButtonBinding(new Unassigned());

  // Keyboard editor & live key-combo recorder
  const recorder = $("#key-recorder", panel);
  if (recorder) {
    recorder.onclick = () => {
      if (state.usingRom) return;
      state.recordingKey = !state.recordingKey;
      renderAssignmentsTab(panel);
      if (state.recordingKey) {
        const nextRec = $("#key-recorder", panel);
        if (nextRec) nextRec.focus();
      }
    };
    if (state.recordingKey) {
      recorder.focus();
      recorder.onkeydown = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === "Escape" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
          state.recordingKey = false;
          renderAssignmentsTab(panel);
          return;
        }
        // Wait for a non-modifier key to complete the combo
        if (e.code in DOM_MODIFIER_CODES) return;
        const hidUsage = DOM_CODE_TO_HID[e.code];
        if (!hidUsage) {
          toast(`Unmapped browser key '${e.code}' — pick it from the dropdown below.`, "info");
          return;
        }
        let modMask = 0;
        if (e.ctrlKey) modMask |= MODIFIERS.ctrl;
        if (e.shiftKey) modMask |= MODIFIERS.shift;
        if (e.altKey) modMask |= MODIFIERS.alt;
        if (e.metaKey) modMask |= MODIFIERS.super;
        setSelectedButtonBinding(new Key(modMask, hidUsage));
      };
    }
  }

  for (const btn of $$("[data-toggle-mod]", panel)) {
    btn.onclick = () => {
      const bit = Number(btn.dataset.toggleMod);
      const p = currentProfile();
      const cur = (state.gshiftLayer ? p.gshift : p.buttons)[state.selectedSlot];
      const curMods = cur instanceof Key ? cur.modifiers : 0;
      const curUsage = cur instanceof Key ? cur.usage : Number($("#sel-hid-key", panel)?.value ?? 0);
      setSelectedButtonBinding(new Key(curMods ^ bit, curUsage));
    };
  }

  const applyKeyBtn = $("#btn-apply-key", panel);
  if (applyKeyBtn) {
    applyKeyBtn.onclick = () => {
      const p = currentProfile();
      const cur = (state.gshiftLayer ? p.gshift : p.buttons)[state.selectedSlot];
      const mods = cur instanceof Key ? cur.modifiers : 0;
      const usage = Number($("#sel-hid-key", panel).value);
      setSelectedButtonBinding(new Key(mods, usage));
    };
  }

  for (const btn of $$("[data-bind-macro-id]", panel)) {
    btn.onclick = () => {
      assignMacroToButton(btn.dataset.bindMacroId, state.editingSlot, state.gshiftLayer ? 1 : 0, state.selectedSlot);
    };
  }

  for (const btn of $$("[data-open-macro-id]", panel)) {
    btn.onclick = () => {
      const mid = btn.dataset.openMacroId || findMacroBySector(Number(btn.dataset.openMacroSec))?.id || null;
      if (mid) state.selectedMacroId = mid;
      setActiveTab("macros", { pushHistory: true });
    };
  }

  const gotoMacrosBtn = $("#btn-goto-macros", panel);
  if (gotoMacrosBtn) {
    gotoMacrosBtn.onclick = () => setActiveTab("macros", { pushHistory: true });
  }
}

// ---------------------------------------------------------------- TAB 3: ONBOARD MACROS (macroFormat 1)

function currentMacroDeviceKey() {
  return state.dev?.deviceId || null;
}

function persistMacroLibrary() {
  saveMacroLibrary(state.macroLibrary, activeBackupStorage());
}

function getMacroSectorForId(macroId) {
  const devId = currentMacroDeviceKey();
  if (!devId) return null;
  const map = state.macroLibrary.sectorMap[devId];
  if (!map || map[macroId] === undefined) return null;
  const sec = Number(map[macroId]);
  return state.macroSectors.has(sec) ? sec : null;
}

function findMacroBySector(sector) {
  const devId = currentMacroDeviceKey();
  if (devId && state.macroLibrary.sectorMap[devId]) {
    for (const [mid, sec] of Object.entries(state.macroLibrary.sectorMap[devId])) {
      if (Number(sec) === sector) {
        const found = state.macroLibrary.macros.find((m) => m.id === mid);
        if (found) return found;
      }
    }
  }
  return null;
}

function isMacroSyncedWithFlash(macro) {
  const sec = getMacroSectorForId(macro.id);
  if (sec === null) return false;
  const flashBytes = state.macroSectors.get(sec);
  if (!flashBytes || isBlankSector(flashBytes)) return false;
  try {
    const { sectorBytes } = encodeMacroSector(macro, state.info?.sectorSize ?? 255);
    return bytesEqual(sectorBytes, flashBytes);
  } catch {
    return false;
  }
}

/**
 * Inspect live mouse flash sectors N+1..sectorCount-1 and synchronize any existing
 * onboard macros (e.g. written by G HUB, desktop g502-hub, or a prior session) into
 * the local library so the user can view, edit, assign, or erase them cleanly.
 */
function syncOnboardMacrosIntoLibrary() {
  const devId = currentMacroDeviceKey();
  if (!devId) return;
  if (!state.macroLibrary.sectorMap[devId]) {
    state.macroLibrary.sectorMap[devId] = {};
  }
  const owned = state.macroLibrary.sectorMap[devId];
  let changed = false;

  // Prune stale mappings pointing at now-blank or deleted macros
  for (const [mid, sec] of Object.entries(owned)) {
    const bytes = state.macroSectors.get(Number(sec));
    const existsInLib = state.macroLibrary.macros.some((m) => m.id === mid);
    if (!existsInLib || !bytes || isBlankSector(bytes)) {
      delete owned[mid];
      changed = true;
    }
  }

  // Discover any flashed onboard macro sector not yet tracked in our local library
  const pool = inspectMacroPool(state.macroSectors, state.profiles, state.macroLibrary, devId);
  for (const item of pool) {
    if (item.kind !== "macro" || !item.decoded) continue;
    if (item.ownedMacroId && state.macroLibrary.macros.some((m) => m.id === item.ownedMacroId)) {
      continue;
    }
    const id = makeMacroId();
    state.macroLibrary.macros.push({
      id,
      name: `Onboard Macro (Sector ${item.sector})`,
      mode: item.decoded.mode === "while-held" ? "while-held" : "once",
      repeatDelayMs: normalizeRepeatDelayMs(item.decoded.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS),
      gapMs: 0,
      steps: item.decoded.steps,
      updatedAt: new Date().toISOString(),
    });
    owned[id] = item.sector;
    changed = true;
  }

  if (!state.selectedMacroId || !state.macroLibrary.macros.some((m) => m.id === state.selectedMacroId)) {
    state.selectedMacroId = state.macroLibrary.macros[0]?.id ?? null;
  }
  if (changed) persistMacroLibrary();
}

function stopMacroRecording({ discard = false, rerender = true } = {}) {
  if (state._macroRecCleanup) {
    try {
      state._macroRecCleanup();
    } catch {
      // ignore
    }
    state._macroRecCleanup = null;
  }
  const wasRecording = state.recordingMacro;
  state.recordingMacro = false;
  const captured = state._macroRecEvents.splice(0, state._macroRecEvents.length);

  if (wasRecording && !discard && captured.length > 0 && state.selectedMacroId) {
    const macro = state.macroLibrary.macros.find((m) => m.id === state.selectedMacroId);
    if (macro) {
      const recordedSteps = stepsFromRecording(captured, {
        captureDelays: state.macroCaptureDelays,
      });
      if (recordedSteps.length > 0) {
        macro.steps.push(...recordedSteps);
        macro.updatedAt = new Date().toISOString();
        persistMacroLibrary();
        toast(`Recorded ${recordedSteps.length} step${recordedSteps.length === 1 ? "" : "s"}`, "success", 2400);
      }
    }
  }
  if (wasRecording && rerender && state.activeTab === "macros") {
    renderMacrosTab($("#tab-panel"));
  }
}

function startMacroRecording() {
  stopMacroRecording({ discard: true, rerender: false });
  if (!state.selectedMacroId) return;
  state.recordingMacro = true;
  state._macroRecEvents = [];

  const updateCounter = () => {
    const el = $("#macro-rec-counter");
    if (el) {
      const n = state._macroRecEvents.length;
      el.textContent = n === 0 ? "Listening — press keys (Esc to finish)…" : `Captured ${n} event${n === 1 ? "" : "s"} (Esc to finish)`;
    }
  };

  const handleKey = (down) => (e) => {
    if (e.repeat) return;
    e.preventDefault();
    e.stopPropagation();
    if (down && e.code === "Escape" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      stopMacroRecording({ discard: false, rerender: true });
      return;
    }
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (e.code in DOM_MODIFIER_CODES) {
      state._macroRecEvents.push({
        timeMs: nowMs,
        kind: "key",
        usage: 0,
        modifiers: DOM_MODIFIER_CODES[e.code],
        down,
      });
      updateCounter();
      return;
    }
    const usage = DOM_CODE_TO_HID[e.code];
    if (!usage) return;
    let mods = 0;
    if (e.ctrlKey) mods |= MODIFIERS.ctrl;
    if (e.shiftKey) mods |= MODIFIERS.shift;
    if (e.altKey) mods |= MODIFIERS.alt;
    if (e.metaKey) mods |= MODIFIERS.super;
    state._macroRecEvents.push({
      timeMs: nowMs,
      kind: "key",
      usage,
      modifiers: mods,
      down,
    });
    updateCounter();
  };

  const onDown = handleKey(true);
  const onUp = handleKey(false);
  window.addEventListener("keydown", onDown, true);
  window.addEventListener("keyup", onUp, true);
  state._macroRecCleanup = () => {
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", onUp, true);
  };

  if (state.activeTab === "macros") renderMacrosTab($("#tab-panel"));
}

async function flashMacroToMouse(macroId, { silent = false, resuming = false, deferInterrupted = false } = {}) {
  if (!state.dev || state.busy) return null;
  if (state.usingRom) {
    if (!resuming) toast("Initialize writable user profiles first before flashing onboard macros.", "error", 5000);
    return null;
  }
  const macro = state.macroLibrary.macros.find((m) => m.id === macroId);
  if (!macro) return null;
  if (!macro.steps || macro.steps.length === 0) {
    if (!resuming) toast("Add at least one step before flashing this macro to the mouse.", "error", 4000);
    return null;
  }

  let compiled;
  try {
    compiled = encodeMacroSector(macro, state.info.sectorSize);
  } catch (err) {
    toast(err.message, "error", 5500);
    return null;
  }

  const devId = currentMacroDeviceKey();
  if (!state.macroLibrary.sectorMap[devId]) state.macroLibrary.sectorMap[devId] = {};
  const ownedMap = state.macroLibrary.sectorMap[devId];

  let sector;
  try {
    sector = allocateMacroSector({
      sectorMap: state.macroSectors,
      profilesMap: state.profiles,
      ownedMap,
      macroId: macro.id,
    });
  } catch (err) {
    toast(err.message, "error", 5500);
    return null;
  }

  // Skip flash write if identical bytes are already verified in that sector
  const existing = state.macroSectors.get(sector);
  if (existing && bytesEqual(existing, compiled.sectorBytes) && Number(ownedMap[macro.id]) === sector) {
    if (!silent && !resuming) toast(`"${macro.name}" is already up to date in Sector ${sector}.`, "info", 2400);
    return sector;
  }

  const opLabel = `Flash macro "${macro.name}" to Sector ${sector}`;
  const resumeRunner = async (opts) => {
    const sec = await flashMacroToMouse(macroId, { silent: true, ...opts });
    if (sec !== null) return "ok";
    return state.linkLost ? "offline" : "failed";
  };

  if (state.linkLost) {
    if (!deferInterrupted && !resuming) {
      recordInterruptedOp({
        key: `macro-flash:${macroId}`,
        label: opLabel,
        phase: "queued",
        run: resumeRunner,
      });
    }
    return null;
  }

  pushUndoSnapshot(opLabel);
  setBusy(true, `Flashing macro to Sector ${sector}…`);
  try {
    await state.dev.writeSector(sector, compiled.sectorBytes);
    state.macroSectors.set(sector, new Uint8Array(compiled.sectorBytes));
    ownedMap[macro.id] = sector;
    persistMacroLibrary();
    updateLiveBackupDocWithSectors(new Map([[sector, compiled.sectorBytes]]));

    // If the currently active profile references this macro sector, reload so updated steps take effect immediately
    const refs = macroReferences(state.profiles, sector);
    if (refs.some((r) => r.slot === state.activeSlot) && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
    }

    if (!silent && !resuming) {
      toast(`Flashed "${macro.name}" (${compiled.bytecode.length} B) to onboard Sector ${sector}!`, "success", 3600);
    }
    return sector;
  } catch (err) {
    state.undoStack.pop();
    logAppActivity("macroFlashError", { message: err.message, offline: isLinkOfflineError(err) });
    if (isLinkOfflineError(err)) {
      if (deferInterrupted || resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: `macro-flash:${macroId}`,
          label: opLabel,
          phase: "interrupted",
          run: resumeRunner,
        });
      }
    } else {
      toast(`Macro flash failed: ${err.message}`, "error", 6500);
    }
    return null;
  } finally {
    setBusy(false);
    updateTabBadges();
    renderAll();
  }
}

async function eraseMacroFromMouse(macroId, { deleteFromLibrary = false, resuming = false } = {}) {
  const macro = state.macroLibrary.macros.find((m) => m.id === macroId);
  if (!macro) return "skipped";

  const devId = currentMacroDeviceKey();
  const ownedMap = devId ? state.macroLibrary.sectorMap[devId] : null;
  const sector = getMacroSectorForId(macroId);

  if (sector === null || !state.dev || state.usingRom) {
    if (deleteFromLibrary) {
      state.macroLibrary.macros = state.macroLibrary.macros.filter((m) => m.id !== macroId);
      if (ownedMap) delete ownedMap[macroId];
      if (state.selectedMacroId === macroId) {
        state.selectedMacroId = state.macroLibrary.macros[0]?.id ?? null;
      }
      persistMacroLibrary();
      if (!resuming) toast(`Deleted macro "${macro.name}".`, "info", 2600);
      renderAll();
      return "ok";
    }
    return "skipped";
  }

  if (state.busy) return "skipped";
  const opLabel = deleteFromLibrary
    ? `Delete macro "${macro.name}" (Sector ${sector})`
    : `Clear macro "${macro.name}" from Sector ${sector}`;

  if (state.linkLost) {
    if (!resuming) {
      recordInterruptedOp({
        key: `macro-erase:${macroId}`,
        label: opLabel,
        phase: "queued",
        run: (opts) => eraseMacroFromMouse(macroId, { deleteFromLibrary, ...opts }),
      });
    }
    return "offline";
  }

  const refs = macroReferences(state.profiles, sector);
  pushUndoSnapshot(opLabel);
  setBusy(true, `Clearing macro Sector ${sector}…`);

  const touchedSlots = new Set();
  const writtenSlots = new Set();
  try {
    const updatedSectors = new Map();

    // Safety-first order: unbind referencing profile slots FIRST, then erase macro sector
    for (const ref of refs) {
      const p = state.profiles.get(ref.slot);
      if (!p) continue;
      if (ref.layer === 1) p.gshift[ref.buttonIdx] = new Unassigned();
      else p.buttons[ref.buttonIdx] = new Unassigned();
      touchedSlots.add(ref.slot);
    }

    for (const slot of touchedSlots) {
      const entry = findDirectoryEntry(slot);
      const pSec = entry?.sector ?? slot;
      const p = state.profiles.get(slot);
      const encoded = p.encode();
      await state.dev.writeProfile(pSec, p);
      state.originalProfileBytes.set(slot, encoded);
      updatedSectors.set(pSec, encoded);
      writtenSlots.add(slot);
    }

    const blank = blankSector(state.info.sectorSize);
    await state.dev.writeSector(sector, blank, { allowBadCrc: true });
    state.macroSectors.set(sector, blank);
    updatedSectors.set(sector, blank);

    if (ownedMap) delete ownedMap[macroId];
    if (deleteFromLibrary) {
      state.macroLibrary.macros = state.macroLibrary.macros.filter((m) => m.id !== macroId);
      if (state.selectedMacroId === macroId) {
        state.selectedMacroId = state.macroLibrary.macros[0]?.id ?? null;
      }
    }
    persistMacroLibrary();
    updateLiveBackupDocWithSectors(updatedSectors);

    if (touchedSlots.has(state.activeSlot) && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
    }

    if (!resuming) {
      toast(
        deleteFromLibrary
          ? `Deleted "${macro.name}" and erased onboard Sector ${sector}.`
          : `Cleared "${macro.name}" from onboard Sector ${sector} (kept as draft).`,
        "success",
        3600
      );
    }
    return "ok";
  } catch (err) {
    state.undoStack.pop();
    logAppActivity("macroEraseError", { message: err.message, offline: isLinkOfflineError(err) });
    // Restore in-memory profiles for any slot whose flash write did not complete so retry stays safe
    for (const slot of touchedSlots) {
      if (writtenSlots.has(slot)) continue;
      const orig = state.originalProfileBytes.get(slot);
      if (orig && crcOk(orig)) {
        state.profiles.set(slot, decodeProfile(orig));
      }
    }
    if (isLinkOfflineError(err)) {
      if (resuming) {
        setLinkLost(true, "interrupted", { silentToast: true });
      } else {
        recordInterruptedOp({
          key: `macro-erase:${macroId}`,
          label: opLabel,
          phase: "interrupted",
          run: (opts) => eraseMacroFromMouse(macroId, { deleteFromLibrary, ...opts }),
        });
      }
      return "offline";
    }
    toast(`Failed to clear macro sector: ${err.message}`, "error", 6500);
    return "failed";
  } finally {
    setBusy(false);
    updateTabBadges();
    renderAll();
  }
}

async function assignMacroToButton(macroId, slot, layer, buttonIdx, { resuming = false } = {}) {
  if (!state.dev || state.usingRom || state.busy) return "skipped";
  const macro = state.macroLibrary.macros.find((m) => m.id === macroId);
  if (!macro) return "skipped";

  const btnMeta = buttonMetaForSlot(buttonIdx, state.dev.modelInfo.positions);
  const opLabel = `Assign macro "${macro.name}" → ${btnMeta.short}${layer === 1 ? " (G-Shift)" : ""} on ${slotDisplayName(slot)}`;
  const opKey = `macro-assign:${slot}:${layer}:${buttonIdx}`;

  // Always flash (or sync) the macro sector FIRST so the button pointer never targets blank/stale flash
  let sector = getMacroSectorForId(macroId);
  const needsFlash = sector === null || !isMacroSyncedWithFlash(macro);
  if (needsFlash) {
    if (state.linkLost) {
      if (!resuming) {
        recordInterruptedOp({
          key: opKey,
          label: opLabel,
          phase: "queued",
          run: (opts) => assignMacroToButton(macroId, slot, layer, buttonIdx, opts),
        });
      }
      return "offline";
    }
    sector = await flashMacroToMouse(macroId, { silent: true, resuming, deferInterrupted: true });
    if (sector === null) {
      if (state.linkLost) {
        if (!resuming) {
          recordInterruptedOp({
            key: opKey,
            label: opLabel,
            phase: "interrupted",
            run: (opts) => assignMacroToButton(macroId, slot, layer, buttonIdx, opts),
          });
        }
        return "offline";
      }
      return "failed";
    }
  }

  ensureSlotSeeded(slot);
  const p = state.profiles.get(slot);
  if (!p) return "failed";
  const binding = new Macro(sector, 0);
  if (layer === 1) p.gshift[buttonIdx] = binding;
  else p.buttons[buttonIdx] = binding;

  updateDirtyHeader({
    edited: true,
    reason: `${btnMeta.short}${layer === 1 ? " (G-Shift)" : ""} → Macro "${macro.name}" (Sec ${sector}) on ${slotDisplayName(slot)}`,
  });
  if (resuming && state.autoSave && !state.usingRom) {
    return await saveChangesToMouse({ auto: true, resuming: true });
  }
  if (!resuming) {
    toast(`Assigned "${macro.name}" (Sector ${sector}) to ${btnMeta.short}${layer === 1 ? " · G-Shift" : ""}`, "success", 3000);
  }
  renderAll();
  return "ok";
}

function createMacroFromTemplate(templateKey) {
  const templates = {
    blank: { name: "New Macro", mode: "once", gapMs: 25, steps: [{ kind: "key", modifiers: 0, usage: KEYS.a, holdMs: 0 }] },
    copypaste: {
      name: "Copy & Paste",
      mode: "once",
      gapMs: 30,
      steps: [
        { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.c, holdMs: 0 },
        { kind: "delay", ms: 60 },
        { kind: "key", modifiers: MODIFIERS.ctrl, usage: KEYS.v, holdMs: 0 },
      ],
    },
    doubleclick: {
      name: "Double Click",
      mode: "once",
      gapMs: 0,
      steps: [
        { kind: "click", button: 1, holdMs: 25 },
        { kind: "delay", ms: 40 },
        { kind: "click", button: 1, holdMs: 25 },
      ],
    },
    text: {
      name: "Quick Text",
      mode: "once",
      gapMs: 15,
      steps: [{ kind: "text", text: "gg" }, { kind: "key", modifiers: 0, usage: KEYS.enter, holdMs: 0 }],
    },
    repeattest: {
      name: "Repeat While Held (Test)",
      mode: "while-held",
      repeatDelayMs: 130,
      gapMs: 0,
      steps: [{ kind: "key", modifiers: 0, usage: KEYS.a, holdMs: 20 }],
    },
  };
  const tpl = templates[templateKey] ?? templates.blank;
  const created = {
    id: makeMacroId(),
    name: tpl.name,
    mode: tpl.mode ?? "once",
    repeatDelayMs: normalizeRepeatDelayMs(tpl.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS),
    gapMs: tpl.gapMs,
    steps: tpl.steps.map((s) => ({ ...s })),
    updatedAt: new Date().toISOString(),
  };
  state.macroLibrary.macros.unshift(created);
  state.selectedMacroId = created.id;
  persistMacroLibrary();
  renderMacrosTab($("#tab-panel"));
}

function renderMacrosTab(panel) {
  const devId = currentMacroDeviceKey();
  const sectorSize = state.info?.sectorSize ?? 255;
  const capacity = sectorSize - 2;
  const pool = inspectMacroPool(state.macroSectors, state.profiles, state.macroLibrary, devId);
  const usedMacros = pool.filter((p) => p.kind === "macro").length;
  const unknownCount = pool.filter((p) => p.kind === "unknown").length;
  const freeCount = pool.filter((p) => p.kind === "free").length;
  const selected = state.macroLibrary.macros.find((m) => m.id === state.selectedMacroId) ?? null;
  const selectedSector = selected ? getMacroSectorForId(selected.id) : null;

  const poolCellsHtml = pool
    .map((cell) => {
      const owner = cell.ownedMacroId ? state.macroLibrary.macros.find((m) => m.id === cell.ownedMacroId) : null;
      const isSel = selectedSector !== null && cell.sector === selectedSector;
      const cls =
        cell.kind === "macro"
          ? `macro-sector-cell is-macro ${isSel ? "is-selected" : ""}`
          : cell.kind === "unknown"
          ? "macro-sector-cell is-unknown"
          : "macro-sector-cell";
      const tip =
        cell.kind === "macro"
          ? `Sector ${cell.sector}: ${owner ? owner.name : "Onboard macro"} (${cell.byteLength}/${capacity} B)`
          : cell.kind === "unknown"
          ? `Sector ${cell.sector}: Non-blank auxiliary flash data (preserved untouched)`
          : `Sector ${cell.sector}: Blank (free — ${capacity} B available)`;
      return `<button type="button" class="${cls}" ${cell.ownedMacroId ? `data-select-macro="${esc(cell.ownedMacroId)}"` : "disabled"} title="${esc(tip)}">S${cell.sector}</button>`;
    })
    .join("");

  const listHtml =
    state.macroLibrary.macros.length > 0
      ? state.macroLibrary.macros
          .map((m) => {
            const sec = getMacroSectorForId(m.id);
            const synced = sec !== null ? isMacroSyncedWithFlash(m) : false;
            const refs = sec !== null ? macroReferences(state.profiles, sec) : [];
            let bytesInfo = `${m.steps.length} step${m.steps.length === 1 ? "" : "s"}`;
            try {
              const { bytes } = compileMacroBytecode(m);
              bytesInfo = `${m.steps.length} step${m.steps.length === 1 ? "" : "s"} · ${bytes.length} B`;
            } catch {
              // invalid step handled in editor
            }
            const statusBadge =
              sec !== null
                ? synced
                  ? `<span class="macro-badge is-onboard">SEC ${sec}</span>`
                  : `<span class="macro-badge is-unsynced">SEC ${sec} · EDITED</span>`
                : `<span class="macro-badge">DRAFT</span>`;
            const refBadge =
              refs.length > 0
                ? `<span class="macro-badge is-assigned">${refs.length} BTN${refs.length === 1 ? "" : "S"}</span>`
                : "";
            const repeatBadge =
              m.mode === "while-held"
                ? `<span class="macro-badge is-repeat" title="Repeats while held (opcode 0x02)">↻ HOLD</span>`
                : "";
            return `
              <button type="button" class="macro-list-item ${m.id === state.selectedMacroId ? "is-selected" : ""}" data-select-macro="${esc(m.id)}">
                <div class="macro-list-item-head">
                  <span class="macro-list-name">${esc(m.name)}</span>
                  ${statusBadge}
                </div>
                <div class="macro-list-meta">
                  <span>${esc(bytesInfo)}</span>
                  ${repeatBadge}
                  ${refBadge}
                </div>
              </button>
            `;
          })
          .join("")
      : `<div style="font-size:12px;color:var(--text-2);padding:8px 2px">No macros yet. Click <strong>+ New Macro</strong> or pick a starter template on the right.</div>`;

  // Build right-column editor
  let editorHtml = "";
  if (!selected) {
    editorHtml = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Onboard Hardware Macros</h3>
            <p class="card-sub">
              Compiled to Logitech <code>macroFormat 1</code> bytecode and flashed directly into spare mouse sectors (<code>S${pool[0]?.sector ?? 6}–S${pool[pool.length - 1]?.sector ?? 15}</code>) with CRC-16 verification. Runs on any OS with zero background software.
            </p>
          </div>
        </div>
        <div class="btn-row" style="margin-bottom:14px">
          <button type="button" class="btn btn-primary" data-create-template="blank">+ New Blank Macro</button>
          <button type="button" class="btn btn-secondary" data-create-template="repeattest">Template: ↻ Repeat While Held</button>
          <button type="button" class="btn btn-secondary" data-create-template="copypaste">Template: Copy &amp; Paste</button>
          <button type="button" class="btn btn-secondary" data-create-template="doubleclick">Template: Double Click</button>
          <button type="button" class="btn btn-secondary" data-create-template="text">Template: Quick Text</button>
        </div>
        <p style="font-size:12px;color:var(--text-2);margin:0">
          Onboard macros support keys, modifiers, ASCII text, mouse clicks, scroll/tilt, pointer moves, media keys, delays, and hardware <code>0x02</code> Repeat While Held playback up to ${capacity} bytes per macro.
        </p>
      </div>
    `;
  } else {
    let compileError = null;
    let compiledBytes = new Uint8Array(0);
    let compiledOps = [];
    try {
      const res = compileMacroBytecode(selected);
      compiledBytes = res.bytes;
      compiledOps = res.rawSteps;
    } catch (err) {
      compileError = err.message;
    }
    const byteCount = compiledBytes.length;
    const pct = Math.min(100, Math.round((byteCount / capacity) * 100));
    const overCap = byteCount > capacity;
    const synced = selectedSector !== null && isMacroSyncedWithFlash(selected);
    const refs = selectedSector !== null ? macroReferences(state.profiles, selectedSector) : [];

    const keyEntries = Object.entries(KEYS).sort((a, b) => a[1] - b[1]);
    const consumerEntries = Object.entries(CONSUMER);
    const modPairs = [
      ["Ctrl", MODIFIERS.ctrl],
      ["Shift", MODIFIERS.shift],
      ["Alt", MODIFIERS.alt],
      ["Super", MODIFIERS.super],
    ];

    const stepsRowsHtml =
      selected.steps.length > 0
        ? selected.steps
            .map((step, idx) => {
              const num = String(idx + 1).padStart(2, "0");
              let badgeCls = "kind-key";
              let badgeTxt = step.kind;
              let ctrlHtml = "";

              if (step.kind === "key" || step.kind === "key-down" || step.kind === "key-up") {
                badgeCls = "kind-key";
                badgeTxt = step.kind === "key" ? "KEY" : step.kind === "key-down" ? "DOWN" : "UP";
                ctrlHtml = `
                  <select class="field-select" data-step-idx="${idx}" data-step-field="kind" style="width:82px">
                    <option value="key" ${step.kind === "key" ? "selected" : ""}>Tap</option>
                    <option value="key-down" ${step.kind === "key-down" ? "selected" : ""}>Hold</option>
                    <option value="key-up" ${step.kind === "key-up" ? "selected" : ""}>Release</option>
                  </select>
                  ${modPairs
                    .map(
                      ([lbl, bit]) =>
                        `<button type="button" class="macro-mod-mini ${step.modifiers & bit ? "is-on" : ""}" data-step-idx="${idx}" data-step-mod="${bit}">${lbl}</button>`
                    )
                    .join("")}
                  <select class="field-select" data-step-idx="${idx}" data-step-field="usage" style="min-width:92px;flex:1">
                    <option value="0">(Mod only)</option>
                    ${keyEntries
                      .map(([k, u]) => `<option value="${u}" ${step.usage === u ? "selected" : ""}>${esc(k.toUpperCase())}</option>`)
                      .join("")}
                  </select>
                  ${
                    step.kind === "key"
                      ? `<span class="macro-inline-unit"><input type="number" class="field-input" data-step-idx="${idx}" data-step-field="holdMs" value="${step.holdMs || 0}" min="0" max="60000" step="5" style="width:62px" title="Hold duration (ms, 0 = instant tap)" /><span>ms</span></span>`
                      : ""
                  }
                `;
              } else if (step.kind === "text") {
                badgeCls = "kind-text";
                badgeTxt = "TEXT";
                ctrlHtml = `<input type="text" class="field-input" data-step-idx="${idx}" data-step-field="text" value="${esc(step.text)}" placeholder="ASCII text to type…" style="flex:1;min-width:160px" />`;
              } else if (step.kind === "delay") {
                badgeCls = "kind-delay";
                badgeTxt = "WAIT";
                ctrlHtml = `
                  <input type="number" class="field-input" data-step-idx="${idx}" data-step-field="ms" value="${step.ms}" min="1" max="600000" step="10" style="width:104px" />
                  <span style="font-family:var(--font-mono);font-size:11px;color:var(--text-2)">ms</span>
                `;
              } else if (step.kind === "click" || step.kind === "button-down" || step.kind === "button-up") {
                badgeCls = "kind-click";
                badgeTxt = "MOUSE";
                ctrlHtml = `
                  <select class="field-select" data-step-idx="${idx}" data-step-field="kind" style="width:94px">
                    <option value="click" ${step.kind === "click" ? "selected" : ""}>Click</option>
                    <option value="button-down" ${step.kind === "button-down" ? "selected" : ""}>Hold</option>
                    <option value="button-up" ${step.kind === "button-up" ? "selected" : ""}>Release</option>
                  </select>
                  <select class="field-select" data-step-idx="${idx}" data-step-field="button" style="flex:1;min-width:130px">
                    ${MOUSE_BUTTON_LIST.map((b) => `<option value="${b.num}" ${step.button === b.num ? "selected" : ""}>${esc(b.label)}</option>`).join("")}
                  </select>
                  ${
                    step.kind === "click"
                      ? `<span class="macro-inline-unit"><input type="number" class="field-input" data-step-idx="${idx}" data-step-field="holdMs" value="${step.holdMs || 0}" min="0" max="60000" step="5" style="width:62px" title="Hold duration (ms)" /><span>ms</span></span>`
                      : ""
                  }
                `;
              } else if (step.kind === "scroll" || step.kind === "hscroll") {
                badgeCls = "kind-scroll";
                badgeTxt = "SCROLL";
                ctrlHtml = `
                  <select class="field-select" data-step-idx="${idx}" data-step-field="kind" style="width:110px">
                    <option value="scroll" ${step.kind === "scroll" ? "selected" : ""}>Vertical</option>
                    <option value="hscroll" ${step.kind === "hscroll" ? "selected" : ""}>Horizontal</option>
                  </select>
                  <input type="number" class="field-input" data-step-idx="${idx}" data-step-field="amount" value="${step.amount}" min="-1000" max="1000" step="1" style="width:92px" />
                  <span style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-2)">clicks (+ up/right, − down/left)</span>
                `;
              } else if (step.kind === "move") {
                badgeCls = "kind-scroll";
                badgeTxt = "MOVE";
                ctrlHtml = `
                  <span style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-2)">dX</span>
                  <input type="number" class="field-input" data-step-idx="${idx}" data-step-field="dx" value="${step.dx}" min="-32767" max="32767" style="width:84px" />
                  <span style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-2)">dY</span>
                  <input type="number" class="field-input" data-step-idx="${idx}" data-step-field="dy" value="${step.dy}" min="-32767" max="32767" style="width:84px" />
                `;
              } else if (step.kind === "media") {
                badgeCls = "kind-media";
                badgeTxt = "MEDIA";
                ctrlHtml = `
                  <select class="field-select" data-step-idx="${idx}" data-step-field="usage" style="flex:1;min-width:160px">
                    ${consumerEntries
                      .map(
                        ([k, u]) => `<option value="${u}" ${step.usage === u ? "selected" : ""}>${esc(CONSUMER_LABELS[k] ?? k)}</option>`
                      )
                      .join("")}
                  </select>
                `;
              }

              return `
                <div class="macro-step-row">
                  <span class="macro-step-index">${num}</span>
                  <span class="macro-step-kind ${badgeCls}">${badgeTxt}</span>
                  <div class="macro-step-controls">${ctrlHtml}</div>
                  <div class="macro-step-actions">
                    <button type="button" class="btn-icon-mini" data-step-move="${idx}" data-move-dir="-1" ${idx === 0 ? "disabled" : ""} title="Move up">↑</button>
                    <button type="button" class="btn-icon-mini" data-step-move="${idx}" data-move-dir="1" ${idx === selected.steps.length - 1 ? "disabled" : ""} title="Move down">↓</button>
                    <button type="button" class="btn-icon-mini" data-step-remove="${idx}" title="Remove step">×</button>
                  </div>
                </div>
              `;
            })
            .join("")
        : `<div style="padding:18px 12px;border:1px dashed var(--border);text-align:center;font-size:12px;color:var(--text-2)">No steps yet — click <strong>Record Keys</strong> or add a step above.</div>`;

    const positions = state.dev.modelInfo.positions;
    const orderedButtons = HERO_BUTTONS.map((hb) => {
      const hwSlot = positions.indexOf(hb.heroSlot);
      return { hwSlot: hwSlot >= 0 ? hwSlot : hb.heroSlot, heroSlot: hb.heroSlot, label: hb.name };
    });
    const defaultAssignHero = 4; // G5 · Forward (safer default than Left Click)

    const refsChipsHtml =
      refs.length > 0
        ? refs
            .map((r) => {
              const meta = buttonMetaForSlot(r.buttonIdx, positions);
              return `
                <span class="macro-ref-chip">
                  ${esc(slotDisplayName(r.slot))} · ${esc(meta.short)}${r.layer === 1 ? " (G-Shift)" : ""}
                  <button type="button" data-unbind-ref="${r.slot}:${r.layer}:${r.buttonIdx}" title="Unbind this button">×</button>
                </span>
              `;
            })
            .join("")
        : `<span style="font-size:12px;color:var(--text-2)">Not bound to any button yet.</span>`;

    const isRepeatHeld = selected.mode === "while-held";
    const repeatDelayMs = normalizeRepeatDelayMs(selected.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS);
    const repeatWaitRowHtml = isRepeatHeld
      ? `
        <div class="macro-step-row is-locked-repeat">
          <span class="macro-step-index is-repeat" title="Repeats from step 1 after this wait">↻</span>
          <span class="macro-step-kind kind-delay">WAIT</span>
          <div class="macro-step-controls">
            <input type="number" id="inp-macro-repeat-delay" class="field-input" value="${repeatDelayMs}" min="${MIN_REPEAT_LOOP_MS}" max="600000" step="10" style="width:104px" />
            <span style="font-family:var(--font-mono);font-size:11px;color:var(--text-2)">ms</span>
            <span class="macro-repeat-lock-hint">before repeating (min ${MIN_REPEAT_LOOP_MS} ms · required)</span>
          </div>
          <div class="macro-step-actions">
            <span class="macro-step-locked-pill" title="Required minimum ${MIN_REPEAT_LOOP_MS} ms loop delay cannot be deleted while Repeat While Held is active">🔒</span>
          </div>
        </div>
      `
      : "";
    const flashBtnLabel =
      selectedSector !== null
        ? synced
          ? `Flashed · Sector ${selectedSector} ✓`
          : `Update Sector ${selectedSector}`
        : "Flash to Mouse";

    editorHtml = `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Edit Macro${selectedSector !== null ? ` — Sector ${selectedSector}` : " (Draft)"}</h3>
            <p class="card-sub">
              Onboard <code>macroFormat 1</code> · ${
                isRepeatHeld
                  ? "loops while button is held via opcode <code>0x02</code> (<code>repeat-while-pressed</code>)."
                  : "plays once per button press with zero background software."
              }${helpIcon("Logitech HID++ 0x8100 macroFormat 1 bytecode: compiled into a CRC-16 sealed flash sector (253 B max on 255-byte sectors) and triggered directly by mouse firmware. Repeat While Held emits the 1-byte 0x02 opcode right before 0xFF END.", "About Onboard Macro Format 1")}
            </p>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-sm" id="btn-macro-flash" ${
              state.usingRom || state.busy || overCap || Boolean(compileError) || selected.steps.length === 0 ? "disabled" : ""
            }>
              ${esc(flashBtnLabel)}
            </button>
            ${
              selectedSector !== null
                ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-macro-erase" ${state.usingRom || state.busy ? "disabled" : ""} title="Unbind any buttons and erase this macro sector from mouse flash (keeps local draft)">Clear Flash</button>`
                : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" id="btn-macro-dup">Duplicate</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-macro-delete" ${state.busy ? "disabled" : ""}>Delete</button>
          </div>
        </div>

        <div class="macro-editor-head">
          <div>
            <label class="macro-field-label" for="inp-macro-name">Macro Name</label>
            <input type="text" id="inp-macro-name" class="field-input" value="${esc(selected.name)}" maxlength="48" placeholder="Macro name" />
          </div>
          <div>
            <label class="macro-field-label">Playback Mode${helpIcon("Play Once stops at 0xFF END. Repeat While Held appends HID++ macroFormat 1 opcode 0x02 (repeat-while-pressed) before 0xFF END so mouse firmware loops from step 1 while the button stays pressed. Enforces a 20 ms minimum cycle delay to prevent USB HID flooding.", "About Playback Mode")}</label>
            <div class="segmented" role="group" aria-label="Macro playback mode">
              <button type="button" class="seg-btn btn-sm ${!isRepeatHeld ? "is-active" : ""}" data-macro-mode="once">Once</button>
              <button type="button" class="seg-btn btn-sm ${isRepeatHeld ? "is-active" : ""}" data-macro-mode="while-held">↻ While Held</button>
            </div>
          </div>
          <div>
            <label class="macro-field-label" for="inp-macro-gap">Step Gap (ms)${helpIcon("Automatic delay inserted between consecutive steps (and typed characters). 15–30 ms helps prevent dropped keys in games.", "About Step Gap")}</label>
            <input type="number" id="inp-macro-gap" class="field-input" value="${selected.gapMs || 0}" min="0" max="10000" step="5" />
          </div>
        </div>

        ${
          isRepeatHeld
            ? `
              <div class="macro-repeat-note">
                <strong>↻ ONBOARD LOOP (0x02)</strong>
                Loops from step 1 while the assigned button is held and stops on release. A required wait step (min ${MIN_REPEAT_LOOP_MS} ms) stays pinned at the end of the sequence to prevent USB HID flooding.
              </div>
            `
            : ""
        }

        <div class="macro-meter">
          <div class="macro-meter-head ${overCap || compileError ? "is-over" : ""}">
            <span>${compileError ? `Error: ${esc(compileError)}` : `ONBOARD SIZE: ${byteCount} / ${capacity} BYTES (${pct}%) · CRC-16 SEALED`}</span>
            <span>${compiledOps.length} op${compiledOps.length === 1 ? "" : "s"} + END</span>
          </div>
          <div class="macro-meter-bar">
            <div class="macro-meter-fill ${overCap ? "is-over" : pct > 80 ? "is-warn" : ""}" style="width:${pct}%"></div>
          </div>
        </div>

        <div class="macro-recorder-strip ${state.recordingMacro ? "is-recording" : ""}">
          <div class="btn-row">
            <button type="button" class="btn btn-sm ${state.recordingMacro ? "btn-primary" : "btn-secondary"}" id="btn-macro-record">
              ${state.recordingMacro ? `<span class="macro-rec-dot"></span> Stop Recording (Esc)` : "● Record Keys"}
            </button>
            <label class="chip-toggle" style="user-select:none">
              <input type="checkbox" id="chk-macro-delays" ${state.macroCaptureDelays ? "checked" : ""} style="accent-color:var(--accent)" />
              Capture timing
            </label>
            <span id="macro-rec-counter" style="font-family:var(--font-mono);font-size:11px;color:var(--text-2)">
              ${state.recordingMacro ? "Listening — press keys (Esc to finish)…" : "Record live keystrokes & modifiers into steps"}
            </span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-macro-clear-steps" ${selected.steps.length === 0 ? "disabled" : ""}>Clear Steps</button>
        </div>

        <div class="macro-add-bar">
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="key">+ Key</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="text">+ Type Text</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="delay">+ Delay</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="click">+ Mouse Click</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="scroll">+ Scroll</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="move">+ Pointer Move</button>
          <button type="button" class="btn btn-secondary btn-sm" data-add-step="media">+ Media Key</button>
        </div>

        <div class="macro-steps-list">${stepsRowsHtml}${repeatWaitRowHtml}</div>

        <div class="macro-assign-box">
          <div class="macro-field-label" style="margin-bottom:6px">Assigned Buttons</div>
          <div class="btn-row" style="margin-bottom:8px">${refsChipsHtml}</div>
          <div class="macro-assign-row">
            <select id="sel-macro-assign-btn" class="field-select" style="flex:1;min-width:170px" ${state.usingRom ? "disabled" : ""}>
              ${orderedButtons.map((b) => `<option value="${b.hwSlot}" ${b.heroSlot === defaultAssignHero ? "selected" : ""}>${esc(b.label)}</option>`).join("")}
            </select>
            <select id="sel-macro-assign-layer" class="field-select" style="width:130px" ${state.usingRom ? "disabled" : ""}>
              <option value="0">Normal Layer</option>
              ${state.info.hasGshift ? `<option value="1">G-Shift Layer</option>` : ""}
            </select>
            <button type="button" class="btn btn-primary btn-sm" id="btn-macro-assign-now" ${
              state.usingRom || state.busy || overCap || Boolean(compileError) || selected.steps.length === 0 ? "disabled" : ""
            }>
              Assign on ${esc(slotDisplayName(state.editingSlot))}
            </button>
          </div>
        </div>

        ${
          !compileError && compiledBytes.length > 0
            ? `
              <details class="macro-bytecode-details">
                <summary>Inspect compiled macroFormat 1 bytecode (${byteCount} bytes)</summary>
                <div class="macro-bytecode-ops">${esc([...compiledOps.map(describeRawOp), "END"].join("  ·  "))}</div>
                <div class="macro-bytecode-hex">${esc(bytesToHex(compiledBytes, " "))}</div>
              </details>
            `
            : ""
        }
      </div>
    `;
  }

  panel.innerHTML = `
    <div class="macros-layout">
      <div class="card">
        <div class="card-head" style="margin-bottom:12px">
          <div>
            <h3>Macro Library</h3>
            <p class="card-sub">${usedMacros} onboard · ${freeCount} free slot${freeCount === 1 ? "" : "s"}</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-macro-new">+ New</button>
        </div>

        <div class="macro-pool-box">
          <div class="macro-pool-head">
            <span>Onboard Flash Pool (${pool.length} sectors)</span>
            ${helpIcon(`Spare flash sectors after user profiles (S${pool[0]?.sector ?? 6}–S${pool[pool.length - 1]?.sector ?? 15}). Each sector holds one CRC-16-sealed macro up to ${capacity} bytes. Non-blank unknown sectors${unknownCount ? ` (${unknownCount} detected)` : ""} are strictly preserved untouched.`, "About Onboard Macro Flash Pool")}
          </div>
          <div class="macro-pool-grid">${poolCellsHtml}</div>
        </div>

        <div class="macro-list">${listHtml}</div>
      </div>

      <div>${editorHtml}</div>
    </div>
  `;

  bindMacrosEvents(panel, selected);
}

function bindMacrosEvents(panel, selected) {
  const newBtn = $("#btn-macro-new", panel);
  if (newBtn) {
    newBtn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      createMacroFromTemplate("blank");
    };
  }

  for (const btn of $$("[data-create-template]", panel)) {
    btn.onclick = () => createMacroFromTemplate(btn.dataset.createTemplate);
  }

  for (const btn of $$("[data-select-macro]", panel)) {
    btn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      state.selectedMacroId = btn.dataset.selectMacro;
      renderMacrosTab(panel);
    };
  }

  if (!selected) return;

  const nameInp = $("#inp-macro-name", panel);
  if (nameInp) {
    nameInp.oninput = () => {
      selected.name = nameInp.value.trim() || "Untitled Macro";
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      const row = $(`[data-select-macro="${CSS.escape(selected.id)}"] .macro-list-name`, panel);
      if (row) row.textContent = selected.name;
    };
  }

  for (const btn of $$("[data-macro-mode]", panel)) {
    btn.onclick = () => {
      const nextMode = btn.dataset.macroMode === "while-held" ? "while-held" : "once";
      if ((selected.mode ?? "once") === nextMode) return;
      selected.mode = nextMode;
      if (nextMode === "while-held") {
        // If the macro already ended with a manual Wait step, promote it into the locked repeat wait cleanly
        if (selected.steps.length > 0 && selected.steps[selected.steps.length - 1]?.kind === "delay") {
          const popped = selected.steps.pop();
          selected.repeatDelayMs = normalizeRepeatDelayMs(popped.ms, DEFAULT_REPEAT_DELAY_MS);
        } else if (!Number.isFinite(Number(selected.repeatDelayMs))) {
          selected.repeatDelayMs = normalizeRepeatDelayMs(selected.gapMs || DEFAULT_REPEAT_DELAY_MS, DEFAULT_REPEAT_DELAY_MS);
        } else {
          selected.repeatDelayMs = normalizeRepeatDelayMs(selected.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS);
        }
      }
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  const repeatDelayInp = $("#inp-macro-repeat-delay", panel);
  if (repeatDelayInp) {
    repeatDelayInp.onchange = () => {
      selected.repeatDelayMs = normalizeRepeatDelayMs(repeatDelayInp.value, MIN_REPEAT_LOOP_MS);
      repeatDelayInp.value = String(selected.repeatDelayMs);
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  const gapInp = $("#inp-macro-gap", panel);
  if (gapInp) {
    gapInp.onchange = () => {
      selected.gapMs = Math.max(0, Math.min(10000, Math.round(Number(gapInp.value) || 0)));
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  const recBtn = $("#btn-macro-record", panel);
  if (recBtn) {
    recBtn.onclick = () => {
      if (state.recordingMacro) stopMacroRecording({ discard: false, rerender: true });
      else startMacroRecording();
    };
  }

  const delayChk = $("#chk-macro-delays", panel);
  if (delayChk) {
    delayChk.onchange = () => {
      state.macroCaptureDelays = delayChk.checked;
    };
  }

  const clearStepsBtn = $("#btn-macro-clear-steps", panel);
  if (clearStepsBtn) {
    clearStepsBtn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      selected.steps = [];
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  for (const btn of $$("[data-add-step]", panel)) {
    btn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      const kind = btn.dataset.addStep;
      if (kind === "key") selected.steps.push({ kind: "key", modifiers: 0, usage: KEYS.a, holdMs: 0 });
      else if (kind === "text") selected.steps.push({ kind: "text", text: "hello" });
      else if (kind === "delay") selected.steps.push({ kind: "delay", ms: 50 });
      else if (kind === "click") selected.steps.push({ kind: "click", button: 1, holdMs: 25 });
      else if (kind === "scroll") selected.steps.push({ kind: "scroll", amount: 3 });
      else if (kind === "move") selected.steps.push({ kind: "move", dx: 10, dy: 0 });
      else if (kind === "media") selected.steps.push({ kind: "media", usage: CONSUMER["play-pause"] });
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  for (const el of $$("[data-step-field]", panel)) {
    const idx = Number(el.dataset.stepIdx);
    const field = el.dataset.stepField;
    el.onchange = () => {
      const step = selected.steps[idx];
      if (!step) return;
      if (field === "kind") {
        step.kind = el.value;
        if (step.kind === "key" && step.holdMs === undefined) step.holdMs = 0;
        if (step.kind === "click" && step.holdMs === undefined) step.holdMs = 0;
      } else if (field === "text") {
        step.text = el.value;
      } else {
        step[field] = Number(el.value) || 0;
      }
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  for (const btn of $$("[data-step-mod]", panel)) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.stepIdx);
      const bit = Number(btn.dataset.stepMod);
      const step = selected.steps[idx];
      if (!step) return;
      step.modifiers = (step.modifiers || 0) ^ bit;
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  for (const btn of $$("[data-step-move]", panel)) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.stepMove);
      const dir = Number(btn.dataset.moveDir);
      const target = idx + dir;
      if (target < 0 || target >= selected.steps.length) return;
      const [item] = selected.steps.splice(idx, 1);
      selected.steps.splice(target, 0, item);
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  for (const btn of $$("[data-step-remove]", panel)) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.stepRemove);
      selected.steps.splice(idx, 1);
      selected.updatedAt = new Date().toISOString();
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  const flashBtn = $("#btn-macro-flash", panel);
  if (flashBtn) {
    flashBtn.onclick = () => {
      stopMacroRecording({ discard: false, rerender: false });
      flashMacroToMouse(selected.id);
    };
  }

  const eraseBtn = $("#btn-macro-erase", panel);
  if (eraseBtn) {
    eraseBtn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      eraseMacroFromMouse(selected.id, { deleteFromLibrary: false });
    };
  }

  const dupBtn = $("#btn-macro-dup", panel);
  if (dupBtn) {
    dupBtn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      const clone = {
        id: makeMacroId(),
        name: `${selected.name} (Copy)`,
        mode: selected.mode === "while-held" ? "while-held" : "once",
        repeatDelayMs: normalizeRepeatDelayMs(selected.repeatDelayMs, DEFAULT_REPEAT_DELAY_MS),
        gapMs: selected.gapMs,
        steps: selected.steps.map((s) => ({ ...s })),
        updatedAt: new Date().toISOString(),
      };
      state.macroLibrary.macros.unshift(clone);
      state.selectedMacroId = clone.id;
      persistMacroLibrary();
      renderMacrosTab(panel);
    };
  }

  const delBtn = $("#btn-macro-delete", panel);
  if (delBtn) {
    delBtn.onclick = () => {
      stopMacroRecording({ discard: true, rerender: false });
      eraseMacroFromMouse(selected.id, { deleteFromLibrary: true });
    };
  }

  const assignBtn = $("#btn-macro-assign-now", panel);
  if (assignBtn) {
    assignBtn.onclick = () => {
      stopMacroRecording({ discard: false, rerender: false });
      const hwSlot = Number($("#sel-macro-assign-btn", panel).value);
      const layer = Number($("#sel-macro-assign-layer", panel).value);
      assignMacroToButton(selected.id, state.editingSlot, layer, hwSlot);
    };
  }

  for (const btn of $$("[data-unbind-ref]", panel)) {
    btn.onclick = () => {
      if (state.usingRom || state.busy) return;
      const [slot, layer, buttonIdx] = btn.dataset.unbindRef.split(":").map(Number);
      ensureSlotSeeded(slot);
      const p = state.profiles.get(slot);
      if (!p) return;
      if (layer === 1) p.gshift[buttonIdx] = new Unassigned();
      else p.buttons[buttonIdx] = new Unassigned();
      const meta = buttonMetaForSlot(buttonIdx, state.dev.modelInfo.positions);
      updateDirtyHeader({
        edited: true,
        reason: `Unbound ${meta.short}${layer === 1 ? " (G-Shift)" : ""} macro on ${slotDisplayName(slot)}`,
      });
      renderAll();
    };
  }
}

// ---------------------------------------------------------------- TAB 4: LIGHTING (0x8070 / 0x8071 / 0x1300)

function parseHexRgb(h) {
  const clean = String(h ?? "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function renderLightingTab(panel) {
  if (state.ledZones.length === 0) {
    panel.innerHTML = `
      <div class="card">
        <h3>No Lighting Zones Detected</h3>
        <p class="card-sub">
          This ${esc(state.dev.model)} does not expose a supported HID++ lighting feature (<code>0x8070</code>, <code>0x8071</code>, or <code>0x1300</code>).
        </p>
      </div>
    `;
    return;
  }

  if (state.ledFeature === FEATURES.RGB_EFFECTS) {
    renderLighting8071Tab(panel);
    return;
  }
  if (state.ledFeature === FEATURES.LED_CONTROL) {
    renderLighting1300Tab(panel);
    return;
  }
  renderLighting8070Tab(panel);
}

function renderLighting8071Tab(panel) {
  const profile = currentProfile();
  const active = profile.getActive8071Led();
  const inactive = profile.getInactive8071Led();
  const hex = active.hexColor;
  const periodMs = active.effect === 0x0f ? active.periodMs || 32 : active.periodMs || (active.effect === 0x04 ? 5000 : 8000);
  const brightness = active.brightness;
  const waveDir = active.direction === 0x06 ? 0x06 : 0x01;

  // Determine which inactivity preset matches current inactive effect
  const isDimmedActive =
    inactive.effect !== 0x00 &&
    inactive.effect !== 0x10 &&
    inactive.effect === active.effect &&
    (inactive.effect !== 0x0a || inactive.hexColor === active.hexColor);
  const inactiveMode =
    inactive.effect === 0x00
      ? "off"
      : inactive.effect === 0x10
      ? "neutron"
      : isDimmedActive
      ? "dim"
      : inactive.effect === 0x0a
      ? "breathing"
      : "dim";
  const inactiveBright = inactive.brightness;
  const inactiveBreathHex = inactive.effect === 0x0a ? inactive.hexColor : "#00ffff";
  const inactiveBreathPeriod = inactive.effect === 0x0a ? inactive.periodMs || 5000 : 5000;

  const timerOptionsHtml = (selectedSec) => {
    const known = INACTIVITY_TIMER_OPTIONS.some((opt) => opt.seconds === selectedSec);
    const list = known
      ? INACTIVITY_TIMER_OPTIONS
      : [...INACTIVITY_TIMER_OPTIONS, { label: `${selectedSec} s (custom)`, seconds: selectedSec }];
    return list
      .map(
        (opt) =>
          `<option value="${opt.seconds === null ? "never" : opt.seconds}" ${
            opt.seconds === selectedSec ? "selected" : ""
          }>${esc(opt.label)}</option>`
      )
      .join("");
  };

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
    mode: "light",
    positions: state.dev.modelInfo.positions,
    hasRgb: true,
    leds: [active],
    selectedZone: 0,
  });

  const activeEffects = [0x00, 0x01, 0x0a, 0x03, 0x04, 0x0f];

  panel.innerHTML = `
    <div class="assignments-layout">
      <div class="card mouse-stage-card">
        <div style="font-weight:700;font-size:13px;color:var(--text-1)">LIGHTSYNC 8-LED Strip Preview</div>
        <div id="lighting-svg-host" style="width:100%">${svgHtml}</div>
        <div style="font-size:12px;color:var(--text-2);text-align:center">
          Onboard format-5 lighting saves directly to flash and persists over LIGHTSPEED without background software.
        </div>
      </div>

      <div class="card stack-lg">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>RGB Strip Lighting — ${esc(slotDisplayName(state.editingSlot))}</h3>
            <p class="card-sub">Feature <code>0x8071 RgbEffects</code> + Onboard Format 5 (8-LED LIGHTSYNC strip)${helpIcon("HID++ feature 0x8071 controls the G502 X PLUS 8-LED LIGHTSYNC strip and startup config. Onboard Format 5 stores active effects, idle lighting, and dim/sleep timers inside each 255-byte profile sector.", "About 0x8071 and Format 5")}</p>
          </div>
        </div>

        ${
          active.effect === 0x0c
            ? `<div class="alert alert-info" style="margin:0">
                <strong>Custom stored animation active</strong> (library slot ${active.slot + 1}). Choosing any built-in effect below switches this profile to that effect while leaving the stored animation intact.
              </div>`
            : ""
        }

        <div class="lighting-section-box">
          <div class="lighting-section-head">
            <span class="lighting-section-title">Active Lighting Effect</span>
            <span class="mono" style="font-size:11.5px;color:var(--text-2)">${esc(active.describe())}</span>
          </div>

          <div class="segmented" style="flex-wrap:wrap">
            ${activeEffects
              .map(
                (code) =>
                  `<button type="button" class="seg-btn ${active.effect === code ? "is-active" : ""}" data-led8071-effect="${code}" ${
                    state.usingRom ? "disabled" : ""
                  }>${esc(LED_EFFECT_LABELS[code])}</button>`
              )
              .join("")}
          </div>

          ${
            active.effect === 0x01 || active.effect === 0x0a
              ? `
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
                <input type="color" id="led-color-picker" value="${hex}" ${state.usingRom ? "disabled" : ""}
                  style="width:48px;height:38px;border:none;background:transparent;cursor:pointer" />
                <input type="text" id="led-color-hex" class="field-input mono" value="${hex}" style="width:120px" ${
                state.usingRom ? "disabled" : ""
              } />
                <div class="swatch-row">
                  ${COLOR_SWATCHES.map(
                    (c) => `<button type="button" class="swatch" style="background:${c}" data-swatch="${c}" title="${c}"></button>`
                  ).join("")}
                </div>
              </div>
            `
              : ""
          }

          ${
            active.effect === 0x04
              ? `
              <div>
                <div style="font-size:12px;color:var(--text-2);margin-bottom:6px">Wave Direction</div>
                <div class="segmented">
                  ${Object.entries(WAVE_DIRECTIONS)
                    .map(
                      ([dirCode, dirLabel]) =>
                        `<button type="button" class="seg-btn ${waveDir === Number(dirCode) ? "is-active" : ""}" data-wave-dir="${dirCode}" ${
                          state.usingRom ? "disabled" : ""
                        }>${esc(dirLabel)}</button>`
                    )
                    .join("")}
                </div>
              </div>
            `
              : ""
          }

          ${
            active.effect === 0x0a || active.effect === 0x03 || active.effect === 0x04
              ? `
              <div class="stack-lg" style="gap:10px">
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                    <span style="color:var(--text-2)">Animation Period</span>
                    <span class="mono" id="led-period-val">${periodMs} ms</span>
                  </div>
                  <div class="range-row">
                    <input type="range" id="led-period-slider" min="1000" max="20000" step="250" value="${Math.min(20000, Math.max(1000, periodMs))}" ${
                    state.usingRom ? "disabled" : ""
                  } />
                  </div>
                </div>
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                    <span style="color:var(--text-2)">Brightness</span>
                    <span class="mono" id="led-bright-val">${brightness}%</span>
                  </div>
                  <div class="range-row">
                    <input type="range" id="led-bright-slider" min="1" max="100" step="1" value="${brightness}" ${
                    state.usingRom ? "disabled" : ""
                  } />
                  </div>
                </div>
              </div>
            `
              : ""
          }

          ${
            active.effect === 0x0f
              ? `
              <div class="stack-lg" style="gap:10px">
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                    <span style="color:var(--text-2)">Frame Rate</span>
                    <span class="mono" id="led-frame-val">${periodMs} ms</span>
                  </div>
                  <div class="range-row">
                    <input type="range" id="led-frame-slider" min="32" max="64" step="2" value="${Math.min(64, Math.max(32, periodMs))}" ${
                    state.usingRom ? "disabled" : ""
                  } />
                  </div>
                </div>
                <div>
                  <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                    <span style="color:var(--text-2)">Brightness</span>
                    <span class="mono" id="led-bright-val">${brightness}%</span>
                  </div>
                  <div class="range-row">
                    <input type="range" id="led-bright-slider" min="1" max="100" step="1" value="${brightness}" ${
                    state.usingRom ? "disabled" : ""
                  } />
                  </div>
                </div>
              </div>
            `
              : ""
          }
        </div>

        <div class="lighting-section-box">
          <div class="lighting-section-head">
            <span class="lighting-section-title">Inactivity Lighting &amp; Sleep Timers</span>
            <span class="mono" style="font-size:11.5px;color:var(--text-2)">${esc(inactive.describe())}</span>
          </div>

          <div class="segmented" style="flex-wrap:wrap">
            <button type="button" class="seg-btn ${inactiveMode === "dim" ? "is-active" : ""}" data-inactive-mode="dim" ${
              state.usingRom ? "disabled" : ""
            }>Dim active</button>
            <button type="button" class="seg-btn ${inactiveMode === "neutron" ? "is-active" : ""}" data-inactive-mode="neutron" ${
              state.usingRom ? "disabled" : ""
            }>Neutron Null</button>
            <button type="button" class="seg-btn ${inactiveMode === "breathing" ? "is-active" : ""}" data-inactive-mode="breathing" ${
              state.usingRom ? "disabled" : ""
            }>Breathing</button>
            <button type="button" class="seg-btn ${inactiveMode === "off" ? "is-active" : ""}" data-inactive-mode="off" ${
              state.usingRom ? "disabled" : ""
            }>Off</button>
          </div>

          ${
            inactiveMode === "dim" && active.effect !== 0x00 && active.effect !== 0x01
              ? `
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <span style="color:var(--text-2)">Dimmed Brightness</span>
                  <span class="mono" id="led-dim-bright-val">${inactiveBright}%</span>
                </div>
                <div class="range-row">
                  <input type="range" id="led-dim-bright-slider" min="1" max="100" step="1" value="${inactiveBright}" ${
                  state.usingRom ? "disabled" : ""
                } />
                </div>
              </div>
            `
              : ""
          }

          ${
            inactiveMode === "breathing"
              ? `
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
                <input type="color" id="led-inactive-color-picker" value="${inactiveBreathHex}" ${state.usingRom ? "disabled" : ""}
                  style="width:42px;height:34px;border:none;background:transparent;cursor:pointer" />
                <input type="text" id="led-inactive-color-hex" class="field-input mono" value="${inactiveBreathHex}" style="width:110px" ${
                state.usingRom ? "disabled" : ""
              } />
                <div style="flex:1;min-width:160px">
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:2px">
                    <span style="color:var(--text-2)">Idle Brightness</span>
                    <span class="mono" id="led-inactive-bright-val">${inactiveBright}%</span>
                  </div>
                  <input type="range" id="led-inactive-bright-slider" min="1" max="100" step="1" value="${inactiveBright}" style="width:100%" ${
                  state.usingRom ? "disabled" : ""
                } />
                </div>
              </div>
            `
              : ""
          }

          <div class="timer-grid">
            <label style="display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--text-2)">
              Start inactivity effect after
              <select id="sel-dim-after" class="field-input" ${state.usingRom ? "disabled" : ""}>
                ${timerOptionsHtml(profile.dimAfterSeconds)}
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--text-2)">
              Turn all lights off after
              <select id="sel-lights-off-after" class="field-input" ${state.usingRom ? "disabled" : ""}>
                ${timerOptionsHtml(profile.lightsOffAfterSeconds)}
              </select>
            </label>
          </div>
        </div>

        ${
          state.startupEffect8071?.supported
            ? `
            <div class="global-redirect-row">
              <div>
                <strong>Device Startup Animation</strong> (<code>0x8071</code> NvConfig · currently ${
                  state.startupEffect8071.enabled ? "Enabled" : "Disabled"
                }) — device-wide setting shared across all profiles.
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-global">
                06 Global →
              </button>
            </div>
          `
            : ""
        }
      </div>
    </div>
  `;

  const applyActive8071 = (nextEff) => {
    if (state.usingRom) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    p.setActive8071Led(nextEff);
    // Keep "Dim active" synced if that's the current inactivity mode
    if (inactiveMode === "dim") {
      if (nextEff.effect === 0x00 || nextEff.effect === 0x01) {
        p.setInactive8071Led(nextEff);
      } else {
        const dimmed = makeDimmedCopy(nextEff, Math.min(inactiveBright, nextEff.brightness));
        p.setInactive8071Led(dimmed);
      }
    }
    updateDirtyHeader({ edited: true, reason: `G502 X PLUS lighting updated on ${slotDisplayName(state.editingSlot)}` });
    renderLightingTab(panel);
  };

  const makeDimmedCopy = (eff, dimBr) => {
    const br = Math.min(100, Math.max(1, dimBr));
    if (eff.effect === 0x0a) return LedEffect.breathing(eff.color, eff.periodMs || 8000, br, { layout8071: true });
    if (eff.effect === 0x03) return LedEffect.cycle(eff.periodMs || 8000, br, { layout8071: true });
    if (eff.effect === 0x04) return LedEffect.wave(eff.periodMs || 5000, eff.direction || 0x01, br, { layout8071: true });
    if (eff.effect === 0x0f) return LedEffect.pulsarPoint(eff.periodMs || 32, br, { layout8071: true });
    return LedEffect.for8071(eff);
  };

  const applyInactive8071 = (nextInactive) => {
    if (state.usingRom) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    p.setInactive8071Led(nextInactive);
    updateDirtyHeader({ edited: true, reason: `Inactivity lighting updated on ${slotDisplayName(state.editingSlot)}` });
    renderLightingTab(panel);
  };

  for (const btn of $$("[data-led8071-effect]", panel)) {
    btn.onclick = () => {
      const code = Number(btn.dataset.led8071Effect);
      const color = active.color.every((c) => c === 0) ? [6, 214, 240] : active.color;
      const keepAnimPeriod =
        (active.effect === 0x0a || active.effect === 0x03 || active.effect === 0x04) && active.periodMs >= 1000
          ? active.periodMs
          : null;
      if (code === 0x00) applyActive8071(LedEffect.off({ layout8071: true }));
      else if (code === 0x01) applyActive8071(LedEffect.fixed(color, { layout8071: true }));
      else if (code === 0x0a) applyActive8071(LedEffect.breathing(color, keepAnimPeriod ?? 5000, brightness, { layout8071: true }));
      else if (code === 0x03) applyActive8071(LedEffect.cycle(keepAnimPeriod ?? 8000, brightness, { layout8071: true }));
      else if (code === 0x04) applyActive8071(LedEffect.wave(keepAnimPeriod ?? 5000, waveDir, brightness, { layout8071: true }));
      else if (code === 0x0f) applyActive8071(LedEffect.pulsarPoint(active.effect === 0x0f ? periodMs : 32, brightness, { layout8071: true }));
    };
  }

  for (const btn of $$("[data-wave-dir]", panel)) {
    btn.onclick = () => {
      const dir = Number(btn.dataset.waveDir);
      applyActive8071(LedEffect.wave(periodMs, dir, brightness, { layout8071: true }));
    };
  }

  const picker = $("#led-color-picker", panel);
  const hexInput = $("#led-color-hex", panel);
  const updateActiveColor = (hexStr) => {
    const rgb = parseHexRgb(hexStr);
    if (!rgb) return;
    if (active.effect === 0x01) applyActive8071(LedEffect.fixed(rgb, { layout8071: true }));
    else if (active.effect === 0x0a) applyActive8071(LedEffect.breathing(rgb, periodMs, brightness, { layout8071: true }));
  };
  if (picker) picker.onchange = () => updateActiveColor(picker.value);
  if (hexInput) hexInput.onchange = () => updateActiveColor(hexInput.value);
  for (const sw of $$("[data-swatch]", panel)) {
    sw.onclick = () => updateActiveColor(sw.dataset.swatch);
  }

  const periodSlider = $("#led-period-slider", panel);
  if (periodSlider) {
    periodSlider.oninput = () => ($("#led-period-val", panel).textContent = `${periodSlider.value} ms`);
    periodSlider.onchange = () => {
      const pMs = Number(periodSlider.value);
      if (active.effect === 0x0a) applyActive8071(LedEffect.breathing(active.color, pMs, brightness, { layout8071: true }));
      else if (active.effect === 0x03) applyActive8071(LedEffect.cycle(pMs, brightness, { layout8071: true }));
      else if (active.effect === 0x04) applyActive8071(LedEffect.wave(pMs, waveDir, brightness, { layout8071: true }));
    };
  }

  const frameSlider = $("#led-frame-slider", panel);
  if (frameSlider) {
    frameSlider.oninput = () => ($("#led-frame-val", panel).textContent = `${frameSlider.value} ms`);
    frameSlider.onchange = () => {
      applyActive8071(LedEffect.pulsarPoint(Number(frameSlider.value), brightness, { layout8071: true }));
    };
  }

  const brightSlider = $("#led-bright-slider", panel);
  if (brightSlider) {
    brightSlider.oninput = () => ($("#led-bright-val", panel).textContent = `${brightSlider.value}%`);
    brightSlider.onchange = () => {
      const br = Number(brightSlider.value);
      if (active.effect === 0x0a) applyActive8071(LedEffect.breathing(active.color, periodMs, br, { layout8071: true }));
      else if (active.effect === 0x03) applyActive8071(LedEffect.cycle(periodMs, br, { layout8071: true }));
      else if (active.effect === 0x04) applyActive8071(LedEffect.wave(periodMs, waveDir, br, { layout8071: true }));
      else if (active.effect === 0x0f) applyActive8071(LedEffect.pulsarPoint(periodMs, br, { layout8071: true }));
    };
  }

  for (const btn of $$("[data-inactive-mode]", panel)) {
    btn.onclick = () => {
      const mode = btn.dataset.inactiveMode;
      if (mode === "off") applyInactive8071(LedEffect.off({ layout8071: true }));
      else if (mode === "neutron") applyInactive8071(LedEffect.neutronNull(32, 100, { layout8071: true }));
      else if (mode === "breathing") {
        const rgb = parseHexRgb(inactiveBreathHex) ?? [0, 255, 255];
        applyInactive8071(LedEffect.breathing(rgb, inactiveBreathPeriod, 50, { layout8071: true }));
      } else if (mode === "dim") {
        const dimTarget = active.effect === 0x00 || active.effect === 0x01 ? active : makeDimmedCopy(active, 50);
        applyInactive8071(dimTarget);
      }
    };
  }

  const dimBrightSlider = $("#led-dim-bright-slider", panel);
  if (dimBrightSlider) {
    dimBrightSlider.oninput = () => ($("#led-dim-bright-val", panel).textContent = `${dimBrightSlider.value}%`);
    dimBrightSlider.onchange = () => {
      applyInactive8071(makeDimmedCopy(active, Number(dimBrightSlider.value)));
    };
  }

  const inactColorPicker = $("#led-inactive-color-picker", panel);
  const inactColorHex = $("#led-inactive-color-hex", panel);
  const inactBrightSlider = $("#led-inactive-bright-slider", panel);
  const updateInactiveBreathing = (hexStr, brVal) => {
    const rgb = parseHexRgb(hexStr);
    if (!rgb) return;
    applyInactive8071(LedEffect.breathing(rgb, inactiveBreathPeriod, brVal, { layout8071: true }));
  };
  if (inactColorPicker) inactColorPicker.onchange = () => updateInactiveBreathing(inactColorPicker.value, inactiveBright);
  if (inactColorHex) inactColorHex.onchange = () => updateInactiveBreathing(inactColorHex.value, inactiveBright);
  if (inactBrightSlider) {
    inactBrightSlider.oninput = () => ($("#led-inactive-bright-val", panel).textContent = `${inactBrightSlider.value}%`);
    inactBrightSlider.onchange = () => updateInactiveBreathing(inactiveBreathHex, Number(inactBrightSlider.value));
  }

  const selDim = $("#sel-dim-after", panel);
  if (selDim) {
    selDim.onchange = () => {
      if (state.usingRom) return;
      ensureSlotSeeded(state.editingSlot);
      const p = currentProfile();
      p.dimAfterSeconds = selDim.value === "never" ? null : Number(selDim.value);
      updateDirtyHeader({ edited: true, reason: `Inactivity dim timer updated on ${slotDisplayName(state.editingSlot)}` });
      renderLightingTab(panel);
    };
  }

  const selOff = $("#sel-lights-off-after", panel);
  if (selOff) {
    selOff.onchange = () => {
      if (state.usingRom) return;
      ensureSlotSeeded(state.editingSlot);
      const p = currentProfile();
      p.lightsOffAfterSeconds = selOff.value === "never" ? null : Number(selOff.value);
      updateDirtyHeader({ edited: true, reason: `Lights-off timer updated on ${slotDisplayName(state.editingSlot)}` });
      renderLightingTab(panel);
    };
  }

  const gotoGlobalBtn = $("#btn-goto-global", panel);
  if (gotoGlobalBtn) {
    gotoGlobalBtn.onclick = () => setActiveTab("global");
  }
}

function renderLighting1300Tab(panel) {
  const zIdx = Math.min(state.selectedZone, state.ledZones.length - 1);
  const zone = state.ledZones[zIdx];
  const st = zone?.state ?? { mode: LED_1300_MODES.ON, brightness: 100, periodMs: 4000 };

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
    mode: "light",
    positions: state.dev.modelInfo.positions,
    hasRgb: true,
    leds: previewLedsForSvg(currentProfile()),
    selectedZone: zone?.ledType === 4 ? 1 : 0,
  });

  const modeChoices = [
    { mode: LED_1300_MODES.OFF, label: "Off" },
    { mode: LED_1300_MODES.ON, label: "On" },
    { mode: LED_1300_MODES.BREATHING, label: "Breathing" },
  ].filter((m) => zone && (zone.caps & m.mode));

  panel.innerHTML = `
    <div class="assignments-layout">
      <div class="card mouse-stage-card">
        <div style="font-weight:700;font-size:13px;color:var(--text-1)">Monochrome Blue LED Preview</div>
        <div id="lighting-svg-host" style="width:100%">${svgHtml}</div>
        <div style="font-size:12px;color:var(--text-2);text-align:center">
          Click either LED zone on the mouse to select it.
        </div>
      </div>

      <div class="card stack-lg">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Blue LED Control — ${esc(state.dev.model)}</h3>
            <p class="card-sub">Feature <code>0x1300 LedControl</code> (${state.ledZones.length} monochrome blue LED zones)${helpIcon("HID++ feature 0x1300 (LedControl): hardware controller for the G502 Proteus Core's monochrome blue DPI and G logo LEDs.", "About 0x1300 LedControl")}</p>
          </div>
        </div>

        <div class="segmented">
          ${state.ledZones
            .map(
              (z) =>
                `<button type="button" class="seg-btn ${z.index === zIdx ? "is-active" : ""}" data-led1300-zone="${z.index}">${esc(
                  z.label
                )}</button>`
            )
            .join("")}
        </div>

        <div>
          <div style="font-size:12px;color:var(--text-2);margin-bottom:8px">LED Mode</div>
          <div class="segmented">
            ${modeChoices
              .map(
                (m) =>
                  `<button type="button" class="seg-btn ${st.mode === m.mode ? "is-active" : ""}" data-led1300-mode="${m.mode}">${esc(
                    m.label
                  )}</button>`
              )
              .join("")}
          </div>
        </div>

        ${
          st.mode === LED_1300_MODES.BREATHING
            ? `
            <div class="stack-lg" style="gap:12px">
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <span style="color:var(--text-2)">Breathing Period</span>
                  <span class="mono" id="led1300-period-val">${st.periodMs} ms</span>
                </div>
                <div class="range-row">
                  <input type="range" id="led1300-period-slider" min="1000" max="10000" step="250" value="${Math.min(10000, Math.max(1000, st.periodMs))}" />
                </div>
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <span style="color:var(--text-2)">Brightness</span>
                  <span class="mono" id="led1300-bright-val">${st.brightness}%</span>
                </div>
                <div class="range-row">
                  <input type="range" id="led1300-bright-slider" min="1" max="100" step="1" value="${st.brightness}" />
                </div>
              </div>
            </div>
          `
            : ""
        }

        <div style="font-size:12px;color:var(--text-2)">
          Changes write directly via <code>0x1300 LedControl</code> and immediately hand DPI/profile indicator control back to the mouse firmware.
        </div>
      </div>
    </div>
  `;

  const apply1300 = async (nextState) => {
    const opLabel = `Update ${zone.label}`;
    const runLed = async ({ resuming = false } = {}) => {
      if (!state.dev || state.busy) return "skipped";
      if (state.linkLost) {
        if (!resuming) {
          recordInterruptedOp({ key: `led1300:${zone.index}`, label: opLabel, phase: "queued", run: runLed });
        }
        return "offline";
      }
      try {
        await state.dev.setLed1300State(zone.index, nextState);
        if (!resuming) toast(`${zone.label} updated.`, "success");
        if (state.activeTab === "lighting") renderLightingTab($("#tab-panel"));
        return "ok";
      } catch (err) {
        if (isLinkOfflineError(err)) {
          if (resuming) {
            setLinkLost(true, "interrupted", { silentToast: true });
          } else {
            recordInterruptedOp({ key: `led1300:${zone.index}`, label: opLabel, phase: "interrupted", run: runLed });
          }
          return "offline";
        }
        toast(`Failed to update ${zone.label}: ${err.message}`, "error");
        return "failed";
      }
    };
    await runLed();
  };

  for (const btn of $$("[data-led1300-zone]", panel)) {
    btn.onclick = () => {
      state.selectedZone = Number(btn.dataset.led1300Zone);
      renderLightingTab(panel);
    };
  }
  for (const el of $$(".mouse-led-zone", panel)) {
    el.onclick = () => {
      const svgZone = Number(el.dataset.zone);
      const target = state.ledZones.find((z) => (svgZone === 1 ? z.ledType === 4 : z.ledType === 2));
      state.selectedZone = target ? target.index : Math.min(svgZone, state.ledZones.length - 1);
      renderLightingTab(panel);
    };
  }
  for (const btn of $$("[data-led1300-mode]", panel)) {
    btn.onclick = () => {
      const mode = Number(btn.dataset.led1300Mode);
      apply1300({ mode, brightness: st.brightness || 100, periodMs: st.periodMs || 4000 });
    };
  }
  const pSlider = $("#led1300-period-slider", panel);
  if (pSlider) {
    pSlider.oninput = () => ($("#led1300-period-val", panel).textContent = `${pSlider.value} ms`);
    pSlider.onchange = () =>
      apply1300({ mode: LED_1300_MODES.BREATHING, brightness: st.brightness || 100, periodMs: Number(pSlider.value) });
  }
  const bSlider = $("#led1300-bright-slider", panel);
  if (bSlider) {
    bSlider.oninput = () => ($("#led1300-bright-val", panel).textContent = `${bSlider.value}%`);
    bSlider.onchange = () =>
      apply1300({ mode: LED_1300_MODES.BREATHING, brightness: Number(bSlider.value), periodMs: st.periodMs || 4000 });
  }
}

function renderLighting8070Tab(panel) {
  const profile = currentProfile();
  const zIdx = Math.min(state.selectedZone, state.ledZones.length - 1);
  const effect = profile.leds[zIdx] ?? LedEffect.off();
  const hex = effect.hexColor;
  const periodMs = effect.periodMs || 8000;
  const brightness = effect.brightness;

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
    mode: "light",
    positions: state.dev.modelInfo.positions,
    hasRgb: true,
    leds: profile.leds,
    selectedZone: state.syncLedZones ? null : zIdx,
  });

  panel.innerHTML = `
    <div class="assignments-layout">
      <div class="card mouse-stage-card">
        <div style="font-weight:700;font-size:13px;color:var(--text-1)">Live Lighting Preview</div>
        <div id="lighting-svg-host" style="width:100%">${svgHtml}</div>
        <div style="font-size:12px;color:var(--text-2);text-align:center">
          Click either illuminated zone on the mouse to select it.
        </div>
      </div>

      <div class="card stack-lg">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>RGB Lighting — ${esc(slotDisplayName(state.editingSlot))}</h3>
            <p class="card-sub">Feature <code>0x8070 ColorLedEffects</code> (${state.ledZones.length} zones)${helpIcon("HID++ feature 0x8070 (ColorLedEffects): controls the 2-zone RGB lighting (DPI indicator + G logo) on HERO, LIGHTSPEED, and Proteus Spectrum.", "About 0x8070 ColorLedEffects")}</p>
          </div>
        </div>

        <div class="switch-row">
          <div class="segmented">
            ${state.ledZones
              .map(
                (z) =>
                  `<button type="button" class="seg-btn ${z.index === zIdx ? "is-active" : ""}" data-led-zone="${z.index}">${esc(
                    z.label
                  )}</button>`
              )
              .join("")}
          </div>
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px">
            <input type="checkbox" id="chk-sync-zones" ${state.syncLedZones ? "checked" : ""} style="accent-color:var(--accent)" />
            Sync Both Zones
          </label>
        </div>

        <div>
          <div style="font-size:12px;color:var(--text-2);margin-bottom:8px">Effect Mode</div>
          <div class="segmented">
            ${[0x00, 0x01, 0x0a, 0x03]
              .map(
                (code) =>
                  `<button type="button" class="seg-btn ${effect.effect === code ? "is-active" : ""}" data-led-effect="${code}" ${
                    state.usingRom ? "disabled" : ""
                  }>${esc(LED_EFFECT_LABELS[code])}</button>`
              )
              .join("")}
          </div>
        </div>

        ${
          effect.effect === 0x01 || effect.effect === 0x0a
            ? `
            <div class="stack-lg" style="gap:12px">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
                <input type="color" id="led-color-picker" value="${hex}" ${state.usingRom ? "disabled" : ""}
                  style="width:48px;height:38px;border:none;background:transparent;cursor:pointer" />
                <input type="text" id="led-color-hex" class="field-input mono" value="${hex}" style="width:120px" ${
                state.usingRom ? "disabled" : ""
              } />
                <div class="swatch-row">
                  ${COLOR_SWATCHES.map(
                    (c) => `<button type="button" class="swatch" style="background:${c}" data-swatch="${c}" title="${c}"></button>`
                  ).join("")}
                </div>
              </div>
            </div>
          `
            : ""
        }

        ${
          effect.effect === 0x0a || effect.effect === 0x03
            ? `
            <div class="stack-lg" style="gap:12px">
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <span style="color:var(--text-2)">Animation Period</span>
                  <span class="mono" id="led-period-val">${periodMs} ms</span>
                </div>
                <div class="range-row">
                  <input type="range" id="led-period-slider" min="1000" max="20000" step="250" value="${periodMs}" ${
                  state.usingRom ? "disabled" : ""
                } />
                </div>
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <span style="color:var(--text-2)">Brightness</span>
                  <span class="mono" id="led-bright-val">${brightness}%</span>
                </div>
                <div class="range-row">
                  <input type="range" id="led-bright-slider" min="1" max="100" step="1" value="${brightness}" ${
                  state.usingRom ? "disabled" : ""
                } />
                </div>
              </div>
            </div>
          `
            : ""
        }

        <div style="font-size:12px;color:var(--text-2)">
          Active zone summary: <code>${esc(effect.describe())}</code>
        </div>
      </div>
    </div>
  `;

  const applyLedEffect = (nextEff) => {
    if (state.usingRom) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    const targets = state.syncLedZones ? state.ledZones.map((z) => z.index) : [zIdx];
    for (const tz of targets) {
      // Preserve unknown raw bytes if same effect type
      const prevRaw = p.leds[tz]?.raw ?? new Uint8Array(0);
      const eff = new LedEffect({
        effect: nextEff.effect,
        color: nextEff.color,
        periodMs: nextEff.periodMs,
        intensity: nextEff.intensity,
        raw: prevRaw,
      });
      p.leds[tz] = eff;
      if (state.editingSlot === state.activeSlot) {
        state.dev.setLed(tz, eff, 0).catch(() => {});
      }
    }
    updateDirtyHeader({ edited: true, reason: `RGB lighting updated on ${slotDisplayName(state.editingSlot)}` });
    renderLightingTab(panel);
  };

  $("#chk-sync-zones", panel).onchange = (e) => {
    state.syncLedZones = e.target.checked;
    renderLightingTab(panel);
  };
  for (const btn of $$("[data-led-zone]", panel)) {
    btn.onclick = () => {
      state.selectedZone = Number(btn.dataset.ledZone);
      renderLightingTab(panel);
    };
  }
  for (const el of $$(".mouse-led-zone", panel)) {
    el.onclick = () => {
      state.selectedZone = Number(el.dataset.zone);
      renderLightingTab(panel);
    };
  }
  for (const btn of $$("[data-led-effect]", panel)) {
    btn.onclick = () => {
      const code = Number(btn.dataset.ledEffect);
      const color = effect.color.every((c) => c === 0) ? [6, 214, 240] : effect.color;
      if (code === 0x00) applyLedEffect(LedEffect.off());
      else if (code === 0x01) applyLedEffect(LedEffect.fixed(color));
      else if (code === 0x0a) applyLedEffect(LedEffect.breathing(color, periodMs, brightness));
      else if (code === 0x03) applyLedEffect(LedEffect.cycle(periodMs, brightness));
    };
  }

  const picker = $("#led-color-picker", panel);
  const hexInput = $("#led-color-hex", panel);
  const updateColor = (hexStr) => {
    const rgb = parseHexRgb(hexStr);
    if (!rgb) return;
    if (effect.effect === 0x01) applyLedEffect(LedEffect.fixed(rgb));
    else if (effect.effect === 0x0a) applyLedEffect(LedEffect.breathing(rgb, periodMs, brightness));
  };
  if (picker) picker.onchange = () => updateColor(picker.value);
  if (hexInput) hexInput.onchange = () => updateColor(hexInput.value);
  for (const sw of $$("[data-swatch]", panel)) {
    sw.onclick = () => updateColor(sw.dataset.swatch);
  }

  const periodSlider = $("#led-period-slider", panel);
  if (periodSlider) {
    periodSlider.oninput = () => ($("#led-period-val", panel).textContent = `${periodSlider.value} ms`);
    periodSlider.onchange = () => {
      const pMs = Number(periodSlider.value);
      if (effect.effect === 0x0a) applyLedEffect(LedEffect.breathing(effect.color, pMs, brightness));
      else if (effect.effect === 0x03) applyLedEffect(LedEffect.cycle(pMs, brightness));
    };
  }
  const brightSlider = $("#led-bright-slider", panel);
  if (brightSlider) {
    brightSlider.oninput = () => ($("#led-bright-val", panel).textContent = `${brightSlider.value}%`);
    brightSlider.onchange = () => {
      const br = Number(brightSlider.value);
      if (effect.effect === 0x0a) applyLedEffect(LedEffect.breathing(effect.color, periodMs, br));
      else if (effect.effect === 0x03) applyLedEffect(LedEffect.cycle(periodMs, br));
    };
  }
}

// ---------------------------------------------------------------- TAB 4: PROFILES & BACKUPS

function renderProfilesTab(panel) {
  const count = state.info.profileCount;
  const enabledCount = Array.from({ length: count }, (_, idx) => findDirectoryEntry(idx + 1)).filter(
    (e) => e?.enabled
  ).length;

  const cardsHtml = Array.from({ length: count }, (_, idx) => {
    const slot = idx + 1;
    const p = state.profiles.get(slot);
    const entry = findDirectoryEntry(slot);
    const isActive = slot === state.activeSlot;
    const isEditing = slot === state.editingSlot;
    const isEmpty = state.emptySlots.has(slot);
    const isDirty = isSlotDirty(slot);
    const enabled = entry ? entry.enabled : false;
    const dpis =
      p
        ?.dpiLevels()
        .map((l) => (l.dpiY !== l.dpi ? `${l.dpi}×${l.dpiY}` : String(l.dpi)))
        .join(" / ") || "—";

    return `
      <article class="profile-card ${isActive ? "is-active-slot" : ""} ${!enabled && !state.usingRom ? "is-disabled-slot" : ""}">
        <div class="profile-card-head">
          <div class="btn-row">
            <span class="slot-tag ${isActive ? "is-live" : ""}">SLOT ${slot}${isActive ? " · ACTIVE" : ""}</span>
            ${!enabled && !state.usingRom ? `<span class="slot-tag is-disabled">OFF · SKIPPED</span>` : ""}
            ${isEditing ? `<span class="slot-tag" style="color:var(--accent)">EDITING</span>` : ""}
            ${isDirty ? `<span class="slot-tag" style="color:var(--amber)">MODIFIED</span>` : ""}
            ${isEmpty ? `<span class="slot-tag">BLANK FLASH${helpIcon("This user flash sector has never been written (erased 0xFF bytes). Enabling or editing it seeds a clean copy from factory ROM automatically.", "About Blank Flash")}</span>` : ""}
          </div>
          <label class="switch" title="${enabled ? `Skip slot ${slot} in profile cycle` : `Include slot ${slot} in profile cycle`}">
            <input type="checkbox" data-slot-enabled="${slot}" ${enabled ? "checked" : ""} ${
      state.usingRom || (enabled && enabledCount <= 1) ? "disabled" : ""
    } />
            <span class="switch-slider"></span>
          </label>
        </div>

        <div>
          <label style="font-size:11px;color:var(--text-3);display:block;margin-bottom:4px">Profile Name (max 24 UTF-16 chars${helpIcon("Onboard flash allocates 48 bytes (24 UTF-16LE code units) per profile slot for the profile label.", "About UTF-16 profile name limit")})</label>
          <input type="text" class="field-input" maxlength="24" data-slot-name="${slot}"
            value="${esc(p?.label ?? "")}" placeholder="Profile ${slot} (default)" ${state.usingRom ? "disabled" : ""} />
        </div>

        <div class="profile-meta">
          <span>${p?.reportRateHz ?? 0} Hz</span>
          <span>•</span>
          <span>DPI: ${esc(dpis)}</span>
        </div>

        <div class="btn-row">
          <button type="button" class="btn btn-sm ${isActive ? "btn-ghost" : "btn-accent"}" data-activate-slot="${slot}" ${
      isActive || state.usingRom ? "disabled" : ""
    }>
            ${isActive ? "Active on Mouse" : "Activate"}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-edit-slot="${slot}">Edit</button>
          <select class="field-select" style="width:auto;padding:4px 8px;font-size:12px" data-copy-from="${slot}" ${
      state.usingRom ? "disabled" : ""
    }>
            <option value="">Copy to…</option>
            ${Array.from({ length: count }, (_, j) => j + 1)
              .filter((other) => other !== slot)
              .map((other) => `<option value="${other}">Copy to Slot ${other}</option>`)
              .join("")}
          </select>
        </div>

        <div class="btn-row" style="border-top:1px solid var(--border);padding-top:10px">
          <button type="button" class="btn btn-ghost btn-sm" data-reset-rom="${slot}" ${state.usingRom ? "disabled" : ""}>
            Reset to ROM
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-export-slot="${slot}">
            Export .g502profile
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-import-slot="${slot}" ${state.usingRom ? "disabled" : ""}>
            Import…
          </button>
        </div>
      </article>
    `;
  }).join("");

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Onboard Profile Slots (${count} user + ${state.info.romProfileCount} factory ROM)</h3>
            <p class="card-sub">
              Toggle the switch on any card to include or skip that slot in the G9 profile-cycle rotation.
            </p>
          </div>
        </div>
        <div class="profile-grid">${cardsHtml}</div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Changes &amp; Saved Backups</h3>
            <p class="card-sub">
              ${getLiveChangesState().diff.items.length} live ${getLiveChangesState().diff.items.length === 1 ? "change" : "changes"} since latest backup · ${state.savedBackups.length} saved <code>g502-hub</code> ${state.savedBackups.length === 1 ? "backup" : "backups"}.
            </p>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-changes">
              Open Changes →
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-backups">
              Open Backups →
            </button>
          </div>
        </div>
        <input type="file" id="file-import-profile" accept=".g502profile,.json" hidden />
      </div>
    </div>
  `;

  // Bind Profile actions
  for (const inp of $$("[data-slot-name]", panel)) {
    inp.onchange = () => {
      const slot = Number(inp.dataset.slotName);
      ensureSlotSeeded(slot);
      const val = inp.value.trim();
      state.profiles.get(slot).name = val === "" ? null : val;
      updateDirtyHeader({ edited: true, reason: val ? `Renamed Slot ${slot} → ${val}` : `Cleared name on Slot ${slot}` });
      renderHeader();
    };
  }

  for (const chk of $$("[data-slot-enabled]", panel)) {
    chk.onchange = () => {
      const slot = Number(chk.dataset.slotEnabled);
      const wantEnabled = chk.checked;
      const entry = ensureDirectoryEntry(slot, { defaultEnabled: wantEnabled });
      if (!entry) return;
      if (wantEnabled && state.emptySlots.has(slot)) {
        ensureSlotSeeded(slot);
      }
      entry.enabled = wantEnabled;
      updateDirtyHeader({ edited: true, reason: `${wantEnabled ? "Enabled" : "Disabled"} Slot ${slot} in profile cycle` });
      renderHeader();
      renderProfilesTab(panel);
    };
  }

  for (const btn of $$("[data-activate-slot]", panel)) {
    btn.onclick = async () => {
      const slot = Number(btn.dataset.activateSlot);
      const opLabel = `Activate ${slotDisplayName(slot)}`;
      const runActivate = async ({ resuming = false } = {}) => {
        if (!state.dev || !state.directory || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "activate-slot", label: opLabel, phase: "queued", run: runActivate });
          }
          return "offline";
        }
        const prevDirClone = state.directory.clone();
        const prevEntry = findDirectoryEntry(slot);
        const entry = ensureDirectoryEntry(slot, { defaultEnabled: false });
        if (!entry) return "failed";
        const needsSectorWrite = state.emptySlots.has(slot);
        const needsDirWrite = !prevEntry || !entry.enabled;
        const needsWrite = needsSectorWrite || needsDirWrite;
        let pushedUndo = false;
        let wroteDir = false;
        setBusy(true, `Activating ${slotDisplayName(slot)}…`);
        try {
          const updatedSectors = new Map();
          if (needsWrite) {
            pushUndoSnapshot(opLabel);
            pushedUndo = true;
          }
          if (needsSectorWrite) {
            ensureSlotSeeded(slot);
            const p = state.profiles.get(slot);
            const encoded = p.encode();
            await state.dev.writeProfile(entry.sector, p);
            state.originalProfileBytes.set(slot, encoded);
            updatedSectors.set(entry.sector, encoded);
          }
          if (needsDirWrite) {
            entry.enabled = true;
            const dirBytes = state.directory.encode(state.info.sectorSize);
            await state.dev.writeSector(0x0000, dirBytes);
            state.originalDirectoryBytes = dirBytes;
            updatedSectors.set(0x0000, dirBytes);
            wroteDir = true;
          }
          await state.dev.setCurrentProfile(entry.sector);
          state.activeSlot = slot;
          state.editingSlot = slot;
          try {
            const idx = await state.dev.getCurrentDpiIndex();
            if (Number.isInteger(idx) && idx >= 0 && idx <= 4) {
              state.activeDpiIndex = idx;
            }
          } catch {
            // ignore
          }
          if (updatedSectors.size > 0) {
            updateLiveBackupDocWithSectors(updatedSectors);
            updateTabBadges();
          }
          if (!resuming) toast(`Activated ${slotDisplayName(slot)} on mouse`, "success");
          return "ok";
        } catch (err) {
          if (pushedUndo) state.undoStack.pop();
          if (!wroteDir) state.directory = prevDirClone;
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "activate-slot", label: opLabel, phase: "interrupted", run: runActivate });
            }
            return "offline";
          }
          toast(`Failed to activate slot ${slot}: ${err.message}`, "error");
          return "failed";
        } finally {
          setBusy(false);
          renderAll();
        }
      };
      await runActivate();
    };
  }

  for (const btn of $$("[data-edit-slot]", panel)) {
    btn.onclick = () => {
      state.editingSlot = Number(btn.dataset.editSlot);
      setActiveTab("sensitivity");
    };
  }

  for (const sel of $$("[data-copy-from]", panel)) {
    sel.onchange = () => {
      const fromSlot = Number(sel.dataset.copyFrom);
      const toSlot = Number(sel.value);
      if (!toSlot) return;
      ensureSlotSeeded(toSlot);
      const copy = state.profiles.get(fromSlot).clone();
      state.profiles.set(toSlot, copy);
      state.emptySlots.delete(toSlot);
      toast(
        state.autoSave ? `Copied Slot ${fromSlot} → Slot ${toSlot}` : `Copied Slot ${fromSlot} → Slot ${toSlot} (click Save to Mouse to flash)`,
        "info"
      );
      updateDirtyHeader({ edited: true, reason: `Copied Slot ${fromSlot} → Slot ${toSlot}` });
      renderProfilesTab(panel);
    };
  }

  for (const btn of $$("[data-reset-rom]", panel)) {
    btn.onclick = () => {
      const slot = Number(btn.dataset.resetRom);
      const rom = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
      if (!rom) {
        toast("No factory ROM profile available.", "error");
        return;
      }
      state.profiles.set(slot, decodeProfile(seal(rom.raw)));
      state.emptySlots.delete(slot);
      toast(
        state.autoSave ? `Reset Slot ${slot} to factory ROM defaults` : `Reset Slot ${slot} to factory ROM defaults (click Save to Mouse to flash)`,
        "info"
      );
      updateDirtyHeader({ edited: true, reason: `Reset Slot ${slot} to factory ROM` });
      renderProfilesTab(panel);
    };
  }

  for (const btn of $$("[data-export-slot]", panel)) {
    btn.onclick = () => {
      const slot = Number(btn.dataset.exportSlot);
      const p = state.profiles.get(slot);
      const startedAt = Date.now();
      const text = exportSingleProfile(p, state.dev.deviceId);
      const safeName = (p.label || `profile-${slot}`).toLowerCase().replace(/[^a-z0-9-_]+/g, "-");
      recordCallEntry({
        ts: startedAt,
        call: "ui.exportSingleProfile",
        args: [slot, summarizeTraceValue(p), state.dev.deviceId],
        durationMs: Date.now() - startedAt,
        ok: true,
        result: { filename: `${safeName}.g502profile`, bytes: text.length, dpi: [...p.dpi] },
      });
      downloadJson(`${safeName}.g502profile`, text);
      toast(`Exported Slot ${slot} as .g502profile`, "success");
    };
  }

  let importTargetSlot = 1;
  const profileFileInput = $("#file-import-profile", panel);
  for (const btn of $$("[data-import-slot]", panel)) {
    btn.onclick = () => {
      importTargetSlot = Number(btn.dataset.importSlot);
      profileFileInput.value = "";
      profileFileInput.click();
    };
  }
  profileFileInput.onchange = async () => {
    const file = profileFileInput.files?.[0];
    if (!file) return;
    const startedAt = Date.now();
    try {
      const text = await file.text();
      const { profile, notes } = importSingleProfile(text, state.dev.deviceId, state.info.sectorSize, {
        layout8071: is8071LightingDevice(),
        profileFormat: state.info?.profileFormat ?? null,
      });
      recordCallEntry({
        ts: startedAt,
        call: "ui.importSingleProfile",
        args: [importTargetSlot, file.name, state.dev.deviceId, state.info.sectorSize],
        durationMs: Date.now() - startedAt,
        ok: true,
        result: { profile: summarizeTraceValue(profile), notes },
      });
      state.profiles.set(importTargetSlot, profile);
      state.emptySlots.delete(importTargetSlot);
      toast(
        `Imported profile into Slot ${importTargetSlot}${notes.length ? ` (${notes.length} macro note)` : ""}${
          state.autoSave ? "." : ". Click Save to Mouse to write."
        }`,
        "success",
        4500
      );
      updateDirtyHeader({ edited: true, reason: `Imported ${file.name} into Slot ${importTargetSlot}` });
      renderProfilesTab(panel);
    } catch (err) {
      recordCallEntry({
        ts: startedAt,
        call: "ui.importSingleProfile",
        args: [importTargetSlot, file.name],
        durationMs: Date.now() - startedAt,
        ok: false,
        error: summarizeTraceValue(err),
      });
      toast(`Import failed: ${err.message}`, "error", 6000);
    }
  };

  const gotoChanges = $("#btn-goto-changes", panel);
  if (gotoChanges) {
    gotoChanges.onclick = () => setActiveTab("changes");
  }
  const gotoBackups = $("#btn-goto-backups", panel);
  if (gotoBackups) {
    gotoBackups.onclick = () => setActiveTab("backups");
  }
}

// ---------------------------------------------------------------- TAB 6: GLOBAL (DEVICE-WIDE NVM SETTINGS)

function renderGlobalTab(panel) {
  const ms = state.modeStatus ?? defaultModeStatus();
  const hasModeStatus = Boolean(ms.hasLightforce || ms.hasGamingSurface);
  const hasLod = Boolean(state.dpiInfo?.hasLod);
  const lod = state.dpiInfo?.lod ?? 0;
  const hasStartupAnim = Boolean(state.startupEffect8071?.supported);

  if (!hasModeStatus && !hasLod && !hasStartupAnim) {
    panel.innerHTML = `
      <div class="card">
        <h3>No Device-Wide Global Settings</h3>
        <p class="card-sub">
          This mouse model stores all of its configurable parameters inside its onboard profile slots.
        </p>
      </div>
    `;
    return;
  }

  const lfDescriptions = {
    [MODE_STATUS_LIGHTFORCE.OPTICAL]:
      "Pure optical laser actuation on primary clicks — lowest click latency, zero mechanical debounce, immune to contact double-clicking.",
    [MODE_STATUS_LIGHTFORCE.HYBRID]:
      "Hybrid optical + mechanical power-saving actuation — uses mechanical contact sensing to cut LED draw and extend wireless battery life.",
  };

  const gsDescriptions = {
    [MODE_STATUS_GAMING_SURFACE.AUTO]:
      "Firmware automatically engages high-consistency gaming mousepad tracking during fast motion and optimizes power on standard surfaces.",
    [MODE_STATUS_GAMING_SURFACE.ON]:
      "Locks the HERO optical sensor permanently into high-precision Gaming Surface tracking for maximum consistency on gaming pads.",
    [MODE_STATUS_GAMING_SURFACE.OFF]:
      "Standard desk/matte surface tracking mode — slightly lower optical power draw for casual or office surfaces.",
  };

  const lodDescriptions = {
    1: "Low (~1 mm) — sensor stops tracking immediately on slight lift, ideal for low-DPI FPS mouse resets.",
    2: "Medium (~2 mm) — balanced factory tracking height for most cloth and hard mousepads.",
    3: "High (~3 mm) — generous tracking tolerance for thick, textured, or uneven surfaces.",
  };

  const modeStatusCardHtml = hasModeStatus
    ? `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Switches &amp; Surface Tracking</h3>
            <p class="card-sub">
              Stored in persistent hardware NVM via <code>0x8090 ModeStatus</code>${helpIcon("HID++ 2.0 feature 0x8090 (ModeStatus): persistent firmware register controlling LIGHTFORCE primary switch actuation (bit 0) and Gaming Surface Mode (bits 1–2). Updated via 4-byte masked writes so unrelated firmware bits stay untouched.", "About 0x8090 ModeStatus")}.
            </p>
          </div>
        </div>

        <div class="stack-md">
          ${
            ms.hasLightforce
              ? `
                <div class="switch-row">
                  <div>
                    <strong>LIGHTFORCE Primary Switches${helpIcon("G502 X wireless mice use hybrid optical-mechanical LMB/RMB switches. Optical mode runs the infrared beam continuously for zero-debounce speed; Hybrid mode uses mechanical contact to gate the optical sensor and save battery.", "About LIGHTFORCE Switch Mode")}</strong>
                    <div class="global-setting-desc">${esc(
                      lfDescriptions[ms.lightforce] ?? "Configure primary left/right click switch sensing mode."
                    )}</div>
                  </div>
                  <div class="segmented" role="group" aria-label="LIGHTFORCE Switch Mode">
                    <button type="button" class="seg-btn btn-sm ${ms.lightforce === MODE_STATUS_LIGHTFORCE.OPTICAL ? "is-active" : ""}" data-global-lightforce="${MODE_STATUS_LIGHTFORCE.OPTICAL}">Optical</button>
                    <button type="button" class="seg-btn btn-sm ${ms.lightforce === MODE_STATUS_LIGHTFORCE.HYBRID ? "is-active" : ""}" data-global-lightforce="${MODE_STATUS_LIGHTFORCE.HYBRID}">Hybrid</button>
                  </div>
                </div>
              `
              : ""
          }

          ${
            ms.hasGamingSurface
              ? `
                <div class="switch-row">
                  <div>
                    <strong>Gaming Surface Mode${helpIcon("Tunes the HERO optical sensor's tracking & surface adaptation pipeline. Auto adapts dynamically; On locks maximum tracking consistency for gaming pads; Off prioritizes battery efficiency on standard surfaces.", "About Gaming Surface Mode")}</strong>
                    <div class="global-setting-desc">${esc(
                      gsDescriptions[ms.gamingSurface] ?? "Configure HERO optical surface tracking behavior."
                    )}</div>
                  </div>
                  <div class="segmented" role="group" aria-label="Gaming Surface Mode">
                    <button type="button" class="seg-btn btn-sm ${ms.gamingSurface === MODE_STATUS_GAMING_SURFACE.AUTO ? "is-active" : ""}" data-global-surface="${MODE_STATUS_GAMING_SURFACE.AUTO}">Auto</button>
                    <button type="button" class="seg-btn btn-sm ${ms.gamingSurface === MODE_STATUS_GAMING_SURFACE.ON ? "is-active" : ""}" data-global-surface="${MODE_STATUS_GAMING_SURFACE.ON}">On</button>
                    <button type="button" class="seg-btn btn-sm ${ms.gamingSurface === MODE_STATUS_GAMING_SURFACE.OFF ? "is-active" : ""}" data-global-surface="${MODE_STATUS_GAMING_SURFACE.OFF}">Off</button>
                  </div>
                </div>
              `
              : ""
          }
        </div>

        <div class="global-reg-footer">
          <span>NVM REGISTER · <code>0x8090</code> · status0 <code>0x${ms.status0.toString(16).toUpperCase().padStart(2, "0")}</code> · status1 <code>0x${ms.status1.toString(16).toUpperCase().padStart(2, "0")}</code>${helpIcon("Live read-back of the 2-byte ModeStatus register from the mouse firmware. Writes use a 4-byte bitmask [0x00, value, 0x00, mask] and immediately read back to verify.", "About 0x8090 NVM register")}</span>
          <span>PERSISTS ACROSS POWER CYCLES</span>
        </div>
      </div>
    `
    : "";

  const sensorStartupCardHtml =
    hasLod || hasStartupAnim
      ? `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Sensor &amp; Device Behavior</h3>
            <p class="card-sub">
              Additional device-wide firmware controls shared across every onboard profile.
            </p>
          </div>
        </div>

        <div class="stack-md">
          ${
            hasLod
              ? `
                <div class="switch-row">
                  <div>
                    <strong>Lift-Off Distance (LOD)${helpIcon("How high you can lift the mouse off the mousepad before the optical sensor stops tracking (Low / Med / High). Reported & set globally via 0x2202 ExtendedAdjustableDpi.", "About Lift-Off Distance")}</strong>
                    <div class="global-setting-desc">${esc(
                      lodDescriptions[lod] ?? "Sensor tracking cutoff height controlled via 0x2202."
                    )}</div>
                  </div>
                  <div class="segmented" role="group" aria-label="Lift-Off Distance">
                    ${[
                      [1, "Low"],
                      [2, "Med"],
                      [3, "High"],
                    ]
                      .map(
                        ([code, lbl]) =>
                          `<button type="button" class="seg-btn btn-sm ${lod === code ? "is-active" : ""}" data-global-lod="${code}">${lbl}</button>`
                      )
                      .join("")}
                  </div>
                </div>
              `
              : ""
          }

          ${
            hasStartupAnim
              ? `
                <div class="switch-row">
                  <div>
                    <strong>Device Startup Animation (<code>0x8071</code> NvConfig)${helpIcon("Non-volatile device configuration inside HID++ feature 0x8071 (function 3): toggles the wake/power-on LED sweep globally across all profiles without altering saved colors.", "About 0x8071 NvConfig")}</strong>
                    <div class="global-setting-desc">
                      Plays the firmware LED sweep when the mouse powers on or wakes from deep sleep.
                    </div>
                  </div>
                  <label class="switch" title="Toggle firmware startup animation">
                    <input type="checkbox" id="chk-global-startup-anim" ${state.startupEffect8071.enabled ? "checked" : ""} />
                    <span class="switch-slider"></span>
                  </label>
                </div>
              `
              : ""
          }
        </div>
      </div>
    `
      : "";

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="global-scope-strip">
        <div>
          <strong>// DEVICE-WIDE SCOPE</strong>
          These settings are stored in mouse firmware NVM rather than onboard profile sectors — they apply across all profiles and take effect immediately.
        </div>
      </div>
      ${modeStatusCardHtml}
      ${sensorStartupCardHtml}
    </div>
  `;

  // Bind 0x8090 LIGHTFORCE switch mode
  for (const btn of $$("[data-global-lightforce]", panel)) {
    btn.onclick = async () => {
      const nextVal = Number(btn.dataset.globalLightforce);
      if (state.modeStatus?.lightforce === nextVal) return;
      const modeLabel = nextVal === MODE_STATUS_LIGHTFORCE.OPTICAL ? "Optical" : "Hybrid";
      const opLabel = `Set LIGHTFORCE Switch Mode → ${modeLabel}`;
      const runLightforce = async ({ resuming = false } = {}) => {
        if (!state.dev || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "mode-lightforce", label: opLabel, phase: "queued", run: runLightforce });
          }
          return "offline";
        }
        setBusy(true, `Setting LIGHTFORCE → ${modeLabel}…`);
        try {
          const confirmed = await state.dev.setModeStatus({ lightforce: nextVal });
          state.modeStatus = confirmed;
          logAppActivity("modeStatusChanged", { lightforce: confirmed.lightforce, status1: confirmed.status1 });
          if (!resuming) toast(`LIGHTFORCE Switch Mode set to ${modeLabel} (saved to mouse NVM).`, "success", 2800);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "mode-lightforce", label: opLabel, phase: "interrupted", run: runLightforce });
            }
            return "offline";
          }
          toast(`Failed to update LIGHTFORCE mode: ${err.message}`, "error", 5000);
          return "failed";
        } finally {
          setBusy(false);
          if (state.activeTab === "global") renderGlobalTab($("#tab-panel"));
        }
      };
      await runLightforce();
    };
  }

  // Bind 0x8090 Gaming Surface mode
  for (const btn of $$("[data-global-surface]", panel)) {
    btn.onclick = async () => {
      const nextVal = Number(btn.dataset.globalSurface);
      if (state.modeStatus?.gamingSurface === nextVal) return;
      const surfLabel =
        nextVal === MODE_STATUS_GAMING_SURFACE.AUTO
          ? "Auto"
          : nextVal === MODE_STATUS_GAMING_SURFACE.ON
          ? "On"
          : "Off";
      const opLabel = `Set Gaming Surface Mode → ${surfLabel}`;
      const runSurface = async ({ resuming = false } = {}) => {
        if (!state.dev || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "mode-surface", label: opLabel, phase: "queued", run: runSurface });
          }
          return "offline";
        }
        setBusy(true, `Setting Gaming Surface → ${surfLabel}…`);
        try {
          const confirmed = await state.dev.setModeStatus({ gamingSurface: nextVal });
          state.modeStatus = confirmed;
          logAppActivity("modeStatusChanged", { gamingSurface: confirmed.gamingSurface, status1: confirmed.status1 });
          if (!resuming) toast(`Gaming Surface Mode set to ${surfLabel} (saved to mouse NVM).`, "success", 2800);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "mode-surface", label: opLabel, phase: "interrupted", run: runSurface });
            }
            return "offline";
          }
          toast(`Failed to update Gaming Surface Mode: ${err.message}`, "error", 5000);
          return "failed";
        } finally {
          setBusy(false);
          if (state.activeTab === "global") renderGlobalTab($("#tab-panel"));
        }
      };
      await runSurface();
    };
  }

  // Bind 0x2202 Lift-Off Distance
  for (const btn of $$("[data-global-lod]", panel)) {
    btn.onclick = async () => {
      const newLod = Number(btn.dataset.globalLod);
      if (state.dpiInfo?.lod === newLod) return;
      const lodLabel = btn.textContent;
      const opLabel = `Set Lift-Off Distance → ${lodLabel}`;
      const runLod = async ({ resuming = false } = {}) => {
        if (!state.dev || !state.dpiInfo || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "lod", label: opLabel, phase: "queued", run: runLod });
          }
          return "offline";
        }
        setBusy(true, `Setting LOD → ${lodLabel}…`);
        try {
          await state.dev.setLiveDpi(state.dpiInfo.dpiX, { dpiY: state.dpiInfo.dpiY, lod: newLod });
          state.dpiInfo.lod = newLod;
          if (!resuming) toast(`Lift-Off Distance set to ${lodLabel}.`, "success", 2400);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "lod", label: opLabel, phase: "interrupted", run: runLod });
            }
            return "offline";
          }
          toast(`Failed to set Lift-Off Distance: ${err.message}`, "error", 5000);
          return "failed";
        } finally {
          setBusy(false);
          if (state.activeTab === "global") renderGlobalTab($("#tab-panel"));
        }
      };
      await runLod();
    };
  }

  // Bind 0x8071 Startup Animation toggle
  const chkStartup = $("#chk-global-startup-anim", panel);
  if (chkStartup) {
    chkStartup.onchange = async () => {
      const want = chkStartup.checked;
      const opLabel = `${want ? "Enable" : "Disable"} startup animation`;
      const runStartup = async ({ resuming = false } = {}) => {
        if (!state.dev || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "startup-anim", label: opLabel, phase: "queued", run: runStartup });
          }
          return "offline";
        }
        setBusy(true, `${want ? "Enabling" : "Disabling"} startup animation…`);
        try {
          const res = await state.dev.setStartupEffect8071(want);
          state.startupEffect8071 = { ...state.startupEffect8071, enabled: res.enabled };
          if (!resuming) toast(`Startup animation ${res.enabled ? "enabled" : "disabled"} on device.`, "success", 2600);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "startup-anim", label: opLabel, phase: "interrupted", run: runStartup });
            }
            return "offline";
          }
          toast(`Could not update startup animation: ${err.message}`, "error", 5000);
          return "failed";
        } finally {
          setBusy(false);
          if (state.activeTab === "global") renderGlobalTab($("#tab-panel"));
        }
      };
      await runStartup();
    };
  }
}

// ---------------------------------------------------------------- TAB 5: BACKUPS (localStorage History)

function buildPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = new Set([1, total, current - 1, current, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) out.push("…");
    out.push(sorted[i]);
  }
  return out;
}

function pruneSelectedBackups() {
  const validIds = new Set(state.savedBackups.map((e) => e.id));
  for (const id of [...state.selectedBackupIds]) {
    if (!validIds.has(id)) state.selectedBackupIds.delete(id);
  }
}

function pruneSelectedChanges(changeItems) {
  const validIds = new Set((changeItems ?? []).map((e) => e.id));
  for (const id of [...state.selectedChangeIds]) {
    if (!validIds.has(id)) state.selectedChangeIds.delete(id);
  }
}

function promptNameModal({ title, description, placeholder, initialValue, confirmLabel, onSubmit }) {
  showModal(
    `
      <h3>${esc(title)}</h3>
      ${description ? `<p style="color:var(--text-1);margin:8px 0 12px">${description}</p>` : ""}
      <div style="margin:10px 0 16px">
        <input
          type="text"
          id="modal-name-input"
          class="field-input"
          maxlength="80"
          placeholder="${esc(placeholder || "Backup name")}"
          value="${esc(initialValue || "")}"
        />
      </div>
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="modal-confirm">${esc(confirmLabel || "Save")}</button>
      </div>
    `,
    (dialog, close) => {
      const inp = $("#modal-name-input", dialog);
      const confirmBtn = $("#modal-confirm", dialog);
      const submit = async () => {
        const val = inp.value.trim();
        confirmBtn.disabled = true;
        try {
          await onSubmit(val, close);
        } finally {
          confirmBtn.disabled = false;
        }
      };
      $("#modal-cancel", dialog).onclick = close;
      confirmBtn.onclick = submit;
      inp.onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        }
      };
      setTimeout(() => {
        inp.focus();
        inp.select();
      }, 0);
    }
  );
}

function openSnapshotNowModal({ onSaved = null } = {}) {
  if (!state.dev || state.busy) return;
  const defaultLabel = `${state.name || state.dev.model} · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
  promptNameModal({
    title: "Create Saved Backup Snapshot",
    description: `Reads all onboard & ROM sectors directly from your mouse and stores a permanent <code>g502-hub</code> JSON backup. This becomes your new latest baseline for the <strong>Changes</strong> tab.`,
    placeholder: "e.g. Daily Desktop or CS2 Config",
    initialValue: defaultLabel,
    confirmLabel: "Snapshot Now",
    onSubmit: async (val, close) => {
      const snapName = val || defaultLabel;
      const opLabel = `Create backup snapshot "${snapName}"`;
      const runSnapshot = async ({ resuming = false } = {}) => {
        if (!state.dev || state.busy) return "skipped";
        if (state.linkLost) {
          if (!resuming) {
            recordInterruptedOp({ key: "snapshot", label: opLabel, phase: "queued", run: runSnapshot });
          }
          return "offline";
        }
        setBusy(true, "Snapshotting…");
        try {
          const doc = await state.dev.dumpBackup();
          state.latestBackupDoc = doc;
          const { entry, entries } = saveBackupEntry(
            {
              backup: doc,
              deviceId: state.dev.deviceId,
              deviceName: state.name || state.dev.model || doc.name,
              source: "manual",
              name: snapName,
              dedupeWithLatest: false,
            },
            activeBackupStorage()
          );
          state.savedBackups = entries;
          state.selectedChangeIds.clear();
          state.lastCheckedChangeId = null;
          if (!resuming) toast(`Saved "${entry.name}" (${entry.sectorCount} sectors) as latest backup!`, "success");
          if (onSaved) onSaved(entry);
          return "ok";
        } catch (err) {
          if (isLinkOfflineError(err)) {
            if (resuming) {
              setLinkLost(true, "interrupted", { silentToast: true });
            } else {
              recordInterruptedOp({ key: "snapshot", label: opLabel, phase: "interrupted", run: runSnapshot });
            }
            return "offline";
          }
          toast(`Snapshot failed: ${err.message}`, "error");
          return "failed";
        } finally {
          setBusy(false);
          renderAll();
        }
      };
      if (state.linkLost) {
        close();
        await runSnapshot();
        return;
      }
      await runSnapshot();
      close();
    },
  });
}

// ---------------------------------------------------------------- TAB 5: CHANGES (Diff vs Latest Backup)

function renderChangesListSection(panel) {
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  const { baselineEntry, diff } = getLiveChangesState();
  const allChanges = diff.items;
  pruneSelectedChanges(allChanges);
  updateTabBadges();

  const countPill = $("#changes-count-pill", panel);
  if (countPill) {
    countPill.textContent =
      allChanges.length === 0
        ? "In sync with latest backup"
        : `${allChanges.length} ${allChanges.length === 1 ? "change" : "changes"} across ${diff.changedSectorCount} ${
            diff.changedSectorCount === 1 ? "sector" : "sectors"
          }`;
  }
  const revertAllBtn = $("#btn-revert-all-changes", panel);
  if (revertAllBtn) {
    revertAllBtn.disabled = state.busy || !baselineEntry || allChanges.length === 0;
    revertAllBtn.textContent = `Revert All (${allChanges.length})`;
  }

  const filtered = filterRecords(allChanges, { query: state.changesQuery });
  const paged = paginateBackups(filtered, {
    page: state.changesPage,
    pageSize: state.changesPageSize,
  });
  if (paged.page !== state.changesPage) {
    state.changesPage = paged.page;
    syncUrlParams({ push: false });
  }

  const pageIds = paged.items.map((item) => item.id);
  const selectedOnPage = pageIds.filter((id) => state.selectedChangeIds.has(id));
  const allOnPageSelected = pageIds.length > 0 && selectedOnPage.length === pageIds.length;
  const someOnPageSelected = selectedOnPage.length > 0 && !allOnPageSelected;

  const selectedItems = allChanges.filter((item) => state.selectedChangeIds.has(item.id));
  const selectedCount = selectedItems.length;
  const allMatchingSelected =
    filtered.length > 0 && filtered.every((item) => state.selectedChangeIds.has(item.id));
  const hasActiveFilter = Boolean(state.changesQuery.trim());

  // Selected-item actions placed on the LEFT right next to selection checkbox
  const selectBarHtml =
    filtered.length > 0 || selectedCount > 0
      ? `
        <div class="backup-select-bar ${selectedCount > 0 ? "has-selection" : ""}">
          <div class="backup-select-left">
            <label class="backup-check-label">
              <input type="checkbox" id="chk-select-changes-page" ${allOnPageSelected ? "checked" : ""} ${
        pageIds.length === 0 ? "disabled" : ""
      } />
              <span>${selectedCount > 0 ? `${selectedCount} selected` : "Select page"}</span>
            </label>
            ${
              selectedCount > 0
                ? `<button type="button" class="btn btn-primary btn-sm" id="btn-revert-selected" ${state.busy ? "disabled" : ""}>
                    Revert Selected (${selectedCount})
                  </button>`
                : ""
            }
            ${
              allOnPageSelected && filtered.length > pageIds.length && !allMatchingSelected
                ? `<button type="button" class="link-btn" id="btn-select-all-changes" style="font-size:12px">
                    Select all ${filtered.length} matching
                  </button>`
                : ""
            }
            ${
              selectedCount > 0
                ? `<button type="button" class="link-btn" id="btn-clear-change-selection" style="font-size:12px;color:var(--text-2)">
                    Clear
                  </button>`
                : ""
            }
          </div>

          <span class="pagination-info">Showing ${paged.from}–${paged.to} of ${paged.totalItems}${
        hasActiveFilter ? ` matching (${allChanges.length} total)` : ""
      }</span>
        </div>
      `
      : "";

  const listHtml =
    !baselineEntry
      ? `
        <div class="backup-empty">
          <strong>No baseline backup found for this mouse yet.</strong><br />
          Click <strong>Save Snapshot Now</strong> above to store a full backup so future edits can be tracked and reverted here.
        </div>
      `
      : paged.items.length === 0
      ? `
        <div class="backup-empty">
          ${
            allChanges.length === 0
              ? `<strong>No changes since "${esc(baselineEntry.name)}".</strong><br />
                 Your mouse's onboard memory matches the latest backup byte-for-byte. Any edits you make will appear here with per-item and bulk revert controls.`
              : `<strong>No changes match "${esc(state.changesQuery)}".</strong><br />
                 <button type="button" class="link-btn" id="btn-reset-changes-filter" style="margin-top:6px">Clear search</button>`
          }
        </div>
      `
      : paged.items
          .map((item) => {
            const isSelected = state.selectedChangeIds.has(item.id);
            return `
              <article class="change-item ${isSelected ? "is-selected" : ""}" data-change-id="${esc(item.id)}">
                <div class="change-item-left">
                  <input
                    type="checkbox"
                    class="backup-item-check"
                    data-select-change="${esc(item.id)}"
                    aria-label="Select change ${esc(item.description)}"
                    ${isSelected ? "checked" : ""}
                  />
                  <div class="change-item-body">
                    <div class="change-item-meta">
                      <span class="backup-kind is-promoted">${esc(item.scopeLabel)}</span>
                      <span class="backup-kind">${esc(item.category)}</span>
                      <span class="change-field-title">${esc(item.fieldLabel)}</span>
                    </div>
                    <div class="change-diff-line">
                      <span class="diff-val-before" title="Backup value (restored on revert)">${esc(item.beforeText)}</span>
                      <span class="diff-arrow" aria-hidden="true">→</span>
                      <span class="diff-val-after" title="Current value on mouse">${esc(item.afterText)}</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  data-revert-single="${esc(item.id)}"
                  ${state.busy ? "disabled" : ""}
                  title="Revert this setting back to ${esc(item.beforeText)}"
                >
                  Revert
                </button>
              </article>
            `;
          })
          .join("");

  const pageTokens = buildPageNumbers(paged.page, paged.totalPages);
  const paginationHtml =
    filtered.length > 0 && paged.totalPages > 1
      ? `
        <div class="pagination-bar">
          <span class="pagination-info">
            Page ${paged.page} of ${paged.totalPages} · Showing ${paged.from}–${paged.to} of ${paged.totalItems}
          </span>
          <div class="pagination-pages">
            <button type="button" class="page-btn" data-changes-page="${paged.page - 1}" ${paged.page <= 1 ? "disabled" : ""}>
              ‹ Prev
            </button>
            ${pageTokens
              .map((tok) =>
                tok === "…"
                  ? `<span class="page-ellipsis">…</span>`
                  : `<button type="button" class="page-btn ${tok === paged.page ? "is-active" : ""}" data-changes-page="${tok}" aria-current="${
                      tok === paged.page ? "page" : "false"
                    }">${tok}</button>`
              )
              .join("")}
            <button type="button" class="page-btn" data-changes-page="${paged.page + 1}" ${paged.page >= paged.totalPages ? "disabled" : ""}>
              Next ›
            </button>
          </div>
        </div>
      `
      : "";

  const host = $("#changes-dynamic-host", panel);
  if (!host) return;
  host.innerHTML = `
    ${selectBarHtml}
    <div class="change-list">${listHtml}</div>
    ${paginationHtml}
  `;

  const selectPageChk = $("#chk-select-changes-page", host);
  if (selectPageChk) {
    selectPageChk.indeterminate = someOnPageSelected;
    selectPageChk.onchange = () => {
      if (selectPageChk.checked) {
        for (const id of pageIds) state.selectedChangeIds.add(id);
      } else {
        for (const id of pageIds) state.selectedChangeIds.delete(id);
      }
      renderChangesListSection(panel);
    };
  }

  const selectAllBtn = $("#btn-select-all-changes", host);
  if (selectAllBtn) {
    selectAllBtn.onclick = () => {
      for (const item of filtered) state.selectedChangeIds.add(item.id);
      renderChangesListSection(panel);
    };
  }

  const clearSelBtn = $("#btn-clear-change-selection", host);
  if (clearSelBtn) {
    clearSelBtn.onclick = () => {
      state.selectedChangeIds.clear();
      state.lastCheckedChangeId = null;
      renderChangesListSection(panel);
    };
  }

  const resetFilterBtn = $("#btn-reset-changes-filter", host);
  if (resetFilterBtn) {
    resetFilterBtn.onclick = () => {
      state.changesQuery = "";
      state.changesPage = 1;
      syncUrlParams({ push: false });
      renderChangesTab(panel);
    };
  }

  const revertSelBtn = $("#btn-revert-selected", host);
  if (revertSelBtn && baselineEntry) {
    revertSelBtn.onclick = () => {
      if (selectedItems.length === 0) return;
      if (selectedItems.length === 1) {
        applySelectiveRevertItems(baselineEntry, selectedItems);
        return;
      }
      showModal(
        `
          <h3>Revert ${selectedItems.length} Selected Changes?</h3>
          <p style="color:var(--text-1);margin:8px 0 0">
            Restores only the selected settings back to <strong>${esc(baselineEntry.name)}</strong> while keeping all other edits intact.
          </p>
          <div class="diff-preview-box">
            <div class="diff-preview-head">Reverting (${selectedItems.length})</div>
            <ul class="diff-preview-list">
              ${selectedItems.map((it) => `<li>${esc(it.scopeLabel)} · ${esc(it.fieldLabel)}: ${esc(it.afterText)} → ${esc(it.beforeText)}</li>`).join("")}
            </ul>
          </div>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modal-confirm">Revert ${selectedItems.length} Changes</button>
          </div>
        `,
        (dialog, close) => {
          $("#modal-cancel", dialog).onclick = close;
          $("#modal-confirm", dialog).onclick = async () => {
            close();
            await applySelectiveRevertItems(baselineEntry, selectedItems);
          };
        }
      );
    };
  }

  for (const chk of $$("[data-select-change]", host)) {
    chk.onclick = (e) => {
      const id = chk.dataset.selectChange;
      if (e.shiftKey && state.lastCheckedChangeId && pageIds.includes(state.lastCheckedChangeId)) {
        const a = pageIds.indexOf(state.lastCheckedChangeId);
        const b = pageIds.indexOf(id);
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        for (let i = lo; i <= hi; i++) {
          if (chk.checked) state.selectedChangeIds.add(pageIds[i]);
          else state.selectedChangeIds.delete(pageIds[i]);
        }
      } else if (chk.checked) {
        state.selectedChangeIds.add(id);
      } else {
        state.selectedChangeIds.delete(id);
      }
      state.lastCheckedChangeId = id;
      renderChangesListSection(panel);
    };
  }

  for (const btn of $$("[data-revert-single]", host)) {
    btn.onclick = () => {
      if (!baselineEntry) return;
      const item = allChanges.find((it) => it.id === btn.dataset.revertSingle);
      if (!item) return;
      applySelectiveRevertItems(baselineEntry, [item]);
    };
  }

  for (const btn of $$("[data-changes-page]", host)) {
    btn.onclick = () => {
      const targetPage = Number(btn.dataset.changesPage);
      if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > paged.totalPages) return;
      state.changesPage = targetPage;
      state.lastCheckedChangeId = null;
      syncUrlParams({ push: true });
      renderChangesListSection(panel);
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
}

function renderChangesTab(panel) {
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  const { baselineEntry, diff } = getLiveChangesState();
  const allChanges = diff.items;
  const baselineMeta = baselineEntry
    ? `Comparing live mouse flash against <strong>${esc(baselineEntry.name)}</strong> (${esc(
        formatLocalTimestamp(baselineEntry.createdAt)
      )}${formatRelativeTime(baselineEntry.createdAt) ? ` · ${esc(formatRelativeTime(baselineEntry.createdAt))}` : ""}).`
    : `No saved backup exists for this mouse yet.`;

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card stack-lg" style="gap:14px">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Changes Since Latest Backup</h3>
            <p class="card-sub">${baselineMeta}</p>
          </div>
          <span class="storage-pill" id="changes-count-pill">
            ${
              allChanges.length === 0
                ? "In sync with latest backup"
                : `${allChanges.length} ${allChanges.length === 1 ? "change" : "changes"} across ${diff.changedSectorCount} ${
                    diff.changedSectorCount === 1 ? "sector" : "sectors"
                  }`
            }
          </span>
        </div>

        <div class="backup-view-row">
          <div class="btn-row">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              id="btn-revert-all-changes"
              ${state.busy || !baselineEntry || allChanges.length === 0 ? "disabled" : ""}
            >
              Revert All (${allChanges.length})
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-changes-snapshot" ${state.busy ? "disabled" : ""}>
              Save Snapshot Now
            </button>
          </div>
          <button type="button" class="link-btn" id="btn-changes-open-backups" style="font-size:12.5px">
            View all backups (${state.savedBackups.length}) →
          </button>
        </div>

        <div class="backup-toolbar">
          <div class="backup-search-wrap">
            <span class="backup-search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              id="changes-search-input"
              class="backup-search-input"
              placeholder="Filter changes (slot, DPI, polling, button, G-Shift, LED)…"
              value="${esc(state.changesQuery)}"
              autocomplete="off"
            />
            <button
              type="button"
              id="btn-changes-search-clear"
              class="backup-search-clear"
              aria-label="Clear search"
              ${state.changesQuery ? "" : "hidden"}
            >×</button>
          </div>

          <label class="backup-toolbar-select">
            <span>Per page</span>
            <select id="changes-page-size">
              ${BACKUP_PAGE_SIZES.map(
                (sz) => `<option value="${sz}" ${state.changesPageSize === sz ? "selected" : ""}>${sz}</option>`
              ).join("")}
            </select>
          </label>
        </div>
      </div>

      <div id="changes-dynamic-host" class="stack-lg" style="gap:12px"></div>
    </div>
  `;

  $("#btn-revert-all-changes", panel).onclick = () => {
    const latest = getLiveChangesState();
    if (!latest.baselineEntry || latest.diff.items.length === 0) return;
    confirmAndApplyBackup(latest.baselineEntry.backup, {
      title: "Revert All Changes to Latest Backup",
      label: latest.baselineEntry.name,
      confirmLabel: `Revert All (${latest.diff.items.length})`,
    });
  };

  $("#btn-changes-snapshot", panel).onclick = () => openSnapshotNowModal();
  $("#btn-changes-open-backups", panel).onclick = () => setActiveTab("backups");

  const searchInput = $("#changes-search-input", panel);
  const searchClear = $("#btn-changes-search-clear", panel);
  searchInput.oninput = () => {
    state.changesQuery = searchInput.value;
    state.changesPage = 1;
    searchClear.hidden = !state.changesQuery;
    syncUrlParams({ push: false });
    renderChangesListSection(panel);
  };
  searchClear.onclick = () => {
    state.changesQuery = "";
    state.changesPage = 1;
    searchInput.value = "";
    searchClear.hidden = true;
    searchInput.focus();
    syncUrlParams({ push: false });
    renderChangesListSection(panel);
  };

  $("#changes-page-size", panel).onchange = (e) => {
    state.changesPageSize = Number(e.target.value);
    state.changesPage = 1;
    syncUrlParams({ push: false });
    renderChangesListSection(panel);
  };

  renderChangesListSection(panel);
}

// ---------------------------------------------------------------- TAB 6: BACKUPS (Full g502-hub JSON Store)

function renderBackupsListSection(panel, { offline = !state.connected } = {}) {
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  pruneSelectedBackups();
  updateTabBadges();

  const allEntries = state.savedBackups;
  const curDevId = state.dev?.deviceId ?? null;
  const latestForMouse =
    !offline && state.info
      ? getLatestBackupForDevice(allEntries, { deviceId: curDevId, sectorSize: state.info.sectorSize })
      : null;
  const storageBytes = estimateBackupStorageBytes(activeBackupStorage());

  const storagePill = $("#backups-storage-pill", panel);
  if (storagePill) {
    storagePill.textContent = `${allEntries.length} ${allEntries.length === 1 ? "backup" : "backups"} (${formatByteSize(storageBytes)})`;
  }

  const filteredEntries = filterRecords(allEntries, {
    query: state.backupQuery,
    source: state.backupSource,
    deviceId: curDevId,
    deviceOnly: !offline && state.backupFilterDeviceOnly,
  });

  const paged = paginateBackups(filteredEntries, {
    page: state.backupPage,
    pageSize: state.backupPageSize,
  });
  if (paged.page !== state.backupPage) {
    state.backupPage = paged.page;
    syncUrlParams({ push: false });
  }

  const pageIds = paged.items.map((e) => e.id);
  const selectedOnPage = pageIds.filter((id) => state.selectedBackupIds.has(id));
  const allOnPageSelected = pageIds.length > 0 && selectedOnPage.length === pageIds.length;
  const someOnPageSelected = selectedOnPage.length > 0 && !allOnPageSelected;

  const selectedEntries = allEntries.filter((e) => state.selectedBackupIds.has(e.id));
  const selectedCount = selectedEntries.length;
  const allMatchingSelected =
    filteredEntries.length > 0 && filteredEntries.every((e) => state.selectedBackupIds.has(e.id));

  const hasActiveFilter =
    Boolean(state.backupQuery.trim()) || state.backupSource !== "all" || (!offline && state.backupFilterDeviceOnly);

  // Selected-item actions placed on the LEFT right next to selection checkbox
  const selectBarHtml =
    filteredEntries.length > 0 || selectedCount > 0
      ? `
        <div class="backup-select-bar ${selectedCount > 0 ? "has-selection" : ""}">
          <div class="backup-select-left">
            <label class="backup-check-label">
              <input type="checkbox" id="chk-select-backup-page" ${allOnPageSelected ? "checked" : ""} ${
        pageIds.length === 0 ? "disabled" : ""
      } />
              <span>${selectedCount > 0 ? `${selectedCount} selected` : "Select page"}</span>
            </label>
            ${
              selectedCount > 0
                ? `<button type="button" class="btn btn-danger-ghost btn-sm" id="btn-bulk-delete">
                    Delete (${selectedCount})
                  </button>`
                : ""
            }
            ${
              allOnPageSelected && filteredEntries.length > pageIds.length && !allMatchingSelected
                ? `<button type="button" class="link-btn" id="btn-select-all-matching" style="font-size:12px">
                    Select all ${filteredEntries.length} matching
                  </button>`
                : ""
            }
            ${
              selectedCount > 0
                ? `<button type="button" class="link-btn" id="btn-clear-selection" style="font-size:12px;color:var(--text-2)">
                    Clear
                  </button>`
                : ""
            }
          </div>

          <span class="pagination-info">Showing ${paged.from}–${paged.to} of ${paged.totalItems}${
        hasActiveFilter ? ` matching (${allEntries.length} total)` : ""
      }</span>
        </div>
      `
      : "";

  const listHtml =
    paged.items.length === 0
      ? `
        <div class="backup-empty">
          ${
            allEntries.length === 0
              ? `<strong>No saved backups in this browser yet.</strong><br />
                 A full <code>g502-hub</code> JSON backup is captured automatically whenever you load the page with updated mouse settings. You can also import a <code>.json</code> backup file${
                   offline ? " or connect your mouse to snapshot it." : " or click <strong>Snapshot Mouse Now</strong>."
                 }`
              : `<strong>No saved backups match your current search or filter.</strong><br />
                 <button type="button" class="link-btn" id="btn-reset-backup-filters" style="margin-top:6px">Clear search &amp; filters</button>`
          }
        </div>
      `
      : paged.items
          .map((entry) => {
            const sizeMismatch = !offline && state.info && entry.sectorSize !== state.info.sectorSize;
            const modelMismatch = Boolean(!offline && curDevId && entry.deviceId && entry.deviceId !== curDevId);
            const isSelected = state.selectedBackupIds.has(entry.id);
            const isLatestBaseline = Boolean(latestForMouse && latestForMouse.id === entry.id);
            const rel = formatRelativeTime(entry.createdAt);
            const abs = formatLocalTimestamp(entry.createdAt);
            const sourceClass = `is-${entry.source || "manual"}`;
            const sourceLabel =
              entry.source === "initial"
                ? "Initial Load"
                : entry.source === "load"
                ? "On Load"
                : entry.source === "imported"
                ? "Imported"
                : entry.source === "promoted"
                ? "Saved"
                : "Manual";

            return `
              <article class="backup-item is-pinned ${isSelected ? "is-selected" : ""}" data-backup-id="${esc(entry.id)}">
                <div class="backup-item-head">
                  <div class="backup-item-head-left">
                    <input
                      type="checkbox"
                      class="backup-item-check"
                      data-select-backup="${esc(entry.id)}"
                      aria-label="Select backup ${esc(entry.name)}"
                      ${isSelected ? "checked" : ""}
                    />
                    <div class="backup-badges">
                      <span class="backup-kind ${sourceClass}">${sourceLabel}</span>
                      ${isLatestBaseline ? `<span class="backup-kind is-latest-tag">Latest Baseline</span>` : ""}
                      <span class="backup-kind">${esc(entry.deviceName || "Logitech G502")}</span>
                      ${sizeMismatch ? `<span class="backup-kind is-warn-tag">Sector size mismatch (${entry.sectorSize} B)</span>` : ""}
                      ${!sizeMismatch && modelMismatch ? `<span class="backup-kind is-warn-tag">Different model (${esc(entry.deviceId)})</span>` : ""}
                    </div>
                  </div>
                  <span class="backup-time" title="${esc(entry.createdAt)}">${esc(abs)}${rel ? ` (${esc(rel)})` : ""}</span>
                </div>

                <div>
                  <button
                    type="button"
                    class="backup-title-btn"
                    data-rename-saved="${esc(entry.id)}"
                    title="Click to rename backup"
                  >
                    <span>${esc(entry.name)}</span>
                    <span class="backup-title-edit-hint">✎ Rename</span>
                  </button>
                  <div class="backup-summary">${esc(entry.summary)} · ${entry.sectorCount} sectors (${entry.sectorSize} B) · full <code>g502-hub</code> JSON</div>
                </div>

                <div class="backup-actions">
                  <div class="btn-row">
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      data-apply-saved="${esc(entry.id)}"
                      ${offline || state.busy || sizeMismatch ? "disabled" : ""}
                      title="${offline ? "Connect your mouse to apply this backup" : "Apply this backup to mouse onboard memory"}"
                    >
                      Apply to Mouse
                    </button>
                    <button type="button" class="btn btn-secondary btn-sm" data-download-saved="${esc(entry.id)}">
                      Download (.json)
                    </button>
                  </div>
                  <div class="btn-row">
                    <button type="button" class="btn btn-ghost btn-sm" data-rename-saved="${esc(entry.id)}">
                      Rename
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" data-delete-saved="${esc(entry.id)}">
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            `;
          })
          .join("");

  const pageTokens = buildPageNumbers(paged.page, paged.totalPages);
  const paginationHtml =
    filteredEntries.length > 0
      ? `
        <div class="pagination-bar">
          <span class="pagination-info">
            Page ${paged.page} of ${paged.totalPages} · Showing ${paged.from}–${paged.to} of ${paged.totalItems}
          </span>
          <div class="pagination-pages">
            <button type="button" class="page-btn" data-backup-page="${paged.page - 1}" ${paged.page <= 1 ? "disabled" : ""}>
              ‹ Prev
            </button>
            ${pageTokens
              .map((tok) =>
                tok === "…"
                  ? `<span class="page-ellipsis">…</span>`
                  : `<button type="button" class="page-btn ${tok === paged.page ? "is-active" : ""}" data-backup-page="${tok}" aria-current="${
                      tok === paged.page ? "page" : "false"
                    }">${tok}</button>`
              )
              .join("")}
            <button type="button" class="page-btn" data-backup-page="${paged.page + 1}" ${paged.page >= paged.totalPages ? "disabled" : ""}>
              Next ›
            </button>
          </div>
        </div>
      `
      : "";

  const host = $("#backups-dynamic-host", panel);
  if (!host) return;
  host.innerHTML = `
    ${selectBarHtml}
    <div class="backup-list">${listHtml}</div>
    ${paginationHtml}
  `;

  const selectPageChk = $("#chk-select-backup-page", host);
  if (selectPageChk) {
    selectPageChk.indeterminate = someOnPageSelected;
    selectPageChk.onchange = () => {
      if (selectPageChk.checked) {
        for (const id of pageIds) state.selectedBackupIds.add(id);
      } else {
        for (const id of pageIds) state.selectedBackupIds.delete(id);
      }
      renderBackupsListSection(panel, { offline });
    };
  }

  const selectAllMatchingBtn = $("#btn-select-all-matching", host);
  if (selectAllMatchingBtn) {
    selectAllMatchingBtn.onclick = () => {
      for (const e of filteredEntries) state.selectedBackupIds.add(e.id);
      renderBackupsListSection(panel, { offline });
    };
  }

  const clearSelBtn = $("#btn-clear-selection", host);
  if (clearSelBtn) {
    clearSelBtn.onclick = () => {
      state.selectedBackupIds.clear();
      state.lastCheckedBackupId = null;
      renderBackupsListSection(panel, { offline });
    };
  }

  const resetFiltersBtn = $("#btn-reset-backup-filters", host);
  if (resetFiltersBtn) {
    resetFiltersBtn.onclick = () => {
      state.backupQuery = "";
      state.backupSource = "all";
      state.backupFilterDeviceOnly = false;
      state.backupPage = 1;
      syncUrlParams({ push: false });
      renderBackupsTab(panel, { offline });
    };
  }

  const bulkDeleteBtn = $("#btn-bulk-delete", host);
  if (bulkDeleteBtn) {
    bulkDeleteBtn.onclick = () => {
      const count = selectedEntries.length;
      if (count === 0) return;
      showModal(
        `
          <h3>Delete ${count} Selected ${count === 1 ? "Saved Backup" : "Saved Backups"}?</h3>
          <p style="color:var(--text-1);margin:8px 0 14px">
            Permanently remove <strong>${count}</strong> selected ${count === 1 ? "backup" : "backups"} from browser storage?
          </p>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modal-confirm">Delete ${count}</button>
          </div>
        `,
        (dialog, close) => {
          $("#modal-cancel", dialog).onclick = close;
          $("#modal-confirm", dialog).onclick = () => {
            const { entries, removedCount } = deleteSavedBackups(state.selectedBackupIds, activeBackupStorage());
            state.savedBackups = entries;
            state.selectedBackupIds.clear();
            state.lastCheckedBackupId = null;
            close();
            toast(`Deleted ${removedCount} saved ${removedCount === 1 ? "backup" : "backups"}.`, "info", 2600);
            renderBackupsListSection(panel, { offline });
          };
        }
      );
    };
  }

  for (const chk of $$("[data-select-backup]", host)) {
    chk.onclick = (e) => {
      const id = chk.dataset.selectBackup;
      if (e.shiftKey && state.lastCheckedBackupId && pageIds.includes(state.lastCheckedBackupId)) {
        const a = pageIds.indexOf(state.lastCheckedBackupId);
        const b = pageIds.indexOf(id);
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        for (let i = lo; i <= hi; i++) {
          if (chk.checked) state.selectedBackupIds.add(pageIds[i]);
          else state.selectedBackupIds.delete(pageIds[i]);
        }
      } else if (chk.checked) {
        state.selectedBackupIds.add(id);
      } else {
        state.selectedBackupIds.delete(id);
      }
      state.lastCheckedBackupId = id;
      renderBackupsListSection(panel, { offline });
    };
  }

  for (const btn of $$("[data-backup-page]", host)) {
    btn.onclick = () => {
      const targetPage = Number(btn.dataset.backupPage);
      if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > paged.totalPages) return;
      state.backupPage = targetPage;
      state.lastCheckedBackupId = null;
      syncUrlParams({ push: true });
      renderBackupsListSection(panel, { offline });
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }

  const findSaved = (id) => state.savedBackups.find((e) => e.id === id);

  for (const btn of $$("[data-apply-saved]", host)) {
    btn.onclick = () => {
      const entry = findSaved(btn.dataset.applySaved);
      if (!entry) return;
      confirmAndApplyBackup(entry.backup, {
        title: "Apply Saved Backup to Mouse",
        label: entry.name,
      });
    };
  }

  for (const btn of $$("[data-download-saved]", host)) {
    btn.onclick = () => {
      const entry = findSaved(btn.dataset.downloadSaved);
      if (!entry) return;
      const stamp = String(entry.createdAt || new Date().toISOString())
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      const slug = (entry.name || entry.deviceName || "g502")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      downloadJson(`${slug || "g502-backup"}-${stamp}.json`, entry.backup);
      toast(`Downloaded g502-hub backup (${entry.sectorCount} sectors)`, "success");
    };
  }

  for (const btn of $$("[data-rename-saved]", host)) {
    btn.onclick = () => {
      const entry = findSaved(btn.dataset.renameSaved);
      if (!entry) return;
      promptNameModal({
        title: "Rename Saved Backup",
        placeholder: "e.g. Daily Desktop or CS2 FPS",
        initialValue: entry.name,
        confirmLabel: "Save Name",
        onSubmit: (val, close) => {
          if (!val) {
            toast("Backup name cannot be empty.", "error", 2500);
            return;
          }
          const { entries } = renameSavedBackup(entry.id, val, activeBackupStorage());
          state.savedBackups = entries;
          close();
          toast(`Renamed backup to "${val}"`, "success", 2200);
          renderBackupsListSection(panel, { offline });
        },
      });
    };
  }

  for (const btn of $$("[data-delete-saved]", host)) {
    btn.onclick = () => {
      const entry = findSaved(btn.dataset.deleteSaved);
      if (!entry) return;
      showModal(
        `
          <h3>Delete Saved Backup?</h3>
          <p style="color:var(--text-1);margin:8px 0 14px">
            Permanently delete <strong>${esc(entry.name)}</strong> from browser storage?
          </p>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modal-confirm">Delete</button>
          </div>
        `,
        (dialog, close) => {
          $("#modal-cancel", dialog).onclick = close;
          $("#modal-confirm", dialog).onclick = () => {
            state.savedBackups = deleteSavedBackup(entry.id, activeBackupStorage());
            state.selectedBackupIds.delete(entry.id);
            close();
            toast("Deleted saved backup.", "info", 2200);
            renderBackupsListSection(panel, { offline });
          };
        }
      );
    };
  }
}

function renderBackupsTab(panel, { offline = !state.connected } = {}) {
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  pruneSelectedBackups();
  updateTabBadges();

  const distinctDevices = new Set(state.savedBackups.map((e) => e.deviceId).filter(Boolean));
  const hasMultipleDevices = !offline && distinctDevices.size > 1;
  const storageBytes = estimateBackupStorageBytes(activeBackupStorage());

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card stack-lg" style="gap:14px">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Saved Backups</h3>
            <p class="card-sub">
              Full <code>g502-hub</code> JSON backups captured automatically on page load when settings differ, plus manual snapshots and imported files.
            </p>
          </div>
          <span class="storage-pill" id="backups-storage-pill">
            ${state.savedBackups.length} ${state.savedBackups.length === 1 ? "backup" : "backups"} (${formatByteSize(storageBytes)})
          </span>
        </div>

        <div class="backup-view-row">
          <div class="btn-row">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              id="btn-snapshot-now"
              ${offline || state.busy ? "disabled" : ""}
              title="${offline ? "Connect your mouse to create a live snapshot" : "Read all onboard sectors and save a named backup"}"
            >
              Snapshot Mouse Now
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-import-backup-file" ${state.busy ? "disabled" : ""}>
              Import Backup (.json)…
            </button>
          </div>
        </div>

        <div class="backup-toolbar">
          <div class="backup-search-wrap">
            <span class="backup-search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              id="backup-search-input"
              class="backup-search-input"
              placeholder="Search saved backups (name, DPI, Hz, slot, model, date)…"
              value="${esc(state.backupQuery)}"
              autocomplete="off"
            />
            <button
              type="button"
              id="btn-backup-search-clear"
              class="backup-search-clear"
              aria-label="Clear search"
              ${state.backupQuery ? "" : "hidden"}
            >×</button>
          </div>

          <label class="backup-toolbar-select">
            <span>Source</span>
            <select id="backup-source-filter">
              <option value="all" ${state.backupSource === "all" ? "selected" : ""}>All sources</option>
              <option value="load" ${state.backupSource === "load" || state.backupSource === "initial" ? "selected" : ""}>On Load</option>
              <option value="manual" ${state.backupSource === "manual" ? "selected" : ""}>Manual</option>
              <option value="imported" ${state.backupSource === "imported" ? "selected" : ""}>Imported</option>
            </select>
          </label>

          <label class="backup-toolbar-select">
            <span>Per page</span>
            <select id="backup-page-size">
              ${BACKUP_PAGE_SIZES.map(
                (sz) => `<option value="${sz}" ${state.backupPageSize === sz ? "selected" : ""}>${sz}</option>`
              ).join("")}
            </select>
          </label>

          ${
            hasMultipleDevices
              ? `<label class="chip-toggle ${state.backupFilterDeviceOnly ? "is-default" : ""}" style="user-select:none">
                  <input type="checkbox" id="chk-backup-this-mouse" ${state.backupFilterDeviceOnly ? "checked" : ""} style="accent-color:var(--accent)" />
                  This mouse only
                </label>`
              : ""
          }
        </div>

        <input type="file" id="file-import-backup-store" accept=".json,application/json" hidden />
      </div>

      <div id="backups-dynamic-host" class="stack-lg" style="gap:12px"></div>
    </div>
  `;

  $("#btn-snapshot-now", panel).onclick = () => {
    openSnapshotNowModal({
      onSaved: () => {
        state.backupPage = 1;
        syncUrlParams({ push: false });
      },
    });
  };

  const importInput = $("#file-import-backup-store", panel);
  $("#btn-import-backup-file", panel).onclick = () => {
    importInput.value = "";
    importInput.click();
  };
  importInput.onchange = async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed = parseBackupDocument(rawText);
      const doc = JSON.parse(rawText);
      const cleanName = file.name.replace(/\.json$/i, "");
      const { entry, entries } = saveBackupEntry(
        {
          backup: doc,
          deviceId: null,
          deviceName: parsed.name || "Imported G502",
          source: "imported",
          name: cleanName,
          dedupeWithLatest: false,
        },
        activeBackupStorage()
      );
      state.savedBackups = entries;
      state.backupPage = 1;
      syncUrlParams({ push: false });
      updateTabBadges();
      renderBackupsTab(panel, { offline });
      toast(`Imported "${entry.name}" into Saved Backups!`, "success", 4000);
      if (!offline && entry && state.info && entry.sectorSize === state.info.sectorSize) {
        confirmAndApplyBackup(entry.backup, {
          title: "Apply Imported Backup Now?",
          label: entry.name,
        });
      }
    } catch (err) {
      toast(`Invalid backup file: ${err.message}`, "error", 6000);
    }
  };

  const searchInput = $("#backup-search-input", panel);
  const searchClear = $("#btn-backup-search-clear", panel);
  searchInput.oninput = () => {
    state.backupQuery = searchInput.value;
    state.backupPage = 1;
    searchClear.hidden = !state.backupQuery;
    syncUrlParams({ push: false });
    renderBackupsListSection(panel, { offline });
  };
  searchClear.onclick = () => {
    state.backupQuery = "";
    state.backupPage = 1;
    searchInput.value = "";
    searchClear.hidden = true;
    searchInput.focus();
    syncUrlParams({ push: false });
    renderBackupsListSection(panel, { offline });
  };

  $("#backup-source-filter", panel).onchange = (e) => {
    state.backupSource = e.target.value;
    state.backupPage = 1;
    syncUrlParams({ push: false });
    renderBackupsListSection(panel, { offline });
  };

  $("#backup-page-size", panel).onchange = (e) => {
    state.backupPageSize = Number(e.target.value);
    state.backupPage = 1;
    syncUrlParams({ push: false });
    renderBackupsListSection(panel, { offline });
  };

  const filterChk = $("#chk-backup-this-mouse", panel);
  if (filterChk) {
    filterChk.onchange = (e) => {
      state.backupFilterDeviceOnly = e.target.checked;
      state.backupPage = 1;
      syncUrlParams({ push: false });
      renderBackupsTab(panel, { offline });
    };
  }

  renderBackupsListSection(panel, { offline });
}

// ---------------------------------------------------------------- TAB 5: DIAGNOSTICS & SETUP

function formatTraceLineHtml(entry) {
  const d = new Date(entry.ts);
  const ts = `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, "0")}`;
  const isTx = entry.dir === ">";
  return `<div class="trace-line"><span class="trace-ts">${ts}</span><span class="${isTx ? "trace-tx" : "trace-rx"}">${isTx ? "> TX" : "< RX"}</span><span>${esc(entry.hex)}</span></div>`;
}

function appendTraceLine(entry) {
  const box = $("#trace-log-box");
  if (!box) return;
  box.insertAdjacentHTML("beforeend", formatTraceLineHtml(entry));
  box.scrollTop = box.scrollHeight;
}

function renderDiagnosticsTab(panel) {
  const info = state.info;
  const proto = state.dev.protocol ? `${state.dev.protocol.major}.${state.dev.protocol.minor}` : "?";
  const udevRule = generateUdevRules();
  const rec = state.diagRecording;
  const dpiMismatch =
    state.dpiInfo?.separateY &&
    Number.isFinite(state.dpiInfo.dpiX) &&
    Number.isFinite(state.dpiInfo.dpiY) &&
    state.dpiInfo.dpiX !== state.dpiInfo.dpiY;
  const dpiFeatureDisplay = state.dpiInfo?.separateY
    ? `${state.dpiInfo.featureName} (X: ${state.dpiInfo.dpiX} · Y: ${state.dpiInfo.dpiY})`
    : state.dpiInfo.featureName;

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card diag-recorder-card ${rec ? "is-recording" : ""}">
        <div class="card-head">
          <div>
            <h3>Diagnostic Trace &amp; Bug Report</h3>
            <p class="card-sub">
              Record driver &amp; UI function calls (parameters, results, timing), JS errors/warnings, mouse hardware events, live X/Y sensor readings, raw HID++ traffic, and onboard/ROM flash sectors into a single JSON file.${helpIcon("Records a before/after snapshot of all flash & ROM sectors, live 0x2201/0x2202 sensor DPI (X & Y), firmware/feature tables, every G502Device driver call (args, results, errors & stack traces), JS runtime errors/warnings, app actions, and raw HID++ TX/RX frames.", "About Diagnostic Trace Recorder")}
            </p>
          </div>
          <div class="btn-row">
            ${
              rec
                ? `
                  <button type="button" class="btn btn-primary btn-sm" id="btn-diag-stop" ${state.busy ? "disabled" : ""}>
                    ■ Stop &amp; Download Trace
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" id="btn-diag-discard" ${state.busy ? "disabled" : ""}>
                    Discard
                  </button>
                `
                : `
                  <button type="button" class="btn btn-primary btn-sm" id="btn-diag-start" ${state.busy ? "disabled" : ""}>
                    ● Start Recording Trace
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" id="btn-diag-snapshot" ${state.busy ? "disabled" : ""}>
                    ⤓ Download Snapshot Now
                  </button>
                `
            }
          </div>
        </div>
        <div class="diag-rec-status-bar">
          <span id="diag-rec-stats">
            ${
              rec
                ? `Recording ${formatElapsedDuration(Date.now() - rec.startedAtMs)} · ${rec.callTrace.length} calls · ${rec.appEvents.length} events · ${rec.hidppTrace.length} HID++ frames${rec.runtimeErrors.length ? ` · ${rec.runtimeErrors.length} errors` : ""}`
                : "Ready — click Start Recording Trace, reproduce the issue on any tab, then click Stop & Save."
            }
          </span>
          <span>Schema: <code>v2</code></span>
        </div>
        <p class="diag-rec-privacy">
          Runs 100% locally in your browser — exported JSON contains mouse descriptors, onboard/ROM sector bytes, driver/UI call traces, JS errors, and HID++ packets (no personal files or OS keystrokes).
        </p>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>Hardware Identity &amp; Onboard Geometry</h3>
            <p class="card-sub">Live HID++ 2.0 discovery &amp; <code>0x8100 getDescription</code>${helpIcon("HID++ feature 0x8100 (OnboardProfiles) function 0: reports the mouse's flash sector count, byte size, profile format version, and physical button capabilities.", "About 0x8100 getDescription")}</p>
          </div>
        </div>
        <div class="kv-grid">
          <div class="kv-box"><div class="k">Model</div><div class="v">${esc(state.dev.model)}</div></div>
          <div class="kv-box"><div class="k">Device Name (0x0005)${helpIcon("Marketing name string read directly from mouse firmware via HID++ feature 0x0005 (GetDeviceNameType).", "About Device Name")}</div><div class="v">${esc(state.name)}</div></div>
          <div class="kv-box"><div class="k">Profile Device ID${helpIcon("Canonical Logitech USB Vendor:Product ID stored inside g502-hub backup & .g502profile JSON files to identify the exact mouse model.", "About Profile Device ID")}</div><div class="v">${esc(state.dev.deviceId)}</div></div>
          <div class="kv-box"><div class="k">USB VID:PID${helpIcon("USB Vendor ID (046d = Logitech) and Product ID of the connected USB cable or LIGHTSPEED wireless receiver.", "About USB VID:PID")}</div><div class="v">046d:${state.dev.productId.toString(16).padStart(4, "0")}</div></div>
          <div class="kv-box"><div class="k">Connection${helpIcon(state.dev.wireless ? `Wireless pairing slot #${state.dev.index} on the LIGHTSPEED receiver (receivers address paired devices at indices 1–6).` : "Direct USB cable connection (HID++ uses special device index 0xFF for corded devices).", "About Connection index")}</div><div class="v">${state.dev.wireless ? `Wireless (idx ${state.dev.index})` : "USB Wired (0xFF)"}</div></div>
          <div class="kv-box"><div class="k">HID++ Protocol${helpIcon("Logitech HID++ wire protocol version reported by Root feature 0x0000 ping (4.2 / 4.5 are modern HID++ 2.0 revisions).", "About HID++ Protocol")}</div><div class="v">HID++ ${esc(proto)}</div></div>
          <div class="kv-box"><div class="k">Profile Format${helpIcon("Binary layout version of each onboard profile sector in flash (formats 1–5 & 10 are supported byte-for-byte).", "About Profile Format")}</div><div class="v">${info.profileFormat} (0x${info.profileFormat.toString(16).toUpperCase().padStart(2, "0")}) ${info.isSupportedFormat ? "✓" : "⚠"}</div></div>
          <div class="kv-box"><div class="k">Flash Geometry${helpIcon("Total onboard flash sectors × bytes per sector (plus how many writable user profile slots and factory read-only ROM profiles exist).", "About Flash Geometry")}</div><div class="v">${info.sectorCount} × ${info.sectorSize} B (${info.profileCount} user / ${info.romProfileCount} ROM)</div></div>
          <div class="kv-box"><div class="k">Mechanical Layout${helpIcon("Bitmask reported by 0x8100 indicating hardware support for G-Shift secondary layers and DPI-Shift (sniper) buttons.", "About Mechanical Layout")}</div><div class="v">0x${info.mechanicalLayout.toString(16).toUpperCase().padStart(2, "0")} (${info.hasGshift ? "G-Shift" : "No G-Shift"}, ${info.hasDpiShift ? "DPI-Shift" : "No DPI-Shift"})</div></div>
          <div class="kv-box"><div class="k">Battery</div><div class="v">${state.battery ? `${state.battery.percent}% (${esc(state.battery.status)}${state.battery.voltageMv ? ` · ${state.battery.voltageMv.toLocaleString()} mV` : ""})` : "None (wired)"}</div></div>
          <div class="kv-box"><div class="k">DPI Feature${helpIcon("HID++ feature controlling sensor DPI stages and capabilities (0x2201 = legacy up to 25.6K; 0x2202 = HERO 2 up to 44K + X/Y + LOD).", "About DPI Feature")}</div><div class="v ${dpiMismatch ? "kv-warn" : ""}">${esc(dpiFeatureDisplay)}</div></div>
          <div class="kv-box"><div class="k">Report Rate Feature${helpIcon("HID++ feature controlling USB/wireless polling rate (0x8060 = legacy; 0x8061 = HERO 2 extended report rates).", "About Report Rate Feature")}</div><div class="v">${esc(state.rateInfo.featureName)}</div></div>
          <div class="kv-box"><div class="k">Macro Format${helpIcon("Onboard macro bytecode format reported by 0x8100 (format 1 = Logitech single-shot onboard macro bytecode stored in spare flash sectors).", "About Macro Format")}</div><div class="v">Format ${info.macroFormat} ${info.macroFormat === 1 ? "✓" : ""}</div></div>
          <div class="kv-box"><div class="k">G502 Hub Web</div><div class="v">v${esc(APP_VERSION)}</div></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>Firmware Entities (<code>0x0003</code>)${helpIcon("HID++ feature 0x0003 (FirmwareVersion): lists each firmware image on the mouse (e.g. MPM = active main firmware, BL1 = bootloader, RQM = receiver).", "About Firmware Entities")}</h3></div>
          <table class="data-table">
            <thead><tr><th>#</th><th>Type</th><th>Version</th><th>Active</th></tr></thead>
            <tbody>
              ${state.firmware
                .filter((f) => !f.isEmpty)
                .map(
                  (f) => `<tr><td class="mono">${f.index}</td><td>${esc(f.type)}</td><td class="mono">${esc(f.label)}${helpIcon(describeFirmwareEntity(f), `About ${f.label}`)}</td><td>${f.active ? "Yes" : "—"}</td></tr>`
                )
                .join("")}
            </tbody>
          </table>
          ${(() => {
            const emptyCount = state.firmware.filter((f) => f.isEmpty).length;
            return emptyCount > 0
              ? `<div style="margin-top:10px;font-family:var(--font-mono);font-size:11px;color:var(--text-3)">+ ${emptyCount} unused reserved firmware table slots (type 8 · 00.00.B0000)</div>`
              : "";
          })()}
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3>Live HID++ Traffic Log</h3>
              <p class="card-sub">Browser equivalent of <code>G502HUB_TRACE=1</code>${helpIcon("Shows raw HID++ 2.0 hex packets in real time:\n• > TX = packet sent from browser to mouse\n• < RX = reply or live hardware event from mouse", "About HID++ Trace Log")}</p>
            </div>
            <div class="btn-row">
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer">
                <input type="checkbox" id="chk-trace-on" ${state.traceEnabled ? "checked" : ""} style="accent-color:var(--accent)" />
                Capture
              </label>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-trace-clear">Clear</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-trace-copy">Copy</button>
            </div>
          </div>
          <div class="trace-log" id="trace-log-box">
            ${state.traceLog.map(formatTraceLineHtml).join("")}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <h3>HID++ Feature Table (${state.features.length} features)</h3>
            <p class="card-sub">Hidden engineering &amp; DFU features (<code>0x00C2</code>, <code>0x18xx</code>, <code>0x1Exx</code>)${helpIcon("Blocked safety denylist:\n• 0x00C2 — DFUControl2 (firmware flashing / bootloader mode)\n• 0x18xx — Logitech factory manufacturing & calibration tests\n• 0x1Exx — Internal engineering & debug features", "About blocked safety features")} are strictly blocked in code.</p>
          </div>
        </div>
        <div style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>Idx</th><th>Feature ID${helpIcon("16-bit Logitech HID++ 2.0 feature identifier mapped to its runtime table index (Idx).", "About Feature ID")}</th><th>Name</th><th>Ver</th><th>Flags / Safety${helpIcon("Feature flags reported by the mouse:\n• hidden — non-user feature\n• internal — factory/engineering feature\n• obsolete — legacy compatibility feature\n• BLOCKED — refused in code for hardware safety", "About Feature Flags")}</th></tr></thead>
            <tbody>
              ${state.features
                .map(
                  (f) => `
                  <tr>
                    <td class="mono">${f.index}</td>
                    <td class="mono">${f.idHex}</td>
                    <td>${esc(f.name)}</td>
                    <td class="mono">${f.version}</td>
                    <td>
                      ${f.flags.map((fl) => `<span class="badge-flag">${esc(fl)}</span>`).join("")}
                      ${f.blocked ? `<span class="badge-safe">BLOCKED (SAFETY)</span>` : ""}
                    </td>
                  </tr>
                `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card stack-lg">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Linux / Browser Setup &amp; Capabilities</h3>
            <p class="card-sub">Install the <code>g502-hub</code> udev rule so Chromium / Vivaldi / Edge can open your G502 via WebHID without root.</p>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-udev-rule">Copy udev Rule</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-copy-udev-cmd">Copy Install + Reload Command</button>
          </div>
        </div>

        <pre class="code-block">${esc(udevRule)}</pre>

        <table class="data-table">
          <thead><tr><th>Capability</th><th>G502 Hub Web (WebHID)</th><th>Desktop <code>g502-hub</code></th></tr></thead>
          <tbody>
            <tr><td>Zero-install local browser UI</td><td>Yes (Linux, Windows &amp; macOS)</td><td>Linux only (Python + PySide6)</td></tr>
            <tr><td>Onboard DPI (0x2201 &amp; 0x2202 44K + LOD), Polling (0x8060/0x8061), Angle Snap</td><td>Full support</td><td>Full support</td></tr>
            <tr><td>11-Button Normal + G-Shift Remapping &amp; Profiles</td><td>Full support (byte-exact RMW)</td><td>Full support</td></tr>
            <tr><td>0x8070 2-Zone RGB Lighting (HERO / LIGHTSPEED / Proteus Spectrum)</td><td>Full support</td><td>Full support</td></tr>
            <tr><td>0x8071 Onboard RGB Strip + Timers &amp; Startup Toggle (G502 X PLUS)</td><td>Full onboard support (fmt 5)</td><td>Pending (#30)</td></tr>
            <tr><td>0x1300 Monochrome Blue LED Control (G502 Proteus Core)</td><td>Full support (Off / On / Breathing)</td><td>Not yet supported</td></tr>
            <tr><td>Page-load Backups, Granular Changes Revert &amp; <code>.g502profile</code> Sharing</td><td>Full support (100% compatible)</td><td>Disk backups &amp; sharing</td></tr>
            <tr><td>Auto per-app profile switching / uinput host macros / screen LightSync</td><td>Not possible in browser sandbox</td><td>Desktop daemon + KWin/uinput</td></tr>
          </tbody>
        </table>

        <div style="margin-top:4px">
          <h4 style="margin:0 0 8px;font-size:13px;color:var(--text-0)">Supported G502 Family Matrix</h4>
          <div style="overflow-x:auto">
            <table class="data-table">
              <thead><tr><th>Model</th><th>USB / Wireless PIDs</th><th>Sensor &amp; DPI</th><th>Profiles</th><th>Lighting</th><th>Battery</th></tr></thead>
              <tbody>
                ${ALL_MODELS.map((m) => {
                  const cableTxt = m.cable.map((p) => p.toString(16).padStart(4, "0")).join(", ");
                  const nodeTxt = m.nodes.map((p) => `${p.toString(16).padStart(4, "0")} (node)`).join(", ");
                  const rxTxt = m.receivers.length
                    ? `rx: ${m.receivers.map((p) => p.toString(16).padStart(4, "0")).join(", ")}`
                    : "";
                  const pidHelpLines = [
                    ...m.cable.map((p) => `046d:${p.toString(16).padStart(4, "0")} — USB cable PID`),
                    ...m.nodes.map((p) => `046d:${p.toString(16).padStart(4, "0")} — Linux wireless child hidraw node PID`),
                    ...m.receivers.map(
                      (p) => `046d:${p.toString(16).padStart(4, "0")} — ${LIGHTSPEED_RECEIVERS[p] ?? "LIGHTSPEED receiver"}`
                    ),
                  ].join("\n");
                  const isCurrent = state.dev?.modelInfo?.deviceId === m.deviceId;
                  return `
                    <tr ${isCurrent ? 'style="background:rgba(6,214,240,0.08)"' : ""}>
                      <td><strong>${esc(m.name)}</strong>${isCurrent ? ' <span class="badge-flag">Connected</span>' : ""}</td>
                      <td class="mono" style="font-size:11.5px">
                        ${esc(cableTxt)}${nodeTxt ? ` · ${esc(nodeTxt)}` : ""}${helpIcon(pidHelpLines, `USB and receiver PIDs for ${m.name}`)}${rxTxt ? `<br /><span style="color:var(--text-2)">${esc(rxTxt)}</span>` : ""}
                      </td>
                      <td>${esc(m.sensorSummary)}</td>
                      <td>${esc(m.profilesSummary)}</td>
                      <td>${esc(m.lightingSummary)}</td>
                      <td>${esc(m.batterySummary)}</td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;

  const box = $("#trace-log-box", panel);
  if (box) box.scrollTop = box.scrollHeight;

  const btnStart = $("#btn-diag-start", panel);
  if (btnStart) btnStart.onclick = () => startDiagnosticRecording();
  const btnStop = $("#btn-diag-stop", panel);
  if (btnStop) btnStop.onclick = () => stopDiagnosticRecording({ download: true });
  const btnDiscard = $("#btn-diag-discard", panel);
  if (btnDiscard) btnDiscard.onclick = () => stopDiagnosticRecording({ download: false });
  const btnSnap = $("#btn-diag-snapshot", panel);
  if (btnSnap) btnSnap.onclick = () => downloadDiagnosticSnapshotNow();

  $("#chk-trace-on", panel).onchange = (e) => {
    state.traceEnabled = e.target.checked;
  };
  $("#btn-trace-clear", panel).onclick = () => {
    state.traceLog = [];
    if (box) box.innerHTML = "";
  };
  $("#btn-trace-copy", panel).onclick = () => {
    const txt = state.traceLog.map((e) => `${new Date(e.ts).toISOString()} ${e.dir} ${e.hex}`).join("\n");
    copyText(txt || "(no frames captured yet)", "Copied HID++ trace log");
  };
  $("#btn-copy-udev-rule", panel).onclick = () => copyText(udevRule, "Copied 70-g502-hub.rules");
  $("#btn-copy-udev-cmd", panel).onclick = () => copyText(UDEV_INSTALL_CMD, "Copied udev install + reload command");
}

// ---------------------------------------------------------------- Global Bootstrapping

function initApp() {
  installRuntimeErrorHooks();
  const versionLink = $("#app-version-link");
  if (versionLink) {
    versionLink.textContent = `v${APP_VERSION}`;
    versionLink.href = `https://github.com/dscham/g502-hub-web/releases/tag/v${APP_VERSION}`;
  }
  // Header controls
  const diagRecPill = $("#diag-rec-pill");
  if (diagRecPill) diagRecPill.onclick = () => stopDiagnosticRecording({ download: true });
  $("#btn-connect").onclick = () => connectWebHid();
  $("#welcome-connect").onclick = () => {
    if (state.connected) {
      setActiveTab(state.lastConnectedTab || "sensitivity", { pushHistory: true });
    } else {
      connectWebHid();
    }
  };
  $("#welcome-connect-all").onclick = () => connectWebHid({ includeAllLogitech: true });
  $("#btn-offline-connect").onclick = () => connectWebHid();
  $("#btn-disconnect").onclick = () => disconnectDevice(false);
  $("#btn-save").onclick = () => saveChangesToMouse({ auto: false });
  $("#btn-revert").onclick = revertChanges;
  $("#btn-undo").onclick = performUndo;

  // Backups entry from About / Welcome screen (works both offline and connected)
  $("#welcome-offline-backups").onclick = () => {
    if (state.connected) {
      setActiveTab("backups", { pushHistory: true });
      return;
    }
    state.offlineBackupsOpen = true;
    state.activeTab = "backups";
    syncUrlParams({ push: true });
    renderAll();
  };
  $("#btn-offline-back").onclick = () => {
    state.offlineBackupsOpen = false;
    state.activeTab = "about";
    syncUrlParams({ push: true });
    renderAll();
  };

  // Global Ctrl+Z / Cmd+Z undo shortcut for connected flash edits
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (e.key.toLowerCase() !== "z") return;
    if (!state.connected || state.busy || state.recordingKey || state.recordingMacro || state.undoStack.length === 0) return;
    if (isEditingTextInput()) return;
    const modalBackdrop = $("#modal-backdrop");
    if (modalBackdrop && !modalBackdrop.hidden) return;
    e.preventDefault();
    performUndo();
  });

  const hideOfflineChk = $("#chk-hide-offline-nav");
  if (hideOfflineChk) {
    hideOfflineChk.checked = state.hideOfflineNav;
    hideOfflineChk.onchange = () => {
      state.hideOfflineNav = hideOfflineChk.checked;
      saveUserSettings({ hideOfflineNav: state.hideOfflineNav });
      renderAll();
    };
  }

  const autoSaveChk = $("#chk-auto-save");
  if (autoSaveChk) {
    autoSaveChk.checked = state.autoSave;
    autoSaveChk.onchange = (e) => {
      state.autoSave = e.target.checked;
      saveUserSettings({ autoSave: state.autoSave });
      const lbl = $("#autosave-label");
      if (lbl) lbl.classList.toggle("is-default", state.autoSave);
      if (state.autoSave) {
        if (state.connected && !state.usingRom && hasUnsavedChanges() && !state.busy) {
          scheduleAutoSave(150);
        }
      } else {
        clearAutoSaveTimers();
        if (state.saveStatus === "pending") state.saveStatus = "idle";
      }
      updateDirtyHeader({ edited: false });
    };
  }

  $("#header-profile-select").onchange = (e) => {
    state.editingSlot = Number(e.target.value);
    const p = currentProfile();
    if (p) {
      const b = (state.gshiftLayer ? p.gshift : p.buttons)[state.selectedSlot];
      state.editorCategory = categoryForBinding(b);
    }
    renderAll();
  };

  // Welcome udev drawer
  $("#welcome-toggle-udev").onclick = () => {
    const drawer = $("#welcome-udev-drawer");
    drawer.hidden = !drawer.hidden;
    $("#welcome-toggle-udev").textContent = drawer.hidden ? "Show udev rules ↓" : "Hide udev rules ↑";
  };
  for (const btn of $$("[data-copy-udev]")) {
    btn.onclick = () => {
      if (btn.dataset.copyUdev === "cmd") copyText(UDEV_INSTALL_CMD, "Copied udev install + reload command");
      else copyText(generateUdevRules(), "Copied 70-g502-hub.rules");
    };
  }

  // Mobile sidebar drawer controls
  const sidebarToggleBtn = $("#btn-sidebar-toggle");
  const sidebarCloseBtn = $("#btn-sidebar-close");
  const sidebarBackdrop = $("#sidebar-backdrop");
  if (sidebarToggleBtn) sidebarToggleBtn.onclick = () => setSidebarOpen(true);
  if (sidebarCloseBtn) sidebarCloseBtn.onclick = () => setSidebarOpen(false);
  if (sidebarBackdrop) sidebarBackdrop.onclick = () => setSidebarOpen(false);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setSidebarOpen(false);
  });

  // Always-accessible 00 About nav button
  const aboutBtn = $("#nav-btn-about");
  if (aboutBtn) {
    aboutBtn.onclick = () => {
      setSidebarOpen(false);
      if (state.connected) {
        setActiveTab("about", { pushHistory: true });
        return;
      }
      state.offlineBackupsOpen = false;
      state.activeTab = "about";
      syncUrlParams({ push: true });
      renderAll();
    };
  }

  // Sidebar Tabs
  for (const btn of $$(".tab-btn")) {
    btn.onclick = () => {
      if (!state.connected) {
        if (btn.dataset.tab === "backups") {
          state.offlineBackupsOpen = true;
          state.activeTab = "backups";
          setSidebarOpen(false);
          syncUrlParams({ push: true });
          renderAll();
        }
        return;
      }
      setSidebarOpen(false);
      setActiveTab(btn.dataset.tab, { pushHistory: true });
    };
  }

  // Browser Back / Forward navigation syncs tab & Changes / Backups filters/page
  window.addEventListener("popstate", () => {
    const view = parseUrlViewParams(location.search);
    state.activeTab = view.tab;
    if (!state.connected) {
      state.offlineBackupsOpen = view.tab === "backups";
    }
    if (view.tab === "changes") {
      state.changesQuery = view.query;
      state.changesPage = view.page;
      state.changesPageSize = view.pageSize;
    } else if (view.tab === "backups") {
      state.backupQuery = view.query;
      state.backupSource = view.source;
      state.backupPage = view.page;
      state.backupPageSize = view.pageSize;
      state.backupFilterDeviceOnly = view.deviceOnly;
    }
    state.selectedBackupIds.clear();
    state.lastCheckedBackupId = null;
    state.selectedChangeIds.clear();
    state.lastCheckedChangeId = null;
    state.recordingKey = false;
    stopMacroRecording({ discard: true, rerender: false });
    renderAll();
  });

  // Listen for physical WebHID connect / disconnect events
  if (isWebHidSupported() && navigator.hid.addEventListener) {
    navigator.hid.addEventListener("disconnect", (e) => {
      if (state.dev && state.dev.transport.hidDevice === e.device) {
        toast("Mouse disconnected from USB.", "error");
        disconnectDevice(true);
      }
    });
    navigator.hid.addEventListener("connect", () => {
      if (!state.connected) {
        tryAutoConnectWebHid();
      }
    });
  }
  window.addEventListener("beforeunload", () => {
    stopLinkWatchdog();
    stopWakeReconnectListener();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.connected && !state.simulatedPresetId) {
      if (state.dev?.wireless) {
        checkDeviceLink({ manual: false });
      }
      if (!state.linkLost && !state.busy) {
        syncLiveDeviceStatus({ followProfile: true });
      }
    }
  });
  window.addEventListener("focus", () => {
    if (state.connected && !state.linkLost && !state.busy && !state.simulatedPresetId) {
      syncLiveDeviceStatus({ followProfile: true });
    }
  });

  // Expose Dev Mode toggle & simulator helper on window (G502_DEV_MODE defaults to false)
  window.setG502DevMode = (enabled) => {
    window.G502_DEV_MODE = Boolean(enabled);
    if (!window.G502_DEV_MODE && state.simulatedPresetId) {
      disconnectDevice(true);
    } else {
      renderAll();
    }
    return window.G502_DEV_MODE;
  };
  window.connectSimulatedG502 = (presetId) => connectSimulatedModel(presetId);

  initHelpTooltips();
  initSoundControls();
  renderAll();
  // Auto-connect any G502 previously granted permission in this browser
  tryAutoConnectWebHid();
}

function initSoundControls() {
  const group = $("#sound-control-group");
  const toggleBtn = $("#btn-sound-toggle");
  const menuBtn = $("#btn-sound-menu");
  const menu = $("#sound-menu");
  const menuStateEl = $("#sound-menu-state");
  const chkHaptics = $("#chk-sound-haptics");
  const chkConnection = $("#chk-sound-connection");

  const setMenuOpen = (open) => {
    if (!menu || !menuBtn || !group) return;
    menu.hidden = !open;
    group.classList.toggle("is-open", open);
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  };

  const syncSoundUi = () => {
    const masterOn = Boolean(state.soundEnabled);
    const hapticsOn = masterOn && Boolean(state.soundHaptics);
    const connOn = masterOn && Boolean(state.soundConnection);
    const anyOn = hapticsOn || connOn;
    const isPartial = anyOn && !(hapticsOn && connOn);

    sound.setEnabled(masterOn);
    sound.setHapticsEnabled(Boolean(state.soundHaptics));
    sound.setConnectionEnabled(Boolean(state.soundConnection));

    if (group) {
      group.classList.toggle("is-on", anyOn);
      group.classList.toggle("is-muted", !anyOn);
      group.classList.toggle("is-partial", isPartial);
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle("is-on", anyOn);
      toggleBtn.classList.toggle("is-muted", !anyOn);
      toggleBtn.setAttribute("aria-pressed", anyOn ? "true" : "false");
      toggleBtn.setAttribute("aria-label", anyOn ? "Mute all sound effects" : "Unmute sound effects");
      if (!anyOn) {
        toggleBtn.title = "All sound effects muted (click to unmute)";
      } else if (hapticsOn && connOn) {
        toggleBtn.title = "Haptics & Connection chimes active (click to mute all)";
      } else if (hapticsOn) {
        toggleBtn.title = "Haptics active · Connection chimes muted (click to mute all)";
      } else {
        toggleBtn.title = "Connection chimes active · Haptics muted (click to mute all)";
      }
      const lbl = $(".sound-toggle-label", toggleBtn);
      if (lbl) lbl.textContent = anyOn ? "SFX" : "MUTE";
    }
    if (chkHaptics) chkHaptics.checked = hapticsOn;
    if (chkConnection) chkConnection.checked = connOn;
    if (menuStateEl) {
      menuStateEl.textContent = !anyOn
        ? "MUTED"
        : hapticsOn && connOn
        ? "ALL ON"
        : hapticsOn
        ? "HAPTICS"
        : "CHIMES";
    }
  };

  syncSoundUi();

  if (toggleBtn) {
    toggleBtn.onclick = () => {
      const anyOn = Boolean(state.soundEnabled) && (Boolean(state.soundHaptics) || Boolean(state.soundConnection));
      if (anyOn) {
        sound.playButtonClick("toggleOff", { force: true });
        state.soundEnabled = false;
        saveUserSettings({ soundEnabled: false });
      } else {
        state.soundEnabled = true;
        if (!state.soundHaptics && !state.soundConnection) {
          state.soundHaptics = true;
          state.soundConnection = true;
        }
        saveUserSettings({
          soundEnabled: state.soundEnabled,
          soundHaptics: state.soundHaptics,
          soundConnection: state.soundConnection,
        });
        syncSoundUi();
        sound.playButtonClick("toggleOn", { force: true });
        return;
      }
      syncSoundUi();
    };
  }

  if (menuBtn && menu) {
    menuBtn.onclick = (e) => {
      e.stopPropagation();
      setMenuOpen(menu.hidden);
    };

    document.addEventListener("pointerdown", (e) => {
      if (!menu.hidden && group && !group.contains(e.target)) {
        setMenuOpen(false);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !menu.hidden) {
        setMenuOpen(false);
        menuBtn.focus();
      }
    });
  }

  if (chkHaptics) {
    chkHaptics.onchange = () => {
      const next = chkHaptics.checked;
      if (next) {
        state.soundEnabled = true;
        state.soundHaptics = true;
        saveUserSettings({ soundEnabled: true, soundHaptics: true });
        syncSoundUi();
        sound.playButtonClick("toggleOn", { force: true });
      } else {
        sound.playButtonClick("toggleOff", { force: true });
        state.soundHaptics = false;
        if (!state.soundConnection) state.soundEnabled = false;
        saveUserSettings({ soundEnabled: state.soundEnabled, soundHaptics: false });
        syncSoundUi();
      }
    };
  }

  if (chkConnection) {
    chkConnection.onchange = () => {
      const next = chkConnection.checked;
      if (next) {
        state.soundEnabled = true;
        state.soundConnection = true;
        saveUserSettings({ soundEnabled: true, soundConnection: true });
        syncSoundUi();
        sound.playChime("connect", { force: true });
      } else {
        if (state.soundEnabled && state.soundHaptics) {
          sound.playButtonClick("toggleOff");
        }
        state.soundConnection = false;
        if (!state.soundHaptics) state.soundEnabled = false;
        saveUserSettings({ soundEnabled: state.soundEnabled, soundConnection: false });
        syncSoundUi();
      }
    };
  }

  const classifyClickable = (target) => {
    if (!target || typeof target.closest !== "function") return null;
    if (target.closest("input, select, textarea, label.switch, label.chip-toggle, label.sound-menu-row")) return null;
    const el = target.closest('button, [role="button"], .button-row, .swatch, .key-recorder');
    if (!el) return null;
    if (el.id === "btn-sound-toggle") return null;
    if (el.classList.contains("dpi-handle") || el.classList.contains("dpi-link-btn")) return null;
    if (
      el.disabled ||
      el.getAttribute("aria-disabled") === "true" ||
      el.classList.contains("is-locked") ||
      el.classList.contains("is-disabled")
    ) {
      return null;
    }
    if (state.busy && el.closest("#tab-panel, .quick-profile-select, .chip-autosave")) return null;

    if (el.hasAttribute("data-dpi-step")) {
      return Number(el.dataset.dpiStep) > 0 ? "stepUp" : "stepDown";
    }
    if (el.classList.contains("btn-primary")) return "primary";
    if (el.matches(".help-icon, .info-tip, .swatch, .page-btn, .stage-chip, .chip-toggle, .sound-menu-btn")) return "subtle";
    return "default";
  };

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      sound.unlock();
      const kind = classifyClickable(e.target);
      if (kind) sound.playButtonClick(kind);
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat || state.recordingKey || state.recordingMacro) return;
      if (e.key !== "Enter" && e.key !== " ") return;
      const kind = classifyClickable(e.target);
      if (kind) sound.playButtonClick(kind);
    },
    true
  );

  document.addEventListener(
    "change",
    (e) => {
      const el = e.target;
      if (!el || el.disabled) return;
      if (el.id === "chk-sound-haptics" || el.id === "chk-sound-connection") return;
      if (el.matches('input[type="checkbox"]')) {
        sound.playButtonClick(el.checked ? "toggleOn" : "toggleOff");
      } else if (el.matches('input[type="radio"], select')) {
        sound.playButtonClick("subtle");
      }
    },
    true
  );

  document.addEventListener(
    "input",
    (e) => {
      const el = e.target;
      if (!el || el.disabled || !el.matches('input[type="range"]')) return;
      const min = Number(el.min);
      const max = Number(el.max);
      const val = Number(el.value);
      const t = Number.isFinite(min) && Number.isFinite(max) && max > min ? (val - min) / (max - min) : 0.5;
      sound.playRailTick({ t, tier: 1, mode: "drag" });
    },
    true
  );
}

initApp();
