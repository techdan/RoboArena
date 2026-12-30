/**
 * Randomness for sound only.
 *
 * Sound varies from one repeat to the next, but it must never draw from the
 * engine's `Rng`: one extra draw there would change the outcome of a turn. This
 * generator (mulberry32) is separate, and nothing in `src/engine` imports it.
 */

/** Returns numbers in [0, 1). */
export type RandomSource = () => number;

/** FNV-1a, so a readable name can seed a sound. */
export const seedFrom = (text: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

export const createSoundRandom = (seed: number | string): RandomSource => {
  let state = (typeof seed === "string" ? seedFrom(seed) : seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
};

/** A value between `low` and `high`. */
export const between = (random: RandomSource, low: number, high: number): number =>
  low + (high - low) * random();

/** `value` nudged up or down by at most `fraction` of itself. */
export const vary = (random: RandomSource, value: number, fraction: number): number =>
  value * (1 + (random() * 2 - 1) * fraction);
