/**
 * Tactile Web Audio synthesizer for G502 Hub Web.
 *
 * Generates ultra-short, dry, crisp mechanical micro-clicks and stepped vernier
 * rail ticks entirely via Web Audio API — zero audio files, zero network fetches,
 * sub-millisecond latency, soft loudness ceiling via gentle dynamics compression,
 * and subtle organic pitch/amplitude micro-variation on every hit.
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function jitter(rand, spread) {
  const r = typeof rand === "function" ? rand() : Math.random();
  return 1 + (r * 2 - 1) * spread;
}

/**
 * Pure acoustic parameter calculator for DPI rail & range slider ticks.
 * Pitch rises smoothly along `t` (0 = min DPI, 1 = max DPI), with extra
 * prominence and a crisp micro-detent echo on factory ROM default stops (tier 4).
 */
export function computeRailTickParams({ t = 0.5, tier = 0, mode = "drag", rand = Math.random } = {}) {
  const normT = clamp(Number.isFinite(t) ? t : 0.5, 0, 1);
  const safeTier = clamp(Math.round(Number.isFinite(tier) ? tier : 0), 0, 4);

  if (mode === "grab") {
    const pitch = (0.9 + normT * 0.35) * jitter(rand, 0.035);
    return {
      mode,
      pitch,
      noiseFreq: 3900 * pitch,
      noiseQ: 3.0,
      noiseGain: 0.095,
      noiseDecay: 0.0045,
      bodyType: "triangle",
      bodyStartHz: 920 * pitch,
      bodyEndHz: 1420 * pitch,
      bodyGain: 0.044,
      bodyDur: 0.0055,
      detentEcho: null,
    };
  }

  if (mode === "release") {
    const pitch = (0.88 + normT * 0.32) * jitter(rand, 0.035);
    return {
      mode,
      pitch,
      noiseFreq: 2900 * pitch,
      noiseQ: 2.6,
      noiseGain: 0.085,
      noiseDecay: 0.0055,
      bodyType: "triangle",
      bodyStartHz: 1060 * pitch,
      bodyEndHz: 560 * pitch,
      bodyGain: 0.044,
      bodyDur: 0.0065,
      detentEcho: null,
    };
  }

  if (mode === "hover") {
    const pitch = (0.82 + normT * 0.68) * jitter(rand, 0.03);
    const tierMul = safeTier >= 4 ? 1.28 : safeTier === 3 ? 1.15 : 1.0;
    return {
      mode,
      pitch,
      noiseFreq: 4650 * pitch,
      noiseQ: 4.2,
      noiseGain: 0.042 * tierMul,
      noiseDecay: 0.0032,
      bodyType: "sine",
      bodyStartHz: 1820 * pitch,
      bodyEndHz: 1040 * pitch,
      bodyGain: 0.015 * tierMul,
      bodyDur: 0.0036,
      detentEcho: null,
    };
  }

  // Default: "drag" stepped rail tick
  const pitch = (0.78 + normT * 0.72) * jitter(rand, 0.035);
  const gainMul = safeTier >= 4 ? 1.28 : safeTier === 3 ? 1.14 : 0.92 + safeTier * 0.05;
  const noiseQ = safeTier >= 4 ? 2.9 : safeTier === 3 ? 3.1 : 3.5;

  return {
    mode: "drag",
    pitch,
    noiseFreq: 3400 * pitch,
    noiseQ,
    noiseGain: 0.135 * gainMul,
    noiseDecay: safeTier >= 3 ? 0.0058 : 0.0048,
    bodyType: "triangle",
    bodyStartHz: 1340 * pitch,
    bodyEndHz: 520 * pitch,
    bodyGain: 0.064 * gainMul,
    bodyDur: 0.0065,
    detentEcho:
      safeTier >= 4
        ? {
            delaySec: 0.0028,
            noiseFreq: 4950 * pitch,
            noiseQ: 4.1,
            noiseGain: 0.056,
            noiseDecay: 0.004,
            bodyStartHz: 2120 * pitch,
            bodyEndHz: 1180 * pitch,
            bodyGain: 0.03,
            bodyDur: 0.0048,
          }
        : null,
  };
}

