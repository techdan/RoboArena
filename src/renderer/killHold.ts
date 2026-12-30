/**
 * Kill holds: a short slow motion as a robot blows up, so a kill gets a moment
 * that a miss does not. Presentation only, for the 3D movie.
 *
 * Kills cluster (most follow another within a second), so holds never stack:
 * one kill gets a hold and the next is at least a second of game time later.
 */

import { TICKS_PER_SECOND } from "../engine/constants";

/** Viewer seconds a hold lasts at 1x and slower. */
export const KILL_HOLD_SECONDS = 0.45;
/** How fast the scene runs at the start of a hold, against normal playback. */
export const KILL_HOLD_RATE = 1 / 3;
/** The last share of a hold eases back to full speed instead of snapping. */
const EASE_SHARE = 0.4;
const COOLDOWN_TICKS = TICKS_PER_SECOND;

/**
 * Whether a kill at `tick` may get a hold. Pass only kills the viewer can see:
 * slowing down for one off screen looks like the movie stuttering, and must not
 * use up the hold of a visible kill just after it.
 */
export const mayHold = (tick: number, lastHeldTick: number | null): boolean =>
  lastHeldTick === null || tick - lastHeldTick >= COOLDOWN_TICKS;

/** Hold length at a playback speed: shorter when hurrying, none at 4x. */
export const killHoldSeconds = (speed: number): number => {
  if (speed >= 4) return 0;
  return speed >= 2 ? KILL_HOLD_SECONDS / 2 : KILL_HOLD_SECONDS;
};

/** Scene speed, 0..1, `elapsed` viewer seconds into a hold of `seconds`. */
export const killHoldRate = (elapsed: number, seconds: number): number => {
  if (elapsed >= seconds) return 1;
  const eased = Math.max(0, 1 - (seconds - elapsed) / (seconds * EASE_SHARE));
  return KILL_HOLD_RATE + (1 - KILL_HOLD_RATE) * eased * eased * (3 - 2 * eased);
};
