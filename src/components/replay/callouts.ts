/**
 * The words that pop up where a shot lands: damage, "Miss", "Blocked", and a
 * robot going down; and "Spotted" where an enemy first came into view, which
 * outlasts one that is gone again in a blink. Hits that come close together add up into one number, so a
 * burst reads as "46" rather than six numbers on top of each other.
 */

import type { TileCoord } from "../../engine/types";
import type { MovieCue } from "../../renderer/movieFeed";

export type CalloutKind = "damage" | "miss" | "blocked" | "down" | "spotted";

export interface Callout {
  readonly id: number;
  readonly kind: CalloutKind;
  /** The robot it belongs to; null for a shot that landed on bare ground. */
  readonly robotId: string | null;
  readonly at: TileCoord;
  /** It happened to one of the viewer's own robots. */
  readonly own: boolean;
  text: string;
  /** 0..1: how much this mattered, which sets its size. */
  weight: number;
  /** Seconds it has been showing. */
  age: number;
  readonly life: number;
}

interface Tally {
  amount: number;
  count: number;
  /** " Lost" once the robot this damage was done to is down. */
  end: string;
}

const LIFE_SECONDS: Readonly<Record<CalloutKind, number>> = {
  damage: 1.4,
  miss: 0.9,
  blocked: 0.9,
  down: 1.8,
  spotted: 1.8,
};
/** Hits on one robot this close together share a number. */
const MERGE_SECONDS = 0.6;
const MAX_SHOWING = 14;

export class CalloutPool {
  readonly showing: Callout[] = [];
  private readonly tallies = new Map<number, Tally>();
  /** Enemies already announced since the last jump. */
  private readonly met = new Set<string>();
  private nextId = 1;

  constructor(private readonly isOwn: (robotId: string) => boolean) {}

  add(cue: MovieCue): void {
    if (cue.kind === "damage") {
      const open = this.open("damage", (callout) => callout.robotId === cue.robotId);
      if (open !== undefined) {
        const tally = this.tallies.get(open.id);
        if (tally !== undefined) tally.amount += cue.amount;
        open.text = `−${tally?.amount ?? cue.amount}${tally?.end ?? ""}`;
        open.weight = Math.min(1, open.weight + cue.share);
        open.age = 0;
        return;
      }
      this.push("damage", cue.robotId, cue.at, `−${cue.amount}`, cue.share, cue.amount);
    } else if (cue.kind === "impact" && (cue.result === "miss" || cue.result === "blocked")) {
      this.count(cue.result, cue.result === "miss" ? "Miss" : "Blocked", cue.at);
    } else if (cue.kind === "spotted") {
      if (this.met.has(cue.robotId)) return;
      this.met.add(cue.robotId);
      this.count("spotted", "Spotted", cue.at);
    } else if (cue.kind === "destroyed") {
      const word = this.isOwn(cue.robotId) ? "Lost" : "Destroyed";
      const damage = this.showing.find(
        (callout) => callout.kind === "damage" && callout.robotId === cue.robotId,
      );
      const tally = damage === undefined ? undefined : this.tallies.get(damage.id);
      if (damage === undefined || tally === undefined) {
        this.push("down", cue.robotId, cue.at, word, 1, 0);
        return;
      }
      tally.end = ` ${word}`;
      damage.text = `−${tally.amount}${tally.end}`;
      damage.weight = Math.max(damage.weight, 0.25);
      damage.age = 0;
    }
  }

  /** Moves on by `seconds` of playing time; a paused movie keeps its words. */
  advance(seconds: number): void {
    for (const callout of this.showing) callout.age += seconds;
    this.drop((callout) => callout.age >= callout.life);
  }

  clear(): void {
    this.met.clear();
    this.drop(() => true);
  }

  /** One word per tile, with how many times it happened there. */
  private count(kind: CalloutKind, word: string, at: TileCoord): void {
    const open = this.open(kind, (callout) => callout.at.x === at.x && callout.at.y === at.y);
    if (open === undefined) {
      this.push(kind, null, at, word, 0, 0);
      return;
    }
    const tally = this.tallies.get(open.id);
    if (tally !== undefined) tally.count += 1;
    open.text = `${word} ×${tally?.count ?? 2}`;
    open.age = 0;
  }

  private open(kind: CalloutKind, matches: (callout: Callout) => boolean): Callout | undefined {
    return this.showing.find(
      (callout) => callout.kind === kind && callout.age < MERGE_SECONDS && matches(callout),
    );
  }

  private push(
    kind: CalloutKind,
    robotId: string | null,
    at: TileCoord,
    text: string,
    weight: number,
    amount: number,
  ): void {
    const id = this.nextId;
    this.nextId += 1;
    this.tallies.set(id, { amount, count: 1, end: "" });
    this.showing.push({
      id,
      kind,
      robotId,
      at,
      own: robotId !== null && this.isOwn(robotId),
      text,
      weight: Math.min(1, weight),
      age: 0,
      life: LIFE_SECONDS[kind],
    });
    if (this.showing.length <= MAX_SHOWING) return;
    // Too much at once: the oldest miss goes before any damage.
    const spare = this.showing.find(({ kind: other }) => other === "miss" || other === "blocked");
    const gone = spare ?? this.showing[0];
    this.drop((callout) => callout === gone);
  }

  private drop(when: (callout: Callout) => boolean): void {
    for (let index = this.showing.length - 1; index >= 0; index -= 1) {
      const callout = this.showing[index];
      if (callout === undefined || !when(callout)) continue;
      this.showing.splice(index, 1);
      this.tallies.delete(callout.id);
    }
  }
}
