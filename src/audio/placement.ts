/** Where a sound sits for the listener, from where it happens on the screen. */

import type { ScreenPlace } from "../renderer/movieFeed";

export interface Placement {
  /** -1 is left, 1 is right. */
  readonly pan: number;
  readonly gain: number;
  /** Multiplies the share sent to the arena echo. */
  readonly echo: number;
}

/** Never fully in one ear, which is tiring on headphones and lost on one speaker. */
const WIDEST_PAN = 0.75;
/**
 * Level by nearness. Measured in the movie: the camera that follows the action
 * sits at about 0.35, the view of the whole arena at about 0.05. So the first is
 * nearly full level and the second 1.5 dB below it.
 */
const FAR_GAIN = 0.72;
const GAIN_PER_NEARNESS = 0.5;

/** Used for buttons, and when there is no picture to ask. */
export const CENTRED: Placement = { pan: 0, gain: 0.85, echo: 1 };

export const placeSound = (place: ScreenPlace | undefined): Placement => {
  if (place === undefined || !Number.isFinite(place.pan) || !Number.isFinite(place.nearness))
    return CENTRED;
  const pan = Math.min(1, Math.max(-1, place.pan));
  const nearness = Math.min(1, Math.max(0, place.nearness));
  return {
    pan: pan * WIDEST_PAN,
    gain: Math.min(1, FAR_GAIN + GAIN_PER_NEARNESS * nearness) / (1 + 0.32 * pan * pan),
    echo: 1.4 - 0.4 * nearness + 0.3 * Math.abs(pan),
  };
};
