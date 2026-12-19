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
import { G502Device, MODE_ONBOARD, ROM } from "./device.js";
import { getPermittedWebHidDevices, isWebHidSupported, requestWebHidDevices } from "./hidpp.js";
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
import { isDevMode } from "./config.js";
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

const initialUrlView = parseUrlViewParams(typeof location !== "undefined" ? location.search : "");
const initialUserSettings = loadUserSettings();
const sound = createSoundEngine({ enabled: initialUserSettings.soundEnabled });
const AUTO_SAVE_DEBOUNCE_MS = 700;
const AUTO_CONNECT_TIMEOUT_MS = 5000;
const STAGE_COLORS = ["#38bdf8", "#06d6f0", "#10b981", "#f59e0b", "#f43f5e"];
const COLOR_SWATCHES = ["#06d6f0", "#0088ff", "#10b981", "#f59e0b", "#f43f5e", "#a855f7", "#ffffff", "#ff6b00"];
const TAB_META = Object.freeze({
  about: { index: "00", title: "About", eyebrow: "// 00 · OVERVIEW & PROTOCOL", glyph: "◈", watermark: "ABOUT" },
  sensitivity: { index: "01", title: "Sensitivity", eyebrow: "// 01 · SENSOR & DPI CURVE", glyph: "◎", watermark: "SENSITIVITY" },
  assignments: { index: "02", title: "Assignments", eyebrow: "// 02 · BUTTON MATRIX & G-SHIFT", glyph: "⊞", watermark: "ASSIGNMENTS" },
  lighting: { index: "03", title: "Lighting", eyebrow: "// 03 · OPTICAL & RGB TELEMETRY", glyph: "✦", watermark: "LIGHTING" },
  profiles: { index: "04", title: "Profiles", eyebrow: "// 04 · ONBOARD MEMORY SLOTS", glyph: "▤", watermark: "PROFILES" },
  changes: { index: "05", title: "Changes", eyebrow: "// 05 · LIVE DIFF & SELECTIVE REVERT", glyph: "±", watermark: "CHANGES" },
  backups: { index: "06", title: "Backups", eyebrow: "// 06 · FLASH SNAPSHOT ARCHIVE", glyph: "⛁", watermark: "BACKUPS" },
  diagnostics: { index: "07", title: "Diagnostics", eyebrow: "// 07 · HID++ PROTOCOL & MATRIX", glyph: "⌘", watermark: "DIAGNOSTICS" },
});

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

  // Auto-save & tactile audio state (enabled by default, persisted in localStorage)
  autoSave: initialUserSettings.autoSave,
  soundEnabled: initialUserSettings.soundEnabled,
  autoSaveTimer: null,
  savedBadgeTimer: null,
  saveStatus: "idle",            // "idle" | "pending" | "saving" | "saved" | "error"
  lastEditReason: null,

  // UI view state
  activeTab: initialUrlView.tab,
  lastConnectedTab: initialUrlView.tab === "about" ? "sensitivity" : initialUrlView.tab,
  selectedSlot: 5,               // default selected button slot on Assignments
  hoveredSlot: null,
  gshiftLayer: false,
  editorCategory: "mouse",
  recordingKey: false,
  selectedZone: 0,
  syncLedZones: false,
  isDraggingDpi: false,
  ludicrousDpi: false,

  // Connection & simulator state
  connecting: null,              // null | "auto" | "manual"
  connectingPhase: "",
  autoConnectNote: null,
  wakeListening: false,
  _connectSeq: 0,
  _connectAbort: null,
  _wakeCleanups: [],
  _wakeStopPromise: Promise.resolve(),
  simulatedPresetId: null,
  selectedSimPresetId: SIMULATOR_PRESETS[0].id,
  _virtualHidDevice: null,
  _simStorage: createMemoryStorage(),

  // Live HID++ traffic trace & always-on hardware event listener
  traceEnabled: true,
  traceLog: [],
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

function decodeProfile(raw) {
  return Profile.decode(raw, { layout8071: state.info?.profileFormat === 5 });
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
  });
  return { baselineEntry, liveDoc, diff };
}

function updateTabBadges() {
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

function setActiveTab(tab, { pushHistory = true } = {}) {
  state.activeTab = tab;
  if (tab && tab !== "about") state.lastConnectedTab = tab;
  state.recordingKey = false;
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
    return;
  }
  if (state.busy || state.saveStatus === "saving") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saving";
    pill.innerHTML = `${ACTIVITY_BARS_HTML}<span>${esc(state.busyLabel || "Saving…")}</span>`;
  } else if (state.saveStatus === "pending" && state.autoSave && !state.usingRom) {
    pill.hidden = false;
    pill.className = "save-status-pill is-pending";
    pill.textContent = state.isDraggingDpi ? "Release to save…" : "Pending save…";
  } else if (state.saveStatus === "saved") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saved";
    pill.textContent = "✓ Saved to mouse";
  } else if (state.saveStatus === "error") {
    pill.hidden = false;
    pill.className = "save-status-pill is-error";
    pill.textContent = "Save failed";
  } else {
    pill.hidden = true;
  }
}

function scheduleAutoSave(delayMs = AUTO_SAVE_DEBOUNCE_MS) {
  if (!state.connected || !state.autoSave || state.usingRom || state.isDraggingDpi || !hasUnsavedChanges()) {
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
  if (edited && reason) {
    state.lastEditReason = reason;
  }
  if (edited && dirty && (state.saveStatus === "saved" || state.saveStatus === "error")) {
    state.saveStatus = "idle";
  }

  const showManualControls = state.connected && dirty && (!state.autoSave || state.saveStatus === "error" || state.usingRom);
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
    } else if (!state.busy) {
      scheduleAutoSave();
    }
  } else if (!dirty && state.saveStatus === "pending") {
    if (state.autoSaveTimer) {
      clearTimeout(state.autoSaveTimer);
      state.autoSaveTimer = null;
    }
    state.saveStatus = "idle";
  }

  renderSaveStatusPill();
}

// ---------------------------------------------------------------- Connection Lifecycle

