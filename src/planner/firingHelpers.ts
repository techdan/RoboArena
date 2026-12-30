/** Phase 10 authorized firing previews. These helpers never consume RNG or full enemy state. */

import {
  floorEuclideanDistance as floorDistance,
  isWithinFrontArc,
  scanRankPenalty,
  scanSightStrength,
  sightWalkTiles,
  targetCoverSamples,
} from "../engine/geometry";
import {
  calculateDirectDamageRangeFromFactors,
  calculateLiveFireBreakdownFromFactors,
  type DirectDamageRange,
  type LiveFireScoreBreakdown,
} from "../engine/liveFireMath";
import { tableAt, type Ruleset } from "../engine/ruleset";
import type {
  AccuracyTier,
  Arena,
  CoverClass,
  Heading,
  Posture,
  RobotState,
  RobotCommandSegment,
  Terrain,
  TileCoord,
  WeaponId,
} from "../engine/types";

const HEADING_VECTORS: Readonly<Record<Heading, readonly [number, number]>> = {
  N: [0, -1],
  NE: [1, -1],
  E: [1, 0],
  SE: [1, 1],
  S: [0, 1],
  SW: [-1, 1],
  W: [-1, 0],
  NW: [-1, -1],
};
export const WEAPON_LABELS: Readonly<Record<WeaponId, string>> = {
  rifle: "Rifle",
  "burst-gun": "Burst Gun",
  "auto-rifle": "Machine Gun",
  "missile-launcher": "Missile Launcher",
  "grenade-launcher": "Grenade Launcher",
};
const WEAPON_RESOLUTION: Readonly<Record<WeaponId, "direct-hit-roll" | "blast">> = {
  rifle: "direct-hit-roll",
  "burst-gun": "direct-hit-roll",
  "auto-rifle": "direct-hit-roll",
  "missile-launcher": "blast",
  "grenade-launcher": "blast",
};

export interface AuthorizedContact {
  readonly id: string;
  readonly label: string;
  readonly tile: TileCoord;
  readonly posture: Posture;
}

export interface HitEstimate {
  readonly posture: Posture;
  readonly coverClass: CoverClass;
  readonly coverSource:
    "none" | "target-bush" | "adjacent-bush" | "target-low-wall" | "adjacent-low-wall";
  readonly targetTerrain: Terrain;
  readonly score: number;
  readonly threshold: number;
  readonly chancePercent: number;
  readonly breakdown: LiveFireScoreBreakdown;
  readonly damageRange: DirectDamageRange | null;
}

export type HitChanceBand = "excellent" | "good" | "risky" | "poor" | "zero";

export const hitChanceBand = (chancePercent: number): HitChanceBand => {
  if (chancePercent >= 75) return "excellent";
  if (chancePercent >= 50) return "good";
  if (chancePercent >= 25) return "risky";
  if (chancePercent > 0) return "poor";
  return "zero";
};

export const targetingOpportunityTicks = (
  weapon: WeaponId,
  fireMode: "aim" | "scan",
  rules: Ruleset,
): number =>
  fireMode === "scan"
    ? rules.weapons[weapon].scanFiringIntervalTicks
    : rules.weapons[weapon].firingIntervalTicks;

export type AimPreviewStatus =
  "eligible" | "shooter-docked" | "out-of-range" | "angle-blocked" | "sight-blocked";

export interface AimPreview {
  readonly status: AimPreviewStatus;
  readonly distance: number;
  readonly target: TileCoord;
  readonly weapon: WeaponId;
  readonly authorizedContact: AuthorizedContact | null;
  readonly resolution: "direct-hit-roll" | "blast";
  readonly fireMode: "aim" | "scan";
  readonly scanStrength: number;
  /** Scan & Fire ranks this tile at distance +2 (outside the 90° front arc). */
  readonly scanRankPenalized: boolean;
  readonly estimates: readonly HitEstimate[];
  readonly stoppedAt?: TileCoord;
}

