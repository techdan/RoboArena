/** Where a sound sits for the listener, from where it happens on the screen. */

/** 0,0 is the middle of the picture; -1 and 1 are its edges. */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface Placement {
  /** -1 is left, 1 is right. */
  readonly pan: number;
  readonly gain: number;
  /** Everything above this is dulled; undefined leaves the sound bright. */
  readonly cutoff: number | undefined;
  /** Multiplies the share sent to the arena echo. */
  readonly echo: number;
}

/** Never fully in one ear, which is tiring on headphones and lost on one speaker. */
const WIDEST_PAN = 0.75;
const QUIETEST = 0.22;

/** Used when there is no picture to ask, such as the still board. */
export const CENTRED: Placement = { pan: 0, gain: 0.85, cutoff: undefined, echo: 1 };

export const placeSound = (point: ScreenPoint | undefined): Placement => {
  if (point === undefined || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return CENTRED;
  const distance = Math.hypot(point.x, point.y);
  const beyond = Math.max(0, distance - 1.2);
  return {
    pan: Math.min(1, Math.max(-1, point.x)) * WIDEST_PAN,
    gain: Math.max(QUIETEST, 1 / (1 + 0.32 * distance * distance)),
    // Off the screen a sound loses its edge as well as its level.
    cutoff: beyond === 0 ? undefined : Math.max(1400, 9000 / (1 + 2.2 * beyond)),
    echo: 1 + 0.5 * Math.min(2, distance),
  };
};
