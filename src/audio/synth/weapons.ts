/**
 * Weapons and explosions.
 *
 * Each gun is told apart by rhythm and by what its mechanism does after the
 * bang, not by pitch alone: the Rifle is one hard crack and a bolt being worked,
 * the Burst Gun is three rounds too fast to count, the Machine Gun is a low
 * thump with a loose, clattering feed.
 */

import { between, vary, type RandomSource } from "../random";
import {
  buzz,
  curve,
  debris,
  decay,
  driven,
  filtered,
  glide,
  looped,
  metal,
  mix,
  pinkNoise,
  render,
  SAMPLE_RATE,
  shaped,
  silence,
  strike,
  tone,
  whiteNoise,
  type Signal,
} from "./dsp";

/** The first instant of a shot: a pressure jump, then a brief burst of hiss. */
const crack = (random: RandomSource, seconds: number, floorHertz: number): Signal => {
  const out = shaped(filtered(whiteNoise(random, seconds * 1.6), "high", floorHertz), (time) =>
    strike(time, 0.0002, seconds),
  );
  // A supersonic round's N-wave: up, straight down through zero, back to rest.
  const wave = render(0.0007, (time) => 1 - (2 * time) / 0.0007);
  return mix(out, wave, 0, 1.2);
};

/** Muzzle gas: noise whose top end closes as it expands. */
const gas = (
  random: RandomSource,
  ring: number,
  from: number,
  to: number,
  drive: number,
): Signal => {
  const seconds = ring * 1.3;
  return driven(
    shaped(
      filtered(pinkNoise(random, seconds), "low", (time) => glide(from, to, time / (ring * 0.7))),
      (time) => strike(time, 0.0005, ring) * 1.8,
    ),
    drive,
  );
};

const thump = (seconds: number, from: number, to: number, ring: number): Signal =>
  tone(
    seconds,
    (time) => glide(from, to, time / (ring * 0.6)),
    (time) => strike(time, 0.0015, ring),
  );

export const rifleShot = (random: RandomSource): Signal => {
  const out = silence(1.2);
  mix(out, crack(random, vary(random, 0.024, 0.15), 1500), 0, 0.8);
  mix(out, gas(random, 0.36, vary(random, 6200, 0.12), 380, 4), 0.0006, 0.95);
  mix(out, thump(0.32, vary(random, 165, 0.06), 54, 0.26), 0.001, 0.75);
  // The report coming back off the arena walls.
  const back = filtered(pinkNoise(random, 0.8), "band", (time) => glide(900, 260, time / 0.6), 0.6);
  const slap = vary(random, 0.105, 0.12);
  mix(
    out,
    shaped(back, (time) => decay(time, 0.95) * 0.7 + strike(time - slap, 0.004, 0.26) * 0.9),
    0.035,
    0.6,
  );
  // Bolt drawn back, then driven home.
  const pull = vary(random, 0.235, 0.05);
  mix(out, metal(random, 0.12, { base: 820, ring: 0.09, brightness: 0.75 }), pull, 0.3);
  mix(
    out,
    shaped(filtered(whiteNoise(random, 0.08), "band", 2600, 1.4), (t) => strike(t, 0.02, 0.09)),
    pull + 0.015,
    0.14,
  );
  mix(out, metal(random, 0.16, { base: 610, ring: 0.12, brightness: 0.65 }), pull + 0.1, 0.38);
  return out;
};

export const burstShot = (random: RandomSource): Signal => {
  const out = silence(0.62);
  const gap = vary(random, 0.05, 0.05);
  // Three barrels firing in turn, each a little different and the last loudest.
  for (let round = 0; round < 3; round += 1) {
    const at = round * gap + between(random, 0, 0.002);
    const level = 0.8 + round * 0.1;
    mix(out, crack(random, 0.011, 2400), at, 0.72 * level);
    mix(out, gas(random, 0.075, vary(random, 7600, 0.1), 1300, 3), at + 0.0004, 0.95 * level);
    mix(out, thump(0.09, vary(random, 250 + round * 14, 0.05), 105, 0.07), at, 0.55 * level);
  }
  const back = filtered(pinkNoise(random, 0.42), "band", 1100, 0.7);
  mix(
    out,
    shaped(back, (time) => decay(time, 0.42)),
    gap * 2 + 0.02,
    0.45,
  );
  mix(out, metal(random, 0.1, { base: 2300, ring: 0.05, brightness: 0.8 }), gap * 2 + 0.07, 0.05);
  return out;
};