const projectedAmmo = (
  robot: RobotState,
  segments: readonly RobotCommandSegment[],
): Readonly<Record<WeaponId, number | "unlimited">> => {
  const ammo = { ...robot.ammo };
  for (const segment of segments) {
    if (segment.kind !== "aim-and-fire" && segment.kind !== "scan-and-fire") continue;
    const remaining = ammo[segment.weapon];
    if (remaining === "unlimited") continue;
    ammo[segment.weapon] =
      segment.kind === "scan-and-fire" || segment.repeat ? 0 : Math.max(0, remaining - 1);
  }
  return ammo;
};

export const projectedWeaponAmmo = (
  robot: RobotState,
  segments: readonly RobotCommandSegment[],
  weapon: WeaponId,
): number | "unlimited" => projectedAmmo(robot, segments)[weapon];

/**
 * Scan & Fire and repeat fire conservatively reserve all remaining finite ammo.
 * This keeps later commands legal regardless of hidden runtime acquisitions.
 */
export const availableWeapons = (
  robot: RobotState,
  segments: readonly RobotCommandSegment[] = [],
): readonly WeaponId[] => {
  const ammo = projectedAmmo(robot, segments);
  return [robot.definition.primaryWeapon, ...(robot.definition.secondaryWeapons ?? [])].filter(
    (weapon) => ammo[weapon] === "unlimited" || (ammo[weapon] ?? 0) > 0,
  );
};

export const isTileInScanGate = (from: TileCoord, heading: Heading, target: TileCoord): boolean => {
  const [headingX, headingY] = HEADING_VECTORS[heading];
  return headingX * (target.x - from.x) + headingY * (target.y - from.y) >= 0;
};

const terrainAt = (arena: Arena, tile: TileCoord) => arena.tiles[tile.y]?.[tile.x]?.terrain;

const coverAt = (
  arena: Arena,
  from: TileCoord,
  to: TileCoord,
  posture: Posture,
  rules: Ruleset,
): Pick<HitEstimate, "coverClass" | "coverSource"> => {
  if (from.x === to.x && from.y === to.y) return { coverClass: 4, coverSource: "none" };
  const samples = targetCoverSamples(from, to);
  const centerTerrain = terrainAt(arena, samples.center);
  const adjacentTerrains = [samples.major, samples.diagonal]
    .filter((tile): tile is TileCoord => tile !== undefined)
    .map((tile) => terrainAt(arena, tile));
  const coverSource: HitEstimate["coverSource"] =
    centerTerrain === "low-wall"
      ? "target-low-wall"
      : adjacentTerrains.includes("low-wall")
        ? "adjacent-low-wall"
        : centerTerrain === "bush"
          ? "target-bush"
          : adjacentTerrains.includes("bush")
            ? "adjacent-bush"
            : "none";
  const coverKind =
    coverSource === "target-low-wall" || coverSource === "adjacent-low-wall"
      ? "lowWall"
      : coverSource === "none"
        ? "open"
        : "bush";
  const coverClass = rules.cover[coverKind][posture];
  return { coverClass, coverSource };
};

