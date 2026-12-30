/**
 * How fast the movie's own time runs against the viewer's: 1, or less during a
 * kill's slow motion. One steady number stands for the whole hold, so whoever
 * times something across it (sound) lands where the picture does.
 */

import { killHoldRate } from "./killHold";

const SAMPLES = 200;

/** The mean rate of a hold: over all of it, the same movie time passes. */
const KILL_HOLD_PACE =
  Array.from({ length: SAMPLES }, (_, index) => killHoldRate((index + 0.5) / SAMPLES, 1)).reduce(
    (total, rate) => total + rate,
    0,
  ) / SAMPLES;

/** The pace of a frame in which `sceneSeconds` passed during `viewerSeconds`. */
export const paceOf = (viewerSeconds: number, sceneSeconds: number): number =>
  sceneSeconds < viewerSeconds ? KILL_HOLD_PACE : 1;
