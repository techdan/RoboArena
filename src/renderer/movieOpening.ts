/**
 * How a turn movie opens: it plays by itself, unless the viewer asked their
 * system for less motion, paused this same movie earlier, or saw it to the end.
 */

export type MovieOpening =
  /** Announce the turn, then play. */
  | "play"
  /** Show the first picture and a play button. */
  | "wait"
  /** Already watched: go straight to what happened. */
  | "recap";

export const openingFor = (input: {
  readonly reducedMotion: boolean;
  readonly pausedEarlier: boolean;
  readonly index: number;
  readonly lastIndex: number;
}): MovieOpening => {
  if (input.index > 0 && input.index >= input.lastIndex) return "recap";
  return input.reducedMotion || input.pausedEarlier ? "wait" : "play";
};

const PAUSED_KEY = "roboarena.moviePaused";

/** Whether the viewer left this movie paused; only the latest one is remembered. */
export const wasPaused = (movieKey: string): boolean => {
  try {
    return window.localStorage.getItem(PAUSED_KEY) === movieKey;
  } catch {
    return false;
  }
};

export const rememberPaused = (movieKey: string, paused: boolean): void => {
  try {
    if (paused) window.localStorage.setItem(PAUSED_KEY, movieKey);
    else if (window.localStorage.getItem(PAUSED_KEY) === movieKey)
      window.localStorage.removeItem(PAUSED_KEY);
  } catch {
    // Storage can be unavailable (private mode); the movie then opens playing.
  }
};