export const machineGunShot = (random: RandomSource): Signal => {
  const out = silence(0.36);
  mix(out, crack(random, 0.009, 1100), 0, 0.5);
  mix(out, gas(random, 0.12, vary(random, 2900, 0.15), 480, 4), 0.0004, 1);
  mix(out, thump(0.17, vary(random, 128, 0.06), 62, 0.14), 0.0008, 0.85);
  // Loose belt and turning barrels: clatter that never lands in the same place twice.
  const links = 3 + Math.floor(random() * 2);
  for (let link = 0; link < links; link += 1) {
    mix(
      out,
      metal(random, 0.07, {
        base: between(random, 1050, 1900),
        ring: 0.045,
        brightness: 0.7,
      }),
      0.024 + link * 0.03 + between(random, -0.008, 0.008),
      between(random, 0.2, 0.38),
    );
  }
  mix(
    out,
    metal(random, 0.12, { base: vary(random, 390, 0.08), ring: 0.08, brightness: 0.4 }),
    vary(random, 0.082, 0.08),
    0.42,
  );
  return out;
};

/** Rocket exhaust: roar with the ragged edge that comes from overdriving it. */
const exhaust = (
  random: RandomSource,
  seconds: number,
  jetHertz: (time: number) => number,
): Signal => {
  const flutter = filtered(whiteNoise(random, seconds), "low", 45);
  const roar = filtered(pinkNoise(random, seconds), "low", 260, 0.9);
  // Filtered twice so the jet has a clear centre that can be heard to move.
  const jet = filtered(
    filtered(pinkNoise(random, seconds), "band", jetHertz, 1.3),
    "band",
    jetHertz,
    1.3,
  );
  return driven(
    roar.map((low, index) => (low * 1.3 + jet[index]! * 4.2) * (0.75 + 8 * flutter[index]!)),
    1.5,
  );
};

export const missileLaunch = (random: RandomSource): Signal => {
  const out = silence(1.25);
  mix(out, thump(0.3, vary(random, 118, 0.05), 42, 0.24), 0, 0.9);
  mix(out, gas(random, 0.14, 3200, 500, 3), 0, 0.7);
  mix(out, metal(random, 0.25, { base: 240, ring: 0.14, brightness: 0.35 }), 0, 0.3);
  // The motor lights, screams past and drops in pitch as it leaves.
  const peak = vary(random, 2300, 0.08);
  const jet = exhaust(random, 1.2, (time) =>
    time < 0.14 ? glide(420, peak, time / 0.14) : glide(peak, 420, (time - 0.14) / 0.75),
  );
  mix(
    out,
    shaped(jet, (time) =>
      curve(time, [
        [0, 0],
        [0.05, 0.9],
        [0.18, 1],
        [0.5, 0.5],
        [1.2, 0],
      ]),
    ),
    0.02,
    0.8,
  );
  return out;
};

export const missileFlight = (random: RandomSource): Signal => {
  const seconds = 1.7;
  const out = exhaust(random, seconds, (time) => 780 + 90 * Math.sin(time * 23));
  mix(
    out,
    buzz(
      seconds,
      (time) => 205 + 5 * Math.sin(time * 41),
      9,
      () => 0.1,
    ),
  );
  return looped(out, 0.3);
};

interface BlastShape {
  readonly seconds: number;
  readonly crack: number;
  /** Seconds the fireball's roar takes to fall away. */
  readonly roar: number;
  /** Starting brightness of that roar, in hertz. */
  readonly top: number;
  readonly boom: readonly [from: number, to: number, ring: number];
  readonly rumble: number;
  readonly fragments: number;
  /** Overall level of the falling pieces. */
  readonly patter?: number;
}