/**
 * Pure acoustic parameter calculator for UI buttons, switches, and steppers.
 */
export function computeButtonClickParams(kind = "default", { rand = Math.random } = {}) {
  const pitch = jitter(rand, 0.055);
  const vol = jitter(rand, 0.07);

  switch (kind) {
    case "primary":
      return {
        kind,
        pitch,
        noiseFreq: 3050 * pitch,
        noiseQ: 2.3,
        noiseGain: 0.145 * vol,
        noiseDecay: 0.0064,
        bodyType: "triangle",
        bodyStartHz: 960 * pitch,
        bodyEndHz: 370 * pitch,
        bodyGain: 0.072 * vol,
        bodyDur: 0.0088,
        rebound: {
          delaySec: 0.009,
          noiseFreq: 4550 * pitch,
          noiseQ: 3.4,
          noiseGain: 0.04 * vol,
          noiseDecay: 0.0038,
        },
      };

    case "toggleOn":
      return {
        kind,
        pitch,
        noiseFreq: 4050 * pitch,
        noiseQ: 2.9,
        noiseGain: 0.12 * vol,
        noiseDecay: 0.0048,
        bodyType: "triangle",
        bodyStartHz: 780 * pitch,
        bodyEndHz: 1480 * pitch,
        bodyGain: 0.054 * vol,
        bodyDur: 0.007,
        rebound: null,
      };

    case "toggleOff":
      return {
        kind,
        pitch,
        noiseFreq: 2700 * pitch,
        noiseQ: 2.5,
        noiseGain: 0.102 * vol,
        noiseDecay: 0.0054,
        bodyType: "triangle",
        bodyStartHz: 1140 * pitch,
        bodyEndHz: 510 * pitch,
        bodyGain: 0.05 * vol,
        bodyDur: 0.0078,
        rebound: null,
      };

    case "stepUp":
      return {
        kind,
        pitch,
        noiseFreq: 4250 * pitch,
        noiseQ: 3.3,
        noiseGain: 0.108 * vol,
        noiseDecay: 0.0042,
        bodyType: "triangle",
        bodyStartHz: 1280 * pitch,
        bodyEndHz: 780 * pitch,
        bodyGain: 0.046 * vol,
        bodyDur: 0.0055,
        rebound: null,
      };

    case "stepDown":
      return {
        kind,
        pitch,
        noiseFreq: 3000 * pitch,
        noiseQ: 3.1,
        noiseGain: 0.108 * vol,
        noiseDecay: 0.0048,
        bodyType: "triangle",
        bodyStartHz: 920 * pitch,
        bodyEndHz: 480 * pitch,
        bodyGain: 0.046 * vol,
        bodyDur: 0.006,
        rebound: null,
      };

    case "subtle":
      return {
        kind,
        pitch,
        noiseFreq: 3880 * pitch,
        noiseQ: 3.2,
        noiseGain: 0.09 * vol,
        noiseDecay: 0.0042,
        bodyType: "triangle",
        bodyStartHz: 1220 * pitch,
        bodyEndHz: 660 * pitch,
        bodyGain: 0.036 * vol,
        bodyDur: 0.0054,
        rebound: null,
      };

    default:
      return {
        kind: "default",
        pitch,
        noiseFreq: 3420 * pitch,
        noiseQ: 2.6,
        noiseGain: 0.125 * vol,
        noiseDecay: 0.0054,
        bodyType: "triangle",
        bodyStartHz: 1120 * pitch,
        bodyEndHz: 430 * pitch,
        bodyGain: 0.058 * vol,
        bodyDur: 0.0074,
        rebound: null,
      };
  }
}

/**
 * Pure acoustic parameter calculator for device connect / disconnect chimes.
 * Connect: airy ascending fifth + octave (D5 -> A5 -> D6).
 * Disconnect: muted descending fifth power-down pulse (E5 -> A4) for the delayed offline warning banner.
 */
