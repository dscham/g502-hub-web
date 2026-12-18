/**
 * Interactive top-down mouse visualizer using Logitech's official product photos
 * loaded directly from resource.logitechg.com (matching desktop g502-hub's photo.py),
 * with pixel-calibrated SVG button hotspots, leader-line thumb badges, and RGB LED overlays.
 *
 * Photo coordinates live in the exact cropped canvas space of g502-hub (`photo.py`):
 *   - HERO chassis (`618 x 1110`): G502 HERO, LIGHTSPEED, Proteus Spectrum, Proteus Core
 *   - X chassis    (`633 x 1110`): G502 X LIGHTSPEED, G502 X, G502 X PLUS
 *   - ViewBox: `-190 -10 990 1130` (room on left for thumb callouts & both sides for LED callouts)
 */

import { HERO_BUTTONS, HERO_POSITIONS } from "./constants.js";

export const MOUSE_PHOTOS = Object.freeze({
  hero: Object.freeze({
    url:
      "https://resource.logitechg.com/c_crop,x_730,y_130,w_1030,h_1850/c_scale,w_618/f_png,q_auto/" +
      "content/dam/gaming/en/non-braid/hyjal-g502-hero/2025/g502-hero-mouse-top-angle-gallery-1.png",
    width: 618,
    height: 1110,
    viewBox: "-190 -10 990 1130",
    halo: { cx: 300, cy: 560, r: 580 },
    leds: [
      {
        zone: 0,
        label: "DPI LIGHTS",
        hit: `<rect class="led-hit" x="110" y="527" width="45" height="120" rx="12" fill="transparent" />`,
        cx: 132,
        cy: 586,
        rx: 42,
        ry: 78,
        strip: { rx: 18, ry: 54, rotate: -10 },
        anchor: [110, 586],
        end: [-168, 586],
      },
      {
        zone: 1,
        label: "LOGO",
        hit: `<circle class="led-hit" cx="251" cy="754" r="56" fill="transparent" />`,
        cx: 251,
        cy: 754,
        rx: 108,
        ry: 108,
        anchor: [308, 754],
        end: [770, 754],
      },
    ],
    // Larger primary surfaces first so smaller buttons paint & hit-test ON TOP in SVG
    hotspots: [
      {
        heroSlot: 0,
        shape: `<polygon points="168,163 298,88 300,505 232,540 166,520 160,400" />`,
        badge: { x: 232, y: 300 },
      },
      {
        heroSlot: 1,
        shape: `<polygon points="402,88 522,150 562,250 575,400 565,515 470,560 402,505" />`,
        badge: { x: 482, y: 300 },
      },
      {
        heroSlot: 7,
        shape: `<polygon points="108,258 162,246 165,330 102,338" />`,
        badge: { x: 136, y: 294 },
      },
      {
        heroSlot: 6,
        shape: `<polygon points="100,342 165,334 163,402 94,396" />`,
        badge: { x: 132, y: 368 },
      },
      {
        heroSlot: 2,
        shape: `<rect x="318" y="236" width="68" height="166" rx="22" />`,
        badge: { x: 352, y: 318 },
      },
      {
        heroSlot: 8,
        shape: `<rect x="336" y="520" width="54" height="58" rx="8" />`,
        badge: { x: 363, y: 548 },
      },
      {
        heroSlot: 10,
        shape: `<circle cx="276" cy="322" r="24" />`,
        badge: { x: 276, y: 322 },
      },
      {
        heroSlot: 9,
        shape: `<circle cx="432" cy="322" r="24" />`,
        badge: { x: 432, y: 322 },
      },
      {
        heroSlot: 5,
        shape: `<polygon points="82,398 95,392 101,437 86,444" />`,
        callout: { x: -75, y: 400, anchorX: 91, anchorY: 418 },
      },
      {
        heroSlot: 4,
        shape: `<polygon points="79,446 96,436 109,600 99,613 85,603" />`,
        callout: { x: -75, y: 520, anchorX: 93, anchorY: 525 },
      },
      {
        heroSlot: 3,
        shape: `<polygon points="100,628 114,620 140,700 151,772 141,778 124,712" />`,
        callout: { x: -75, y: 690, anchorX: 124, anchorY: 695 },
      },
    ],
  }),

  x: Object.freeze({
    url:
      "https://resource.logitechg.com/c_crop,x_725,y_140,w_1055,h_1850/c_scale,w_633/f_png,q_auto/" +
      "content/dam/gaming/en/products/g502x-lightspeed/gallery/g502-x-lightspeed-mouse-top-angle-black-gallery-1.png",
    width: 633,
    height: 1110,
    viewBox: "-190 -10 990 1130",
    halo: { cx: 310, cy: 560, r: 580 },
    // Calibrated Y/arch LIGHTSYNC 8-LED strip seam on G502 X PLUS
    leds: [
      {
        zone: 0,
        label: "8-LED STRIP",
        isStrip8071: true,
        path: "M 122 606 L 314 558 Q 366 608 422 565 L 584 514",
        hit: `<path class="led-hit" d="M 122 606 L 314 558 Q 366 608 422 565 L 584 514" fill="none" stroke="transparent" stroke-width="34" stroke-linecap="round" stroke-linejoin="round" />`,
        anchor: [584, 514],
        end: [794, 514],
      },
    ],
    hotspots: [
      {
        heroSlot: 0,
        shape: `<polygon points="178,98 300,58 316,60 316,558 128,602 122,515 140,400 156,288 176,100" />`,
        badge: { x: 240, y: 330 },
      },
      {
        heroSlot: 1,
        shape: `<polygon points="416,45 470,60 540,120 578,220 598,360 596,470 588,515 424,566 416,500" />`,
        badge: { x: 500, y: 330 },
      },
      {
        heroSlot: 7,
        shape: `<polygon points="140,105 176,100 158,272 112,276" />`,
        badge: { x: 146, y: 196 },
      },
      {
        heroSlot: 6,
        shape: `<polygon points="102,300 152,288 140,400 122,515 80,458 84,380" />`,
        badge: { x: 116, y: 400 },
      },
      {
        heroSlot: 2,
        shape: `<rect x="322" y="207" width="78" height="170" rx="22" />`,
        badge: { x: 361, y: 292 },
      },
      {
        heroSlot: 8,
        shape: `<rect x="340" y="495" width="46" height="57" rx="8" />`,
        badge: { x: 363, y: 523 },
      },
      {
        heroSlot: 10,
        shape: `<circle cx="288" cy="296" r="24" />`,
        badge: { x: 288, y: 296 },
      },
      {
        heroSlot: 9,
        shape: `<circle cx="437" cy="296" r="24" />`,
        badge: { x: 437, y: 296 },
      },
      {
        heroSlot: 5,
        shape: `<polygon points="16,498 40,482 56,540 26,560" />`,
        callout: { x: -75, y: 450, anchorX: 36, anchorY: 515 },
      },
      {
        heroSlot: 4,
        shape: `<polygon points="58,478 78,470 104,598 90,606" />`,
        callout: { x: -75, y: 570, anchorX: 82, anchorY: 540 },
      },
      {
        heroSlot: 3,
        shape: `<polygon points="94,606 108,600 154,790 140,798" />`,
        callout: { x: -75, y: 700, anchorX: 124, anchorY: 700 },
      },
    ],
  }),
});

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function ledEffectCss(effect, uid = "") {
  if (!effect || effect.effect === 0x00) {
    return { active: false, color: "#1e293b", stroke: "#1e293b", anim: "" };
  }
  const color = effect.hexColor || "#06d6f0";
  const periodSec = Math.max(1, (effect.periodMs || 8000) / 1000).toFixed(2);
  const opacity = Math.max(0.22, (effect.brightness ?? 100) / 100).toFixed(2);
  if (effect.effect === 0x01) {
    return { active: true, color, stroke: color, anim: `opacity:${opacity};` };
  }
  if (effect.effect === 0x0a) {
    return {
      active: true,
      color,
      stroke: color,
      anim: `--led-max-opacity:${opacity};animation:led-breathe ${periodSec}s ease-in-out infinite;`,
    };
  }
  if (effect.effect === 0x03) {
    return {
      active: true,
      color: "#06d6f0",
      stroke: "#06d6f0",
      anim: `--led-max-opacity:${opacity};animation:led-cycle ${periodSec}s linear infinite;`,
    };
  }
  if (effect.effect === 0x04) {
    const rev = effect.direction === 0x06;
    const waveSec = Math.max(1.2, (effect.periodMs || 5000) / 1000).toFixed(2);
    return {
      active: true,
      color: "#06d6f0",
      stroke: `url(#stripWave-${uid})`,
      anim: `--led-max-opacity:${opacity};animation:${rev ? "led-cycle-rev" : "led-cycle"} ${waveSec}s linear infinite;`,
    };
  }
  if (effect.effect === 0x0f || effect.effect === 0x10) {
    const rate = effect.effect === 0x10 ? 4.5 : Math.max(1.6, ((effect.periodMs || 32) / 32) * 2.4);
    return {
      active: true,
      color: "#06d6f0",
      stroke: `url(#stripPulsar-${uid})`,
      anim: `--led-max-opacity:${opacity};animation:led-breathe ${rate.toFixed(2)}s ease-in-out infinite;`,
    };
  }
  if (effect.effect === 0x0c) {
    return {
      active: true,
      color: "#ec4899",
      stroke: `url(#stripWave-${uid})`,
      anim: `opacity:${opacity};`,
    };
  }
  return { active: true, color, stroke: color, anim: "" };
}