function attachTraceListener(dev) {
  if (state._unsubTrace) state._unsubTrace();
  state._unsubTrace = dev.transport.onTrace((entry) => {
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
  if (state.directory) {
    const foundIdx = state.directory.entries.findIndex((e) => e.sector === sector);
    if (foundIdx >= 0) return foundIdx + 1;
  }
  if (sector >= 1 && sector <= state.info.profileCount) return sector;
  return null;
}

function activeMouseDpiValue() {
  const activeProfile = state.profiles.get(state.activeSlot);
  if (activeProfile && Number.isInteger(state.activeDpiIndex) && state.activeDpiIndex >= 0 && state.activeDpiIndex <= 4) {
    const stageVal = activeProfile.dpi[state.activeDpiIndex];
    if (stageVal && stageVal !== 0xffff) return stageVal;
  }
  return state.dpiInfo?.dpiX ?? null;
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
  const dpiVal = activeMouseDpiValue();
  const stageNum =
    Number.isInteger(state.activeDpiIndex) && state.activeDpiIndex >= 0 && state.activeDpiIndex <= 4
      ? state.activeDpiIndex + 1
      : null;
  if (!dpiVal && stageNum === null) {
    dpiPill.hidden = true;
    return;
  }
  dpiPill.hidden = false;
  const dpiText = dpiVal ? `${dpiVal.toLocaleString()} DPI` : "DPI";
  const stageText = stageNum !== null ? ` · S${stageNum}` : "";
  const dpiHelp = `Live hardware sensor reading on ${slotDisplayName(state.activeSlot)}${
    stageNum !== null ? ` — active DPI stage S${stageNum} of 5` : ""
  }${dpiVal ? ` (${dpiVal.toLocaleString()} DPI)` : ""}. Updates automatically when you press DPI buttons on the mouse.`;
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
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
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
        if (followProfile && !isSlotDirty(state.editingSlot) && !state.recordingKey && !state.isDraggingDpi && !isEditingTextInput()) {
          state.editingSlot = slot;
        }
      }
    }
    if (Number.isInteger(dpiIdx) && dpiIdx >= 0 && dpiIdx <= 4) {
      state.activeDpiIndex = dpiIdx;
      const liveVal = activeMouseDpiValue();
      if (liveVal && state.dpiInfo) {
        state.dpiInfo.dpiX = liveVal;
        state.dpiInfo.dpiY = liveVal;
      }
    }
    if (bat) {
      state.battery = bat;
    }

    renderHeader();
    if (profileChanged && !state.isDraggingDpi && !isEditingTextInput()) {
      renderActiveTab();
    } else {
      syncSensitivityLiveIndicators();
    }
  } catch {
    // ignore transient wake-up sync errors
  }
}