export function computeChimeParams(kind = "connect") {
  if (kind === "disconnect") {
    return {
      kind: "disconnect",
      filterHz: 2200,
      notes: [
        {
          delaySec: 0,
          type: "sine",
          startHz: 659.25,
          endHz: 652.0,
          gain: 0.072,
          attackSec: 0.006,
          durSec: 0.17,
          overtone: { type: "triangle", mul: 0.5, gain: 0.018 },
        },
        {
          delaySec: 0.115,
          type: "sine",
          startHz: 440.0,
          endHz: 428.0,
          gain: 0.082,
          attackSec: 0.008,
          durSec: 0.29,
          overtone: { type: "triangle", mul: 0.5, gain: 0.022 },
        },
      ],
    };
  }

  return {
    kind: "connect",
    filterHz: 3800,
    notes: [
      {
        delaySec: 0,
        type: "sine",
        startHz: 587.33,
        endHz: 587.33,
        gain: 0.08,
        attackSec: 0.004,
        durSec: 0.19,
        overtone: { type: "sine", mul: 2, gain: 0.02 },
      },
      {
        delaySec: 0.068,
        type: "sine",
        startHz: 880.0,
        endHz: 880.0,
        gain: 0.09,
        attackSec: 0.004,
        durSec: 0.22,
        overtone: { type: "sine", mul: 2, gain: 0.022 },
      },
      {
        delaySec: 0.136,
        type: "sine",
        startHz: 1174.66,
        endHz: 1174.66,
        gain: 0.072,
        attackSec: 0.005,
        durSec: 0.32,
        overtone: { type: "triangle", mul: 2, gain: 0.014 },
      },
    ],
  };
}

/**
 * Create a self-contained Web Audio tactile sound engine.
 */
