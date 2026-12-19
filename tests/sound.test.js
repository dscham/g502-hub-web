import test from "node:test";
import assert from "node:assert/strict";

import {
  computeButtonClickParams,
  computeChimeParams,
  computeRailTickParams,
  createSoundEngine,
} from "../src/sound.js";

function createFakeAudioContext({ initialState = "running" } = {}) {
  const events = {
    created: 0,
    resumed: 0,
    noiseBursts: 0,
    oscillators: 0,
  };

  function makeParam() {
    return {
      value: 0,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
    };
  }

  class FakeAudioContext {
    constructor() {
      events.created += 1;
      this.state = initialState;
      this.sampleRate = 48000;
      this.currentTime = 0.25;
      this.destination = { id: "dest" };
    }

    resume() {
      events.resumed += 1;
      this.state = "running";
      return Promise.resolve();
    }

    createGain() {
      return { gain: makeParam(), connect() {} };
    }

    createDynamicsCompressor() {
      return {
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
        connect() {},
      };
    }

    createBiquadFilter() {
      return {
        type: "bandpass",
        frequency: makeParam(),
        Q: makeParam(),
        connect() {},
      };
    }

    createBuffer(_channels, length, sampleRate) {
      const data = new Float32Array(length);
      return {
        duration: length / sampleRate,
        getChannelData() {
          return data;
        },
      };
    }

    createBufferSource() {
      events.noiseBursts += 1;
      return {
        buffer: null,
        connect() {},
        start() {},
        stop() {},
      };
    }

    createOscillator() {
      events.oscillators += 1;
      return {
        type: "triangle",
        frequency: makeParam(),
        connect() {},
        start() {},
        stop() {},
      };
    }
  }

  return { FakeAudioContext, events };
}

test("computeRailTickParams scales pitch with DPI position and accents factory default stops", () => {
  const fixed = () => 0.5;
  const low = computeRailTickParams({ t: 0, tier: 1, mode: "drag", rand: fixed });
  const mid = computeRailTickParams({ t: 0.5, tier: 1, mode: "drag", rand: fixed });
  const high = computeRailTickParams({ t: 1, tier: 1, mode: "drag", rand: fixed });
  assert.ok(low.pitch < mid.pitch && mid.pitch < high.pitch);
  assert.ok(low.noiseFreq < mid.noiseFreq && mid.noiseFreq < high.noiseFreq);
  assert.equal(mid.detentEcho, null);

  const romDefault = computeRailTickParams({ t: 0.5, tier: 4, mode: "drag", rand: fixed });
  assert.ok(romDefault.noiseGain > mid.noiseGain);
  assert.ok(romDefault.detentEcho !== null);

  const hover = computeRailTickParams({ t: 0.5, tier: 1, mode: "hover", rand: fixed });
  assert.ok(hover.noiseGain < mid.noiseGain * 0.5);

  const grab = computeRailTickParams({ t: 0.5, mode: "grab", rand: fixed });
  const release = computeRailTickParams({ t: 0.5, mode: "release", rand: fixed });
  assert.ok(grab.bodyEndHz > grab.bodyStartHz);
  assert.ok(release.bodyEndHz < release.bodyStartHz);
});

test("computeButtonClickParams differentiates toggle, stepper, primary, and organic pitch jitter", () => {
  const fixed = () => 0.5;
  const on = computeButtonClickParams("toggleOn", { rand: fixed });
  const off = computeButtonClickParams("toggleOff", { rand: fixed });
  assert.ok(on.bodyEndHz > on.bodyStartHz);
  assert.ok(off.bodyEndHz < off.bodyStartHz);

  const up = computeButtonClickParams("stepUp", { rand: fixed });
  const down = computeButtonClickParams("stepDown", { rand: fixed });
  assert.ok(up.noiseFreq > down.noiseFreq);

  const primary = computeButtonClickParams("primary", { rand: fixed });
  assert.ok(primary.rebound !== null);

  const lowJitter = computeButtonClickParams("default", { rand: () => 0.0 });
  const highJitter = computeButtonClickParams("default", { rand: () => 1.0 });
  assert.ok(lowJitter.pitch < highJitter.pitch);
  assert.ok(lowJitter.noiseFreq < highJitter.noiseFreq);
});

