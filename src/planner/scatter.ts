/**
 * How far a grenade or missile can land from the tile it was thrown at, for
 * the planner's cards and the Field Guide.
 *
 * The browser bundle cannot import `engine/originalTiming.ts`, so this holds
 * the ranges of its draws (docs/spec.md §8) and `scatter.test.ts` checks them
 * against every landing point the engine itself can produce.
 */

import { floorEuclideanDistance, isWithinFrontArc } from "../engine/geometry";
import type { Heading, TileCoord, WeaponId } from "../engine/types";

export type ExplosiveWeapon = "grenade-launcher" | "missile-launcher";

export const isExplosive = (weapon: WeaponId): weapon is ExplosiveWeapon =>
  weapon === "grenade-launcher" || weapon === "missile-launcher";

export interface ExplosiveSpread {
  /** The furthest it can land from the aimed tile, counted like a king's move. */
  readonly tiles: number;
  /** The throw itself can fall short or run long, not only drift. */
  readonly rangeError: boolean;
  /** Facing the target first would tighten it. */
  readonly turnHelps: boolean;
}

interface SpreadRule {
  readonly jitter: number;
  /** Throw length in sixteenths of the aimed distance. */
  readonly factor?: readonly [low: number, high: number];
}

const spreadRule = (weapon: ExplosiveWeapon, distance: number, inFront: boolean): SpreadRule => {
  if (weapon === "missile-launcher") {
    if (inFront) return { jitter: distance <= 12 ? 0 : 1 };
    return { jitter: distance <= 8 ? 1 : 2 };
  }
  if (inFront && distance <= 4) return { jitter: 0 };
  if (inFront && distance <= 8) return { jitter: 1 };
  if (distance <= 12) return { jitter: inFront ? 2 : 1, factor: [13, 20] };
  return { jitter: 2, factor: [10, 20] };
};

const worstMiss = (rule: SpreadRule, dx: number, dy: number): number => {
  const axis = (delta: number) =>
    Math.max(
      ...(rule.factor ?? [16]).map((factor) =>
        Math.abs(Math.trunc((delta * factor * 16) / 256) - delta),
      ),
    );
  return Math.max(axis(dx), axis(dy)) + rule.jitter;
};

export const explosiveSpread = (input: {
  readonly weapon: ExplosiveWeapon;
  readonly shooter: TileCoord;
  readonly heading: Heading;
  readonly target: TileCoord;
}): ExplosiveSpread => {
  const { weapon, shooter, heading, target } = input;
  const dx = target.x - shooter.x;
  const dy = target.y - shooter.y;
  const distance = floorEuclideanDistance(shooter, target);
  const inFront = isWithinFrontArc(shooter, heading, target);
  const rule = spreadRule(weapon, distance, inFront);
  const tiles = worstMiss(rule, dx, dy);
  return {
    tiles,
    rangeError: rule.factor !== undefined,
    turnHelps: !inFront && worstMiss(spreadRule(weapon, distance, true), dx, dy) < tiles,
  };
};

const tileCount = (tiles: number): string => `${tiles} tile${tiles === 1 ? "" : "s"}`;

/** The spread as one plain sentence for the aim card. */
export const spreadText = (spread: ExplosiveSpread): string => {
  if (spread.tiles === 0) return "Lands exactly here.";
  const miss = `Can land up to ${tileCount(spread.tiles)} off${spread.rangeError ? ", long or short" : ""}.`;
  return spread.turnHelps ? `${miss} Face this way for a truer shot.` : miss;
};

/** The whole rule in one line, for Scan & Fire and the Field Guide. */
export const SPREAD_RULE_TEXT: Readonly<Record<ExplosiveWeapon, string>> = {
  "grenade-launcher":
    "Grenades land exactly up to 4 tiles away, up to 1 tile off up to 8, and further off beyond that, long or short.",
  "missile-launcher":
    "Missiles land exactly up to 12 tiles away, and up to 1 tile off beyond that.",
};
