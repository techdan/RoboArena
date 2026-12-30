/**
 * Direct-fire resolution from RoboSport's live resolver (RE §7b/§15).
 *
 * Hit and damage are rolled once per firing action at fire time (a Burst Gun
 * action is one roll, seg6:0x1DCE → 0x35D1 → one projectile). Projectile
 * travel may delay applying the result, but it never rerolls.
 */

import { resolveCover } from "./cover.js";
import { floorEuclideanDistance, isWithinFrontArc, isWithinScanCone } from "./geometry.js";
import {
  calculateDirectDamageRangeFromFactors,
  calculateLiveFireBreakdownFromFactors,
  type DirectDamageRange,
  type LiveFireScoreBreakdown,
} from "./liveFireMath.js";
import type { Rng } from "./rng.js";
import { ORIGINAL_RULES, tableAt, type Ruleset } from "./ruleset.js";
import type {
  AccuracyTier,
  ArenaTile,
  CoverClass,
  Heading,
  Posture,
  TileCoord,
  WeaponDefinition,
} from "./types.js";

export type FireResolution =
  | { readonly outcome: "out-of-range"; readonly distance: number }
  | { readonly outcome: "angle-blocked" }
  | { readonly outcome: "sight-blocked"; readonly stoppedAt: TileCoord }
  | {
      readonly outcome: "miss";
      readonly score: number;
      readonly threshold: number;
      readonly coverClass: CoverClass;
    }
  | {
      readonly outcome: "hit";
      readonly damage: number;
      readonly score: number;
      readonly threshold: number;
      readonly coverClass: CoverClass;
    };

export interface FireContext {
  readonly shooterTile: TileCoord;
  readonly shooterHeading: Heading;
  readonly shooterAccuracy: AccuracyTier;
  /**
   * Tile the shot resolves against. Aim & Fire only resolves against a robot
   * standing on its aimed tile; Scan & Fire uses the acquired robot's tile.
   */
  readonly targetTile: TileCoord;
  readonly targetPosture: Posture;
  readonly weapon: WeaponDefinition;
  readonly arenaTileAt: (tile: TileCoord) => ArenaTile | undefined;
  readonly rng: Rng;
  /** Damage stagger is active for this firing action (original field +0x1E). */
  readonly damageStaggered?: boolean;
  /** Selects the fire-control add and scan-strength penalty. Defaults to Aim & Fire. */
  readonly fireMode?: "aim" | "scan";
  /** Scan-grid sight value (0..16); Aim & Fire always passes 16. */
  readonly scanStrength?: number;
  /** Scan & Fire Maximum Distance (command parameter 1); indexes 0x1596. */
  readonly scanMaxDistance?: number;
  readonly rules?: Ruleset;
}

export interface LiveFireScoreInput {
  readonly accuracy: AccuracyTier;
  readonly distance: number;
  readonly coverClass: CoverClass;
  /** Target is on the shooter's tile or inside its closed ±45° front arc. */
  readonly targetInFrontArc: boolean;
  readonly damageStaggered?: boolean;
  readonly fireMode?: "aim" | "scan";
  readonly scanStrength?: number;
  readonly scanMaxDistance?: number;
}

/** Exact, presentation-safe explanation of the live-fire score lookup. */
export { distanceScoreAdjustment } from "./liveFireMath.js";
export type { DirectDamageRange, LiveFireScoreBreakdown } from "./liveFireMath.js";

export { fireControlAccuracyAdjustment } from "./constants.js";

export const calculateLiveFireScoreBreakdown = (
  input: LiveFireScoreInput,
  rules: Ruleset = ORIGINAL_RULES,
): LiveFireScoreBreakdown => {
  const { directFire } = rules;
  const fireMode = input.fireMode ?? "aim";
  const scanStrength = fireMode === "scan" ? (input.scanStrength ?? 16) : 16;
  const coverAdjustment = directFire.coverScore[input.coverClass];
  const distanceAccuracyAdjustment = tableAt(
    directFire.distanceScore[input.accuracy],
    input.distance,
  );
  const fireControlAdjustment =
    fireMode === "aim"
      ? tableAt(directFire.fireControlAdd, 0)
      : tableAt(directFire.fireControlAdd, Math.max(0, input.scanMaxDistance ?? 18));
  const damageStaggered = input.damageStaggered === true;
  return calculateLiveFireBreakdownFromFactors({
    fireMode,
    coverAdjustment,
    distanceAccuracyAdjustment,
    fireControlAdjustment,
    scanStrength,
    damageStaggered,
    targetInFrontArc: input.targetInFrontArc,
    hitThresholds: directFire.hitThresholds,
    scanPenalty: tableAt(directFire.scanPenaltyBySight, scanStrength),
    offArcScoreDivisor: directFire.offArcScoreDivisor,
  });
};