const estimate = (
  arena: Arena,
  from: TileCoord,
  heading: Heading,
  target: TileCoord,
  posture: Posture,
  accuracy: AccuracyTier,
  weapon: WeaponId,
  fireMode: "aim" | "scan",
  scanStrength: number,
  maxDistance: number,
  rules: Ruleset,
): HitEstimate => {
  const { directFire } = rules;
  const distance = floorDistance(from, target);
  const { coverClass, coverSource } = coverAt(arena, from, target, posture, rules);
  const weaponDefinition = rules.weapons[weapon];
  const targetTerrain = terrainAt(arena, target) ?? "open";
  const breakdown = calculateLiveFireBreakdownFromFactors({
    fireMode,
    coverAdjustment: directFire.coverScore[coverClass],
    distanceAccuracyAdjustment: tableAt(directFire.distanceScore[accuracy], distance),
    fireControlAdjustment: tableAt(directFire.fireControlAdd, fireMode === "aim" ? 0 : maxDistance),
    scanStrength: fireMode === "scan" ? scanStrength : 16,
    // Damage stagger never reaches a shot in the original (RE §15).
    damageStaggered: false,
    targetInFrontArc: isWithinFrontArc(from, heading, target),
    hitThresholds: directFire.hitThresholds,
    scanPenalty: tableAt(directFire.scanPenaltyBySight, fireMode === "scan" ? scanStrength : 16),
    offArcScoreDivisor: directFire.offArcScoreDivisor,
  });
  const damageRoll = weaponDefinition.damageRoll;
  const damageRange =
    damageRoll === undefined
      ? null
      : calculateDirectDamageRangeFromFactors({
          rawMinimum: damageRoll.base,
          rawMaximum: damageRoll.base + damageRoll.mask,
          coverAdjustment: directFire.coverDamage[coverClass],
          distanceAdjustment: tableAt(directFire.distanceDamage, distance),
          bulletsPerClick: weaponDefinition.bulletsPerClick,
        });
  return {
    posture,
    coverClass,
    coverSource,
    targetTerrain,
    score: breakdown.finalScore,
    threshold: breakdown.threshold,
    chancePercent: breakdown.chancePercent,
    breakdown,
    damageRange,
  };
};

export const previewAim = (
  input: {
    readonly arena: Arena;
    readonly shooter: RobotState;
    readonly target: TileCoord;
    readonly weapon: WeaponId;
    readonly authorizedContacts: readonly AuthorizedContact[];
    readonly fireMode?: "aim" | "scan";
    readonly maxDistance?: number;
    readonly assumedPostures?: readonly Posture[];
  },
  rules: Ruleset,
): AimPreview => {
  const resolution = WEAPON_RESOLUTION[input.weapon];
  const fireMode = input.fireMode ?? "aim";
  const position = input.shooter.position;
  if (position === "dock")
    return {
      status: "shooter-docked",
      distance: 0,
      target: input.target,
      weapon: input.weapon,
      authorizedContact: null,
      resolution,
      fireMode,
      scanStrength: 0,
      scanRankPenalized: false,
      estimates: [],
    };
  const distance = floorDistance(position, input.target);
  const maxDistance = Math.min(
    rules.weapons[input.weapon].maxRange,
    input.maxDistance ?? rules.weapons[input.weapon].maxRange,
  );
  const scanRankPenalized =
    scanRankPenalty(position, input.shooter.scanHeading, input.target) === 2;
  // Original validator order: cone, sight, then range (seg76:0x0775..0x081C).
  if (!isTileInScanGate(position, input.shooter.scanHeading, input.target))
    return {
      status: "angle-blocked",
      distance,
      target: input.target,
      weapon: input.weapon,
      authorizedContact: null,
      resolution,
      fireMode,
      scanStrength: 0,
      scanRankPenalized,
      estimates: [],
    };
  const sightStrength = scanSightStrength(input.arena, position, input.target);
  if (sightStrength === 0) {
    const stoppedAt = sightWalkTiles(position, input.target).find((tile) => {
      const terrain = terrainAt(input.arena, tile);
      return terrain === undefined || terrain === "wall" || terrain === "outer-wall";
    });
    return {
      status: "sight-blocked",
      distance,
      target: input.target,
      weapon: input.weapon,
      authorizedContact: null,
      resolution,
      fireMode,
      scanStrength: 0,
      scanRankPenalized,
      estimates: [],
      ...(stoppedAt === undefined ? {} : { stoppedAt }),
    };
  }
  if (distance > maxDistance)
    return {
      status: "out-of-range",
      distance,
      target: input.target,
      weapon: input.weapon,
      authorizedContact: null,
      resolution,
      fireMode,
      scanStrength: 0,
      scanRankPenalized,
      estimates: [],
    };
  const scanStrength = fireMode === "scan" ? sightStrength : 16;
  const contact =
    input.authorizedContacts.find(
      (candidate) => candidate.tile.x === input.target.x && candidate.tile.y === input.target.y,
    ) ?? null;
  const postures: readonly Posture[] =
    contact === null
      ? (input.assumedPostures ?? ["upright", "ducking", "crouching"])
      : [contact.posture];
  return {
    status: "eligible",
    distance,
    target: input.target,
    weapon: input.weapon,
    authorizedContact: contact,
    resolution,
    fireMode,
    scanStrength,
    scanRankPenalized,
    estimates:
      resolution === "blast"
        ? []
        : postures.map((posture) =>
            estimate(
              input.arena,
              position,
              input.shooter.scanHeading,
              input.target,
              posture,
              input.shooter.definition.accuracy,
              input.weapon,
              fireMode,
              scanStrength,
              maxDistance,
              rules,
            ),
          ),
  };
};

