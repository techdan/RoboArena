/**
 * Keeps the sound of a movie in step with its picture.
 *
 * The player reports each beat it shows and how it got there. This class keeps a
 * movie clock, hands sounds to the engine slightly ahead of time, and takes them
 * back when the movie pauses, jumps or changes speed. It never looks backwards:
 * a jump silences what was coming and plays nothing until the movie moves on.
 */

import { TICKS_PER_SECOND } from "../engine/constants";
import type { TileCoord } from "../engine/types";
import { effectDefinition, type EffectId } from "./catalog";
import type { SoundCue, SoundCues } from "./cues";
import type { ScreenPoint } from "./placement";

export interface PlayRequest {
  readonly effect: EffectId;
  readonly gain: number;
  /** On the engine's clock. */
  readonly when: number;
  readonly point?: ScreenPoint | undefined;
  readonly toPoint?: ScreenPoint | undefined;
  /** How long a lasting sound goes on, in real seconds. */
  readonly seconds?: number | undefined;
  /** Playback pitch and speed, 1 is as recorded. */
  readonly rate?: number | undefined;
}

export interface PlayingSound {
  readonly startsAt: number;
  readonly endsAt: number;
  stop(fadeSeconds: number): void;
}

/** The part of the engine a soundtrack needs. */
export interface SoundOutput {
  now(): number;
  play(request: PlayRequest): PlayingSound | null;
}

/** How the player arrived at a beat. */
export type BeatArrival =
  /** Playback reached it. */
  | "play"
  /** The viewer stepped forward by one. */
  | "step"
  /** Anything else: scrubbing, restarting, jumping to a moment, stepping back. */
  | "seek";

/** Beats passed over in one frame still sound if they are at most this old. */
const CATCH_UP_TICKS = 15;
const PAUSE_FADE_SECONDS = 0.12;
const SEEK_FADE_SECONDS = 0.05;

/**
 * Slow motion lowers and stretches sounds, but far less than the picture slows,
 * so a quarter-speed blast is deep rather than a drone. Fast playback keeps the
 * normal pitch: raising it makes heavy machines sound like toys.
 */
export const rateForSpeed = (speed: number): number =>
  speed >= 1 ? 1 : Math.max(0.6, Math.pow(Math.max(speed, 0.01), 0.3));

interface Scheduled {
  readonly cue: SoundCue;
  /** When it is due on the movie clock, in seconds at normal speed. */
  readonly due: number;
  sound: PlayingSound | null;
}

export class Soundtrack {
  private clock = 0;
  private measuredAt = 0;
  private running = false;
  private speed = 1;
  private lastTick = -1;
  /** The beat last played, so reporting it twice does not sound it twice. */
  private soundedTick = -1;
  private scheduled: Scheduled[] = [];

  constructor(
    private readonly output: SoundOutput,
    private readonly cues: SoundCues,
    private readonly screenOf: (tile: TileCoord) => ScreenPoint | undefined = () => undefined,
  ) {
    this.measuredAt = output.now();
  }

  /** Sounds waiting to start or still sounding. */
  get active(): number {
    this.forgetFinished();
    return this.scheduled.length;
  }

  /** The player now shows `tick`. */
  beat(tick: number, arrival: BeatArrival, speed = this.speed): void {
    this.advance();
    const previous = this.lastTick;
    this.lastTick = tick;
    if (arrival === "seek" || tick < previous) {
      this.silence(SEEK_FADE_SECONDS);
      this.speed = Math.max(0.01, speed);
      this.soundedTick = -1;
      return;
    }
    if (tick === this.soundedTick) return;
    this.soundedTick = tick;
    if (speed !== this.speed) this.setSpeed(speed);
    this.running = true;
    const continuing = arrival === "play" && previous >= 0;
    // One slow frame may pass several beats. Recent ones are joined in progress;
    // anything older is let go rather than played in a heap.
    for (const [cueTick, list] of this.cues) {
      if (cueTick > tick || tick - cueTick > CATCH_UP_TICKS) continue;
      if (cueTick !== tick && (!continuing || cueTick <= previous)) continue;
      const late = (tick - cueTick) / TICKS_PER_SECOND;
      for (const cue of list)
        this.start({ cue, due: this.clock + Math.max(0, cue.delay - late), sound: null });
    }
  }

  pause(): void {
    if (!this.running) return;
    this.advance();
    this.running = false;
    this.withdraw(PAUSE_FADE_SECONDS);
  }

  resume(): void {
    if (this.running) return;
    this.advance();
    this.running = true;
    this.reschedule();
  }

  setSpeed(speed: number): void {
    if (speed === this.speed) return;
    this.advance();
    this.speed = Math.max(0.01, speed);
    if (!this.running) return;
    this.withdraw(null);
    this.reschedule();
  }

  /** Stops everything, for good. */
  dispose(): void {
    this.silence(SEEK_FADE_SECONDS);
    this.running = false;
  }

  /** Brings the movie clock up to now. */
  private advance(): void {
    const now = this.output.now();
    if (this.running) this.clock += Math.max(0, now - this.measuredAt) * this.speed;
    this.measuredAt = now;
    this.forgetFinished();
  }

  private forgetFinished(): void {
    const now = this.output.now();
    this.scheduled = this.scheduled.filter((item) =>
      item.sound === null ? !this.running : item.sound.endsAt > now,
    );
  }

  private silence(fadeSeconds: number): void {
    for (const item of this.scheduled) item.sound?.stop(fadeSeconds);
    this.scheduled = [];
  }

  /**
   * Takes back sounds that have not begun, and lasting ones, so they can be set
   * again at a new time. One-shots already ringing fade over `fadeSeconds`, or
   * ring on when it is null.
   */
  private withdraw(fadeSeconds: number | null): void {
    const now = this.output.now();
    this.scheduled = this.scheduled.filter((item) => {
      if (item.sound === null) return true;
      const begun = item.sound.startsAt <= now;
      const lasting = effectDefinition(item.cue.effect).play === "loop";
      if (begun && !lasting) {
        if (fadeSeconds !== null) item.sound.stop(fadeSeconds);
        return fadeSeconds === null;
      }
      item.sound.stop(begun ? 0.03 : 0);
      item.sound = null;
      return true;
    });
  }

  private reschedule(): void {
    const waiting = this.scheduled.filter((item) => item.sound === null);
    this.scheduled = this.scheduled.filter((item) => item.sound !== null);
    for (const item of waiting) this.start(item);
  }

  private start(item: Scheduled): void {
    const { cue, due } = item;
    const passed = Math.max(0, this.clock - due);
    const seconds = cue.seconds === undefined ? undefined : (cue.seconds - passed) / this.speed;
    if (seconds !== undefined && seconds < 0.05) return;
    const sound = this.output.play({
      effect: cue.effect,
      gain: cue.gain,
      when: this.output.now() + Math.max(0, due - this.clock) / this.speed,
      point: this.screenOf(cue.at),
      toPoint: cue.to === undefined ? undefined : this.screenOf(cue.to),
      seconds,
      rate: rateForSpeed(this.speed),
    });
    if (sound !== null) this.scheduled.push({ cue, due, sound });
  }
}
