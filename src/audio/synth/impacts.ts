/** Hits, misses and wrecks. Metal answers with a ring, ground and stone do not. */

import { between, vary, type RandomSource } from "../random";
import {
  buzz,
  debris,
  driven,
  filtered,
  glide,
  metal,
  mix,
  pinkNoise,
  shaped,
  silence,
  strike,
  tone,
  whiteNoise,
  type Signal,
} from "./dsp";
import { explosion } from "./weapons";

const knock = (seconds: number, from: number, to: number): Signal =>
  tone(
    seconds * 1.3,
    (time) => glide(from, to, time / (seconds * 0.7)),
    (time) => strike(time, 0.001, seconds),
  );

export const armourHitLight = (random: RandomSource): Signal => {
  const out = silence(0.42);
  mix(
    out,
    metal(random, 0.4, { base: between(random, 560, 760), ring: 0.36, brightness: 0.72 }),
    0,
    1,
  );
  mix(
    out,
    shaped(filtered(whiteNoise(random, 0.03), "high", 2600), (t) => strike(t, 0.0002, 0.012)),
    0,
    0.45,
  );
  mix(out, knock(0.07, 260, 140), 0, 0.45);
  return out;
};

export const armourHitHeavy = (random: RandomSource): Signal => {
  const out = silence(0.95);
  const base = between(random, 195, 255);
  mix(out, metal(random, 0.9, { base, ring: 0.65, brightness: 0.5, contact: 0.0012 }), 0, 0.9);
  mix(out, metal(random, 0.6, { base: base * 2.7, ring: 0.36, brightness: 0.7 }), 0.002, 0.4);
  mix(
    out,
    driven(
      shaped(
        filtered(pinkNoise(random, 0.12), "low", (time) => glide(4200, 600, time / 0.06)),
        (time) => strike(time, 0.0005, 0.085) * 2,
      ),
      3,
    ),
    0,
    0.8,
  );
  mix(out, knock(0.13, 125, 52), 0, 0.85);
  return out;
};

export const missGround = (random: RandomSource): Signal => {
  const out = silence(0.46);
  mix(
    out,
    driven(
      shaped(
        filtered(pinkNoise(random, 0.13), "low", (time) => glide(1500, 260, time / 0.06)),
        (time) => strike(time, 0.0008, 0.1) * 2.2,
      ),
      2.2,
    ),
    0,
    0.9,
  );
  mix(out, knock(0.07, vary(random, 165, 0.1), 72), 0, 0.7);
  // Dirt thrown up and pattering back down.
  mix(out, debris(random, 0.38, { count: 70, low: 700, high: 3600, grain: 0.014 }), 0.025, 0.6);
  return out;
};

export const missWall = (random: RandomSource): Signal => {
  const out = silence(0.62);
  const noise = whiteNoise(random, 0.12);
  mix(
    out,
    shaped(filtered(noise, "band", vary(random, 2500, 0.12), 0.9), (t) => strike(t, 0.0002, 0.05)),
    0,
    1.3,
  );
  mix(
    out,
    shaped(filtered(noise, "band", vary(random, 620, 0.1), 2.2), (t) => strike(t, 0.0005, 0.075)),
    0,
    1.3,
  );
  mix(out, debris(random, 0.5, { count: 80, low: 1400, high: 6500, grain: 0.011 }), 0.015, 0.75);
  // About two takes in five glance off and whine away.
  if (random() < 0.4) {
    const from = between(random, 2700, 3600);
    const fall = between(random, 0.3, 0.42);
    const whine = tone(
      fall * 1.2,
      (time) => glide(from, from * 0.42, time / fall) * (1 + 0.012 * Math.sin(time * 260)),
      (time) => strike(time, 0.012, fall),
    );
    mix(out, whine, 0.012, 0.2);
  }
  return out;
};

export const robotDestroyed = (random: RandomSource): Signal => {
  const out = silence(2.7);
  mix(
    out,
    explosion(random, {
      seconds: 2.4,
      crack: 0.7,
      roar: 0.42,
      top: vary(random, 5200, 0.1),
      boom: [vary(random, 118, 0.06), 46, 0.42],
      rumble: 1.1,
      fragments: 130,
      patter: 0.26,
    }),
    0,
    0.72,
  );
  // Plate tearing open, then panels thrown clear one after another. The metal,
  // not the bang, is what tells a wreck from a missile.
  mix(
    out,
    driven(metal(random, 1.7, { base: 148, ring: 1.4, brightness: 0.7, contact: 0.003 }), 2.4),
    0.008,
    0.8,
  );
  let panel = 0.05;
  for (let index = 0; index < 5; index += 1) {
    mix(
      out,
      metal(random, 0.7, {
        base: between(random, 260, 720),
        ring: between(random, 0.25, 0.5),
        brightness: 0.72,
      }),
      panel,
      between(random, 0.35, 0.6),
    );
    panel += between(random, 0.035, 0.1);
  }
  // Motors running down.
  mix(
    out,
    filtered(
      buzz(
        1.3,
        (time) => glide(210, 40, time / 1.1) * (1 + 0.03 * Math.sin(time * 70)),
        12,
        (time) => strike(time, 0.05, 1.5),
      ),
      "low",
      900,
    ),
    0.1,
    0.24,
  );
  // The turret coming down and bouncing to rest.
  let at = between(random, 0.68, 0.82);
  let level = 0.8;
  let gap = between(random, 0.3, 0.38);
  for (let bounce = 0; bounce < 4; bounce += 1) {
    mix(
      out,
      metal(random, 0.7, {
        base: between(random, 230, 340),
        ring: 0.42,
        brightness: 0.55,
        contact: 0.0015,
      }),
      at,
      level,
    );
    mix(out, knock(0.08, 140, 70), at, level * 0.7);
    at += gap;
    gap *= 0.62;
    level *= 0.66;
  }
  return out;
};