export function createSoundEngine({
  enabled = true,
  hapticsEnabled = true,
  connectionEnabled = true,
  AudioContextCtor = null,
  now = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  rand = Math.random,
  masterVolume = 0.85,
} = {}) {
  let isEnabled = Boolean(enabled);
  let isHapticsEnabled = Boolean(hapticsEnabled);
  let isConnectionEnabled = Boolean(connectionEnabled);
  let ctx = null;
  let bus = null;
  let noiseBuffer = null;
  let lastRailDragAt = -Infinity;
  let lastRailHoverAt = -Infinity;
  let lastButtonAt = -Infinity;
  let lastChimeAt = -Infinity;

  const resolveAudioContextCtor = () => {
    if (AudioContextCtor) return AudioContextCtor;
    if (typeof globalThis === "undefined") return null;
    return globalThis.AudioContext || globalThis.webkitAudioContext || null;
  };

  const ensureContext = ({ allowCreate = true } = {}) => {
    if (!ctx) {
      if (!allowCreate) return null;
      const Ctor = resolveAudioContextCtor();
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
        const masterGain = ctx.createGain();
        masterGain.gain.value = masterVolume;

        if (typeof ctx.createDynamicsCompressor === "function") {
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -8;
          comp.knee.value = 12;
          comp.ratio.value = 4;
          comp.attack.value = 0.001;
          comp.release.value = 0.04;
          masterGain.connect(comp);
          comp.connect(ctx.destination);
        } else {
          masterGain.connect(ctx.destination);
        }
        bus = masterGain;

        // Pre-bake 64 ms of tapered white noise so rapid rail ticks allocate zero buffers
        const sampleRate = ctx.sampleRate || 48000;
        const length = Math.max(256, Math.ceil(sampleRate * 0.064));
        const buf = ctx.createBuffer(1, length, sampleRate);
        const data = buf.getChannelData(0);
        const fadeSamples = Math.min(24, Math.floor(length / 8));
        for (let i = 0; i < length; i++) {
          let s = (rand() * 2 - 1);
          if (i < fadeSamples) s *= i / fadeSamples;
          else if (i > length - fadeSamples) s *= (length - i) / fadeSamples;
          data[i] = s;
        }
        noiseBuffer = buf;
      } catch {
        ctx = null;
        bus = null;
        noiseBuffer = null;
        return null;
      }
    }

    if (ctx.state === "suspended") {
      if (!allowCreate) return null;
      try {
        const res = ctx.resume();
        if (res && typeof res.catch === "function") res.catch(() => {});
      } catch {
        // ignore autoplay rejections
      }
    }
    return ctx;
  };

  const scheduleNoiseBurst = (audioCtx, t0, { freq, q, gain, decay }) => {
    if (!noiseBuffer || !bus) return;
    const nyquist = (audioCtx.sampleRate || 48000) * 0.45;
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;

    const filter = audioCtx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(clamp(freq, 400, nyquist), t0);
    filter.Q.setValueAtTime(q, t0);

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.0007);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);

    src.connect(filter);
    filter.connect(g);
    g.connect(bus);

    const maxOffset = Math.max(0, noiseBuffer.duration - decay - 0.006);
    const offset = maxOffset > 0 ? rand() * maxOffset : 0;
    src.start(t0, offset, decay + 0.004);
    src.stop(t0 + decay + 0.005);
  };

  const scheduleBodyImpulse = (audioCtx, t0, { type, startHz, endHz, gain, dur }) => {
    if (!bus) return;
    const nyquist = (audioCtx.sampleRate || 48000) * 0.45;
    const osc = audioCtx.createOscillator();
    osc.type = type || "triangle";
    osc.frequency.setValueAtTime(clamp(startHz, 120, nyquist), t0);
    osc.frequency.exponentialRampToValueAtTime(clamp(endHz, 100, nyquist), t0 + dur);

    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(240, t0);

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.0008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(hp);
    hp.connect(g);
    g.connect(bus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.004);
  };

  const unlock = () => {
    if (!isEnabled || (!isHapticsEnabled && !isConnectionEnabled)) return false;
    return Boolean(ensureContext({ allowCreate: true }));
  };

  const playRailTick = ({ t = 0.5, tier = 0, mode = "drag" } = {}) => {
    if (!isEnabled || !isHapticsEnabled) return false;

    const ts = now();
    if (mode === "hover") {
      if (ts - lastRailHoverAt < 26) return false;
      // Never create/resume AudioContext from passive hover (avoids browser autoplay warnings)
      const audioCtx = ensureContext({ allowCreate: false });
      if (!audioCtx || audioCtx.state !== "running") return false;
      lastRailHoverAt = ts;

      const p = computeRailTickParams({ t, tier, mode: "hover", rand });
      const t0 = audioCtx.currentTime;
      scheduleNoiseBurst(audioCtx, t0, { freq: p.noiseFreq, q: p.noiseQ, gain: p.noiseGain, decay: p.noiseDecay });
      scheduleBodyImpulse(audioCtx, t0, {
        type: p.bodyType,
        startHz: p.bodyStartHz,
        endHz: p.bodyEndHz,
        gain: p.bodyGain,
        dur: p.bodyDur,
      });
      return true;
    }

    if (mode === "drag") {
      const minGap = tier >= 4 ? 10 : 18;
      if (ts - lastRailDragAt < minGap) return false;
      lastRailDragAt = ts;
    }

    const audioCtx = ensureContext({ allowCreate: true });
    if (!audioCtx) return false;

    const p = computeRailTickParams({ t, tier, mode, rand });
    const t0 = audioCtx.currentTime;
    scheduleNoiseBurst(audioCtx, t0, { freq: p.noiseFreq, q: p.noiseQ, gain: p.noiseGain, decay: p.noiseDecay });
    scheduleBodyImpulse(audioCtx, t0, {
      type: p.bodyType,
      startHz: p.bodyStartHz,
      endHz: p.bodyEndHz,
      gain: p.bodyGain,
      dur: p.bodyDur,
    });

    if (p.detentEcho) {
      const t1 = t0 + p.detentEcho.delaySec;
      scheduleNoiseBurst(audioCtx, t1, {
        freq: p.detentEcho.noiseFreq,
        q: p.detentEcho.noiseQ,
        gain: p.detentEcho.noiseGain,
        decay: p.detentEcho.noiseDecay,
      });
      scheduleBodyImpulse(audioCtx, t1, {
        type: "sine",
        startHz: p.detentEcho.bodyStartHz,
        endHz: p.detentEcho.bodyEndHz,
        gain: p.detentEcho.bodyGain,
        dur: p.detentEcho.bodyDur,
      });
    }
    return true;
  };

  const playButtonClick = (kind = "default", { force = false } = {}) => {
    if ((!isEnabled || !isHapticsEnabled) && !force) return false;
    const ts = now();
    if (!force && ts - lastButtonAt < 22) return false;
    lastButtonAt = ts;

    const audioCtx = ensureContext({ allowCreate: true });
    if (!audioCtx) return false;

    const p = computeButtonClickParams(kind, { rand });
    const t0 = audioCtx.currentTime;
    scheduleNoiseBurst(audioCtx, t0, { freq: p.noiseFreq, q: p.noiseQ, gain: p.noiseGain, decay: p.noiseDecay });
    scheduleBodyImpulse(audioCtx, t0, {
      type: p.bodyType,
      startHz: p.bodyStartHz,
      endHz: p.bodyEndHz,
      gain: p.bodyGain,
      dur: p.bodyDur,
    });
    if (p.rebound) {
      scheduleNoiseBurst(audioCtx, t0 + p.rebound.delaySec, {
        freq: p.rebound.noiseFreq,
        q: p.rebound.noiseQ,
        gain: p.rebound.noiseGain,
        decay: p.rebound.noiseDecay,
      });
    }
    return true;
  };

  const scheduleChimeSequence = (audioCtx, params) => {
    if (!bus) return;
    const nyquist = (audioCtx.sampleRate || 48000) * 0.45;
    const tBase = audioCtx.currentTime;

    const lp = audioCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(clamp(params.filterHz ?? 3600, 600, nyquist), tBase);
    lp.Q.setValueAtTime(0.7, tBase);
    lp.connect(bus);

    const schedulePartial = (t0, { type, startHz, endHz, gain, attackSec, durSec }) => {
      const osc = audioCtx.createOscillator();
      osc.type = type || "sine";
      osc.frequency.setValueAtTime(clamp(startHz, 80, nyquist), t0);
      if (endHz && Math.abs(endHz - startHz) > 0.1) {
        osc.frequency.exponentialRampToValueAtTime(clamp(endHz, 80, nyquist), t0 + durSec);
      }

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t0 + attackSec);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);

      osc.connect(g);
      g.connect(lp);
      osc.start(t0);
      osc.stop(t0 + durSec + 0.01);
    };

    for (const note of params.notes) {
      const t0 = tBase + note.delaySec;
      schedulePartial(t0, note);
      if (note.overtone) {
        schedulePartial(t0, {
          type: note.overtone.type,
          startHz: note.startHz * note.overtone.mul,
          endHz: (note.endHz ?? note.startHz) * note.overtone.mul,
          gain: note.overtone.gain,
          attackSec: note.attackSec,
          durSec: note.durSec * 0.85,
        });
      }
    }
  };

  const playChime = (kind = "connect", { force = false } = {}) => {
    if ((!isEnabled || !isConnectionEnabled) && !force) return false;
    const ts = now();
    if (!force && ts - lastChimeAt < 250) return false;

    const audioCtx = ensureContext({ allowCreate: true });
    if (!audioCtx) return false;

    const params = computeChimeParams(kind);
    if (audioCtx.state === "running") {
      lastChimeAt = ts;
      scheduleChimeSequence(audioCtx, params);
      return true;
    }

    // If AudioContext is waking up from a recent gesture, allow a short 350 ms window
    // so auto-connect chimes never fire unexpectedly minutes later on an unrelated click.
    if (typeof audioCtx.resume === "function") {
      try {
        const p = audioCtx.resume();
        if (p && typeof p.then === "function") {
          p.then(() => {
            if (((!isEnabled || !isConnectionEnabled) && !force) || audioCtx.state !== "running") return;
            if (now() - ts > 350) return;
            lastChimeAt = now();
            scheduleChimeSequence(audioCtx, params);
          }).catch(() => {});
        }
      } catch {
        // ignore autoplay restrictions
      }
    }
    return false;
  };

  return {
    get enabled() {
      return isEnabled;
    },
    setEnabled(next) {
      isEnabled = Boolean(next);
    },
    get hapticsEnabled() {
      return isHapticsEnabled;
    },
    setHapticsEnabled(next) {
      isHapticsEnabled = Boolean(next);
    },
    get connectionEnabled() {
      return isConnectionEnabled;
    },
    setConnectionEnabled(next) {
      isConnectionEnabled = Boolean(next);
    },
    unlock,
    playRailTick,
    playButtonClick,
    playChime,
  };
}