/**
 * Render the interactive G502 photo + calibrated SVG overlay.
 *
 * @param {object} opts
 * @param {"hero"|"x"} opts.shape
 * @param {"assign"|"light"|"plain"} opts.mode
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
  mode = "assign",
  positions = HERO_POSITIONS,
  selectedSlot = null,
  hoveredSlot = null,
  bindings = [],
  gshiftActive = false,
  hasRgb = false,
  leds = [],
  selectedZone = null,
} = {}) {
  const photo = MOUSE_PHOTOS[shape] ?? MOUSE_PHOTOS.hero;
  const uid = `${shape}-${mode}`;
  const heroToSlot = new Map();
  for (let slot = 0; slot < positions.length; slot++) {
    heroToSlot.set(positions[slot], slot);
  }

  const showLeds = hasRgb && photo.leds.length > 0;
  const zoneStates = showLeds ? photo.leds.map((z) => ledEffectCss(leds[z.zone], uid)) : [];

  // RGB glow overlays (shown subtly on Assign/Plain, prominently + clickable + callouts on Light)
  const ledsSvg = showLeds
    ? photo.leds
        .map((z, idx) => {
          const st = zoneStates[idx];
          const isSelected = mode === "light" && (selectedZone === null || selectedZone === z.zone);
          const glowEl = st.active
            ? z.isStrip8071
              ? `
              <g class="led-glow-group" style="${st.anim}">
                <path d="${z.path}" fill="none" stroke="${st.stroke}" stroke-width="38" stroke-linecap="round" stroke-linejoin="round" filter="url(#ledGlow-${uid})" opacity="0.72" />
                <path d="${z.path}" fill="none" stroke="${st.stroke}" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" filter="url(#ledSoft-${uid})" opacity="0.92" />
                <path d="${z.path}" fill="none" stroke="${st.stroke}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" opacity="0.95" />
              </g>
            `
              : `
              <g class="led-glow-group" style="${st.anim}">
                <ellipse cx="${z.cx}" cy="${z.cy}" rx="${z.rx}" ry="${z.ry}" fill="${st.color}" filter="url(#ledGlow-${uid})" opacity="0.72" />
                ${
                  z.strip
                    ? `<ellipse cx="${z.cx}" cy="${z.cy}" rx="${z.strip.rx}" ry="${z.strip.ry}" transform="rotate(${z.strip.rotate} ${z.cx} ${z.cy})" fill="${st.color}" filter="url(#ledSoft-${uid})" opacity="0.68" />`
                    : `<circle cx="${z.cx}" cy="${z.cy}" r="42" fill="${st.color}" filter="url(#ledSoft-${uid})" opacity="0.58" />`
                }
              </g>
            `
            : "";

          const calloutEl =
            mode === "light"
              ? (() => {
                  const [ax, ay] = z.anchor;
                  const [ex, ey] = z.end;
                  const outwardRight = ex > ax;
                  const textX = outwardRight ? ex : ex;
                  const anchorAttr = outwardRight ? "end" : "start";
                  return `
                    <g class="led-callout ${isSelected ? "is-selected" : ""}">
                      <line x1="${ax}" y1="${ay}" x2="${ex}" y2="${ey}" />
                      <circle cx="${ax}" cy="${ay}" r="6" />
                      <text x="${textX}" y="${ey - 16}" text-anchor="${anchorAttr}">${escapeXml(z.label)}</text>
                    </g>
                  `;
                })()
              : "";

          if (mode === "light") {
            return `
              <g class="mouse-led-zone ${selectedZone === z.zone ? "is-selected" : ""}" data-zone="${z.zone}" role="button" tabindex="0" aria-label="Zone ${z.zone}: ${escapeXml(z.label)}">
                ${glowEl}
                ${z.hit}
                ${calloutEl}
              </g>
            `;
          }
          return `<g pointer-events="none">${glowEl}</g>`;
        })
        .join("\n")
    : "";

  // Interactive button hotspots & calibrated badges (Assignments mode)
  const hotspotsSvg =
    mode === "assign"
      ? photo.hotspots
          .map((hs) => {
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
                <line class="hotspot-leader" x1="${x + 42}" y1="${y}" x2="${anchorX}" y2="${anchorY}" />
                <rect class="hotspot-anchor" x="${anchorX - 5}" y="${anchorY - 5}" width="10" height="10" transform="rotate(45 ${anchorX} ${anchorY})" />
                <g class="hotspot-badge-pill">
                  <rect x="${x - 42}" y="${y - 22}" width="84" height="44" rx="0" />
                  <text x="${x}" y="${y + 7}" text-anchor="middle">${escapeXml(meta.badge)}</text>
                </g>
              `;
            } else if (hs.badge) {
              const { x, y } = hs.badge;
              const isArrow = meta.badge.length === 1;
              const size = isArrow ? 40 : 48;
              const half = size / 2;
              badgeSvg = `
                <g class="hotspot-badge-dot ${isArrow ? "is-arrow" : ""}">
                  <rect x="${x - half}" y="${y - half}" width="${size}" height="${size}" rx="0" />
                  <text x="${x}" y="${y + (isArrow ? 9 : 7)}" text-anchor="middle">${escapeXml(meta.badge)}</text>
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
          })
          .join("\n")
      : "";

  const viewBox =
    mode === "plain"
      ? `-40 -10 ${photo.width + 80} ${photo.height + 20}`
      : mode === "assign"
      ? `-145 -10 ${photo.width + 185} ${photo.height + 20}`
      : photo.viewBox;

  return `
    <svg class="mouse-svg is-photo ${gshiftActive ? "is-gshift-layer" : ""}" viewBox="${viewBox}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="mouseHalo-${uid}" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="${gshiftActive ? "#7c3aed" : "#0ea5e9"}" stop-opacity="0.22" />
          <stop offset="55%" stop-color="#0f172a" stop-opacity="0.14" />
          <stop offset="100%" stop-color="#0f172a" stop-opacity="0" />
        </radialGradient>
        <linearGradient id="stripWave-${uid}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#ff0080" />
          <stop offset="25%" stop-color="#ffaa00" />
          <stop offset="50%" stop-color="#22c55e" />
          <stop offset="75%" stop-color="#06d6f0" />
          <stop offset="100%" stop-color="#a855f7" />
        </linearGradient>
        <linearGradient id="stripPulsar-${uid}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#ff0081" />
          <stop offset="50%" stop-color="#7c3aed" />
          <stop offset="100%" stop-color="#06d6f0" />
        </linearGradient>
        <filter id="ledGlow-${uid}" x="-90%" y="-90%" width="280%" height="280%">
          <feGaussianBlur stdDeviation="28" />
        </filter>
        <filter id="ledSoft-${uid}" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="12" />
        </filter>
      </defs>

      <!-- Soft ambient studio halo & faint optical calibration axes behind Logitech product photo -->
      <circle cx="${photo.halo.cx}" cy="${photo.halo.cy}" r="${photo.halo.r}" fill="url(#mouseHalo-${uid})" />
      ${
        mode !== "plain"
          ? `
            <g class="specimen-reticle" pointer-events="none" opacity="0.22">
              <line x1="${photo.halo.cx}" y1="0" x2="${photo.halo.cx}" y2="${photo.height}" stroke="#64748b" stroke-width="1.5" stroke-dasharray="6 10" />
              <line x1="0" y1="${photo.halo.cy}" x2="${photo.width}" y2="${photo.halo.cy}" stroke="#64748b" stroke-width="1.5" stroke-dasharray="6 10" />
            </g>
          `
          : ""
      }

      <!-- Real top-down Logitech product photo (loaded directly from resource.logitechg.com) -->
      <image
        class="mouse-photo-img"
        href="${photo.url}"
        x="0"
        y="0"
        width="${photo.width}"
        height="${photo.height}"
        preserveAspectRatio="none"
      />

      ${ledsSvg}
      ${hotspotsSvg}
    </svg>
  `;
}
