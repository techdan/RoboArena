/**
 * The chance that one robot's shot hits another, from the engine's own tables
 * (docs/spec.md §6). Nothing here rolls dice or knows more than its arguments.
 */

import {
  calculateDirectDamageRange,
  calculateLiveFireScoreBreakdown,
  type DirectDamageRange,
} from "../../engine/firing";
import { resolveCover } from "../../engine/cover";
import { floorEuclideanDistance, isWithinFrontArc, isWithinScanCone } from "../../engine/geometry";
import { tableAt, type Ruleset } from "../../engine/ruleset";
import type {
  AccuracyTier,
  CoverClass,
  Heading,
  Posture,
  TileCoord,
  WeaponDefinition,
} from "../../engine/types";
import type { IntelBoard } from "./board";

/** Every engine hit table is a chance out of this many. */
export const CHANCE_SCALE = 256;

export type ShotStatus = "eligible" | "angle-blocked" | "sight-blocked" | "out-of-range";

export interface EligibleShot {
  readonly status: "eligible";
  readonly distance: number;
  readonly coverClass: CoverClass;
  /** Chance out of 256; exact, unlike the rounded percentage. */
  readonly threshold: number;
  readonly chancePercent: number;
  readonly fireMode: "aim" | "scan";
  /** Damage of one hit before it is cut to the health that is left. */
  readonly damage: DirectDamageRange | null;
}

export type ShotOdds =
  EligibleShot | { readonly status: Exclude<ShotStatus, "eligible">; readonly distance: number };

export interface ShotInput {
  readonly board: IntelBoard;
  readonly from: TileCoord;
  /** Null when the facing is unknown: the shooter is taken to have turned to face the tile. */
  readonly heading: Heading | null;
  readonly to: TileCoord;
  readonly posture: Posture;
  readonly accuracy: AccuracyTier;
  readonly weapon: WeaponDefinition;
}

export type FireMode =
  { readonly fireMode: "aim" } | { readonly fireMode: "scan"; readonly maxDistance: number };

/** Odds for one weapon in one fire mode. */
export const shotOdds = (input: ShotInput, mode: FireMode): ShotOdds => {
  const { board, from, heading, to, weapon } = input;
  const distance = floorEuclideanDistance(from, to);
  // The original validator order is cone, sight, then range.
  if (heading !== null && !isWithinScanCone(from, heading, to))
    return { status: "angle-blocked", distance };
  const sight = board.sightBetween(from, to);
  if (sight === 0) return { status: "sight-blocked", distance };
  const reach =
    mode.fireMode === "scan" ? Math.min(mode.maxDistance, weapon.maxRange) : weapon.maxRange;
  if (distance > reach) return { status: "out-of-range", distance };
  const cover = resolveCover({
    from,
    to,
    targetPosture: input.posture,
    arenaTileAt: board.tileAt,
    rules: board.rules,
  });
  if (cover.outcome === "blocked") return { status: "sight-blocked", distance };
  const breakdown = calculateLiveFireScoreBreakdown(
    {
      accuracy: input.accuracy,
      distance,
      coverClass: cover.coverClass,
      targetInFrontArc: heading === null || isWithinFrontArc(from, heading, to),
      fireMode: mode.fireMode,
      ...(mode.fireMode === "scan"
        ? { scanStrength: sight, scanMaxDistance: mode.maxDistance }
        : {}),
    },
    board.rules,
  );
  return {
    status: "eligible",
    distance,
    coverClass: cover.coverClass,
    threshold: breakdown.threshold,
    chancePercent: breakdown.chancePercent,
    fireMode: mode.fireMode,
    damage: calculateDirectDamageRange(
      { weapon, coverClass: cover.coverClass, distance },
      board.rules,
    ),
  };
};

/** The Scan & Fire Maximum Distance that aims best while still reaching `distance`. */
const bestScanDistance = (distance: number, maxRange: number, rules: Ruleset): number => {
  const { fireControlAdd } = rules.directFire;
  let best = Math.max(1, distance);
  for (let candidate = best + 1; candidate <= maxRange; candidate += 1)
    if (tableAt(fireControlAdd, candidate) > tableAt(fireControlAdd, best)) best = candidate;
  return best;
};

/**
 * The best chance the shooter could give itself with either command. An
 * enemy's orders are unknown, so its Scan & Fire is taken at the setting that
 * suits this distance best.
 */
export const bestShotOdds = (input: ShotInput): ShotOdds => {
  const aimed = shotOdds(input, { fireMode: "aim" });
  if (aimed.status !== "eligible") return aimed;
  const scanned = shotOdds(input, {
    fireMode: "scan",
    maxDistance: bestScanDistance(aimed.distance, input.weapon.maxRange, input.board.rules),
  });
  return scanned.status === "eligible" && scanned.threshold > aimed.threshold ? scanned : aimed;
};