/** Front, fireball, boom, rolling rumble, and what was thrown up coming down. */
export const explosion = (random: RandomSource, shape: BlastShape): Signal => {
  const out = silence(shape.seconds);
  mix(out, crack(random, 0.03, 900), 0, shape.crack);
  const roarSeconds = Math.min(shape.seconds, shape.roar * 1.25);
  mix(
    out,
    driven(
      shaped(
        filtered(
          pinkNoise(random, roarSeconds),
          "low",
          (time) => glide(shape.top, 190, time / (shape.roar * 0.6)),
          0.8,
        ),
        (time) => strike(time, 0.004, shape.roar) * 2.4,
      ),
      3.2,
    ),
    0,
    0.95,
  );
  const [from, to, ring] = shape.boom;
  // Driven hard on purpose: the harmonics carry the boom on a tablet's small speakers.
  mix(
    out,
    driven(
      tone(
        ring * 1.2,
        (time) => glide(from, to, time / (ring * 0.5)),
        (time) => strike(time, 0.004, ring),
      ),
      2.6,
    ),
    0.002,
    0.85,
  );
  const swell = filtered(whiteNoise(random, shape.seconds), "low", 7);
  const low = filtered(pinkNoise(random, shape.seconds), "low", 210, 0.9);
  const rolling = low.map((value, index) => value * (1 + 22 * Math.abs(swell[index]!)));
  mix(
    out,
    shaped(rolling, (time) => decay(time, shape.rumble)),
    0.03,
    0.7,
  );
  mix(
    out,
    debris(random, shape.seconds * 0.8, {
      count: shape.fragments,
      low: 700,
      high: 5200,
      crowding: 1.7,
    }),
    0.09,
    shape.patter ?? 0.34,
  );
  return out;
};

export const missileImpact = (random: RandomSource): Signal =>
  explosion(random, {
    seconds: 2.1,
    crack: 0.8,
    roar: 0.75,
    top: vary(random, 4200, 0.1),
    boom: [vary(random, 98, 0.06), 34, 0.7],
    rumble: 1.7,
    fragments: 150,
  });

export const grenadeLaunch = (random: RandomSource): Signal => {
  const out = silence(0.42);
  // A hollow tube coughing: resonance does the work, there is no crack.
  const puff = whiteNoise(random, 0.2);
  const tube = vary(random, 330, 0.06);
  mix(
    out,
    shaped(filtered(puff, "band", tube, 5), (t) => strike(t, 0.003, 0.15)),
    0,
    1.6,
  );
  mix(
    out,
    shaped(filtered(puff, "band", tube * 2.6, 3), (t) => strike(t, 0.002, 0.08)),
    0,
    0.6,
  );
  mix(out, thump(0.2, vary(random, 230, 0.05), 88, 0.14), 0, 0.9);
  mix(out, metal(random, 0.14, { base: 1150, ring: 0.07, brightness: 0.6 }), 0.13, 0.12);
  return out;
};

export const grenadeImpact = (random: RandomSource): Signal => {
  const out = explosion(random, {
    seconds: 1.35,
    crack: 1,
    roar: 0.4,
    top: vary(random, 6500, 0.1),
    boom: [vary(random, 150, 0.06), 58, 0.38],
    rumble: 0.9,
    fragments: 170,
  });
  // Fragments ringing off nearby plate.
  mix(out, metal(random, 0.5, { base: 1900, ring: 0.4, brightness: 0.8 }), 0.03, 0.1);
  mix(out, metal(random, 0.4, { base: 2700, ring: 0.3, brightness: 0.8 }), 0.09, 0.07);
  return out;
};

/** Set down, wound up, then left ticking. */
export const bombArm = (random: RandomSource): Signal => {
  const out = silence(1.5);
  mix(out, metal(random, 0.4, { base: 232, ring: 0.28, brightness: 0.45, contact: 0.0014 }), 0, 1);
  mix(out, thump(0.2, 128, 70, 0.14), 0, 0.5);
  for (let click = 0; click < 7; click += 1) {
    mix(
      out,
      metal(random, 0.05, { base: 1300 + click * 70, ring: 0.025, brightness: 0.7 }),
      0.3 + click * 0.042,
      0.2 + click * 0.015,
    );
  }
  mix(out, metal(random, 0.2, { base: 420, ring: 0.12, brightness: 0.5 }), 0.66, 0.5);
  for (const [at, base] of [
    [0.88, 1750],
    [1.08, 1400],
    [1.28, 1750],
  ] as const) {
    mix(out, metal(random, 0.09, { base, ring: 0.05, brightness: 0.55 }), at, 0.34);
  }
  return out;
};

