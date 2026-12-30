/**
 * How fast the movie's own time runs against the viewer's: 1, or less during a
 * kill's slow motion. A hold is told in two steady parts, the slow stretch and
 * the ease back out of it, so whoever times something across it (sound) stays
 * within a few hundredths of a second of the picture all the way through. One
 * mean for the whole hold would run up to a tenth of a second ahead inside it.
 */

import { KILL_HOLD_RATE, killHoldRate } from "./killHold";

const SAMPLES = 200;

const easing = Array.from({ length: SAMPLES }, (_, index) =>
  killHoldRate((index + 0.5) / SAMPLES, 1),
).filter((rate) => rate > KILL_HOLD_RATE);

/** The mean rate of the ease back: over all of it, the same movie time passes. */
const EASING_PACE = easing.reduce((total, rate) => total + rate, 0) / easing.length;

/** The pace of a frame in which `sceneSeconds` passed during `viewerSeconds`. */
export const paceOf = (viewerSeconds: number, sceneSeconds: number): number => {
  if (sceneSeconds >= viewerSeconds) return 1;
  // Allows for rounding: this is a rate worked back from two clock readings.
  return sceneSeconds / viewerSeconds < KILL_HOLD_RATE + 1e-6 ? KILL_HOLD_RATE : EASING_PACE;
};
