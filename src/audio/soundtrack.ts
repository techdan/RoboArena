/**
 * Keeps the sound of a movie in step with its picture.
 *
 * It goes by the picture's own clock, not by the time of day. That clock slows
 * down when a robot blows up, and falls behind when a busy graphics chip skips
 * frames, which is mostly during explosions. So sounds wait here and are handed
 * to the engine only just before they are due; a sound handed over early could
 * not be called back when the picture turns out to be late.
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

/** What a soundtrack asks of the picture. `MovieFeed` has both. */
export interface Picture {
  /** Seconds, as the picture counts them. */
  clock(): number;
  placeOf(tile: TileCoord): ScreenPlace;
}

/** Real seconds a sound is handed over early, so that it starts on time. */
export const LOOKAHEAD_SECONDS = 0.06;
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

interface Waiting {
  readonly cue: SoundCue;
  /** When it is due on the picture's clock. */
  readonly due: number;
  /** The viewer's speed when its beat began; the picture keeps to it as well. */
  readonly speed: number;
}

interface Playing extends Waiting {
  readonly sound: PlayingSound;
}

export class Soundtrack {
  private pace = 1;
  private waiting: Waiting[] = [];
  private playing: Playing[] = [];

  constructor(
    private readonly output: SoundOutput,
    private readonly cues: SoundCues,
    private readonly picture: Picture,
  ) {}

  /** Sounds waiting to start or still sounding. */
  get active(): number {
    this.forgetFinished();
    return this.waiting.length + this.playing.length;
  }

  /** The movie has moved on to the beat at `tick`, at the speed the viewer picked. */
  beat(tick: number, speed: number): void {
    const now = this.picture.clock();
    const at = Math.max(0.01, speed);
    for (const cue of this.cues.get(tick) ?? [])
      this.waiting.push({ cue, due: now + cue.delay / at, speed: at });
    this.advance();
  }

  /** Starts what is due. Call it often: at least once every `LOOKAHEAD_SECONDS`. */
  advance(): void {
    this.forgetFinished();
    if (this.waiting.length === 0) return;
    const until = this.picture.clock() + LOOKAHEAD_SECONDS * this.pace;
    const due = this.waiting.filter((item) => item.due <= until);
    this.waiting = this.waiting.filter((item) => item.due > until);
    for (const item of due) this.start(item);
  }

  /**
   * How fast the picture's clock runs: 1, or less during a kill's slow motion.
   * Shots already ringing ring on. Those handed over but not yet begun go back to
   * waiting, and lasting sounds are swapped for ones that end with the picture.
   */
  setPace(pace: number): void {
    if (pace === this.pace) return;
    this.pace = Math.max(0.01, pace);
    this.forgetFinished();
    const now = this.output.now();
    const kept: Playing[] = [];
    for (const item of this.playing) {
      const begun = item.sound.startsAt <= now;
      if (begun && effectDefinition(item.cue.effect).play !== "loop") {
        kept.push(item);
        continue;
      }
      item.sound.stop(begun ? SWAP_FADE_SECONDS : 0);
      this.waiting.push(item);
    }
    this.playing = kept;
    this.advance();
  }

  /** Silences everything: the movie jumped or closed, so all of it is stale. */
  cut(): void {
    this.forgetFinished();
    for (const { sound } of this.playing) sound.stop(CUT_FADE_SECONDS);
    this.playing = [];
    this.waiting = [];
    this.pace = 1;
  }

  private forgetFinished(): void {
    const now = this.output.now();
    this.playing = this.playing.filter(({ sound }) => sound.endsAt > now);
  }

  private start({ cue, due, speed }: Waiting): void {
    const now = this.picture.clock();
    const passed = Math.max(0, now - due);
    const seconds =
      cue.seconds === undefined ? undefined : (cue.seconds / speed - passed) / this.pace;
    if (seconds !== undefined && seconds < SHORTEST_SECONDS) return;
    const sound = this.output.play({
      effect: cue.effect,
      gain: cue.gain,
      when: this.output.now() + Math.max(0, due - now) / this.pace,
      place: this.picture.placeOf(cue.at),
      toPlace: cue.to === undefined ? undefined : this.picture.placeOf(cue.to),
      seconds,
      rate: rateForSpeed(speed * this.pace),
    });
    if (sound !== null) this.playing.push({ cue, due, speed, sound });
  }
}