function handleDeviceEvent(ev) {
  if (!state.connected || !state.dev) return;

  if (ev.type === "profileChanged") {
    const newSlot = resolveSlotForSector(ev.sector);
    if (!newSlot) return;
    const prevEditing = state.editingSlot;
    state.activeSlot = newSlot;

    const canFollow = !isSlotDirty(state.editingSlot) && !state.busy && !state.recordingKey && !state.isDraggingDpi && !isEditingTextInput();
    if (canFollow) {
      state.editingSlot = newSlot;
    }

    // Optimistically reflect the new profile's default stage until the hardware index read completes
    const nextProfile = state.profiles.get(newSlot);
    if (nextProfile && Number.isInteger(nextProfile.defaultDpiIndex)) {
      state.activeDpiIndex = nextProfile.defaultDpiIndex;
      const val = activeMouseDpiValue();
      if (val && state.dpiInfo) {
        state.dpiInfo.dpiX = val;
        state.dpiInfo.dpiY = val;
      }
    }

    renderHeader();
    pulseElement($(".quick-profile-select"));
    pulseElement($("#dpi-pill"));

    if ((state.editingSlot !== prevEditing || state.activeTab === "profiles") && !state.isDraggingDpi && !isEditingTextInput()) {
      renderActiveTab();
    } else {
      syncSensitivityLiveIndicators();
    }

    // Confirm exact active DPI stage from the mouse after profile switch
    if (!state.busy) {
      const seq = ++state._liveSyncSeq;
      state.dev
        .getCurrentDpiIndex()
        .then((idx) => {
          if (seq !== state._liveSyncSeq || !state.connected) return;
          if (Number.isInteger(idx) && idx >= 0 && idx <= 4) {
            state.activeDpiIndex = idx;
            const val = activeMouseDpiValue();
            if (val && state.dpiInfo) {
              state.dpiInfo.dpiX = val;
              state.dpiInfo.dpiY = val;
            }
            renderLiveDpiPill();
            syncSensitivityLiveIndicators();
          }
        })
        .catch(() => {});
    }
    return;
  }

  if (ev.type === "dpiIndexChanged") {
    state.activeDpiIndex = ev.dpiIndex;
    const val = activeMouseDpiValue();
    if (val && state.dpiInfo) {
      state.dpiInfo.dpiX = val;
      state.dpiInfo.dpiY = val;
    }
    renderLiveDpiPill({ pulse: true });
    syncSensitivityLiveIndicators();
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
  state.dev = dev;
  state.connected = true;
  state.offlineBackupsOpen = false;
  if (isPageLoad) {
    state.latestBackupDoc = null;
    state.undoStack = [];
  }
  state.saveStatus = "idle";
  state.lastEditReason = null;
  state.traceLog = [];
  state.activeDpiIndex = null;
  state.isDraggingDpi = false;
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  attachTraceListener(dev);
  attachDeviceEventListener(dev);

  const [name, firmware, features, info, mode, dpiInfo, rateInfo, ledFeature, ledZones, battery] = await Promise.all([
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
      const entry = state.directory.entries[slot - 1];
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
    const foundIdx = state.directory.entries.findIndex((e) => e.sector === currentSector);
    state.activeSlot = foundIdx >= 0 ? foundIdx + 1 : 1;
  }

  state.editingSlot = state.activeSlot;
  state.activeDpiIndex = currentDpiIdx ?? state.profiles.get(state.activeSlot)?.defaultDpiIndex ?? 0;
  if (state.ledZones.length === 0 && state.activeTab === "lighting") {
    state.activeTab = "sensitivity";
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
        if (ev.reportId !== 0x10 && ev.reportId !== 0x11) return;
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
    if (state.dev) await disconnectDevice(true);
    if (state.activeTab === "about") {
      state.activeTab = state.lastConnectedTab || "sensitivity";
    }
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
    }
  } catch (err) {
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
      if (state.activeTab === "about") {
        state.activeTab = state.lastConnectedTab || "sensitivity";
        syncUrlParams({ push: false });
        renderAll();
      }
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

async function disconnectDevice(silent = false) {
  clearAutoSaveTimers();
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
    const dpis = p ? p.dpiLevels().map((l) => l.dpi).join("/") : "";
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
  const activeSector = state.directory?.entries[state.activeSlot - 1]?.sector ?? state.activeSlot;
  if (state.latestBackupDoc) {
    const patchMap = new Map();
    if (state.originalDirectoryBytes) patchMap.set(0x0000, state.originalDirectoryBytes);
    for (const [slot, bytes] of state.originalProfileBytes.entries()) {
      const sector = state.directory?.entries[slot - 1]?.sector ?? slot;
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
    const sector = state.directory?.entries[slot - 1]?.sector ?? slot;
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

async function performUndo() {
  if (!state.dev || !state.connected || state.busy || state.undoStack.length === 0) return;
  const step = state.undoStack.pop();
  clearAutoSaveTimers();
  setBusy(true, "Undoing…");
  updateTabBadges();
  try {
    const written = await state.dev.restoreBackup(step.backupDoc);
    await loadDeviceState(state.dev, { isPageLoad: false });
    toast(
      written.length > 0 ? `Undid: ${step.label}` : "Mouse flash already matches previous state.",
      "info",
      2800
    );
  } catch (err) {
    state.undoStack.push(step);
    toast(`Undo failed: ${err.message}`, "error", 6000);
  } finally {
    setBusy(false);
    renderAll();
  }
}

function updateLiveBackupDocWithSectors(updatedSectors) {
  if (!state.latestBackupDoc) return;
  const activeSector = state.directory?.entries[state.activeSlot - 1]?.sector ?? state.activeSlot;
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

async function initializeUserFlashFromRom() {
  if (!state.dev || !state.usingRom || state.busy) return;
  setBusy(true, "Initializing flash…");
  renderBanners();
  try {
    pushUndoSnapshot("Initialize user flash from factory ROM");
    await state.dev.initUserProfiles();
    await loadDeviceState(state.dev, { isPageLoad: false });
    toast("Factory ROM profiles copied to writable user flash!", "success", 5000);
  } catch (err) {
    toast(`Initialization failed: ${err.message}`, "error", 6000);
  } finally {
    setBusy(false);
    renderAll();
  }
}

async function saveChangesToMouse({ auto = false } = {}) {
  if (!state.dev || state.busy) return;
  if (state.autoSaveTimer) {
    clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = null;
  }
  if (state.usingRom) {
    if (!auto) toast("Initialize writable user profiles first before saving.", "error");
    return;
  }
  const slotsToWrite = dirtySlots();
  const dirChanged = isDirectoryDirty();
  if (slotsToWrite.length === 0 && !dirChanged) {
    if (!auto) toast("No unsaved changes.", "info");
    return;
  }

  const editReason = state.lastEditReason;
  state.lastEditReason = null;
  const changeLabel = describeSavedChanges(slotsToWrite, dirChanged, editReason);
  pushUndoSnapshot(changeLabel);

  state.saveStatus = "saving";
  setBusy(true, "Saving to mouse…");
  const saveBtn = $("#btn-save");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = `${ACTIVITY_BARS_HTML} Writing &amp; verifying…`;
  }

  let succeeded = false;
  try {
    const updatedSectors = new Map();
    for (const slot of slotsToWrite) {
      const entry = state.directory.entries[slot - 1];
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
      // Firmware quirk: directory writes can shift active profile pointer, so re-select active slot
      const activeSector = state.directory.entries[state.activeSlot - 1]?.sector ?? state.activeSlot;
      await state.dev.setCurrentProfile(activeSector);
    }

    // If the currently active onboard profile was modified, reload it so changes take effect immediately
    if (slotsToWrite.includes(state.activeSlot) && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
      try {
        const idx = await state.dev.getCurrentDpiIndex();
        if (Number.isInteger(idx) && idx >= 0 && idx <= 4) {
          state.activeDpiIndex = idx;
        }
      } catch {
        // ignore
      }
      const liveVal = activeMouseDpiValue();
      if (liveVal && state.dpiInfo) {
        state.dpiInfo.dpiX = liveVal;
        state.dpiInfo.dpiY = liveVal;
      }
    }

    updateLiveBackupDocWithSectors(updatedSectors);
    updateTabBadges();

    succeeded = true;
    state.saveStatus = "saved";
    if (state.savedBadgeTimer) clearTimeout(state.savedBadgeTimer);
    state.savedBadgeTimer = setTimeout(() => {
      state.savedBadgeTimer = null;
      if (state.saveStatus === "saved") {
        state.saveStatus = "idle";
        renderSaveStatusPill();
      }
    }, 2600);

    if (!auto) {
      const totalSectors = slotsToWrite.length + (dirChanged ? 1 : 0);
      toast(
        `Saved ${totalSectors} ${totalSectors === 1 ? "sector" : "sectors"} to onboard flash!`,
        "success",
        3800
      );
    }
  } catch (err) {
    state.undoStack.pop();
    state.saveStatus = "error";
    toast(`Save failed: ${err.message}`, "error", 7500);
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
    if (succeeded && state.autoSave && !state.usingRom && hasUnsavedChanges()) {
      scheduleAutoSave();
    }
  }
}

async function applySelectiveRevertItems(baselineEntry, items, { label = null } = {}) {
  if (!state.dev || !state.info || !baselineEntry || !items || items.length === 0) return;
  const liveDoc = buildCurrentLiveBackupDoc();
  if (!liveDoc) return;

  let plan;
  try {
    plan = computeSelectiveRevertSectors(baselineEntry.backup, liveDoc, items);
  } catch (err) {
    toast(err.message, "error", 6500);
    return;
  }

  if (plan.sectorsToWrite.length === 0) {
    toast("Selected items already match the latest backup.", "info", 2600);
    return;
  }

  const undoLabel =
    label || (items.length === 1 ? `Revert ${items[0].description}` : `Revert ${items.length} changes`);
  pushUndoSnapshot(undoLabel);

  clearAutoSaveTimers();
  setBusy(true, "Reverting changes…");
  updateTabBadges();
  try {
    const activeSector = state.directory?.entries[state.activeSlot - 1]?.sector ?? state.activeSlot;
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
        const targetSec = nextDir.entries[state.activeSlot - 1]?.sector ?? nextDir.entries.find((e) => e.enabled)?.sector ?? 1;
        await state.dev.setCurrentProfile(targetSec);
      }
    } else if (touchedActive && state.mode === MODE_ONBOARD) {
      await state.dev.reloadCurrentProfile();
    }

    for (const it of items) {
      state.selectedChangeIds.delete(it.id);
    }
    await loadDeviceState(state.dev, { isPageLoad: false });
    toast(
      items.length === 1
        ? `Reverted ${items[0].scopeLabel} · ${items[0].fieldLabel} → ${items[0].beforeText}`
        : `Reverted ${items.length} changes back to "${baselineEntry.name}"!`,
      "success",
      3600
    );
  } catch (err) {
    state.undoStack.pop();
    toast(`Revert failed: ${err.message}`, "error", 6500);
  } finally {
    setBusy(false);
    renderAll();
  }
}

function revertChanges() {
  if (!state.info) return;
  clearAutoSaveTimers();
  state.saveStatus = "idle";
  state.lastEditReason = null;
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
        clearAutoSaveTimers();
        pushUndoSnapshot(`${title}: ${label}`);
        setBusy(true, "Applying backup…");
        try {
          const written = await state.dev.restoreBackup(backupDoc);
          close();
          await loadDeviceState(state.dev, { isPageLoad: false });
          state.selectedChangeIds.clear();
          toast(
            written.length > 0
              ? `Applied (${written.length} ${written.length === 1 ? "sector" : "sectors"} updated & verified)!`
              : "Mouse onboard memory already matches this backup.",
            "success",
            4500
          );
        } catch (err) {
          state.undoStack.pop();
          close();
          toast(`Apply failed: ${err.message}`, "error", 7000);
        } finally {
          setBusy(false);
          renderAll();
        }
      };
    }
  );
}

async function connectSimulatedModel(presetId = state.selectedSimPresetId) {
  if (!isDevMode()) return;
  try {
    const preset = SIMULATOR_PRESETS.find((p) => p.id === presetId) ?? SIMULATOR_PRESETS[0];
    if (state.dev) await disconnectDevice(true);
    state.selectedSimPresetId = preset.id;
    const virtualHid = createSimulatedDevice(preset.id);
    const dev = await G502Device.connect(virtualHid);
    state.simulatedPresetId = preset.id;
    state._virtualHidDevice = virtualHid;
    await loadDeviceState(dev, { isPageLoad: true });
    toast(`Simulated ${preset.name} connected (Dev Mode)`, "info", 2600);
  } catch (err) {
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
    if (crumbIndex) crumbIndex.textContent = showOfflineBackups ? "// 06" : "// 00";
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
    const slotTxt = state.info ? slotDisplayName(state.editingSlot) : "";
    const connMode = state.dev.wireless ? "LIGHTSPEED" : "USB WIRED";
    metaHost.innerHTML = `
      <span class="masthead-chip">DEVICE <strong>${esc(state.dev.model)}</strong></span>
      <span class="masthead-chip">LINK <strong>${esc(connMode)}</strong></span>
      ${slotTxt ? `<span class="masthead-chip">SLOT <strong>${esc(slotTxt)}</strong></span>` : ""}
    `;
  }
}

function renderAll() {
  renderDevSimBar();
  renderHeader();
  renderBanners();
  state.savedBackups = loadSavedBackups(activeBackupStorage());
  updateTabBadges();

  const showOfflineBackups = !state.connected && state.offlineBackupsOpen;
  const showAbout = state.connected ? state.activeTab === "about" : !showOfflineBackups;
  $("#welcome-view").hidden = !showAbout;
  $("#offline-backups-view").hidden = !showOfflineBackups;
  $("#workspace-view").hidden = !state.connected || showAbout;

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

  if (!state.connected) {
    $("#tab-btn-lighting").hidden = false;
    for (const btn of $$(".tab-btn")) {
      const isBackups = btn.dataset.tab === "backups";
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

  // Hide Lighting tab cleanly when device has no lighting zones
  const hasLighting = state.ledZones.length > 0;
  $("#tab-btn-lighting").hidden = !hasLighting;

  for (const btn of $$(".tab-btn")) {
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
  const autoSaveChk = $("#chk-auto-save");
  const autoSaveLabel = $("#autosave-label");

  if (autoSaveChk) autoSaveChk.checked = state.autoSave;
  if (autoSaveLabel) autoSaveLabel.classList.toggle("is-default", state.autoSave);

  const statusHelp = $("#device-status-help");
  if (!state.connected) {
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
  profileBar.hidden = false;
  btnDisconnect.hidden = false;

  const sel = $("#header-profile-select");
  sel.innerHTML = "";
  for (let s = 1; s <= state.info.profileCount; s++) {
    const opt = document.createElement("option");
    opt.value = String(s);
    const activeMark = s === state.activeSlot ? " ★" : "";
    const dirtyMark = isSlotDirty(s) ? " •" : "";
    opt.textContent = `${slotDisplayName(s)}${activeMark}${dirtyMark}`;
    if (s === state.editingSlot) opt.selected = true;
    sel.appendChild(opt);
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
  const initBtn = $('[data-action="init-rom"]', area);
  if (initBtn) initBtn.onclick = initializeUserFlashFromRom;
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
    case "lighting":
      renderLightingTab(panel);
      break;
    case "profiles":
      renderProfilesTab(panel);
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
  const { min, max: sensorMax, segments, lod, hasLod } = state.dpiInfo;

  // Normal rail covers the sensible 100 – 6,400 DPI range; Ludicrous Mode unlocks the full sensor ceiling
  const hasLudicrousRange = sensorMax > SENSIBLE_MAX_DPI;
  const profileHasHighDpi = profile.dpiLevels().some((l) => l.dpi > SENSIBLE_MAX_DPI);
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
    .map((val, i) => ({ val, i, enabled: val !== 0 && val !== 0xffff }))
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.enabled && b.enabled && a.val !== b.val) return a.val - b.val;
      return a.i - b.i;
    });

  const handlesHtml = orderedStages
    .filter((s) => s.enabled)
    .map(({ val, i }) => {
      const pct = dpiToLogPercent(val, min, max).toFixed(2);
      const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
      const tags = [
        i === profile.defaultDpiIndex ? "★" : "",
        i === profile.shiftDpiIndex ? "⌖" : "",
      ]
        .filter(Boolean)
        .join("");
      return `
        <div class="dpi-handle ${isLiveStage ? "is-live-stage" : ""}" data-stage="${i}" style="left:${pct}%;--handle-color:${STAGE_COLORS[i]};" title="Stage ${i + 1}: ${val} DPI${isLiveStage ? " (Active on mouse)" : ""}">
          ${i + 1}
          <span class="dpi-handle-tip">${val}${tags ? " " + tags : ""}</span>
        </div>
      `;
    })
    .join("");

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
    .map(({ val, i, enabled }) => {
      const isDefault = profile.defaultDpiIndex === i;
      const isSniper = profile.shiftDpiIndex === i;
      const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
      const stepHere = enabled ? stepForDpi(val, segments) : stepForDpi(800, segments);
      const canSwitchLiveStage = enabled && isLiveProfile && state.mode === MODE_ONBOARD;
      return `
        <div class="dpi-stage-card ${enabled ? "" : "is-disabled"} ${isLiveStage ? "is-live-stage" : ""}" data-stage-row="${i}">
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
                    ? `Click to switch mouse to Stage ${i + 1} (${val} DPI)`
                    : enabled
                    ? `Activate Slot ${state.editingSlot} on the mouse to switch DPI stages`
                    : `Stage ${i + 1} disabled`
                }"
              >${i + 1}</button>
              <span class="live-stage-pill" data-live-badge="${i}" ${isLiveStage ? "" : "hidden"}>● Active</span>
            </div>
            <button
              type="button"
              class="btn btn-ghost dpi-stage-toggle"
              data-toggle-stage="${i}"
              ${state.usingRom || (enabled && enabledCount <= 1) ? "disabled" : ""}
              title="${enabled ? `Disable Stage ${i + 1}` : `Enable Stage ${i + 1}`}"
            >
              ${enabled ? "×" : "+ Enable"}
            </button>
          </div>
          ${
            enabled
              ? `
                <div class="dpi-stepper">
                  <button type="button" data-dpi-step="-1" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Decrease by ${stepHere} DPI">−</button>
                  <input type="number" data-dpi-input="${i}" value="${val}" min="${min}" max="${max}" ${state.usingRom ? "disabled" : ""} />
                  <button type="button" data-dpi-step="1" data-stage="${i}" ${state.usingRom ? "disabled" : ""} title="Increase by ${stepHere} DPI">+</button>
                </div>
                <div class="dpi-stage-meta">
                  step ${stepHere} DPI${helpIcon("Hardware sensor DPI granularity at this range. HERO 2 uses finer steps at low DPI (e.g. 5 DPI) and wider steps at very high DPI.", "About DPI step size")}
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
              : `<div class="dpi-stage-off">Stage ${i + 1} off</div>`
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

  const lodControlHtml = hasLod
    ? `
      <div class="switch-row" style="margin-top:10px">
        <div>
          <strong>Lift-Off Distance (LOD)${helpIcon("How high you can lift the mouse off the mousepad before the optical sensor stops tracking (Low / Med / High).", "About Lift-Off Distance")}</strong>
          <div style="font-size:12px;color:var(--text-2)">Sensor tracking height reported by <code>0x2202</code>${helpIcon("HID++ feature 0x2202 (ExtendedAdjustableDpi): controls sensor DPI and Lift-Off Distance on HERO 2 firmware.", "About 0x2202")}</div>
        </div>
        <div class="segmented">
          ${[
            [1, "Low"],
            [2, "Med"],
            [3, "High"],
          ]
            .map(
              ([code, lbl]) =>
                `<button type="button" class="seg-btn btn-sm ${lod === code ? "is-active" : ""}" data-lod="${code}">${lbl}</button>`
            )
            .join("")}
        </div>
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
              }, piecewise snapping via <code>${esc(state.dpiInfo.featureName)}</code>${helpIcon("Logitech HID++ 2.0 sensor feature used to query valid DPI steps and apply live sensor sensitivity.", "About DPI feature")}). Drag handles or edit stages below; click a stage badge on the active profile to switch to it.
            </p>
          </div>
        </div>

        <div class="dpi-track-wrap">
          <div class="dpi-track-header">
            <div class="dpi-scale-readout">
              RAIL SCALE: <strong>${min.toLocaleString()} – ${max.toLocaleString()} DPI</strong>
              ${ludicrousActive ? `<span style="color:var(--amber);margin-left:8px">// LUDICROUS</span>` : ""}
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
          <div class="dpi-track" id="dpi-track">
            <div class="dpi-track-rail" id="dpi-track-rail">
              <div class="dpi-rail-glow" id="dpi-rail-glow" aria-hidden="true"></div>
              <svg class="dpi-rail-svg" width="100%" height="34" aria-hidden="true">${railTicksHtml}</svg>
              <div class="dpi-hover-cursor" id="dpi-hover-cursor" aria-hidden="true">
                <span class="dpi-hover-tip" id="dpi-hover-tip"></span>
              </div>
              ${handlesHtml}
            </div>
          </div>
          <div class="dpi-ticks">${ticksHtml}</div>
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
          ${lodControlHtml}
        </div>
      </div>
    </div>
  `;

  // Bind Sensitivity events
  const applyDpiChange = (stageIdx, rawValue, { rerender = true } = {}) => {
    if (state.usingRom || state.busy) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    const snapped = snapDpi(rawValue, segments);
    p.dpi[stageIdx] = snapped;
    updateDirtyHeader({ edited: true, reason: `DPI Stage ${stageIdx + 1} → ${snapped} DPI on ${slotDisplayName(state.editingSlot)}` });
    if (rerender) renderSensitivityTab(panel);
  };

  // Draggable handles on log-scale rail + live hover rail glow, reticle, snapped DPI tooltip & vernier wave
  const track = $("#dpi-track", panel);
  const rail = $("#dpi-track-rail", panel);
  const railGlow = $("#dpi-rail-glow", panel);
  const hoverCursor = $("#dpi-hover-cursor", panel);
  const hoverTip = $("#dpi-hover-tip", panel);
  const tierBaseWidth = [0.65, 0.8, 0.95, 1.15, 1.65];
  const tickLines = $$(".dpi-rail-svg line[data-tick-pct]", rail).map((el) => {
    const tierMatch = el.getAttribute("class")?.match(/tick-t(\d)/);
    const tier = tierMatch ? Number(tierMatch[1]) : 0;
    return {
      el,
      pct: Number(el.dataset.tickPct),
      baseWidth: tierBaseWidth[tier] ?? 0.65,
    };
  });
  const handleEls = $$(".dpi-handle", rail);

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

  const updateRailLighting = (pct) => {
    const t = Math.min(1, Math.max(0, pct / 100));
    // Goldilocks brightness ramp: clearly visible at 100 DPI (0.44), ramping smoothly to crisp cyan at 44k DPI (1.0)
    const intensity = 0.44 + Math.pow(t, 1.15) * 0.56;
    if (railGlow) {
      railGlow.style.setProperty("--hover-x", `${pct.toFixed(2)}%`);
      railGlow.style.setProperty("--hover-intensity", intensity.toFixed(3));
      railGlow.classList.add("is-visible");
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
        item.el.style.stroke = `rgba(74, 224, 248, ${tickAlpha})`;
      } else {
        if (item.el.style.transform) item.el.style.transform = "";
        if (item.el.style.strokeWidth) item.el.style.strokeWidth = "";
        if (item.el.style.stroke) item.el.style.stroke = "";
      }
    }
  };

  const clearHoverWave = () => {
    if (railGlow) railGlow.classList.remove("is-visible");
    if (hoverCursor) hoverCursor.classList.remove("is-visible");
    for (const item of tickLines) {
      if (item.el.style.transform) item.el.style.transform = "";
      if (item.el.style.strokeWidth) item.el.style.strokeWidth = "";
      if (item.el.style.stroke) item.el.style.stroke = "";
    }
  };

  if (track && rail && hoverCursor && hoverTip) {
    let lastHoverTickDpi = null;

    track.addEventListener("pointermove", (ev) => {
      if (state.busy) {
        lastHoverTickDpi = null;
        clearHoverWave();
        return;
      }
      if (state.isDraggingDpi) return;
      const onHandle = Boolean(ev.target?.closest?.(".dpi-handle"));
      const rect = rail.getBoundingClientRect();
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
        hoverCursor.classList.remove("is-visible");
      } else {
        if (lastHoverTickDpi !== null && previewDpi !== lastHoverTickDpi) {
          sound.playRailTick({ t: previewPct / 100, tier: previewTier, mode: "hover" });
        }
        lastHoverTickDpi = previewDpi;
        hoverCursor.style.left = `${pct.toFixed(2)}%`;
        const isDef = defaultStopSet.has(previewDpi);
        const stepHere = stepForDpi(previewDpi, segments);
        hoverTip.innerHTML = `${previewDpi.toLocaleString()} DPI<span class="dpi-hover-tip-sub">${
          isDef ? "DEFAULT" : `±${stepHere}`
        }</span>`;
        hoverCursor.classList.add("is-visible");
      }
    });

    track.addEventListener("pointerleave", () => {
      lastHoverTickDpi = null;
      if (!state.isDraggingDpi) clearHoverWave();
    });
  }

  for (const handle of $$(".dpi-handle", rail)) {
    handle.addEventListener("pointerdown", (e) => {
      if (state.usingRom || state.busy) return;
      if (hoverCursor) hoverCursor.classList.remove("is-visible");
      e.preventDefault();
      const stageIdx = Number(handle.dataset.stage);
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("is-dragging");
      state.isDraggingDpi = true;
      const tip = $(".dpi-handle-tip", handle);
      const input = $(`[data-dpi-input="${stageIdx}"]`, panel);

      let lastSnapped = currentProfile().dpi[stageIdx];
      let movedDuringDrag = false;
      const startPct = dpiToLogPercent(lastSnapped, min, max);
      updateRailLighting(startPct);
      sound.playRailTick({ t: startPct / 100, tier: 2, mode: "grab" });
      const onMove = (ev) => {
        const rect = rail.getBoundingClientRect();
        const pct = Math.min(100, Math.max(0, ((ev.clientX - rect.left) / rect.width) * 100));
        const { dpi: snapped, pct: snappedPct, tier } = resolveDraggedStep(pct, { bypassSteps: ev.shiftKey });
        updateRailLighting(snappedPct);
        handle.classList.toggle("is-detent", tier >= 3);
        if (snapped !== lastSnapped) {
          lastSnapped = snapped;
          movedDuringDrag = true;
          sound.playRailTick({ t: snappedPct / 100, tier, mode: "drag" });
          handle.style.left = `${snappedPct.toFixed(2)}%`;
          if (tip) tip.textContent = String(snapped);
          if (input) input.value = String(snapped);
          ensureSlotSeeded(state.editingSlot);
          currentProfile().dpi[stageIdx] = snapped;
          updateDirtyHeader();
        }
      };
      const onUp = () => {
        state.isDraggingDpi = false;
        handle.classList.remove("is-dragging", "is-detent");
        clearHoverWave();
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        if (movedDuringDrag) {
          sound.playRailTick({ t: dpiToLogPercent(lastSnapped, min, max) / 100, tier: 1, mode: "release" });
        }
        updateDirtyHeader({ edited: true, reason: `DPI Stage ${stageIdx + 1} → ${lastSnapped} DPI on ${slotDisplayName(state.editingSlot)}` });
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

  for (const btn of $$("[data-dpi-step]", panel)) {
    btn.onclick = () => {
      const stageIdx = Number(btn.dataset.stage);
      const dir = Number(btn.dataset.dpiStep);
      const next = stepDpi(currentProfile().dpi[stageIdx], dir, segments);
      applyDpiChange(stageIdx, next);
    };
  }

  for (const input of $$("[data-dpi-input]", panel)) {
    input.onchange = () => {
      const stageIdx = Number(input.dataset.dpiInput);
      const num = Number(input.value);
      if (Number.isFinite(num) && num > 0) {
        applyDpiChange(stageIdx, num);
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
        p.dpi[idx] = 0;
        const firstActive = p.dpiLevels()[0].slot;
        if (p.defaultDpiIndex === idx) p.defaultDpiIndex = firstActive;
        if (p.shiftDpiIndex === idx) p.shiftDpiIndex = firstActive;
      } else {
        const prevDpi = p.dpiLevels().at(-1)?.dpi ?? 800;
        p.dpi[idx] = snapDpi(Math.min(max, prevDpi * 2), segments);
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
      const dpi = currentProfile().dpi[idx];
      if (!dpi || dpi === 0xffff) return;
      if (state.editingSlot !== state.activeSlot) {
        toast(`Slot ${state.editingSlot} is not active on the mouse — activate it in Profiles first to switch live DPI stages.`, "info", 3800);
        return;
      }
      try {
        await state.dev.setCurrentDpiIndex(idx);
        state.activeDpiIndex = idx;
        if (state.dpiInfo) {
          state.dpiInfo.dpiX = dpi;
          state.dpiInfo.dpiY = dpi;
        }
        renderLiveDpiPill({ pulse: true });
        syncSensitivityLiveIndicators();
        toast(`Active DPI → Stage ${idx + 1} (${dpi} DPI)`, "info", 2000);
      } catch (err) {
        toast(`Could not switch DPI stage: ${err.message}`, "error", 4500);
      }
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

  for (const btn of $$("[data-lod]", panel)) {
    btn.onclick = async () => {
      const newLod = Number(btn.dataset.lod);
      try {
        await state.dev.setLiveDpi(state.dpiInfo.dpiX, { dpiY: state.dpiInfo.dpiY, lod: newLod });
        state.dpiInfo.lod = newLod;
        renderSensitivityTab(panel);
        toast(`Lift-Off Distance set to ${btn.textContent}`, "success", 2200);
      } catch (err) {
        toast(`Failed to set LOD: ${err.message}`, "error");
      }
    };
  }
}

// ---------------------------------------------------------------- TAB 2: ASSIGNMENTS

function categoryForBinding(b) {
  if (!b) return "disabled";
  if (b.type === "mouse") return "mouse";
  if (b.type === "key") return "key";
  if (b.type === "consumer") return "media";
  if (b.type === "special") return "special";
  return "disabled";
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
          <span class="binding-pill kind-${b?.type ?? "unassigned"}">${esc(b?.humanLabel() ?? "Not set")}</span>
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
  const macroNotice =
    binding instanceof Macro
      ? `<div class="alert alert-warn" style="margin-top:0">
           This button points to an onboard flash <strong>${esc(binding.describe())}</strong>.
           Leaving it alone preserves it verbatim; selecting a new action below replaces it.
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
          <p class="card-sub">Current: <strong>${esc(binding?.humanLabel() ?? "Not set")}</strong> · Raw: <code>${bytesToHex(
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
}

// ---------------------------------------------------------------- TAB 3: LIGHTING (0x8070 / 0x8071 / 0x1300)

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
            <div class="lighting-section-box">
              <div class="lighting-section-head">
                <div>
                  <div class="lighting-section-title">Device Startup Animation (<code>0x8071</code> NvConfig)${helpIcon("Non-volatile device configuration inside HID++ feature 0x8071 (function 3): toggles the wake/power-on LED sweep globally across all profiles.", "About 0x8071 NvConfig")}</div>
                  <div style="font-size:12px;color:var(--text-2);margin-top:2px">
                    Firmware wake/power-on animation stored globally on the mouse across all profiles.
                  </div>
                </div>
                <label class="switch" title="Toggle firmware startup animation">
                  <input type="checkbox" id="chk-startup-anim" ${state.startupEffect8071.enabled ? "checked" : ""} />
                  <span class="switch-slider"></span>
                </label>
              </div>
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

  const chkStartup = $("#chk-startup-anim", panel);
  if (chkStartup) {
    chkStartup.onchange = async () => {
      const want = chkStartup.checked;
      chkStartup.disabled = true;
      try {
        const res = await state.dev.setStartupEffect8071(want);
        state.startupEffect8071 = { ...state.startupEffect8071, enabled: res.enabled };
        toast(`Startup animation ${res.enabled ? "enabled" : "disabled"} on device.`, "success");
      } catch (err) {
        chkStartup.checked = !want;
        toast(`Could not update startup animation: ${err.message}`, "error");
      } finally {
        chkStartup.disabled = false;
      }
    };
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
    try {
      await state.dev.setLed1300State(zone.index, nextState);
      toast(`${zone.label} updated.`, "success");
      renderLightingTab(panel);
    } catch (err) {
      toast(`Failed to update ${zone.label}: ${err.message}`, "error");
    }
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
  const enabledCount = state.directory?.entries.filter((e) => e.enabled).length ?? 1;

  const cardsHtml = Array.from({ length: count }, (_, idx) => {
    const slot = idx + 1;
    const p = state.profiles.get(slot);
    const entry = state.directory?.entries[idx];
    const isActive = slot === state.activeSlot;
    const isEditing = slot === state.editingSlot;
    const isEmpty = state.emptySlots.has(slot);
    const isDirty = isSlotDirty(slot);
    const enabled = entry ? entry.enabled : true;
    const dpis = p?.dpiLevels().map((l) => l.dpi).join(" / ") || "—";

    return `
      <article class="profile-card ${isActive ? "is-active-slot" : ""}">
        <div class="profile-card-head">
          <div class="btn-row">
            <span class="slot-tag ${isActive ? "is-live" : ""}">SLOT ${slot}${isActive ? " · ACTIVE" : ""}</span>
            ${isEditing ? `<span class="slot-tag" style="color:var(--accent)">EDITING</span>` : ""}
            ${isDirty ? `<span class="slot-tag" style="color:var(--amber)">MODIFIED</span>` : ""}
            ${isEmpty ? `<span class="slot-tag">BLANK FLASH${helpIcon("This user flash sector has never been written (erased 0xFF bytes). Editing it seeds a clean copy from factory ROM automatically.", "About Blank Flash")}</span>` : ""}
          </div>
          <label class="switch" title="Include slot ${slot} in G9 profile cycle">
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
      const entry = state.directory.entries[slot - 1];
      if (!entry) return;
      if (chk.checked && state.emptySlots.has(slot)) {
        ensureSlotSeeded(slot);
      }
      entry.enabled = chk.checked;
      updateDirtyHeader({ edited: true, reason: `${chk.checked ? "Enabled" : "Disabled"} Slot ${slot} in profile cycle` });
      renderProfilesTab(panel);
    };
  }

  for (const btn of $$("[data-activate-slot]", panel)) {
    btn.onclick = async () => {
      const slot = Number(btn.dataset.activateSlot);
      try {
        // Ensure slot exists in flash & is enabled before activating
        const entry = state.directory.entries[slot - 1];
        const updatedSectors = new Map();
        const needsWrite = state.emptySlots.has(slot) || (entry && !entry.enabled);
        if (needsWrite) {
          pushUndoSnapshot(`Activate ${slotDisplayName(slot)}`);
        }
        if (state.emptySlots.has(slot)) {
          ensureSlotSeeded(slot);
          const p = state.profiles.get(slot);
          const encoded = p.encode();
          await state.dev.writeProfile(entry.sector, p);
          state.originalProfileBytes.set(slot, encoded);
          updatedSectors.set(entry.sector, encoded);
        }
        if (entry && !entry.enabled) {
          entry.enabled = true;
          const dirBytes = state.directory.encode(state.info.sectorSize);
          await state.dev.writeSector(0x0000, dirBytes);
          state.originalDirectoryBytes = dirBytes;
          updatedSectors.set(0x0000, dirBytes);
        }
        await state.dev.setCurrentProfile(entry?.sector ?? slot);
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
        toast(`Activated ${slotDisplayName(slot)} on mouse`, "success");
        renderAll();
      } catch (err) {
        toast(`Failed to activate slot ${slot}: ${err.message}`, "error");
      }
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
      const text = exportSingleProfile(p, state.dev.deviceId);
      const safeName = (p.label || `profile-${slot}`).toLowerCase().replace(/[^a-z0-9-_]+/g, "-");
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
    try {
      const text = await file.text();
      const { profile, notes } = importSingleProfile(text, state.dev.deviceId, state.info.sectorSize);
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
            name: val || defaultLabel,
            dedupeWithLatest: false,
          },
          activeBackupStorage()
        );
        state.savedBackups = entries;
        state.selectedChangeIds.clear();
        state.lastCheckedChangeId = null;
        close();
        toast(`Saved "${entry.name}" (${entry.sectorCount} sectors) as latest backup!`, "success");
        if (onSaved) onSaved(entry);
      } catch (err) {
        close();
        toast(`Snapshot failed: ${err.message}`, "error");
      } finally {
        setBusy(false);
        renderAll();
      }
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

  panel.innerHTML = `
    <div class="stack-lg">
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
          <div class="kv-box"><div class="k">DPI Feature${helpIcon("HID++ feature controlling sensor DPI stages and capabilities (0x2201 = legacy up to 25.6K; 0x2202 = HERO 2 up to 44K + LOD).", "About DPI Feature")}</div><div class="v">${esc(state.dpiInfo.featureName)}</div></div>
          <div class="kv-box"><div class="k">Report Rate Feature${helpIcon("HID++ feature controlling USB/wireless polling rate (0x8060 = legacy; 0x8061 = HERO 2 extended report rates).", "About Report Rate Feature")}</div><div class="v">${esc(state.rateInfo.featureName)}</div></div>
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
  // Header controls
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
    if (!state.connected || state.busy || state.recordingKey || state.undoStack.length === 0) return;
    if (isEditingTextInput()) return;
    const modalBackdrop = $("#modal-backdrop");
    if (modalBackdrop && !modalBackdrop.hidden) return;
    e.preventDefault();
    performUndo();
  });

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
    stopWakeReconnectListener();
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
  const toggleBtn = $("#btn-sound-toggle");
  const syncToggle = () => {
    if (!toggleBtn) return;
    const on = Boolean(state.soundEnabled);
    toggleBtn.classList.toggle("is-on", on);
    toggleBtn.classList.toggle("is-muted", !on);
    toggleBtn.setAttribute("aria-pressed", on ? "true" : "false");
    toggleBtn.setAttribute("aria-label", on ? "Mute interface sound effects" : "Unmute interface sound effects");
    toggleBtn.title = on
      ? "Tactile UI clicks & rail sounds active (click to mute)"
      : "Interface sound effects muted (click to unmute)";
    const lbl = $(".sound-toggle-label", toggleBtn);
    if (lbl) lbl.textContent = on ? "SFX" : "MUTE";
  };

  syncToggle();

  if (toggleBtn) {
    toggleBtn.onclick = () => {
      const next = !state.soundEnabled;
      state.soundEnabled = next;
      saveUserSettings({ soundEnabled: next });
      if (next) {
        sound.setEnabled(true);
        sound.playButtonClick("toggleOn", { force: true });
      } else {
        sound.playButtonClick("toggleOff", { force: true });
        sound.setEnabled(false);
      }
      syncToggle();
    };
  }

  const classifyClickable = (target) => {
    if (!target || typeof target.closest !== "function") return null;
    if (target.closest("input, select, textarea, label.switch, label.chip-toggle")) return null;
    const el = target.closest('button, [role="button"], .button-row, .swatch, .key-recorder');
    if (!el) return null;
    if (el.id === "btn-sound-toggle") return null;
    if (el.classList.contains("dpi-handle")) return null;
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
    if (el.matches(".help-icon, .info-tip, .swatch, .page-btn, .stage-chip, .chip-toggle")) return "subtle";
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
      if (e.repeat) return;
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
