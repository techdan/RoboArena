/**
 * Interface sounds: the controls of the same heavy machine. Latches, bolts and
 * struck steel, with no beeps and no tunes.
 */

import { vary, type RandomSource } from "../random";
import {
  decay,
  filtered,
  glide,
  metal,
  mix,
  shaped,
  silence,
  strike,
  tone,
  whiteNoise,
  type Signal,
} from "./dsp";

/** Partials of a steel bar hung free, as in a tubular chime. */
const BAR_RATIOS = [1, 2.756, 5.404, 8.933] as const;

/** A steel bar struck with a soft mallet. */
const bar = (random: RandomSource, seconds: number, base: number, ring: number): Signal => {
  const out = silence(seconds);
  BAR_RATIOS.forEach((ratio, index) => {
    const level = [1, 0.42, 0.16, 0.06][index] ?? 0;
    const life = ring / Math.pow(ratio, 0.8);
    // Two strands a hair apart beat slowly, as real steel does.
    for (const detune of [1, vary(random, 1.0022, 0.0006)]) {
      mix(
        out,
        tone(seconds, base * ratio * detune, (time) => strike(time, 0.004, life)),
        0,
        level / 2,
      );
    }
  });
  mix(
    out,
    shaped(filtered(whiteNoise(random, 0.03), "band", 1800, 1), (t) => strike(t, 0.001, 0.018)),
    0,
    0.2,
  );
  return out;
};

const latch = (random: RandomSource, base: number, ring: number, contact: number): Signal =>
  metal(random, ring * 1.8, { base, ring, brightness: 0.45, contact });

export const orderAdded = (random: RandomSource): Signal => {
  const out = silence(0.16);
  mix(out, latch(random, vary(random, 1450, 0.03), 0.045, 0.0009), 0, 0.6);
  mix(out, latch(random, vary(random, 1950, 0.03), 0.055, 0.0007), 0.03, 0.8);
  mix(
    out,
    tone(0.05, 260, (time) => strike(time, 0.002, 0.035)),
    0.03,
    0.35,
  );
  return out;
};

export const undo = (random: RandomSource): Signal => {
  const out = silence(0.2);
  // The same latch slipping back: brighter first, then lower and softer.
  mix(
    out,
    shaped(
      filtered(whiteNoise(random, 0.06), "band", (time) => glide(3200, 1300, time / 0.05), 1.6),
      (time) => strike(time, 0.018, 0.05),
    ),
    0,
    0.35,
  );
  mix(out, latch(random, vary(random, 1500, 0.03), 0.045, 0.0012), 0.02, 0.5);
  mix(out, latch(random, vary(random, 980, 0.03), 0.06, 0.0018), 0.06, 0.75);
  return out;
};

export const lockedIn = (random: RandomSource): Signal => {
  const out = silence(0.85);
  // Bolt slides, slams home, and a second catch drops behind it.
  mix(
    out,
    shaped(
      filtered(whiteNoise(random, 0.12), "band", (time) => glide(1100, 2400, time / 0.09), 1.2),
      (time) => strike(time, 0.07, 0.04),
    ),
    0,
    0.45,
  );
  mix(
    out,
    metal(random, 0.7, { base: 238, ring: 0.5, brightness: 0.48, contact: 0.0016 }),
    0.085,
    1,
  );
  mix(
    out,
    tone(
      0.2,
      (time) => glide(150, 78, time / 0.08),
      (time) => strike(time, 0.002, 0.14),
    ),
    0.085,
    0.45,
  );
  mix(out, latch(random, 640, 0.11, 0.0012), 0.165, 0.42);
  return out;
};

export const turnReady = (random: RandomSource): Signal => {
  const out = silence(1.7);
  mix(out, bar(random, 1.6, 392, 1.35), 0, 0.75);
  mix(out, bar(random, 1.45, 588, 1.35), 0.17, 0.9);
  return out;
};

export const victory = (random: RandomSource): Signal => {
  const out = silence(3);
  const strikes = [
    [0, 294, 0.65],
    [0.24, 440, 0.75],
    [0.48, 588, 1],
  ] as const;
  for (const [at, base, level] of strikes) {
    mix(out, bar(random, 2.4, base, 2.2), at, level);
    mix(
      out,
      metal(random, 0.6, { base: base * 0.62, ring: 0.4, brightness: 0.35, contact: 0.003 }),
      at,
      level * 0.3,
    );
  }
  mix(
    out,
    tone(
      0.8,
      (time) => glide(130, 73, time / 0.12),
      (time) => decay(time, 0.7) * Math.min(1, time / 0.004),
    ),
    0.48,
    0.7,
  );
  return out;
};

/** Two padded knocks, low and brief: "that one does nothing", never a buzzer. */
export const notAllowed = (random: RandomSource): Signal => {
  const out = silence(0.26);
  for (const [at, hertz, level] of [
    [0, 235, 0.9],
    [0.095, 196, 0.8],
  ] as const) {
    mix(
      out,
      tone(
        0.12,
        (time) => glide(hertz, hertz * 0.8, time / 0.07),
        (time) => strike(time, 0.004, 0.09),
      ),
      at,
      level,
    );
    mix(
      out,
      shaped(filtered(whiteNoise(random, 0.05), "low", 900), (t) => strike(t, 0.002, 0.03)),
      at,
      0.3 * level,
    );
  }
  return out;
};