export const bombBlast = (random: RandomSource): Signal => {
  const out = explosion(random, {
    seconds: 3.1,
    crack: 0.75,
    roar: 1.15,
    top: vary(random, 3400, 0.08),
    boom: [vary(random, 82, 0.05), 27, 1.15],
    rumble: 2.7,
    fragments: 280,
  });
  // The shock coming back off the far wall makes the biggest blast a double hit.
  const second = explosion(random, {
    seconds: 1.4,
    crack: 0.1,
    roar: 0.7,
    top: 1300,
    boom: [64, 30, 0.7],
    rumble: 1.1,
    fragments: 0,
  });
  return mix(out, second, 0.13, 0.4);
};

/** Electric arcing: mains-like buzz switched on and off at random. */
const arcing = (random: RandomSource, seconds: number, hum: number): Signal => {
  let gate = 1;
  let hold = 0;
  const source = buzz(
    seconds,
    () => hum,
    44,
    () => 1,
  );
  const hiss = whiteNoise(random, seconds);
  const out = silence(seconds);
  for (let index = 0; index < out.length; index += 1) {
    if (hold <= 0) {
      gate = random() < 0.62 ? between(random, 0.5, 1) : between(random, 0, 0.12);
      hold = Math.round(between(random, 0.0015, 0.014) * SAMPLE_RATE);
    }
    hold -= 1;
    out[index] = (source[index]! * 0.55 + hiss[index]! * 0.55) * gate;
  }
  return filtered(out, "high", 750);
};

export const zap = (random: RandomSource): Signal => {
  const out = silence(0.62);
  mix(out, crack(random, 0.008, 2800), 0, 1);
  mix(
    out,
    shaped(arcing(random, 0.55, vary(random, 116, 0.05)), (time) =>
      curve(time, [
        [0, 1],
        [0.06, 0.65],
        [0.32, 0.75],
        [0.55, 0],
      ]),
    ),
    0,
    0.8,
  );
  mix(
    out,
    buzz(
      0.5,
      () => 58,
      7,
      (time) => strike(time, 0.004, 0.45),
    ),
    0,
    0.35,
  );
  mix(out, debris(random, 0.55, { count: 34, low: 2500, high: 9000, grain: 0.004 }), 0, 0.7);
  return out;
};

export const zapHit = (random: RandomSource): Signal => {
  const out = silence(0.6);
  mix(out, metal(random, 0.5, { base: vary(random, 310, 0.08), ring: 0.3, brightness: 0.6 }), 0);
  mix(
    out,
    shaped(arcing(random, 0.45, 116), (time) => decay(time, 0.42)),
    0.01,
    0.6,
  );
  return out;
};

/** The blast, then the reactor winding down and shorting out through the wreck. */
export const selfDestruct = (random: RandomSource): Signal => {
  const out = explosion(random, {
    seconds: 3,
    crack: 1,
    roar: 0.95,
    top: vary(random, 5600, 0.08),
    boom: [vary(random, 92, 0.05), 29, 1],
    rumble: 2.3,
    fragments: 220,
  });
  // Rough and low, a heavy rotor grinding to a stop. A clean falling whistle
  // would say "arcade".
  const rotor = buzz(
    1.9,
    (time) => glide(330, 34, time / 1.7) * (1 + 0.035 * Math.sin(time * 90)),
    18,
    (time) =>
      curve(time, [
        [0, 0.7],
        [0.4, 1],
        [1.9, 0],
      ]) *
      (0.65 + 0.35 * Math.sin(time * 190)),
  );
  mix(out, driven(filtered(rotor, "low", 1700), 2), 0.05, 0.3);
  mix(
    out,
    shaped(arcing(random, 1.3, 102), (time) => decay(time, 1.5)),
    0.18,
    0.5,
  );
  mix(out, metal(random, 1.2, { base: 118, ring: 0.95, brightness: 0.55 }), 0.02, 0.5);
  return out;
};