export interface TargetingTilePreview extends AimPreview {
  readonly tile: TileCoord;
  readonly chancePercent: number | null;
  readonly chanceBand: HitChanceBand | null;
}

/**
 * Deterministic, participant-authorized planner overlay. Empty tiles use the
 * three public posture assumptions; only explicit contacts narrow that set.
 */
export const previewTargetingTiles = (
  input: {
    readonly arena: Arena;
    readonly shooter: RobotState;
    readonly weapon: WeaponId;
    readonly authorizedContacts: readonly AuthorizedContact[];
    readonly fireMode: "aim" | "scan";
    readonly maxDistance: number;
    readonly assumedPosture?: Posture;
  },
  rules: Ruleset,
): readonly TargetingTilePreview[] => {
  const tiles: TargetingTilePreview[] = [];
  for (let y = 0; y < input.arena.height; y += 1) {
    for (let x = 0; x < input.arena.width; x += 1) {
      const tile = { x, y };
      const preview = previewAim(
        {
          arena: input.arena,
          shooter: input.shooter,
          target: tile,
          weapon: input.weapon,
          authorizedContacts: input.authorizedContacts,
          fireMode: input.fireMode,
          maxDistance: input.maxDistance,
          assumedPostures: [input.assumedPosture ?? "upright"],
        },
        rules,
      );
      const chancePercent = preview.estimates[0]?.chancePercent ?? null;
      tiles.push({
        ...preview,
        tile,
        chancePercent,
        chanceBand: chancePercent === null ? null : hitChanceBand(chancePercent),
      });
    }
  }
  return tiles;
};

/** How far a gun scans unless the player says otherwise: docs/balance/tuned-rules.md. */
const SUGGESTED_GUN_SCAN_DISTANCE = 12;

/**
 * A gun aims worse the farther it scans, so its full range is the least accurate
 * choice. Launchers keep theirs: no other distance was measured for them.
 */
const suggestedScanDistance = (weapon: WeaponId, rules: Ruleset): number => {
  const { maxRange, blast } = rules.weapons[weapon];
  return blast === undefined ? Math.min(SUGGESTED_GUN_SCAN_DISTANCE, maxRange) : maxRange;
};

/** What the Scan & Fire card opens with. */
export const defaultScanSettings = (weapon: WeaponId, remainingTicks: number, rules: Ruleset) => ({
  maxDistance: suggestedScanDistance(weapon, rules),
  seconds: Math.max(1, Math.min(40, Math.floor(Math.max(0, remainingTicks) / 60))),
});

/**
 * The scan distance after a change of weapon on an open card: the new weapon's
 * own suggestion, or the player's choice as far as the new weapon reaches.
 */
export const scanDistanceFor = (
  weapon: WeaponId,
  current: { readonly weapon: WeaponId; readonly maxDistance: number },
  rules: Ruleset,
): number =>
  current.maxDistance === suggestedScanDistance(current.weapon, rules)
    ? suggestedScanDistance(weapon, rules)
    : Math.min(current.maxDistance, rules.weapons[weapon].maxRange);
