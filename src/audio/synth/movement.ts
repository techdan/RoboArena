/**
 * Feet, motors and deployment. The four chassis differ by weight and by how
 * their feet fall: two long strides, a four-legged trot, six quick claws, or a
 * titan the ground notices.
 */

import { between, vary, type RandomSource } from "../random";
import {
  buzz,
  curve,
  debris,
  driven,
  filtered,
  glide,
  looped,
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

const thud = (seconds: number, from: number, to: number): Signal =>
  tone(
    seconds * 1.3,
    (time) => glide(from, to, time / (seconds * 0.6)),
    (time) => strike(time, 0.0025, seconds),
  );

const grit = (random: RandomSource, seconds: number, hertz: number): Signal =>
  shaped(filtered(whiteNoise(random, seconds * 1.4), "band", hertz, 0.9), (time) =>
    strike(time, 0.002, seconds),
  );

export const stepStrider = (random: RandomSource): Signal => {
  const out = silence(0.3);
  mix(out, thud(0.09, vary(random, 178, 0.08), 95), 0, 0.55);
  mix(
    out,
    metal(random, 0.2, {
      base: vary(random, 440, 0.08),
      ring: 0.13,
      brightness: 0.42,
      contact: 0.0014,
    }),
    0,
    0.8,
  );
  mix(out, grit(random, 0.05, 1900), 0.002, 0.8);
  mix(
    out,
    metal(random, 0.08, { base: 1250, ring: 0.04, brightness: 0.5 }),
    vary(random, 0.05, 0.15),
    0.12,
  );
  return out;
};

export const stepHound = (random: RandomSource): Signal => {
  const out = silence(0.24);
  // A trot lands diagonal pairs, so one footfall is really two.
  for (const at of [0, vary(random, 0.032, 0.25)]) {
    mix(out, thud(0.05, vary(random, 230, 0.08), 125), at, 0.6);
    mix(
      out,
      metal(random, 0.12, {
        base: vary(random, 860, 0.1),
        ring: 0.07,
        brightness: 0.5,
        contact: 0.001,
      }),
      at,
      0.5,
    );
    mix(out, grit(random, 0.025, 3000), at, 0.4);
  }
  return out;
};

export const stepCrab = (random: RandomSource): Signal => {
  const out = silence(0.24);
  for (let claw = 0; claw < 3; claw += 1) {
    const at = claw * 0.026 + between(random, 0, 0.012);
    mix(
      out,
      metal(random, 0.09, {
        base: between(random, 1250, 1850),
        ring: 0.045,
        brightness: 0.6,
        contact: 0.0006,
      }),
      at,
      between(random, 0.45, 0.8),
    );
    mix(out, grit(random, 0.014, 4400), at, 0.45);
    mix(out, thud(0.03, 330, 210), at, 0.3);
  }
  return out;
};

export const stepTitan = (random: RandomSource): Signal => {
  const out = silence(0.72);
  mix(out, driven(thud(0.3, vary(random, 118, 0.06), 52), 5), 0, 0.5);
  mix(
    out,
    metal(random, 0.5, {
      base: vary(random, 215, 0.08),
      ring: 0.38,
      brightness: 0.45,
      contact: 0.002,
    }),
    0.002,
    0.95,
  );
  mix(
    out,
    shaped(
      filtered(pinkNoise(random, 0.26), "low", (time) => glide(2600, 420, time / 0.12)),
      (time) => strike(time, 0.002, 0.19) * 1.8,
    ),
    0,
    1.35,
  );
  mix(out, debris(random, 0.3, { count: 40, low: 800, high: 3000, grain: 0.014 }), 0.02, 0.4);
  // Hydraulics letting go as the weight settles.
  mix(
    out,
    shaped(filtered(whiteNoise(random, 0.3), "band", 3600, 0.8), (t) => strike(t, 0.07, 0.24)),
    0.17,
    0.16,
  );
  return out;
};

/** A hydraulic ram with its pump: hiss that opens or closes, and a stop at the end. */
const ram = (random: RandomSource, rising: boolean): Signal => {
  const out = silence(0.5);
  const travel = vary(random, 0.27, 0.06);
  const [low, high] = [vary(random, 98, 0.06), vary(random, 178, 0.06)];
  const pitch = (time: number): number =>
    rising ? glide(low, high, time / travel) : glide(high, low, time / travel);
  const swell = (time: number): number =>
    curve(time, [
      [0, 0],
      [0.03, 1],
      [travel * 0.8, 0.8],
      [travel + 0.03, 0],
    ]);
  mix(out, filtered(buzz(0.35, pitch, 14, swell), "band", 720, 0.7), 0, 0.7);
  mix(
    out,
    shaped(
      filtered(
        whiteNoise(random, 0.35),
        "band",
        (time) => (rising ? glide(900, 2500, time / travel) : glide(2500, 800, time / travel)),
        1.3,
      ),
      swell,
    ),
    0,
    0.5,
  );
  mix(
    out,
    metal(random, 0.2, {
      base: rising ? 760 : 330,
      ring: rising ? 0.09 : 0.14,
      brightness: 0.45,
      contact: 0.0014,
    }),
    travel,
    rising ? 0.45 : 0.6,
  );
  if (!rising) mix(out, thud(0.07, 130, 75), travel, 0.5);
  return out;
};

export const postureDown = (random: RandomSource): Signal => ram(random, false);
export const postureUp = (random: RandomSource): Signal => ram(random, true);

export const servoTurn = (random: RandomSource): Signal => {
  const seconds = 1.1;
  const out = filtered(
    buzz(
      seconds,
      (time) => 164 + 4 * Math.sin(time * 31),
      16,
      () => 0.7,
    ),
    "band",
    1050,
    0.8,
  );
  // Gear teeth passing: a thin whine with a slight wobble.
  mix(
    out,
    tone(
      seconds,
      (time) => 1480 + 26 * Math.sin(time * 38),
      (time) => 0.12 + 0.05 * Math.sin(time * 164),
    ),
  );
  mix(out, filtered(whiteNoise(random, seconds), "band", 2800, 0.8), 0, 0.12);
  return looped(out, 0.2);
};

export const deployFall = (random: RandomSource): Signal => {
  const seconds = 0.72;
  const air = filtered(
    pinkNoise(random, seconds),
    "band",
    (time) => glide(360, 2100, time / seconds),
    1.1,
  );
  const rise = (time: number): number => Math.pow(time / seconds, 1.4) * 2;
  const out = shaped(air, rise);
  // Braking thrusters under the rush of air. No whistle: that is a cartoon bomb.
  const thrust = filtered(pinkNoise(random, seconds), "low", 330, 1.2);
  return mix(out, driven(shaped(thrust, rise), 2), 0, 0.5);
};

export const deployLanding = (random: RandomSource): Signal => {
  const out = silence(1.3);
  mix(out, driven(thud(0.5, vary(random, 118, 0.06), 42), 5), 0, 0.6);
  mix(
    out,
    driven(
      shaped(
        filtered(pinkNoise(random, 0.36), "low", (time) => glide(4200, 480, time / 0.16)),
        (time) => strike(time, 0.001, 0.28) * 2.2,
      ),
      2.6,
    ),
    0,
    1,
  );
  mix(
    out,
    metal(random, 1, {
      base: vary(random, 186, 0.07),
      ring: 0.85,
      brightness: 0.55,
      contact: 0.0015,
    }),
    0,
    1,
  );
  mix(out, debris(random, 0.7, { count: 90, low: 700, high: 3600 }), 0.04, 0.45);
  mix(
    out,
    metal(random, 0.25, { base: 520, ring: 0.14, brightness: 0.5 }),
    vary(random, 0.3, 0.1),
    0.32,
  );
  mix(
    out,
    shaped(filtered(whiteNoise(random, 0.45), "band", 3200, 0.8), (t) => strike(t, 0.08, 0.4)),
    0.3,
    0.12,
  );
  return out;
};