export const calculateLiveFireScore = (
  input: LiveFireScoreInput,
  rules: Ruleset = ORIGINAL_RULES,
): number => calculateLiveFireScoreBreakdown(input, rules).finalScore;

/** Exact direct-fire damage range before the authoritative RNG roll. */
export const calculateDirectDamageRange = (
  input: {
    readonly weapon: WeaponDefinition;
    readonly coverClass: CoverClass;
    readonly distance: number;
  },
  rules: Ruleset = ORIGINAL_RULES,
): DirectDamageRange | null => {
  const damageRoll = input.weapon.damageRoll;
  if (damageRoll === undefined) return null;
  const rawMinimum = damageRoll.base;
  const rawMaximum = damageRoll.base + damageRoll.mask;
  const coverAdjustment = rules.directFire.coverDamage[input.coverClass];
  const distanceAdjustment = tableAt(rules.directFire.distanceDamage, input.distance);
  return calculateDirectDamageRangeFromFactors({
    rawMinimum,
    rawMaximum,
    coverAdjustment,
    distanceAdjustment,
    bulletsPerClick: input.weapon.bulletsPerClick,
  });
};

const rollDirectDamage = (
  rng: Rng,
  weapon: WeaponDefinition,
  coverClass: CoverClass,
  distance: number,
  rules: Ruleset,
): number => {
  if (!weapon.damageRoll) {
    throw new Error(`resolveFire requires a direct-fire weapon; received ${weapon.id}`);
  }
  const raw = weapon.damageRoll.base + (rng.nextUint32() & weapon.damageRoll.mask);
  return Math.max(
    0,
    raw +
      rules.directFire.coverDamage[coverClass] +
      tableAt(rules.directFire.distanceDamage, distance),
  );
};

export const resolveFire = (ctx: FireContext): FireResolution => {
  const rules = ctx.rules ?? ORIGINAL_RULES;
  // The original validator order is cone, sight, then range (seg76:0x0775..0x081C).
  if (!isWithinScanCone(ctx.shooterTile, ctx.shooterHeading, ctx.targetTile)) {
    return { outcome: "angle-blocked" };
  }
  const cover = resolveCover({
    from: ctx.shooterTile,
    to: ctx.targetTile,
    targetPosture: ctx.targetPosture,
    arenaTileAt: ctx.arenaTileAt,
    rules,
  });
  if (cover.outcome === "blocked") {
    return { outcome: "sight-blocked", stoppedAt: cover.stoppedAt };
  }
  const distance = floorEuclideanDistance(ctx.shooterTile, ctx.targetTile);
  if (distance > ctx.weapon.maxRange) {
    return { outcome: "out-of-range", distance };
  }

  const scoreInput: LiveFireScoreInput = {
    accuracy: ctx.shooterAccuracy,
    distance,
    coverClass: cover.coverClass,
    targetInFrontArc: isWithinFrontArc(ctx.shooterTile, ctx.shooterHeading, ctx.targetTile),
    ...(ctx.damageStaggered === undefined ? {} : { damageStaggered: ctx.damageStaggered }),
    ...(ctx.fireMode === undefined ? {} : { fireMode: ctx.fireMode }),
    ...(ctx.scanStrength === undefined ? {} : { scanStrength: ctx.scanStrength }),
    ...(ctx.scanMaxDistance === undefined ? {} : { scanMaxDistance: ctx.scanMaxDistance }),
  };
  const score = calculateLiveFireScore(scoreInput, rules);
  const threshold = rules.directFire.hitThresholds[score] ?? 0;
  const roll = ctx.rng.nextUint32() & 0xff;
  if (roll >= threshold) {
    return { outcome: "miss", score, threshold, coverClass: cover.coverClass };
  }

  return {
    outcome: "hit",
    damage: rollDirectDamage(ctx.rng, ctx.weapon, cover.coverClass, distance, rules),
    score,
    threshold,
    coverClass: cover.coverClass,
  };
};