test("createSoundEngine respects mute state, passive hover autoplay safety, and rate limits", () => {
  let clock = 100;
  const { FakeAudioContext, events } = createFakeAudioContext();
  const engine = createSoundEngine({
    enabled: true,
    AudioContextCtor: FakeAudioContext,
    now: () => clock,
    rand: () => 0.5,
  });

  // Passive hover before any user gesture must not instantiate an AudioContext
  assert.equal(engine.playRailTick({ t: 0.3, tier: 1, mode: "hover" }), false);
  assert.equal(events.created, 0);

  // User gesture unlocks and plays button click
  assert.equal(engine.playButtonClick("default"), true);
  assert.equal(events.created, 1);
  assert.equal(events.noiseBursts, 1);
  assert.equal(events.oscillators, 1);

  // Rapid button click within 22 ms is rate-limited
  clock += 10;
  assert.equal(engine.playButtonClick("default"), false);
  clock += 20;
  assert.equal(engine.playButtonClick("primary"), true);
  // Primary click has main burst + rebound burst
  assert.equal(events.noiseBursts, 3);

  // Passive hover now plays smoothly since context is running
  clock += 40;
  assert.equal(engine.playRailTick({ t: 0.5, tier: 2, mode: "hover" }), true);
  clock += 10;
  assert.equal(engine.playRailTick({ t: 0.52, tier: 2, mode: "hover" }), false);

  // Drag ticks rate-limit normal steps (18 ms) but allow tier 4 ROM detents at 10 ms
  clock += 30;
  assert.equal(engine.playRailTick({ t: 0.4, tier: 1, mode: "drag" }), true);
  clock += 12;
  assert.equal(engine.playRailTick({ t: 0.45, tier: 1, mode: "drag" }), false);
  assert.equal(engine.playRailTick({ t: 0.5, tier: 4, mode: "drag" }), true);

  // Muting silences all normal calls, while force:true still permits the mute-off click
  engine.setEnabled(false);
  clock += 50;
  assert.equal(engine.playButtonClick("default"), false);
  assert.equal(engine.playRailTick({ t: 0.6, tier: 4, mode: "drag" }), false);
  assert.equal(engine.playButtonClick("toggleOff", { force: true }), true);
});

test("computeChimeParams and playChime synthesize ascending connect and descending disconnect chimes cleanly", () => {
  const conn = computeChimeParams("connect");
  const disc = computeChimeParams("disconnect");
  assert.equal(conn.notes.length, 3);
  assert.ok(conn.notes[0].startHz < conn.notes[1].startHz && conn.notes[1].startHz < conn.notes[2].startHz);
  assert.equal(disc.notes.length, 2);
  assert.ok(disc.notes[0].startHz > disc.notes[1].startHz);
  assert.ok(disc.filterHz < conn.filterHz);

  let clock = 500;
  const { FakeAudioContext, events } = createFakeAudioContext();
  const engine = createSoundEngine({
    enabled: true,
    AudioContextCtor: FakeAudioContext,
    now: () => clock,
  });

  // Connect chime plays 3 notes × 2 partials (fundamental + overtone) = 6 oscillators
  assert.equal(engine.playChime("connect"), true);
  assert.equal(events.oscillators, 6);

  // Cooldown prevents duplicate rapid chimes within 250 ms
  clock += 100;
  assert.equal(engine.playChime("disconnect"), false);

  // After cooldown, disconnect chime plays 2 notes × 2 partials = 4 oscillators
  clock += 200;
  assert.equal(engine.playChime("disconnect"), true);
  assert.equal(events.oscillators, 10);

  // Respects master mute and selective Haptics / Connection channel toggles
  engine.setEnabled(false);
  clock += 400;
  assert.equal(engine.playChime("connect"), false);
  assert.equal(events.oscillators, 10);

  engine.setEnabled(true);
  engine.setHapticsEnabled(false);
  clock += 400;
  assert.equal(engine.playButtonClick("default"), false);
  assert.equal(engine.playRailTick({ t: 0.5, tier: 2, mode: "drag" }), false);
  assert.equal(engine.playChime("connect"), true);
  assert.equal(events.oscillators, 16);

  engine.setHapticsEnabled(true);
  engine.setConnectionEnabled(false);
  clock += 400;
  assert.equal(engine.playChime("disconnect"), false);
  assert.equal(engine.playButtonClick("default"), true);
  assert.equal(events.oscillators, 17);
});
