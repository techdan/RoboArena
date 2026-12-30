/**
 * The movie's one public feed: what is on screen right now, announced as it is
 * drawn. Damage numbers and sound both listen here.
 *
 * Cues fire at the moment the viewer sees the thing happen (a hit is announced
 * when the shot arrives, not when it is fired) and only while the movie plays.
 * Jumping to another moment announces a `seek` and no cues. A cue only ever
 * describes an event the server sent this viewer.
 */

import type { TileCoord, WeaponId } from "../engine/types";

export type MovieCue = { readonly tick: number } & (
  | {
      readonly kind: "shot";
      readonly robotId: string;
      readonly weapon: WeaponId;
      readonly at: TileCoord;
      readonly toward: TileCoord;
    }
  | {
      /** A shot arriving. `blocked`: it stopped on a wall. `blast`: it exploded. */
      readonly kind: "impact";
      readonly weapon: WeaponId;
      readonly at: TileCoord;
      readonly result: "hit" | "miss" | "blocked" | "blast";
      readonly shooterId?: string;
    }
  | {
      readonly kind: "damage";
      readonly robotId: string;
      readonly at: TileCoord;
      readonly amount: number;
      /** Share of the robot's full health this hit took, 0..1. */
      readonly share: number;
      readonly damageKind: "direct" | "blast" | "zap";
      /** Absent when the viewer could not see who did it. */
      readonly sourceId?: string;
    }
  | { readonly kind: "destroyed"; readonly robotId: string; readonly at: TileCoord }
  | {
      readonly kind: "move";
      readonly robotId: string;
      readonly at: TileCoord;
      /** Two tiles in one order: a run rather than a step. */
      readonly double: boolean;
    }
  | { readonly kind: "deploy"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "land"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "posture"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "turn"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "lock-on"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "spotted"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "lost"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "zap"; readonly robotId: string; readonly at: TileCoord }
  | { readonly kind: "bomb-placed"; readonly robotId: string; readonly at: TileCoord }
  | {
      readonly kind: "explosion";
      readonly source: "bomb" | "self-destruct";
      readonly at: TileCoord;
    }
);

export type MovieStatus = "loading" | "lead-in" | "playing" | "paused" | "ended";

export interface MovieState {
  readonly status: MovieStatus;
  readonly turnNumber: number;
  /** Game time of the frame on screen. */
  readonly tick: number;
  readonly seconds: number;
  readonly durationSeconds: number;
  /** The playback speed the viewer picked. */
  readonly speed: number;
  /** 1, or below it during a kill's slow motion. The movie runs at `speed * pace`. */
  readonly pace: number;
  readonly reducedMotion: boolean;
}

/** What the player reports; the feed keeps the pace, which the scene reports. */
export type PlayerState = Omit<MovieState, "pace">;

export type MovieFeedMessage =
  | { readonly type: "cue"; readonly cue: MovieCue }
  | {
      readonly type: "state";
      readonly state: MovieState;
      /** `seek`: the movie jumped, so anything still sounding or floating is stale. */
      readonly change: "status" | "time" | "speed" | "pace" | "seek";
    };

/** Where a tile is on screen: `pan` -1 left to 1 right, `nearness` 0 far to 1 close. */
export interface ScreenPlace {
  readonly pan: number;
  readonly nearness: number;
}

export interface MovieFeed {
  readonly state: MovieState;
  subscribe(listener: (message: MovieFeedMessage) => void): () => void;
  /** Where the camera currently shows a tile, for stereo and volume. */
  placeOf(at: TileCoord): ScreenPlace;
  /**
   * Seconds as the picture counts them. Only differences mean anything. They run
   * slow during a kill's slow motion, and fall behind when frames are skipped.
   */
  clock(): number;
}

const CENTRE: ScreenPlace = { pan: 0, nearness: 0.5 };

/** The player's end of the feed: it publishes, everyone else subscribes. */
export class MovieFeedSource implements MovieFeed {
  /** Set by the renderer once it can project tiles. */
  locate: ((at: TileCoord) => ScreenPlace) | null = null;
  /** Set by a renderer that keeps its own time; the flat board does not. */
  readClock: (() => number) | null = null;
  private readonly listeners = new Set<(message: MovieFeedMessage) => void>();

  private current: MovieState;

  constructor(first: PlayerState) {
    this.current = { ...first, pace: 1 };
  }

  get state(): MovieState {
    return this.current;
  }

  subscribe(listener: (message: MovieFeedMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  placeOf(at: TileCoord): ScreenPlace {
    return this.locate?.(at) ?? CENTRE;
  }

  clock(): number {
    return this.readClock?.() ?? performance.now() / 1000;
  }

  cue(cue: MovieCue): void {
    this.send({ type: "cue", cue });
  }

  /** Publishes a new state; `seek` marks a jump rather than normal progress. */
  update(player: PlayerState, seek = false): void {
    const last = this.current;
    const next = { ...player, pace: seek ? 1 : last.pace };
    this.current = next;
    if (seek) this.send({ type: "state", state: next, change: "seek" });
    if (next.status !== last.status) this.send({ type: "state", state: next, change: "status" });
    if (next.speed !== last.speed) this.send({ type: "state", state: next, change: "speed" });
    if (!seek && next.tick !== last.tick) this.send({ type: "state", state: next, change: "time" });
  }

  /** The scene says so every frame; only a change is passed on. */
  setPace(pace: number): void {
    if (pace === this.current.pace) return;
    this.current = { ...this.current, pace };
    this.send({ type: "state", state: this.current, change: "pace" });
  }

  private send(message: MovieFeedMessage): void {
    for (const listener of [...this.listeners]) listener(message);
  }
}
