/**
 * The 3D movie's one clock. The scene's animation and the player's beats (when
 * to show the next snapshot) both run on it, so a kill's slow motion holds the
 * whole movie instead of letting the next beat start early.
 */

import { killHoldRate } from "./killHold";

/** A beat that starts later than this after the last one ended is a new start. */
const MAX_CARRY_SECONDS = 0.1;

interface Beat {
  readonly due: number;
  readonly run: () => void;
}

export class MovieClock {
  /** Scene seconds since the scene was created. */
  now = 0;
  private holding: { elapsed: number; readonly seconds: number } | null = null;
  private beat: Beat | null = null;
  private lastDue = -Infinity;

  /** Moves on by `dt` viewer seconds; returns the scene seconds that passed. */
  advance(dt: number): number {
    let scene = dt;
    if (this.holding !== null) {
      scene = dt * killHoldRate(this.holding.elapsed, this.holding.seconds);
      this.holding.elapsed += dt;
      if (this.holding.elapsed >= this.holding.seconds) this.holding = null;
    }
    this.now += scene;
    const beat = this.beat;
    if (beat !== null && beat.due <= this.now) {
      this.beat = null;
      this.lastDue = beat.due;
      beat.run();
    }
    return scene;
  }

  /** Slows the scene for `seconds` of viewer time. */
  hold(seconds: number): void {
    if (seconds > 0) this.holding = { elapsed: 0, seconds };
  }

  release(): void {
    this.holding = null;
  }

  /**
   * Runs `run` once, `seconds` of scene time from now, or from the end of the
   * beat just before it, so frame rounding does not add up over a movie.
   * Returns a function that cancels it.
   */
  startBeat(seconds: number, run: () => void): () => void {
    const follows = this.now - this.lastDue <= MAX_CARRY_SECONDS;
    const beat: Beat = { due: (follows ? this.lastDue : this.now) + seconds, run };
    this.lastDue = -Infinity;
    this.beat = beat;
    return () => {
      if (this.beat === beat) this.beat = null;
    };
  }
}
