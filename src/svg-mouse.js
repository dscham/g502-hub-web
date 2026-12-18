/**
 * Interactive top-down SVG technical schematic for Logitech G502 mice (HERO and G502 X shapes).
 * Maps each physical button hotspot (keyed by HERO physical spot 0..10) to the connected
 * model's onboard slot via model.positions, and renders live RGB LED glows on 0x8070 models.
 */

import { HERO_BUTTONS, HERO_POSITIONS } from "./constants.js";

/**
 * Physical hotspot definitions keyed by heroSlot (0..10) on a 420x620 viewBox.
 * Side thumb buttons (G6 sniper=5, G5 forward=4, G4 back=3) include side-edge paths AND
 * clear leader-line callout pills on the left margin for effortless clicking.
 */
const HERO_HOTSPOTS = [
  // Primary buttons (render first so smaller buttons on top win hit-testing)
  {
    heroSlot: 0,
    shape: `<path d="M 146 92 C 165 62 195 50 218 50 L 218 292 L 156 306 L 136 278 L 138 188 L 146 92 Z" />`,
    badge: { x: 181, y: 175 },
  },
  {
    heroSlot: 1,
    shape: `<path d="M 262 50 C 292 50 322 68 338 106 C 350 142 355 215 348 286 L 266 306 L 262 292 Z" />`,
    badge: { x: 306, y: 175 },
  },
  // Index left-edge buttons G8 (front, heroSlot 7) and G7 (rear, heroSlot 6)
  {
    heroSlot: 7,
    shape: `<polygon points="116,126 144,116 142,184 110,192" />`,
    badge: { x: 127, y: 155 },
  },
  {
    heroSlot: 6,
    shape: `<polygon points="110,198 142,190 139,254 106,246" />`,
    badge: { x: 124, y: 223 },
  },
  // Scroll wheel center click (heroSlot 2) & tilts (left=10, right=9)
  {
    heroSlot: 2,
    shape: `<rect x="224" y="106" width="32" height="86" rx="14" />`,
    badge: { x: 240, y: 149 },
  },
  {
    heroSlot: 10,
    shape: `<circle cx="204" cy="149" r="14" />`,
    badge: { x: 204, y: 149 },
  },
  {
    heroSlot: 9,
    shape: `<circle cx="276" cy="149" r="14" />`,
    badge: { x: 276, y: 149 },
  },
  // G9 behind scroll wheel & wheel-mode latch (heroSlot 8)
  {
    heroSlot: 8,
    shape: `<rect x="226" y="256" width="28" height="34" rx="7" />`,
    badge: { x: 240, y: 273 },
  },
  // Thumb buttons: Sniper G6 (5), Forward G5 (4), Back G4 (3)
  {
    heroSlot: 5,
    shape: `<polygon points="82,258 104,248 108,292 86,298" />`,
    callout: { x: 42, y: 256, anchorX: 93, anchorY: 274 },
  },
  {
    heroSlot: 4,
    shape: `<polygon points="94,304 114,298 122,366 102,374" />`,
    callout: { x: 42, y: 334, anchorX: 108, anchorY: 335 },
  },
  {
    heroSlot: 3,
    shape: `<polygon points="106,380 124,374 136,440 118,448" />`,
    callout: { x: 42, y: 414, anchorX: 120, anchorY: 412 },
  },
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function ledEffectCss(effect) {
  if (!effect || effect.effect === 0x00) {
    return { active: false, color: "#1e293b", anim: "" };
  }
  const color = effect.hexColor || "#06d6f0";
  const periodSec = Math.max(1, (effect.periodMs || 8000) / 1000).toFixed(2);
  const opacity = Math.max(0.15, (effect.brightness ?? 100) / 100).toFixed(2);
  if (effect.effect === 0x01) {
    return { active: true, color, anim: `opacity:${opacity};` };
  }
  if (effect.effect === 0x0a) {
    return {
      active: true,
      color,
      anim: `--led-max-opacity:${opacity};animation:led-breathe ${periodSec}s ease-in-out infinite;`,
    };
  }
  if (effect.effect === 0x03) {
    return {
      active: true,
      color: "#06d6f0",
      anim: `--led-max-opacity:${opacity};animation:led-cycle ${periodSec}s linear infinite;`,
    };
  }
  return { active: true, color, anim: "" };
}

/**
 * Render the interactive G502 SVG string.
 * @param {object} opts
 * @param {"hero"|"x"} opts.shape
 * @param {readonly number[]} opts.positions - model.positions (slot -> heroSlot)
 * @param {number|null} opts.selectedSlot - currently selected onboard button slot (0..10)
 * @param {number|null} opts.hoveredSlot - currently hovered onboard button slot
 * @param {Array} opts.bindings - current layer's 16 bindings
 * @param {boolean} opts.gshiftActive - whether editing G-Shift layer
 * @param {boolean} opts.hasRgb - whether 0x8070 lighting zones should be displayed
 * @param {Array} opts.leds - [zone0Effect, zone1Effect]
 * @param {number|null} opts.selectedZone - highlighted LED zone (0 or 1)
 */
export function renderMouseSvg({
  shape = "x",
  positions = HERO_POSITIONS,
  selectedSlot = null,
  hoveredSlot = null,
  bindings = [],
  gshiftActive = false,
  hasRgb = false,
  leds = [],
  selectedZone = null,
} = {}) {
  const isX = shape === "x";
  // Reverse lookup: heroSlot -> model's onboard slot index
  const heroToSlot = new Map();
  for (let slot = 0; slot < positions.length; slot++) {
    heroToSlot.set(positions[slot], slot);
  }

  const zone0 = hasRgb ? ledEffectCss(leds[0]) : { active: false };
  const zone1 = hasRgb ? ledEffectCss(leds[1]) : { active: false };

  const hotspotsSvg = HERO_HOTSPOTS.map((hs) => {
    const slot = heroToSlot.get(hs.heroSlot) ?? hs.heroSlot;
    const meta = HERO_BUTTONS[hs.heroSlot];
    const binding = bindings[slot];
    const isSelected = selectedSlot === slot;
    const isHovered = hoveredSlot === slot;
    const isGshiftKey = binding && binding.type === "special" && binding.fn === 0x0b;
    const isSniperKey = binding && binding.type === "special" && binding.fn === 0x07;

    const classes = [
      "mouse-hotspot",
      isSelected ? "is-selected" : "",
      isHovered ? "is-hovered" : "",
      isGshiftKey ? "is-gshift-btn" : "",
      isSniperKey ? "is-sniper-btn" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const titleText = `${meta.name}${binding ? " — " + binding.humanLabel() : ""}`;
    let badgeSvg = "";

    if (hs.callout) {
      const { x, y, anchorX, anchorY } = hs.callout;
      badgeSvg = `
        <line class="hotspot-leader" x1="${x + 22}" y1="${y}" x2="${anchorX}" y2="${anchorY}" />
        <circle class="hotspot-anchor" cx="${anchorX}" cy="${anchorY}" r="3" />
        <g class="hotspot-badge-pill">
          <rect x="${x - 24}" y="${y - 14}" width="46" height="28" rx="8" />
          <text x="${x - 1}" y="${y + 4}" text-anchor="middle">${escapeXml(meta.badge)}</text>
        </g>
      `;
    } else if (hs.badge) {
      const { x, y } = hs.badge;
      const isArrow = meta.badge.length === 1;
      badgeSvg = `
        <g class="hotspot-badge-dot">
          <circle cx="${x}" cy="${y}" r="${isArrow ? 11 : 13}" />
          <text x="${x}" y="${y + (isArrow ? 4 : 4)}" text-anchor="middle">${escapeXml(meta.badge)}</text>
        </g>
      `;
    }

    return `
      <g class="${classes}" data-slot="${slot}" data-hero-slot="${hs.heroSlot}" role="button" tabindex="0" aria-label="${escapeXml(titleText)}">
        <title>${escapeXml(titleText)}</title>
        <g class="hotspot-surface">${hs.shape}</g>
        ${badgeSvg}
      </g>
    `;
  }).join("\n");

  const rgbSvg = hasRgb
    ? `
      <!-- Zone 0: DPI Indicator Bars -->
      <g class="mouse-led-zone ${selectedZone === 0 ? "is-selected" : ""}" data-zone="0" role="button" tabindex="0" aria-label="Zone 0: DPI Lights">
        ${
          zone0.active
            ? `<ellipse cx="148" cy="348" rx="34" ry="50" fill="${zone0.color}" filter="url(#ledGlow)" style="${zone0.anim}" class="led-glow-halo" />`
            : ""
        }
        <g class="led-bars" style="${zone0.active ? zone0.anim : ""}">
          <polygon points="134,324 150,318 153,328 137,334" fill="${zone0.active ? zone0.color : "#1f2937"}" />
          <polygon points="138,342 154,336 157,346 141,352" fill="${zone0.active ? zone0.color : "#1f2937"}" />
          <polygon points="142,360 158,354 161,364 145,370" fill="${zone0.active ? zone0.color : "#1f2937"}" />
        </g>
        <rect class="led-hit" x="126" y="310" width="42" height="68" rx="8" fill="transparent" />
      </g>
      <!-- Zone 1: Palm G-Logo -->
      <g class="mouse-led-zone ${selectedZone === 1 ? "is-selected" : ""}" data-zone="1" role="button" tabindex="0" aria-label="Zone 1: G Logo">
        ${
          zone1.active
            ? `<circle cx="240" cy="434" r="54" fill="${zone1.color}" filter="url(#ledGlow)" style="${zone1.anim}" class="led-glow-halo" />`
            : ""
        }
        <path
          class="led-logo-g"
          d="M 255 415 A 25 25 0 1 0 264 440 L 244 440 L 244 432 L 273 432 L 273 443 A 33 33 0 1 1 259 406 Z"
          fill="${zone1.active ? zone1.color : "#233042"}"
          style="${zone1.active ? zone1.anim : ""}"
        />
        <circle class="led-hit" cx="240" cy="434" r="36" fill="transparent" />
      </g>
    `
    : `
      <!-- Subtle sculpted G502 X geometric emblem (non-RGB) -->
      <g opacity="0.28">
        <path d="M 253 417 A 22 22 0 1 0 260 438 L 244 438 L 244 431 L 269 431 L 269 440 A 29 29 0 1 1 257 409 Z" fill="#64748b" />
        <line x1="158" y1="316" x2="322" y2="316" stroke="#334155" stroke-width="1.5" stroke-dasharray="4 4" />
      </g>
    `;

  const cableStub = !isX
    ? `<path d="M 240 4 L 240 46" stroke="#1e293b" stroke-width="10" stroke-linecap="round" />
       <rect x="231" y="34" width="18" height="16" rx="4" fill="#0f172a" stroke="#334155" stroke-width="1.2" />`
    : `<rect x="228" y="42" width="24" height="7" rx="3" fill="#0b111b" stroke="#263345" stroke-width="1" />`;

  return `
    <svg class="mouse-svg ${gshiftActive ? "is-gshift-layer" : ""}" viewBox="0 0 420 595" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="shellGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${isX ? "#1a2332" : "#18202c"}" />
          <stop offset="55%" stop-color="#111722" />
          <stop offset="100%" stop-color="#0b0f17" />
        </linearGradient>
        <linearGradient id="palmGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#161f2e" />
          <stop offset="100%" stop-color="#0c111a" />
        </linearGradient>
        <linearGradient id="wheelGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#1e293b" />
          <stop offset="50%" stop-color="#475569" />
          <stop offset="100%" stop-color="#1e293b" />
        </linearGradient>
        <filter id="ledGlow" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
        <filter id="dropShadow" x="-15%" y="-10%" width="130%" height="125%">
          <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#000000" flood-opacity="0.55" />
        </filter>
      </defs>

      <!-- Subtle technical alignment grid behind mouse -->
      <g opacity="0.16" stroke="#38bdf8" stroke-width="0.6">
        <line x1="240" y1="22" x2="240" y2="575" stroke-dasharray="3 6" />
        <line x1="76" y1="305" x2="395" y2="305" stroke-dasharray="3 6" />
        <circle cx="240" cy="305" r="158" fill="none" stroke-dasharray="2 8" />
      </g>

      ${cableStub}

      <!-- Mouse Outer Chassis Silhouette (G502 sculpted ergonomic form with thumb wing) -->
      <g filter="url(#dropShadow)">
        <!-- Thumb rest wing -->
        <path
          d="M 114 238 C 82 260 66 298 70 356 C 74 405 92 442 118 468 L 154 452 L 136 250 Z"
          fill="#0d131d"
          stroke="#253247"
          stroke-width="1.6"
        />
        <!-- Main body contour -->
        <path
          d="M 146 86
             C 162 56 192 44 240 44
             C 288 44 322 58 342 98
             C 360 136 364 218 358 308
             C 352 400 342 486 308 534
             C 288 560 264 568 238 568
             C 208 568 180 554 158 522
             C 134 486 122 430 118 360
             C 114 294 114 216 120 154
             C 124 124 134 102 146 86 Z"
          fill="url(#shellGrad)"
          stroke="${gshiftActive ? "#a855f7" : "#2c3c54"}"
          stroke-width="2"
        />
        <!-- Palm / rear contour seam -->
        <path
          d="M 134 304 C 175 322 208 326 240 326 C 272 326 310 318 354 298
             C 348 398 336 482 304 528 C 285 552 263 558 238 558
             C 210 558 184 544 164 514 C 142 478 130 422 128 354 Z"
          fill="url(#palmGrad)"
          stroke="#1f2d42"
          stroke-width="1.2"
        />
        <!-- Center wheel well spine -->
        <rect x="218" y="86" width="44" height="218" rx="16" fill="#090d14" stroke="#223044" stroke-width="1.2" />
        <!-- Wheel ratchet grooves -->
        <rect x="226" y="108" width="28" height="82" rx="12" fill="url(#wheelGrad)" />
        <g stroke="#0f172a" stroke-width="1.5" opacity="0.65">
          <line x1="229" y1="120" x2="251" y2="120" />
          <line x1="229" y1="130" x2="251" y2="130" />
          <line x1="229" y1="140" x2="251" y2="140" />
          <line x1="229" y1="150" x2="251" y2="150" />
          <line x1="229" y1="160" x2="251" y2="160" />
          <line x1="229" y1="170" x2="251" y2="170" />
          <line x1="229" y1="180" x2="251" y2="180" />
        </g>
        <!-- Mechanical free-spin wheel mode latch (not programmable, shown visually) -->
        <rect x="230" y="210" width="20" height="28" rx="5" fill="#17202e" stroke="#2b3a4f" stroke-width="1" />
        <line x1="234" y1="224" x2="246" y2="224" stroke="#475569" stroke-width="1.4" />
      </g>

      ${rgbSvg}
      ${hotspotsSvg}

      <!-- Model / Layer Footer Tag inside SVG -->
      <text x="240" y="586" text-anchor="middle" fill="#64748b" font-size="10.5" font-family="ui-monospace, SFMono-Regular, monospace" letter-spacing="1.4">
        ${isX ? "G502 X CHASSIS · 11 BUTTONS" : "G502 HERO CHASSIS · 11 BUTTONS · DUAL RGB"}
      </text>
    </svg>
  `;
}
