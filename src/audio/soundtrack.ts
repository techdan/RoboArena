/**
 * Keeps the sound of a movie in step with its picture.
 *
 * It runs on a copy of the scene's clock (`MovieClock`), which has two kinds of
 * speed. The one the viewer picks is worked into a beat when the beat starts, so
 * a change is first seen, and heard, on the next beat. A kill's slow motion
 * slows the clock itself, and with it everything still waiting to happen.
 *
 * There is no pause here because the picture has none: pausing only holds back
 * the next beat, and a robot already falling still lands.
 */

import type { TileCoord } from "../engine/types";
import type { ScreenPlace } from "../renderer/movieFeed";
import { effectDefinition, type EffectId } from "./catalog";
import type { SoundCue, SoundCues } from "./cues";

export interface PlayRequest {
  readonly effect: EffectId;
  readonly gain: number;
  /** On the engine's clock. */
  readonly when: number;
  readonly place?: ScreenPlace | undefined;
  /** Where a moving sound ends up. */
  readonly toPlace?: ScreenPlace | undefined;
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

const CUT_FADE_SECONDS = 0.05;
/** A lasting sound is swapped for one of a new length over this long. */
const SWAP_FADE_SECONDS = 0.03;
/** What is left of a lasting sound is not worth starting below this. */
const SHORTEST_SECONDS = 0.05;

/**
 * Slow motion lowers and stretches sounds, but far less than the picture slows,
 * so a quarter-speed blast is deep rather than a drone. Fast playback keeps the
 * normal pitch: raising it makes heavy machines sound like toys.
 */
export const rateForSpeed = (speed: number): number =>
  speed >= 1 ? 1 : Math.max(0.6, Math.pow(Math.max(speed, 0.01), 0.3));

interface Timed {
  readonly cue: SoundCue;
  /** When it is due on the scene's clock. */
  readonly due: number;
  /** The viewer's speed when its beat began. */
  readonly speed: number;
}

interface Playing extends Timed {
  readonly sound: PlayingSound;
}

export class Soundtrack {
  /** Scene seconds, as the picture counts them. */
  private clock = 0;
  private measuredAt: number;
  private pace = 1;
  private playing: Playing[] = [];

  constructor(
    private readonly output: SoundOutput,
    private readonly cues: SoundCues,
    private readonly placeOf: (tile: TileCoord) => ScreenPlace | undefined = () => undefined,
  ) {
    this.measuredAt = output.now();
  }

  /** Sounds waiting to start or still sounding. */
  get active(): number {
    this.forgetFinished();
    return this.playing.length;
  }

  /** The movie has moved on to the beat at `tick`, at the speed the viewer picked. */
  beat(tick: number, speed: number): void {
    this.advance();
    const at = Math.max(0.01, speed);
    for (const cue of this.cues.get(tick) ?? [])
      this.start({ cue, due: this.clock + cue.delay / at, speed: at });
  }

  /** How fast the scene's clock runs: 1, or less during a kill's slow motion. */
  setPace(pace: number): void {
    if (pace === this.pace) return;
    this.advance();
    this.pace = Math.max(0.01, pace);
    const now = this.output.now();
    const again: Timed[] = [];
    this.playing = this.playing.filter((item) => {
      const begun = item.sound.startsAt <= now;
      // A shot already ringing rings on; what is still to come is timed anew.
      if (begun && effectDefinition(item.cue.effect).play !== "loop") return true;
      item.sound.stop(begun ? SWAP_FADE_SECONDS : 0);
      again.push(item);
      return false;
    });
    for (const item of again) this.start(item);
  }

  /** Silences everything: the movie jumped or closed, so all of it is stale. */
  cut(): void {
    this.advance();
    for (const { sound } of this.playing) sound.stop(CUT_FADE_SECONDS);
    this.playing = [];
    this.pace = 1;
  }

  /** Brings the scene's clock up to now. */
  private advance(): void {
    const now = this.output.now();
    this.clock += Math.max(0, now - this.measuredAt) * this.pace;
    this.measuredAt = now;
    this.forgetFinished();
  }

  private forgetFinished(): void {
    const now = this.output.now();
    this.playing = this.playing.filter(({ sound }) => sound.endsAt > now);
  }

  private start({ cue, due, speed }: Timed): void {
    const passed = Math.max(0, this.clock - due);
    const seconds =
      cue.seconds === undefined ? undefined : (cue.seconds / speed - passed) / this.pace;
    if (seconds !== undefined && seconds < SHORTEST_SECONDS) return;
    const sound = this.output.play({
      effect: cue.effect,
      gain: cue.gain,
      when: this.output.now() + Math.max(0, due - this.clock) / this.pace,
      place: this.placeOf(cue.at),
      toPlace: cue.to === undefined ? undefined : this.placeOf(cue.to),
      seconds,
      rate: rateForSpeed(speed * this.pace),
    });
    if (sound !== null) this.playing.push({ cue, due, speed, sound });
  }
}
