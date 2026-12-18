/**
 * G502 Hub Web — Main browser application controller (zero build step, pure ES modules).
 */

import {
  CONSUMER,
  CONSUMER_LABELS,
  DOM_CODE_TO_HID,
  DOM_MODIFIER_CODES,
  FEATURES,
  HERO_BUTTONS,
  HERO_POSITIONS,
  KEYS,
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
import {
  BACKUP_PAGE_SIZES,
  appendChangeLogEntry,
  buildPatchedBackupDocument,
  buildUrlViewParams,
  clearChangeLog,
  deleteChangeLogEntries,
  deleteChangeLogEntry,
  deleteSavedBackup,
  deleteSavedBackups,
  diffBackupDocuments,
  estimateStorageBreakdown,
  filterRecords,
  formatByteSize,
  loadChangeLog,
  loadSavedBackups,
  loadUserSettings,
  paginateBackups,
  parseUrlViewParams,
  promoteChangeLogToBackup,
  reconstructChangeLogBackup,
  renameSavedBackup,
  saveBackupEntry,
  saveUserSettings,
} from "./backups.js";

const initialUrlView = parseUrlViewParams(typeof location !== "undefined" ? location.search : "");
const AUTO_SAVE_DEBOUNCE_MS = 700;
const STAGE_COLORS = ["#38bdf8", "#06d6f0", "#10b981", "#f59e0b", "#f43f5e"];
const COLOR_SWATCHES = ["#06d6f0", "#0088ff", "#10b981", "#f59e0b", "#f43f5e", "#a855f7", "#ffffff", "#ff6b00"];
const UDEV_INSTALL_CMD =
  `sudo tee /etc/udev/rules.d/70-g502-hub.rules >/dev/null <<'EOF'\n${generateUdevRules()}EOF\nsudo udevadm control --reload-rules && sudo udevadm trigger`;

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
  ledZones: [],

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

  // Safety session backup (auto-captured before first flash write) & browser backup history
  sessionBackup: null,
  latestBackupDoc: null,
  savedBackups: loadSavedBackups(),
  changeLog: loadChangeLog().entries,
  backupView: initialUrlView.view,       // "saved" | "log"
  backupQuery: initialUrlView.query,
  backupSource: initialUrlView.source,   // "all" | "initial" | "manual" | "promoted" | "imported"
  backupPage: initialUrlView.page,
  backupPageSize: initialUrlView.pageSize,
  backupFilterDeviceOnly: initialUrlView.deviceOnly,
  selectedBackupIds: new Set(),
  lastCheckedBackupId: null,

  // Auto-save state (enabled by default, persisted in localStorage)
  autoSave: loadUserSettings().autoSave,
  autoSaveTimer: null,
  savedBadgeTimer: null,
  saveStatus: "idle",            // "idle" | "pending" | "saving" | "saved" | "error"
  lastEditReason: null,

  // UI view state
  activeTab: initialUrlView.tab,
  selectedSlot: 5,               // default selected button slot on Assignments
  hoveredSlot: null,
  gshiftLayer: false,
  editorCategory: "mouse",
  recordingKey: false,
  selectedZone: 0,
  syncLedZones: false,
  liveDpiPreview: false,
  liveLedPreview: true,
  isDraggingDpi: false,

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

function ensureSlotSeeded(slot) {
  if (!state.emptySlots.has(slot)) return;
  const romSrc = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
  if (romSrc) {
    state.profiles.set(slot, Profile.decode(seal(romSrc.raw)));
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

function updateBackupsTabBadge() {
  const badge = $("#backups-tab-count");
  if (!badge) return;
  const count = state.savedBackups.length + state.changeLog.length;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

function syncUrlParams({ push = false } = {}) {
  if (typeof window === "undefined" || typeof history === "undefined" || typeof location === "undefined") return;
  const qs = buildUrlViewParams({
    tab: state.activeTab,
    view: state.backupView,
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
  state.recordingKey = false;
  syncUrlParams({ push: pushHistory });
  renderAll();
}

function renderSaveStatusPill() {
  const pill = $("#save-status-pill");
  if (!pill) return;
  if (!state.connected) {
    pill.hidden = true;
    return;
  }
  if (state.saveStatus === "saving") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saving";
    pill.textContent = "Saving…";
  } else if (state.saveStatus === "pending" && state.autoSave && !state.usingRom) {
    pill.hidden = false;
    pill.className = "save-status-pill is-pending";
    pill.textContent = state.isDraggingDpi ? "Release to save…" : "Pending save…";
  } else if (state.saveStatus === "saved") {
    pill.hidden = false;
    pill.className = "save-status-pill is-saved";
    pill.textContent = "✓ Saved & backed up";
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
  dpiPill.innerHTML = `<span class="live-dot" aria-hidden="true"></span>${esc(dpiText)}${esc(stageText)}`;
  dpiPill.title = `Live on mouse — ${slotDisplayName(state.activeSlot)}${stageNum !== null ? `, Stage ${stageNum}` : ""}${
    dpiVal ? ` (${dpiVal.toLocaleString()} DPI)` : ""
  }`;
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
  for (const row of $$(".dpi-stage-row", panel)) {
    const idx = Number(row.dataset.stageRow);
    const active = isLiveProfile && state.activeDpiIndex === idx;
    row.classList.toggle("is-live-stage", active);
    const badge = $(`[data-live-badge="${idx}"]`, row);
    if (badge) badge.hidden = !active;
  }

  const liveX = $("#live-x-val", panel);
  const liveY = $("#live-y-val", panel);
  if (state.dpiInfo && liveX) {
    liveX.textContent = `${state.dpiInfo.dpiX.toLocaleString()} DPI`;
  }
  if (state.dpiInfo && liveY) {
    liveY.textContent = `${state.dpiInfo.dpiY.toLocaleString()} DPI`;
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

async function loadDeviceState(dev, { preserveSessionBackup = false } = {}) {
  clearAutoSaveTimers();
  state.dev = dev;
  state.connected = true;
  if (!preserveSessionBackup) {
    state.sessionBackup = null;
    state.latestBackupDoc = null;
  }
  state.saveStatus = "idle";
  state.lastEditReason = null;
  state.traceLog = [];
  state.activeDpiIndex = null;
  state.isDraggingDpi = false;
  state.savedBackups = loadSavedBackups();
  state.changeLog = loadChangeLog().entries;
  attachTraceListener(dev);
  attachDeviceEventListener(dev);

  const [name, firmware, features, info, mode, dpiInfo, rateInfo, ledZones, battery] = await Promise.all([
    dev.name(),
    dev.firmware().catch(() => []),
    dev.features().catch(() => []),
    dev.onboardInfo(),
    dev.getMode().catch(() => MODE_ONBOARD),
    dev.readDpiInfo(),
    dev.readReportRateInfo(),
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
  state.ledZones = ledZones;
  state.battery = battery;

  // Read ROM profiles first so we always have factory defaults available
  state.romProfiles = [];
  for (let r = 1; r <= Math.max(1, info.romProfileCount); r++) {
    try {
      const romBytes = await dev.readSector(ROM + r);
      state.romProfiles.push(Profile.decode(romBytes));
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
        const copy = Profile.decode(romP.raw);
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
        state.profiles.set(slot, Profile.decode(raw));
      } else {
        state.emptySlots.add(slot);
        // Display factory ROM defaults for preview until edited/activated
        const romFallback = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
        state.profiles.set(slot, romFallback ? Profile.decode(romFallback.raw) : Profile.decode(raw));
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

  renderAll();
}

async function connectFirstResponding(hidDevices, { silent = false } = {}) {
  let lastErr = null;
  for (const hidDevice of hidDevices) {
    try {
      const dev = await G502Device.connect(hidDevice);
      await loadDeviceState(dev);
      return dev;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!silent && lastErr) {
    throw lastErr;
  }
  return null;
}

async function connectWebHid() {
  try {
    const hidDevices = await requestWebHidDevices();
    if (!hidDevices.length) return; // user cancelled chooser
    if (state.dev) await disconnectDevice(true);
    toast("Connecting to mouse over WebHID…", "info", 2200);
    const dev = await connectFirstResponding(hidDevices);
    if (dev) {
      toast(`Connected to ${dev.model} (HID++ ${dev.protocol.major}.${dev.protocol.minor})`, "success");
    }
  } catch (err) {
    toast(err.message || String(err), "error", 6500);
  }
}

async function tryAutoConnectWebHid() {
  if (!isWebHidSupported() || state.connected) return;
  try {
    const permitted = await getPermittedWebHidDevices();
    if (!permitted.length) return;
    const dev = await connectFirstResponding(permitted, { silent: true });
    if (dev) {
      toast(`Auto-connected to ${dev.model} (HID++ ${dev.protocol.major}.${dev.protocol.minor})`, "success");
    }
  } catch {
    // stay on welcome screen if remembered device is asleep or unplugged
  }
}

async function disconnectDevice(silent = false) {
  clearAutoSaveTimers();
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
  state.activeDpiIndex = null;
  state.isDraggingDpi = false;
  state.saveStatus = "idle";
  state.lastEditReason = null;
  state.sessionBackup = null;
  state.latestBackupDoc = null;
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

function recordChangeLogPatch({ updatedSectors = null, freshDoc = null, label = "", dedupeWithLatest = true }) {
  try {
    const beforeDoc = state.latestBackupDoc ?? freshDoc;
    let afterDoc = freshDoc;
    if (!afterDoc) {
      if (!state.latestBackupDoc) return null;
      const activeSector = state.directory?.entries[state.activeSlot - 1]?.sector ?? state.activeSlot;
      afterDoc = buildPatchedBackupDocument(state.latestBackupDoc, {
        updatedSectors: updatedSectors ?? new Map(),
        currentProfile: activeSector,
        mode: state.mode,
        name: state.name || state.dev?.model,
        firmware: state.firmware.map((e) => e.label),
      });
    }
    state.latestBackupDoc = afterDoc;
    const { entry, entries } = appendChangeLogEntry({
      beforeDoc: beforeDoc ?? afterDoc,
      afterDoc,
      deviceId: state.dev?.deviceId ?? null,
      deviceName: state.name || state.dev?.model || afterDoc.name,
      label,
      dedupeWithLatest,
    });
    state.changeLog = entries;
    updateBackupsTabBadge();
    return entry;
  } catch (err) {
    toast(`Could not record change log entry: ${err.message}`, "error", 5000);
    return null;
  }
}

async function captureSessionBackupIfNeeded() {
  if (!state.dev) return;
  if (state.sessionBackup) {
    if (!state.latestBackupDoc) state.latestBackupDoc = state.sessionBackup;
    return;
  }
  toast("Capturing original pre-edit backup to browser storage…", "info", 2200);
  const doc = await state.dev.dumpBackup();
  state.sessionBackup = doc;
  state.latestBackupDoc = doc;
  try {
    const { entries } = saveBackupEntry({
      backup: doc,
      deviceId: state.dev.deviceId,
      deviceName: state.name || state.dev.model || doc.name,
      source: "initial",
      name: "Original (Pre-Edit)",
      dedupeWithLatest: true,
    });
    state.savedBackups = entries;
    updateBackupsTabBadge();
  } catch (err) {
    toast(`Could not store initial backup: ${err.message}`, "error", 5000);
  }
}

async function initializeUserFlashFromRom() {
  if (!state.dev || !state.usingRom) return;
  state.busy = true;
  renderBanners();
  try {
    await captureSessionBackupIfNeeded();
    await state.dev.initUserProfiles();
    await loadDeviceState(state.dev, { preserveSessionBackup: true });
    const postDoc = await state.dev.dumpBackup();
    recordChangeLogPatch({
      freshDoc: postDoc,
      label: "Initialized user flash from factory ROM",
      dedupeWithLatest: true,
    });
    toast("Factory ROM profiles copied to writable user flash & logged!", "success", 5000);
  } catch (err) {
    toast(`Initialization failed: ${err.message}`, "error", 6000);
  } finally {
    state.busy = false;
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
  state.busy = true;
  state.saveStatus = "saving";
  renderSaveStatusPill();
  const saveBtn = $("#btn-save");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "Writing & verifying…";
  }

  let succeeded = false;
  try {
    await captureSessionBackupIfNeeded();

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

    // Record compact anchor-relative patch in browser Change Log after every change
    const changeLabel = describeSavedChanges(slotsToWrite, dirChanged, editReason);
    recordChangeLogPatch({
      updatedSectors,
      label: changeLabel,
      dedupeWithLatest: true,
    });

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
        `Saved ${totalSectors} ${totalSectors === 1 ? "sector" : "sectors"} to onboard flash & stored backup!`,
        "success",
        4200
      );
    }
  } catch (err) {
    state.saveStatus = "error";
    toast(`Save failed: ${err.message}`, "error", 7500);
  } finally {
    state.busy = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<span class="btn-icon">⇪</span> Save to Mouse`;
    }
    renderHeader();
    renderBanners();
    updateDirtyHeader({ edited: false });
    if (!isEditingTextInput() && !state.isDraggingDpi) {
      if (state.activeTab === "backups" || state.activeTab === "profiles" || !auto) {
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
      state.profiles.set(slot, Profile.decode(orig));
    } else {
      state.emptySlots.add(slot);
      const rom = state.romProfiles[Math.min(slot - 1, state.romProfiles.length - 1)] ?? state.romProfiles[0];
      state.profiles.set(slot, rom ? Profile.decode(rom.raw) : Profile.decode(orig));
    }
  }
  toast("Reverted unsaved edits.", "info");
  renderAll();
}

function confirmAndApplyBackup(backupDoc, { title = "Apply Backup to Mouse", label = "backup", recordSnapshot = true } = {}) {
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
        <button type="button" class="btn btn-primary" id="modal-confirm">Apply to Mouse</button>
      </div>
    `,
    (dialog, close) => {
      $("#modal-cancel", dialog).onclick = close;
      $("#modal-confirm", dialog).onclick = async () => {
        $("#modal-confirm", dialog).disabled = true;
        $("#modal-confirm", dialog).textContent = "Applying & verifying…";
        clearAutoSaveTimers();
        state.busy = true;
        try {
          await captureSessionBackupIfNeeded();
          const written = await state.dev.restoreBackup(backupDoc);
          close();
          await loadDeviceState(state.dev, { preserveSessionBackup: true });
          const postDoc = await state.dev.dumpBackup();
          if (recordSnapshot && written.length > 0) {
            recordChangeLogPatch({
              freshDoc: postDoc,
              label: `Applied: ${label}`,
              dedupeWithLatest: true,
            });
          } else {
            state.latestBackupDoc = postDoc;
          }
          toast(
            written.length > 0
              ? `Applied (${written.length} ${written.length === 1 ? "sector" : "sectors"} updated & verified)!`
              : "Mouse onboard memory already matches this backup.",
            "success",
            5000
          );
        } catch (err) {
          close();
          toast(`Apply failed: ${err.message}`, "error", 7000);
        } finally {
          state.busy = false;
          renderAll();
        }
      };
    }
  );
}

// ---------------------------------------------------------------- Top-Level Render

function renderAll() {
  renderHeader();
  renderBanners();
  $("#welcome-view").hidden = state.connected;
  $("#workspace-view").hidden = !state.connected;

  if (!state.connected) {
    renderWelcomePreview();
    return;
  }

  // Hide Lighting tab cleanly when device has no 0x8070 ColorLedEffects
  const hasLighting = state.ledZones.length > 0;
  $("#tab-btn-lighting").hidden = !hasLighting;
  updateBackupsTabBadge();

  for (const btn of $$(".tab-btn")) {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }

  renderActiveTab();
}

function renderHeader() {
  const pill = $("#device-status-pill");
  const label = $("#device-status-label");
  const profileBar = $("#topbar-profile-bar");
  const btnDisconnect = $("#btn-disconnect");
  const batPill = $("#battery-pill");
  const fwPill = $("#firmware-pill");
  const autoSaveBox = $("#autosave-controls");
  const autoSaveChk = $("#chk-auto-save");
  const autoSaveLabel = $("#autosave-label");

  if (autoSaveChk) autoSaveChk.checked = state.autoSave;
  if (autoSaveLabel) autoSaveLabel.classList.toggle("is-default", state.autoSave);

  if (!state.connected) {
    pill.className = "device-pill is-disconnected";
    label.textContent = "No mouse connected";
    profileBar.hidden = true;
    btnDisconnect.hidden = true;
    if (autoSaveBox) autoSaveBox.hidden = true;
    $("#dirty-controls").hidden = true;
    renderLiveDpiPill();
    renderSaveStatusPill();
    return;
  }

  if (autoSaveBox) autoSaveBox.hidden = false;

  const connTag = state.dev.wireless ? `Wireless #${state.dev.index}` : "USB Wired";
  pill.className = "device-pill is-connected";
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
    batPill.textContent = `${state.battery.charging ? "⚡" : "🔋"} ${state.battery.percent}%`;
    batPill.title = state.battery.status;
  } else {
    batPill.hidden = true;
  }

  if (state.firmware.length > 0) {
    fwPill.hidden = false;
    fwPill.textContent = state.firmware[0].label;
  } else {
    fwPill.hidden = true;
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
      positions: HERO_POSITIONS,
      selectedSlot: 5,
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
    case "backups":
      renderBackupsTab(panel);
      break;
    case "diagnostics":
      renderDiagnosticsTab(panel);
      break;
  }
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

function renderSensitivityTab(panel) {
  const profile = currentProfile();
  const { min, max, segments, feature, dpiX, dpiY, lod, hasLod } = state.dpiInfo;
  const is2202 = feature === FEATURES.EXTENDED_ADJUSTABLE_DPI;

  const ticks = [100, 400, 800, 1600, 3200, 6400, 12800, 25600, 44000].filter((t) => t >= min && t <= max);
  if (!ticks.includes(min)) ticks.unshift(min);
  if (!ticks.includes(max)) ticks.push(max);

  const isLiveProfile = state.editingSlot === state.activeSlot;

  const handlesHtml = profile.dpi
    .map((val, i) => {
      if (!val || val === 0xffff) return "";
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

  const ticksHtml = ticks
    .map((t) => {
      const pct = dpiToLogPercent(t, min, max).toFixed(2);
      const label = t >= 1000 ? `${t / 1000}k` : String(t);
      return `<span class="dpi-tick" style="left:${pct}%">${label}</span>`;
    })
    .join("");

  const enabledCount = profile.dpiLevels().length;
  const stagesHtml = profile.dpi
    .map((val, i) => {
      const enabled = val !== 0 && val !== 0xffff;
      const isDefault = profile.defaultDpiIndex === i;
      const isSniper = profile.shiftDpiIndex === i;
      const isLiveStage = isLiveProfile && state.activeDpiIndex === i;
      const stepHere = enabled ? stepForDpi(val, segments) : stepForDpi(800, segments);
      return `
        <div class="dpi-stage-row ${enabled ? "" : "is-disabled"} ${isLiveStage ? "is-live-stage" : ""}" data-stage-row="${i}">
          <span class="stage-dot" style="background:${enabled ? STAGE_COLORS[i] : "#334155"}">${i + 1}</span>
          <div class="dpi-stepper">
            <button type="button" data-dpi-step="-1" data-stage="${i}" ${!enabled || state.usingRom ? "disabled" : ""} title="Decrease by ${stepHere} DPI">−</button>
            <input type="number" data-dpi-input="${i}" value="${enabled ? val : ""}" placeholder="Off" min="${min}" max="${max}" ${!enabled || state.usingRom ? "disabled" : ""} />
            <button type="button" data-dpi-step="1" data-stage="${i}" ${!enabled || state.usingRom ? "disabled" : ""} title="Increase by ${stepHere} DPI">+</button>
          </div>
          <div class="stage-badges">
            <span class="live-stage-pill" data-live-badge="${i}" ${isLiveStage ? "" : "hidden"}>● Active</span>
            <button type="button" class="chip-toggle ${isDefault ? "is-default" : ""}" data-set-default="${i}" ${!enabled || state.usingRom ? "disabled" : ""}>
              ★ Default
            </button>
            <button type="button" class="chip-toggle ${isSniper ? "is-sniper" : ""}" data-set-sniper="${i}" ${!enabled || state.usingRom ? "disabled" : ""}>
              ⌖ Sniper Shift
            </button>
            ${enabled ? `<span class="mono" style="font-size:11px;color:var(--text-3)">step ${stepHere}</span>` : ""}
          </div>
          <div class="btn-row">
            ${
              enabled
                ? `<button type="button" class="btn btn-ghost btn-sm" data-live-dpi="${i}" title="Send ${val} DPI directly to sensor RAM">Live</button>`
                : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" data-toggle-stage="${i}" ${
              state.usingRom || (enabled && enabledCount <= 1) ? "disabled" : ""
            }>
              ${enabled ? "Disable" : "Enable"}
            </button>
          </div>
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
          title="${ms === null ? "Sub-1ms rates are live-only (onboard profile byte 0 stores 1–8 ms)" : `${hz} Hz (${ms} ms)`}">
          ${hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}
        </button>
      `;
    })
    .join("");

  const extendedSensorHtml = is2202
    ? `
      <div class="card">
        <div class="card-head">
          <div>
            <h3>Extended Sensor Live Telemetry (<code>0x2202</code>)</h3>
            <p class="card-sub">Decoded from multi-page split-BE16 sensor ranges (${min.toLocaleString()}–${max.toLocaleString()} DPI).</p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-refresh-2202">Refresh Live Readout</button>
        </div>
        <div class="kv-grid" style="margin-bottom:14px">
          <div class="kv-box">
            <div class="k">Live X-Axis DPI</div>
            <div class="v" id="live-x-val">${dpiX.toLocaleString()} DPI</div>
          </div>
          <div class="kv-box">
            <div class="k">Live Y-Axis DPI</div>
            <div class="v" id="live-y-val">${dpiY.toLocaleString()} DPI</div>
          </div>
          <div class="kv-box">
            <div class="k">Lift-Off Distance (LOD)</div>
            <div class="v">
              ${
                hasLod
                  ? `<div class="segmented" style="margin-top:4px">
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
                    </div>`
                  : "Not reported"
              }
            </div>
          </div>
        </div>
        <details>
          <summary style="cursor:pointer;color:var(--text-2);font-size:12.5px">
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
              Logarithmic track (${min.toLocaleString()} – ${max.toLocaleString()} DPI, piecewise snapping via <code>${esc(state.dpiInfo.featureName)}</code>). Drag handles or edit exact values below.
            </p>
          </div>
          <div class="control-with-tip">
            <label class="chip-toggle ${state.liveDpiPreview ? "is-default" : ""}" style="user-select:none">
              <input type="checkbox" id="chk-live-dpi" ${state.liveDpiPreview ? "checked" : ""} style="accent-color:var(--accent)" />
              Auto Live Preview
            </label>
            <button
              type="button"
              class="info-tip"
              aria-label="About Auto Live Preview"
              data-tip="When checked, dragging a DPI handle or editing a stage immediately sends that DPI to the mouse's live sensor RAM so you can test the speed before clicking Save to Mouse. Off by default so editing unused stages doesn't change your cursor speed."
            >?</button>
          </div>
        </div>

        <div class="dpi-track-wrap">
          <div class="dpi-track" id="dpi-track">
            <div class="dpi-track-rail" id="dpi-track-rail">
              ${handlesHtml}
            </div>
          </div>
          <div class="dpi-ticks">${ticksHtml}</div>
        </div>

        <div class="dpi-stages-list">${stagesHtml}</div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head">
            <div>
              <h3>Polling Rate</h3>
              <p class="card-sub">
                Saved in profile byte 0 (${currentProfileHz} Hz / ${profile.reportIntervalMs} ms) · Feature <code>${esc(state.rateInfo.featureName)}</code>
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
        </div>
      </div>

      ${extendedSensorHtml}
    </div>
  `;

  // Bind Sensitivity events
  $("#chk-live-dpi", panel).onchange = (e) => {
    state.liveDpiPreview = e.target.checked;
    renderSensitivityTab(panel);
  };

  const applyDpiChange = async (stageIdx, rawValue, { rerender = true } = {}) => {
    if (state.usingRom) return;
    ensureSlotSeeded(state.editingSlot);
    const p = currentProfile();
    const snapped = snapDpi(rawValue, segments);
    p.dpi[stageIdx] = snapped;
    updateDirtyHeader({ edited: true, reason: `DPI Stage ${stageIdx + 1} → ${snapped} DPI on ${slotDisplayName(state.editingSlot)}` });
    if (state.liveDpiPreview) {
      state.dev
        .setLiveDpi(snapped)
        .then(() => {
          if (state.dpiInfo) {
            state.dpiInfo.dpiX = snapped;
            state.dpiInfo.dpiY = snapped;
          }
          syncSensitivityLiveIndicators();
        })
        .catch(() => {});
    }
    if (rerender) renderSensitivityTab(panel);
  };

  // Draggable handles on log-scale rail
  const rail = $("#dpi-track-rail", panel);
  for (const handle of $$(".dpi-handle", rail)) {
    handle.addEventListener("pointerdown", (e) => {
      if (state.usingRom) return;
      e.preventDefault();
      const stageIdx = Number(handle.dataset.stage);
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("is-dragging");
      state.isDraggingDpi = true;
      const tip = $(".dpi-handle-tip", handle);
      const input = $(`[data-dpi-input="${stageIdx}"]`, panel);

      let lastSnapped = currentProfile().dpi[stageIdx];
      const onMove = (ev) => {
        const rect = rail.getBoundingClientRect();
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        const raw = logPercentToDpi(pct, min, max);
        const snapped = snapDpi(raw, segments);
        if (snapped !== lastSnapped) {
          lastSnapped = snapped;
          const snappedPct = dpiToLogPercent(snapped, min, max);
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
        handle.classList.remove("is-dragging");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        if (state.liveDpiPreview) {
          state.dev
            .setLiveDpi(lastSnapped)
            .then(() => {
              if (state.dpiInfo) {
                state.dpiInfo.dpiX = lastSnapped;
                state.dpiInfo.dpiY = lastSnapped;
              }
              syncSensitivityLiveIndicators();
            })
            .catch(() => {});
        }
        updateDirtyHeader({ edited: true, reason: `DPI Stage ${stageIdx + 1} → ${lastSnapped} DPI on ${slotDisplayName(state.editingSlot)}` });
        renderSensitivityTab(panel);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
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

  for (const btn of $$("[data-live-dpi]", panel)) {
    btn.onclick = async () => {
      const idx = Number(btn.dataset.liveDpi);
      const dpi = currentProfile().dpi[idx];
      try {
        // On 0x2202 in Onboard Mode, firmware rejects live 0x2202 fn=6 with 0x05;
        // switching the active onboard DPI stage works natively when unmodified on the active slot.
        if (is2202 && state.mode === MODE_ONBOARD && state.editingSlot === state.activeSlot && !isSlotDirty(state.editingSlot)) {
          await state.dev.setCurrentDpiIndex(idx);
          state.activeDpiIndex = idx;
          if (state.dpiInfo) {
            state.dpiInfo.dpiX = dpi;
            state.dpiInfo.dpiY = dpi;
          }
          renderLiveDpiPill({ pulse: true });
          syncSensitivityLiveIndicators();
          toast(`Switched mouse to Stage ${idx + 1} (${dpi} DPI)`, "info", 2200);
          return;
        }
        await state.dev.setLiveDpi(dpi);
        if (state.dpiInfo) {
          state.dpiInfo.dpiX = dpi;
          state.dpiInfo.dpiY = dpi;
        }
        toast(`Live sensor preview set to ${dpi} DPI (RAM only)`, "info", 2400);
        if (is2202) renderSensitivityTab(panel);
      } catch (err) {
        if (err?.code === 0x05 && is2202) {
          toast("This 0x2202 firmware locks live RAM DPI writes in Onboard Mode — edits apply automatically when saved.", "info", 4800);
        } else {
          toast(`Live DPI preview failed: ${err.message}`, "error");
        }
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

  const refresh2202 = $("#btn-refresh-2202", panel);
  if (refresh2202) {
    refresh2202.onclick = async () => {
      state.dpiInfo = await state.dev.readDpiInfo();
      renderSensitivityTab(panel);
      toast(`Live sensor: X ${state.dpiInfo.dpiX} / Y ${state.dpiInfo.dpiY} DPI`, "info", 2200);
    };
  }

  for (const btn of $$("[data-lod]", panel)) {
    btn.onclick = async () => {
      const newLod = Number(btn.dataset.lod);
      try {
        await state.dev.setLiveDpi(state.dpiInfo.dpiX, { dpiY: state.dpiInfo.dpiY, lod: newLod });
        state.dpiInfo.lod = newLod;
        renderSensitivityTab(panel);
        toast(`Live Lift-Off Distance set to ${btn.textContent}`, "success", 2200);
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
      return `
        <div class="button-row ${isSelected ? "is-selected" : ""} ${state.gshiftLayer ? "is-gshift" : ""}" data-row-slot="${slot}">
          <span class="btn-badge">${esc(meta.badge)}</span>
          <div>
            <div style="font-weight:600;font-size:13px">${esc(meta.name)}</div>
            <div style="font-size:11px;color:var(--text-3)">Hardware slot ${slot} · ${esc(meta.description)}</div>
          </div>
          <span class="binding-pill kind-${b?.type ?? "unassigned"}">${esc(b?.humanLabel() ?? "Not set")}</span>
        </div>
      `;
    })
    .join("");

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
    positions,
    selectedSlot: state.selectedSlot,
    hoveredSlot: state.hoveredSlot,
    bindings: layerBindings,
    gshiftActive: state.gshiftLayer,
    hasRgb: state.ledZones.length > 0,
    leds: profile.leds,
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
        <div class="card">
          <div class="card-head">
            <div>
              <h3>Button Assignments — ${esc(slotDisplayName(state.editingSlot))}</h3>
              <p class="card-sub">
                Model layout: <code>${esc(state.dev.model)}</code> (${positions === HERO_POSITIONS ? "HERO slot map" : "G502 X slot map"})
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
          <div style="font-size:12px;color:var(--text-2)">Special function <code>0x0D</code> (profile-select)</div>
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
          )}</code></p>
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
  if (state.usingRom) return;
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

// ---------------------------------------------------------------- TAB 3: LIGHTING (0x8070)

function renderLightingTab(panel) {
  if (state.ledZones.length === 0) {
    panel.innerHTML = `
      <div class="card">
        <h3>No <code>0x8070</code> RGB Lighting Zones</h3>
        <p class="card-sub">
          This ${esc(state.dev.model)} does not expose HID++ <code>0x8070 ColorLedEffects</code>.
        </p>
      </div>
    `;
    return;
  }

  const profile = currentProfile();
  const zIdx = Math.min(state.selectedZone, state.ledZones.length - 1);
  const effect = profile.leds[zIdx] ?? LedEffect.off();
  const hex = effect.hexColor;
  const periodMs = effect.periodMs || 8000;
  const brightness = effect.brightness;

  const svgHtml = renderMouseSvg({
    shape: state.dev.modelInfo.shape,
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
            <p class="card-sub">Feature <code>0x8070 ColorLedEffects</code> (${state.ledZones.length} zones)</p>
          </div>
          <div class="control-with-tip">
            <label class="chip-toggle ${state.liveLedPreview ? "is-default" : ""}" style="user-select:none">
              <input type="checkbox" id="chk-live-led" ${state.liveLedPreview ? "checked" : ""} style="accent-color:var(--accent)" />
              Live RAM Preview (persistence = 0)
            </label>
            <button
              type="button"
              class="info-tip"
              aria-label="About Live RAM Preview"
              data-tip="Applies color and effect edits immediately to volatile RAM (persistence = 0) so you can preview lighting live on the mouse without writing flash until you click Save to Mouse."
            >?</button>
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
      if (state.liveLedPreview) {
        state.dev.setLed(tz, eff, 0).catch(() => {});
      }
    }
    updateDirtyHeader({ edited: true, reason: `RGB lighting updated on ${slotDisplayName(state.editingSlot)}` });
    renderLightingTab(panel);
  };

  const parseHexRgb = (h) => {
    const clean = h.replace("#", "").trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  };

  $("#chk-live-led", panel).onchange = (e) => {
    state.liveLedPreview = e.target.checked;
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
            ${isEmpty ? `<span class="slot-tag">BLANK FLASH</span>` : ""}
          </div>
          <label class="switch" title="Include slot ${slot} in G9 profile cycle">
            <input type="checkbox" data-slot-enabled="${slot}" ${enabled ? "checked" : ""} ${
      state.usingRom || (enabled && enabledCount <= 1) ? "disabled" : ""
    } />
            <span class="switch-slider"></span>
          </label>
        </div>

        <div>
          <label style="font-size:11px;color:var(--text-3);display:block;margin-bottom:4px">Profile Name (max 24 UTF-16 chars)</label>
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
            <h3>Saved Backups &amp; Change Log</h3>
            <p class="card-sub">
              ${state.savedBackups.length} permanent <code>g502-hub</code> ${state.savedBackups.length === 1 ? "backup" : "backups"} · ${state.changeLog.length} patch ${
    state.changeLog.length === 1 ? "entry" : "entries"
  } in Change Log.
            </p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-goto-backups">
            Open Backups Tab →
          </button>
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
        if (state.emptySlots.has(slot)) {
          await captureSessionBackupIfNeeded();
          ensureSlotSeeded(slot);
          const p = state.profiles.get(slot);
          const encoded = p.encode();
          await state.dev.writeProfile(entry.sector, p);
          state.originalProfileBytes.set(slot, encoded);
          updatedSectors.set(entry.sector, encoded);
        }
        if (entry && !entry.enabled) {
          await captureSessionBackupIfNeeded();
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
          recordChangeLogPatch({
            updatedSectors,
            label: `Activated ${slotDisplayName(slot)}`,
            dedupeWithLatest: true,
          });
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
      state.profiles.set(slot, Profile.decode(seal(rom.raw)));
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

function activeBackupRecords() {
  return state.backupView === "log" ? state.changeLog : state.savedBackups;
}

function pruneSelectedBackups() {
  const validIds = new Set(activeBackupRecords().map((e) => e.id));
  for (const id of [...state.selectedBackupIds]) {
    if (!validIds.has(id)) state.selectedBackupIds.delete(id);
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

function renderBackupsListSection(panel) {
  state.savedBackups = loadSavedBackups();
  state.changeLog = loadChangeLog().entries;
  pruneSelectedBackups();
  updateBackupsTabBadge();

  const isLog = state.backupView === "log";
  const allEntries = activeBackupRecords();
  const curDevId = state.dev?.deviceId ?? null;
  const { savedBytes, logBytes } = estimateStorageBreakdown();

  const storagePill = $("#backups-storage-pill", panel);
  if (storagePill) {
    storagePill.textContent = `${state.savedBackups.length} saved (${formatByteSize(savedBytes)}) · ${state.changeLog.length} log patches (${formatByteSize(logBytes)})`;
  }
  const savedTabBtn = $('[data-backup-view="saved"]', panel);
  if (savedTabBtn) savedTabBtn.textContent = `Saved Backups (${state.savedBackups.length})`;
  const logTabBtn = $('[data-backup-view="log"]', panel);
  if (logTabBtn) logTabBtn.textContent = `Change Log (${state.changeLog.length})`;
  const clearLogBtn = $("#btn-clear-changelog", panel);
  if (clearLogBtn) {
    clearLogBtn.disabled = state.changeLog.length === 0;
    clearLogBtn.textContent = `Clear Log (${state.changeLog.length})`;
  }

  const filteredEntries = filterRecords(allEntries, {
    query: state.backupQuery,
    source: isLog ? "all" : state.backupSource,
    deviceId: curDevId,
    deviceOnly: state.backupFilterDeviceOnly,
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
    Boolean(state.backupQuery.trim()) || (!isLog && state.backupSource !== "all") || state.backupFilterDeviceOnly;

  const selectBarHtml =
    filteredEntries.length > 0 || selectedCount > 0
      ? `
        <div class="backup-select-bar ${selectedCount > 0 ? "has-selection" : ""}">
          <div class="btn-row" style="gap:10px">
            <label class="backup-check-label">
              <input type="checkbox" id="chk-select-backup-page" ${allOnPageSelected ? "checked" : ""} ${
        pageIds.length === 0 ? "disabled" : ""
      } />
              <span>${selectedCount > 0 ? `${selectedCount} selected` : "Select page"}</span>
            </label>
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
                    Clear selection
                  </button>`
                : ""
            }
          </div>

          <div class="btn-row">
            ${
              selectedCount > 0
                ? `
                  <button type="button" class="btn btn-danger-ghost btn-sm" id="btn-bulk-delete">
                    Delete (${selectedCount})
                  </button>
                `
                : `<span class="pagination-info">Showing ${paged.from}–${paged.to} of ${paged.totalItems}${
                    hasActiveFilter ? ` matching (${allEntries.length} total)` : ""
                  }</span>`
            }
          </div>
        </div>
      `
      : "";

  const listHtml =
    paged.items.length === 0
      ? `
        <div class="backup-empty">
          ${
            allEntries.length === 0
              ? isLog
                ? `<strong>No changes logged yet.</strong><br />
                   Every saved edit automatically appends a compact byte-run patch here so you can inspect diffs, revert to any step, or promote a point to a permanent Saved Backup.`
                : `<strong>No saved backups in this browser yet.</strong><br />
                   An <code>Original (Pre-Edit)</code> backup is captured automatically before your first write. You can also click <strong>Snapshot Mouse Now</strong> or promote any entry from the <strong>Change Log</strong>.`
              : `<strong>No ${isLog ? "change log entries" : "saved backups"} match your current search or filter.</strong><br />
                 <button type="button" class="link-btn" id="btn-reset-backup-filters" style="margin-top:6px">Clear search &amp; filters</button>`
          }
        </div>
      `
      : paged.items
          .map((entry) => {
            const sizeMismatch = state.info && entry.sectorSize !== state.info.sectorSize;
            const modelMismatch = Boolean(curDevId && entry.deviceId && entry.deviceId !== curDevId);
            const isSelected = state.selectedBackupIds.has(entry.id);
            const rel = formatRelativeTime(entry.createdAt);
            const abs = formatLocalTimestamp(entry.createdAt);

            if (!isLog) {
              const sourceClass = `is-${entry.source || "manual"}`;
              const sourceLabel =
                entry.source === "initial"
                  ? "Original"
                  : entry.source === "promoted"
                  ? "From Log"
                  : entry.source === "imported"
                  ? "Imported"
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
                        <span class="backup-kind">${esc(entry.deviceName || "Logitech G502")}</span>
                        ${sizeMismatch ? `<span class="backup-kind is-warn-tag">Sector size mismatch (${entry.sectorSize} B)</span>` : ""}
                        ${!sizeMismatch && modelMismatch ? `<span class="backup-kind is-warn-tag">Different model (${esc(entry.deviceId)})</span>` : ""}
                      </div>
                    </div>
                    <span class="backup-time" title="${esc(entry.createdAt)}">${esc(abs)}${rel ? ` (${esc(rel)})` : ""}</span>
                  </div>

                  <div>
                    <div class="backup-title">${esc(entry.name)}</div>
                    <div class="backup-summary">${esc(entry.summary)} · ${entry.sectorCount} sectors (${entry.sectorSize} B) · full <code>g502-hub</code> JSON</div>
                  </div>

                  <div class="backup-actions">
                    <div class="btn-row">
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        data-apply-saved="${esc(entry.id)}"
                        ${state.busy || sizeMismatch ? "disabled" : ""}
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
            }

            // Change Log patch card
            const diffChips = Array.isArray(entry.changes) && entry.changes.length > 0
              ? `<div class="diff-pills">${entry.changes
                  .slice(0, 8)
                  .map((c) => `<span class="diff-pill">${esc(c)}</span>`)
                  .join("")}${
                  entry.changes.length > 8
                    ? `<span class="diff-pill">+${entry.changes.length - 8} more</span>`
                    : ""
                }</div>`
              : "";
            const patchMeta =
              entry.changedBytes > 0
                ? `${entry.changedBytes} B delta (${entry.changedSectors} ${entry.changedSectors === 1 ? "sector" : "sectors"})`
                : "matches anchor";

            return `
              <article class="backup-item ${isSelected ? "is-selected" : ""}" data-backup-id="${esc(entry.id)}">
                <div class="backup-item-head">
                  <div class="backup-item-head-left">
                    <input
                      type="checkbox"
                      class="backup-item-check"
                      data-select-backup="${esc(entry.id)}"
                      aria-label="Select change log entry ${esc(entry.label)}"
                      ${isSelected ? "checked" : ""}
                    />
                    <div class="backup-badges">
                      <span class="backup-kind is-auto">Patch</span>
                      <span class="backup-kind is-patch-tag">${esc(patchMeta)}</span>
                      <span class="backup-kind">${esc(entry.deviceName || "Logitech G502")}</span>
                      ${sizeMismatch ? `<span class="backup-kind is-warn-tag">Sector size mismatch (${entry.sectorSize} B)</span>` : ""}
                      ${!sizeMismatch && modelMismatch ? `<span class="backup-kind is-warn-tag">Different model (${esc(entry.deviceId)})</span>` : ""}
                    </div>
                  </div>
                  <span class="backup-time" title="${esc(entry.createdAt)}">${esc(abs)}${rel ? ` (${esc(rel)})` : ""}</span>
                </div>

                <div>
                  <div class="backup-title">${esc(entry.label)}</div>
                  <div class="backup-summary">${esc(entry.summary)}</div>
                  ${diffChips}
                </div>

                <div class="backup-actions">
                  <div class="btn-row">
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      data-revert-log="${esc(entry.id)}"
                      ${state.busy || sizeMismatch ? "disabled" : ""}
                    >
                      Revert to Here
                    </button>
                    <button type="button" class="btn btn-secondary btn-sm" data-promote-log="${esc(entry.id)}">
                      Save as Backup…
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" data-download-log="${esc(entry.id)}">
                      Download (.json)
                    </button>
                  </div>
                  <div class="btn-row">
                    <button type="button" class="btn btn-ghost btn-sm" data-delete-log="${esc(entry.id)}">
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
      renderBackupsListSection(panel);
    };
  }

  const selectAllMatchingBtn = $("#btn-select-all-matching", host);
  if (selectAllMatchingBtn) {
    selectAllMatchingBtn.onclick = () => {
      for (const e of filteredEntries) state.selectedBackupIds.add(e.id);
      renderBackupsListSection(panel);
    };
  }

  const clearSelBtn = $("#btn-clear-selection", host);
  if (clearSelBtn) {
    clearSelBtn.onclick = () => {
      state.selectedBackupIds.clear();
      state.lastCheckedBackupId = null;
      renderBackupsListSection(panel);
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
      renderBackupsTab(panel);
    };
  }

  const bulkDeleteBtn = $("#btn-bulk-delete", host);
  if (bulkDeleteBtn) {
    bulkDeleteBtn.onclick = () => {
      const count = selectedEntries.length;
      if (count === 0) return;
      const noun = isLog ? (count === 1 ? "log entry" : "log entries") : count === 1 ? "saved backup" : "saved backups";
      showModal(
        `
          <h3>Delete ${count} Selected ${isLog ? (count === 1 ? "Log Entry" : "Log Entries") : count === 1 ? "Saved Backup" : "Saved Backups"}?</h3>
          <p style="color:var(--text-1);margin:8px 0 14px">
            Permanently remove <strong>${count}</strong> selected ${noun} from browser storage?
          </p>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modal-confirm">Delete ${count}</button>
          </div>
        `,
        (dialog, close) => {
          $("#modal-cancel", dialog).onclick = close;
          $("#modal-confirm", dialog).onclick = () => {
            if (isLog) {
              const { entries, removedCount } = deleteChangeLogEntries(state.selectedBackupIds);
              state.changeLog = entries;
              toast(`Deleted ${removedCount} change log ${removedCount === 1 ? "entry" : "entries"}.`, "info", 2600);
            } else {
              const { entries, removedCount } = deleteSavedBackups(state.selectedBackupIds);
              state.savedBackups = entries;
              toast(`Deleted ${removedCount} saved ${removedCount === 1 ? "backup" : "backups"}.`, "info", 2600);
            }
            state.selectedBackupIds.clear();
            state.lastCheckedBackupId = null;
            close();
            renderBackupsListSection(panel);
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
      renderBackupsListSection(panel);
    };
  }

  for (const btn of $$("[data-backup-page]", host)) {
    btn.onclick = () => {
      const targetPage = Number(btn.dataset.backupPage);
      if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > paged.totalPages) return;
      state.backupPage = targetPage;
      state.lastCheckedBackupId = null;
      syncUrlParams({ push: true });
      renderBackupsListSection(panel);
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }

  // Saved Backups per-card actions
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
          const { entries } = renameSavedBackup(entry.id, val);
          state.savedBackups = entries;
          close();
          toast(`Renamed backup to "${val}"`, "success", 2200);
          renderBackupsListSection(panel);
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
            state.savedBackups = deleteSavedBackup(entry.id);
            state.selectedBackupIds.delete(entry.id);
            close();
            toast("Deleted saved backup.", "info", 2200);
            renderBackupsListSection(panel);
          };
        }
      );
    };
  }

  // Change Log per-card actions
  for (const btn of $$("[data-revert-log]", host)) {
    btn.onclick = () => {
      const rec = reconstructChangeLogBackup(btn.dataset.revertLog);
      if (!rec) {
        toast("Could not reconstruct change log snapshot.", "error");
        return;
      }
      confirmAndApplyBackup(rec.backup, {
        title: "Revert Mouse to Change Log Point",
        label: rec.entry.label,
      });
    };
  }

  for (const btn of $$("[data-promote-log]", host)) {
    btn.onclick = () => {
      const id = btn.dataset.promoteLog;
      const entry = state.changeLog.find((e) => e.id === id);
      if (!entry) return;
      promptNameModal({
        title: "Save Change Log Point as Backup",
        description: `Creates a permanent, standalone <code>g502-hub</code> JSON backup in <strong>Saved Backups</strong> that will never be auto-pruned.`,
        placeholder: "e.g. Daily Desktop or FPS Preset",
        initialValue: entry.label,
        confirmLabel: "Save Backup",
        onSubmit: (val, close) => {
          try {
            const { entry: saved, entries } = promoteChangeLogToBackup(id, { name: val || entry.label });
            state.savedBackups = entries;
            close();
            toast(`Saved "${saved.name}" to Saved Backups!`, "success", 3200);
            renderBackupsListSection(panel);
          } catch (err) {
            toast(`Failed to save backup: ${err.message}`, "error");
          }
        },
      });
    };
  }

  for (const btn of $$("[data-download-log]", host)) {
    btn.onclick = () => {
      const rec = reconstructChangeLogBackup(btn.dataset.downloadLog);
      if (!rec) {
        toast("Could not reconstruct change log snapshot.", "error");
        return;
      }
      const stamp = String(rec.entry.createdAt || new Date().toISOString())
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      const slug = (rec.entry.deviceName || "g502").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      downloadJson(`${slug}-log-${stamp}.json`, rec.backup);
      toast(`Downloaded full g502-hub backup (${rec.entry.sectorCount} sectors)`, "success");
    };
  }

  for (const btn of $$("[data-delete-log]", host)) {
    btn.onclick = () => {
      const id = btn.dataset.deleteLog;
      state.changeLog = deleteChangeLogEntry(id);
      state.selectedBackupIds.delete(id);
      toast("Removed change log entry.", "info", 2000);
      renderBackupsListSection(panel);
    };
  }
}

function renderBackupsTab(panel) {
  state.savedBackups = loadSavedBackups();
  state.changeLog = loadChangeLog().entries;
  pruneSelectedBackups();
  updateBackupsTabBadge();

  const isLog = state.backupView === "log";
  const combinedDevices = new Set(
    [...state.savedBackups, ...state.changeLog].map((e) => e.deviceId).filter(Boolean)
  );
  const hasMultipleDevices = combinedDevices.size > 1;
  const { savedBytes, logBytes } = estimateStorageBreakdown();

  panel.innerHTML = `
    <div class="stack-lg">
      <div class="card stack-lg" style="gap:14px">
        <div class="card-head" style="margin-bottom:0">
          <div>
            <h3>Saved Backups &amp; Change Log</h3>
            <p class="card-sub">
              <strong>Saved Backups</strong> keep permanent full <code>g502-hub</code> JSON dumps; <strong>Change Log</strong> records compact byte-run patches after every save.
            </p>
          </div>
          <span class="storage-pill" id="backups-storage-pill">
            ${state.savedBackups.length} saved (${formatByteSize(savedBytes)}) · ${state.changeLog.length} log patches (${formatByteSize(logBytes)})
          </span>
        </div>

        <div class="backup-view-row">
          <div class="segmented" role="tablist" aria-label="Backup view">
            <button type="button" class="seg-btn ${!isLog ? "is-active" : ""}" data-backup-view="saved">
              Saved Backups (${state.savedBackups.length})
            </button>
            <button type="button" class="seg-btn ${isLog ? "is-active" : ""}" data-backup-view="log">
              Change Log (${state.changeLog.length})
            </button>
          </div>

          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-sm" id="btn-snapshot-now" ${state.busy ? "disabled" : ""}>
              Snapshot Mouse Now
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-import-backup-file" ${state.busy ? "disabled" : ""}>
              Import Backup (.json)…
            </button>
            ${
              isLog
                ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-clear-changelog" ${state.changeLog.length === 0 ? "disabled" : ""}>
                    Clear Log (${state.changeLog.length})
                  </button>`
                : ""
            }
          </div>
        </div>

        <div class="backup-toolbar">
          <div class="backup-search-wrap">
            <span class="backup-search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              id="backup-search-input"
              class="backup-search-input"
              placeholder="${
                isLog
                  ? "Search change log (diff, DPI, Hz, button, slot, date)…"
                  : "Search saved backups (name, DPI, Hz, slot, model, date)…"
              }"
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

          ${
            !isLog
              ? `<label class="backup-toolbar-select">
                  <span>Source</span>
                  <select id="backup-source-filter">
                    <option value="all" ${state.backupSource === "all" ? "selected" : ""}>All sources</option>
                    <option value="initial" ${state.backupSource === "initial" ? "selected" : ""}>Original</option>
                    <option value="manual" ${state.backupSource === "manual" ? "selected" : ""}>Manual</option>
                    <option value="promoted" ${state.backupSource === "promoted" ? "selected" : ""}>From Log</option>
                    <option value="imported" ${state.backupSource === "imported" ? "selected" : ""}>Imported</option>
                  </select>
                </label>`
              : ""
          }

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

  for (const btn of $$("[data-backup-view]", panel)) {
    btn.onclick = () => {
      const nextView = btn.dataset.backupView;
      if (nextView === state.backupView) return;
      state.backupView = nextView;
      state.backupPage = 1;
      state.selectedBackupIds.clear();
      state.lastCheckedBackupId = null;
      syncUrlParams({ push: true });
      renderBackupsTab(panel);
    };
  }

  $("#btn-snapshot-now", panel).onclick = () => {
    if (!state.dev || state.busy) return;
    const defaultLabel = `${state.name || state.dev.model} · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
    promptNameModal({
      title: "Create Saved Backup Snapshot",
      description: `Reads all onboard & ROM sectors directly from your mouse and stores a permanent <code>g502-hub</code> JSON backup.`,
      placeholder: "e.g. Daily Desktop or CS2 Config",
      initialValue: defaultLabel,
      confirmLabel: "Snapshot Now",
      onSubmit: async (val, close) => {
        state.busy = true;
        try {
          const doc = await state.dev.dumpBackup();
          state.latestBackupDoc = doc;
          const { entry, entries } = saveBackupEntry({
            backup: doc,
            deviceId: state.dev.deviceId,
            deviceName: state.name || state.dev.model || doc.name,
            source: "manual",
            name: val || defaultLabel,
            dedupeWithLatest: false,
          });
          state.savedBackups = entries;
          state.backupView = "saved";
          state.backupPage = 1;
          syncUrlParams({ push: false });
          close();
          toast(`Saved "${entry.name}" (${entry.sectorCount} sectors) to Saved Backups!`, "success");
        } catch (err) {
          close();
          toast(`Snapshot failed: ${err.message}`, "error");
        } finally {
          state.busy = false;
          renderBackupsTab(panel);
        }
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
      const { entry, entries } = saveBackupEntry({
        backup: doc,
        deviceId: null,
        deviceName: parsed.name || "Imported G502",
        source: "imported",
        name: cleanName,
        dedupeWithLatest: false,
      });
      state.savedBackups = entries;
      state.backupView = "saved";
      state.backupPage = 1;
      syncUrlParams({ push: false });
      updateBackupsTabBadge();
      renderBackupsTab(panel);
      toast(`Imported "${entry.name}" into Saved Backups!`, "success", 4000);
      if (entry && state.info && entry.sectorSize === state.info.sectorSize) {
        confirmAndApplyBackup(entry.backup, {
          title: "Apply Imported Backup Now?",
          label: entry.name,
        });
      }
    } catch (err) {
      toast(`Invalid backup file: ${err.message}`, "error", 6000);
    }
  };

  const clearLogBtn = $("#btn-clear-changelog", panel);
  if (clearLogBtn) {
    clearLogBtn.onclick = () => {
      const count = state.changeLog.length;
      showModal(
        `
          <h3>Clear Change Log?</h3>
          <p style="color:var(--text-1);margin:8px 0 14px">
            Remove all <strong>${count}</strong> patch entries from the Change Log?
            Your permanent <strong>Saved Backups</strong> will not be touched.
          </p>
          <div class="btn-row" style="justify-content:flex-end">
            <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modal-confirm">Clear Log</button>
          </div>
        `,
        (dialog, close) => {
          $("#modal-cancel", dialog).onclick = close;
          $("#modal-confirm", dialog).onclick = () => {
            const { entries, removedCount } = clearChangeLog();
            state.changeLog = entries;
            state.selectedBackupIds.clear();
            state.lastCheckedBackupId = null;
            close();
            toast(`Cleared ${removedCount} change log ${removedCount === 1 ? "entry" : "entries"}.`, "info");
            renderBackupsListSection(panel);
          };
        }
      );
    };
  }

  const searchInput = $("#backup-search-input", panel);
  const searchClear = $("#btn-backup-search-clear", panel);
  searchInput.oninput = () => {
    state.backupQuery = searchInput.value;
    state.backupPage = 1;
    searchClear.hidden = !state.backupQuery;
    syncUrlParams({ push: false });
    renderBackupsListSection(panel);
  };
  searchClear.onclick = () => {
    state.backupQuery = "";
    state.backupPage = 1;
    searchInput.value = "";
    searchClear.hidden = true;
    searchInput.focus();
    syncUrlParams({ push: false });
    renderBackupsListSection(panel);
  };

  const sourceSelect = $("#backup-source-filter", panel);
  if (sourceSelect) {
    sourceSelect.onchange = (e) => {
      state.backupSource = e.target.value;
      state.backupPage = 1;
      syncUrlParams({ push: false });
      renderBackupsListSection(panel);
    };
  }

  $("#backup-page-size", panel).onchange = (e) => {
    state.backupPageSize = Number(e.target.value);
    state.backupPage = 1;
    syncUrlParams({ push: false });
    renderBackupsListSection(panel);
  };

  const filterChk = $("#chk-backup-this-mouse", panel);
  if (filterChk) {
    filterChk.onchange = (e) => {
      state.backupFilterDeviceOnly = e.target.checked;
      state.backupPage = 1;
      syncUrlParams({ push: false });
      renderBackupsTab(panel);
    };
  }

  renderBackupsListSection(panel);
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
            <p class="card-sub">Live HID++ 2.0 discovery &amp; <code>0x8100 getDescription</code></p>
          </div>
        </div>
        <div class="kv-grid">
          <div class="kv-box"><div class="k">Model</div><div class="v">${esc(state.dev.model)}</div></div>
          <div class="kv-box"><div class="k">Device Name (0x0005)</div><div class="v">${esc(state.name)}</div></div>
          <div class="kv-box"><div class="k">Profile Device ID</div><div class="v">${esc(state.dev.deviceId)}</div></div>
          <div class="kv-box"><div class="k">USB VID:PID</div><div class="v">046d:${state.dev.productId.toString(16).padStart(4, "0")}</div></div>
          <div class="kv-box"><div class="k">Connection</div><div class="v">${state.dev.wireless ? `Wireless (idx ${state.dev.index})` : "USB Wired (0xFF)"}</div></div>
          <div class="kv-box"><div class="k">HID++ Protocol</div><div class="v">HID++ ${esc(proto)}</div></div>
          <div class="kv-box"><div class="k">Profile Format</div><div class="v">${info.profileFormat} (0x${info.profileFormat.toString(16).toUpperCase().padStart(2, "0")}) ${info.isSupportedFormat ? "✓" : "⚠"}</div></div>
          <div class="kv-box"><div class="k">Flash Geometry</div><div class="v">${info.sectorCount} × ${info.sectorSize} B (${info.profileCount} user / ${info.romProfileCount} ROM)</div></div>
          <div class="kv-box"><div class="k">Mechanical Layout</div><div class="v">0x${info.mechanicalLayout.toString(16).toUpperCase().padStart(2, "0")} (${info.hasGshift ? "G-Shift" : "No G-Shift"}, ${info.hasDpiShift ? "DPI-Shift" : "No DPI-Shift"})</div></div>
          <div class="kv-box"><div class="k">Battery</div><div class="v">${state.battery ? `${state.battery.percent}% (${esc(state.battery.status)})` : "None (wired)"}</div></div>
          <div class="kv-box"><div class="k">DPI Feature</div><div class="v">${esc(state.dpiInfo.featureName)}</div></div>
          <div class="kv-box"><div class="k">Report Rate Feature</div><div class="v">${esc(state.rateInfo.featureName)}</div></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>Firmware Entities (<code>0x0003</code>)</h3></div>
          <table class="data-table">
            <thead><tr><th>#</th><th>Type</th><th>Version</th><th>Active</th></tr></thead>
            <tbody>
              ${state.firmware
                .map(
                  (f) => `<tr><td class="mono">${f.index}</td><td>${esc(f.type)}</td><td class="mono">${esc(f.label)}</td><td>${f.active ? "Yes" : "—"}</td></tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3>Live HID++ Traffic Log</h3>
              <p class="card-sub">Browser equivalent of <code>G502HUB_TRACE=1</code></p>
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
            <p class="card-sub">Hidden engineering &amp; DFU features (<code>0x00C2</code>, <code>0x18xx</code>, <code>0x1Exx</code>) are strictly blocked in code.</p>
          </div>
        </div>
        <div style="overflow-x:auto">
          <table class="data-table">
            <thead><tr><th>Idx</th><th>Feature ID</th><th>Name</th><th>Ver</th><th>Flags / Safety</th></tr></thead>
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
            <tr><td>Zero-install local browser UI</td><td>Yes (Chromium / Vivaldi / Edge)</td><td>Python + PySide6 desktop app</td></tr>
            <tr><td>Onboard DPI (0x2201 &amp; 0x2202 44K), Polling (0x8060/0x8061), Angle Snap</td><td>Full support</td><td>Full support</td></tr>
            <tr><td>11-Button Normal + G-Shift Remapping &amp; Profiles</td><td>Full support (byte-exact RMW)</td><td>Full support</td></tr>
            <tr><td>0x8070 RGB Lighting + Live RAM Preview</td><td>Full support</td><td>Full support</td></tr>
            <tr><td><code>g502-hub</code> JSON Backups &amp; <code>.g502profile</code> Sharing</td><td>100% compatible</td><td>100% compatible</td></tr>
            <tr><td>Auto per-app profile switching / uinput host macros / screen LightSync</td><td>Not possible in browser sandbox</td><td>Desktop daemon + KWin/uinput</td></tr>
          </tbody>
        </table>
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
  $("#btn-connect").onclick = connectWebHid;
  $("#welcome-connect").onclick = connectWebHid;
  $("#btn-disconnect").onclick = () => disconnectDevice(false);
  $("#btn-save").onclick = () => saveChangesToMouse({ auto: false });
  $("#btn-revert").onclick = revertChanges;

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

  // Tabs
  for (const btn of $$(".tab-btn")) {
    btn.onclick = () => setActiveTab(btn.dataset.tab, { pushHistory: true });
  }

  // Browser Back / Forward navigation syncs tab & Backups view/filters/page
  window.addEventListener("popstate", () => {
    const view = parseUrlViewParams(location.search);
    state.activeTab = view.tab;
    state.backupView = view.view;
    state.backupQuery = view.query;
    state.backupSource = view.source;
    state.backupPage = view.page;
    state.backupPageSize = view.pageSize;
    state.backupFilterDeviceOnly = view.deviceOnly;
    state.selectedBackupIds.clear();
    state.lastCheckedBackupId = null;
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

  renderAll();
  // Auto-connect any G502 previously granted permission in this browser
  tryAutoConnectWebHid();
}

initApp();
