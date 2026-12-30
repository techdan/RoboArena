/**
 * Swappable rules for the deterministic engine (docs/balance-lab.md).
 *
 * A `Ruleset` is plain data holding every number a balance change may touch.
 * `ORIGINAL_RULES` is the shipped game, composed from `constants.ts`,
 * `catalog.ts` and `formations.ts`, which stay the source of truth. Engine and
 * planner functions take rules as an optional last argument and default to it,
 * so matches, replays and the app never see a ruleset unless a caller passes one.
 *
 * Structural facts are deliberately absent: the 60 Hz clock, the 5-tick
 * simulation step, the movie tail, line-of-sight and which terrain blocks
 * movement. Changing those is engine work, not tuning.
 *
 * Runtime imports have no `.js` suffix and reach only leaf modules, because the
 * browser planner loads this file and Next.js cannot bundle `./x.js` imports.
 */

import { ROBOT_DEFINITIONS, WEAPONS } from "./catalog";
import {
  BULLET_IMPACT_DELAY_TICKS,
  COVER_CLASS_BULLET_DAMAGE_ADJUST,
  COVER_CLASS_HIT_SCORE,
  DEPLOY_COST_TICKS,
  EXPLOSIVE_LOW_WALL_PASS_THRESHOLDS,
  EXPLOSIVE_SCAN_MIN_DISTANCE,
  EXPLOSIVE_SCATTER_JITTER,
  FIRE_CONTROL_ACCURACY_ADDS,
  GRENADE_FLIGHT,
  LIVE_FIRE_HIT_THRESHOLDS,
  MISSILE_FLIGHT,
  MOVE_DOUBLE_COST_TICKS,
  MOVE_DOUBLE_DESTINATION_SWITCH_TICKS,
  MOVE_SINGLE_COST_TICKS,
  MOVE_TILE_SWITCH_TICKS,
  PLACE_BOMB_COST_TICKS,
  POSTURE_CHANGE_COST_TICKS,
  SCAN_DIRECTION_COST_TICKS,
  SCAN_FIRE_DECAY_IDLE_TICKS,
  SCAN_FIRE_PAUSE_AFTER_SHOTS,
  SCAN_FIRE_PAUSES,
  SELF_DESTRUCT_COST_TICKS,
  SELF_DESTRUCT_IMPACT_DELAY_TICKS,
  SPOTTING_COVER_BASE,
  SPOTTING_REFRESH,
  SPOTTING_THRESHOLDS,
  TIME_BOMB_BLAST,
  ZAP_COOLDOWN_TICKS,
  ZAP_DAMAGE_ROLL,
  ZAP_IMPACT_DELAY_TICKS,
  type ScanFirePause,
} from "./constants";
import { FORMATION_SETUPS, type FormationSetup, type SupportedFormation } from "./formations";
import {
  distanceDamageAdjustment,
  distanceScoreAdjustment,
  OFF_ARC_SCORE_DIVISOR,
  scanStrengthPenalty,
} from "./liveFireMath";
import type {
  AccuracyTier,
  CoverClass,
  Posture,
  RandomMaskRoll,
  RobotClass,
  RobotDefinition,
  WeaponDefinition,
  WeaponId,
} from "./types";

/** Share of a blast roll that gets through cover: `keep / of`, rounded as stated. */
export interface BlastCoverCut {
  readonly keep: number;
  readonly of: number;
  readonly round: "down" | "up";
}

type BlastProfile = NonNullable<WeaponDefinition["blast"]>;

export interface Ruleset {
  readonly name: string;
  /** Damage, blast, timing, range and default ammo per weapon. */
  readonly weapons: Readonly<Record<WeaponId, WeaponDefinition>>;
  /** Accuracy, armor and carried weapons per class; copied into robots at match setup. */
  readonly robots: Readonly<Record<RobotClass, RobotDefinition>>;
  /** Grenades, missiles, Zap, Time Bomb and fog per formation; applied at match setup. */
  readonly formations: Readonly<Record<SupportedFormation, FormationSetup>>;
  readonly movement: {
    readonly singleTicks: number;
    readonly doubleTicks: number;
    /** When a moving robot starts to occupy its next tile, from the start of the step. */
    readonly singleSwitchTicks: number;
    readonly doubleMidpointTicks: number;
    readonly doubleSwitchTicks: number;
    readonly deployTicks: number;
    readonly postureTicks: number;
    readonly scanTurnTicks: number;
  };
  /** Cover class (1 best protected, 4 exposed) by the target's terrain and posture. */
  readonly cover: Readonly<
    Record<"open" | "bush" | "lowWall", Readonly<Record<Posture, CoverClass>>>
  >;
  readonly directFire: {
    /** Hit-score add by class accuracy and distance 0..18; the last entry covers longer shots. */
    readonly distanceScore: Readonly<Record<AccuracyTier, readonly number[]>>;
    readonly coverScore: Readonly<Record<CoverClass, number>>;
    /** Entry 0 is Aim & Fire; entry n is Scan & Fire with Maximum Distance n. */
    readonly fireControlAdd: readonly number[];
    /** Score lost in Scan & Fire by sight value 0..16. */
    readonly scanPenaltyBySight: readonly number[];
    /** A target outside the ±45° front arc has its score divided by this. */
    readonly offArcScoreDivisor: number;
    /** Hit chance out of 256 by final score 0..19. */
    readonly hitThresholds: readonly number[];
    readonly coverDamage: Readonly<Record<CoverClass, number>>;
    /** Damage add by distance 0..18; the last entry covers longer shots. */
    readonly distanceDamage: readonly number[];
    readonly bulletFlightTicks: number;
  };
  readonly scanFire: {
    readonly pauses: Readonly<Record<"rifle" | "burst-gun" | "auto-rifle", ScanFirePause>>;
    readonly pauseAfterShots: number;
    readonly decayIdleTicks: number;
    readonly explosiveMinDistance: number;
    /** Extra rank distance for a target outside the front arc when choosing whom to shoot. */
    readonly offArcRankPenalty: number;
  };
  readonly explosives: {
    readonly coverCut: Readonly<Record<CoverClass, BlastCoverCut>>;
    readonly scatterJitter: readonly number[];
    readonly grenade: {
      /** In the front arc up to this distance the shell lands exactly where it was aimed. */
      readonly exactDistance: number;
      readonly nearDistance: number;
      readonly midDistance: number;
      readonly flightBaseTicks: number;
      readonly flightTicksPerTile: number;
    };
    readonly missile: {
      readonly exactDistance: number;
      readonly offArcNearDistance: number;
      readonly flightBaseTicks: number;
      readonly flightTicksPerTwoTiles: number;
    };
    /** Chance out of 256 to pass a Low Wall by path index; the last entry covers the rest. */
    readonly lowWallPass: readonly number[];
  };
  readonly spotting: {
    readonly thresholds: readonly number[];
    readonly coverBase: Readonly<Record<CoverClass, number>>;
    /** Index lost by sight value 0..16. */
    readonly sightPenalty: readonly number[];
    readonly movedBonus: number;
    readonly activeBonus: number;
    /** The index drops by one per this many tiles, after `distanceFreeSteps` such steps. */
    readonly distanceTilesPerStep: number;
    readonly distanceFreeSteps: number;
    readonly refreshBaseTicks: number;
    readonly refreshMask: number;
  };
  readonly zap: {
    readonly impactTicks: number;
    readonly cooldownTicks: number;
    readonly damageRoll: RandomMaskRoll;
  };
  /** The blast is shared with Self Destruct, as in the original. */
  readonly timeBomb: { readonly placeTicks: number; readonly blast: BlastProfile };
  readonly selfDestruct: { readonly commandTicks: number; readonly impactTicks: number };
  readonly lastKnown: {
    /**
     * A death changes a Team's last-known-X markers only when that Team saw it.
     * In the original a robot that dies unseen simply gets no marker (spec §7).
     */
    readonly deathsNeedWitness: boolean;
  };
}

/** Longest distance with its own table entry; WEAPON_MAX_RANGE in the original. */
export const RULES_TABLE_MAX_DISTANCE = 18;

const byDistance = (value: (distance: number) => number): readonly number[] =>
  Array.from({ length: RULES_TABLE_MAX_DISTANCE + 1 }, (_, distance) => value(distance));

const bySight = (value: (sight: number) => number): readonly number[] =>
  Array.from({ length: 17 }, (_, sight) => value(sight));

/** Last explicit path index in EXPLOSIVE_LOW_WALL_PASS_THRESHOLDS, plus one for "the rest". */
const LOW_WALL_PASS_ENTRIES = 12;

export const ORIGINAL_RULES: Ruleset = {
  name: "original",
  weapons: WEAPONS,
  robots: ROBOT_DEFINITIONS,
  formations: FORMATION_SETUPS,
  movement: {
    singleTicks: MOVE_SINGLE_COST_TICKS,
    doubleTicks: MOVE_DOUBLE_COST_TICKS,
    singleSwitchTicks: MOVE_TILE_SWITCH_TICKS,
    doubleMidpointTicks: MOVE_TILE_SWITCH_TICKS,
    doubleSwitchTicks: MOVE_DOUBLE_DESTINATION_SWITCH_TICKS,
    deployTicks: DEPLOY_COST_TICKS,
    postureTicks: POSTURE_CHANGE_COST_TICKS,
    scanTurnTicks: SCAN_DIRECTION_COST_TICKS,
  },
  // seg87:0x1CE0: effective height 3 (Low Wall), Bush, and everything else (RE §15).
  cover: {
    open: { upright: 4, ducking: 4, crouching: 3 },
    bush: { upright: 4, ducking: 3, crouching: 2 },
    lowWall: { upright: 3, ducking: 2, crouching: 1 },
  },
  directFire: {
    // The original adds 4 to the class accuracy before the distance bands (RE §7b).
    distanceScore: {
      0: byDistance((distance) => distanceScoreAdjustment(distance, 4)),
      1: byDistance((distance) => distanceScoreAdjustment(distance, 5)),
      2: byDistance((distance) => distanceScoreAdjustment(distance, 6)),
    },
    coverScore: COVER_CLASS_HIT_SCORE,
    fireControlAdd: FIRE_CONTROL_ACCURACY_ADDS,
    scanPenaltyBySight: bySight(scanStrengthPenalty),
    offArcScoreDivisor: OFF_ARC_SCORE_DIVISOR,
    hitThresholds: LIVE_FIRE_HIT_THRESHOLDS,
    coverDamage: COVER_CLASS_BULLET_DAMAGE_ADJUST,
    distanceDamage: byDistance(distanceDamageAdjustment),
    bulletFlightTicks: BULLET_IMPACT_DELAY_TICKS,
  },
  scanFire: {
    pauses: SCAN_FIRE_PAUSES,
    pauseAfterShots: SCAN_FIRE_PAUSE_AFTER_SHOTS,
    decayIdleTicks: SCAN_FIRE_DECAY_IDLE_TICKS,
    explosiveMinDistance: EXPLOSIVE_SCAN_MIN_DISTANCE,
    offArcRankPenalty: 2,
  },
  explosives: {
    // raw >> 1, raw - (raw >> 2), raw - (raw >> 3), raw (RE §7).
    coverCut: {
      1: { keep: 1, of: 2, round: "down" },
      2: { keep: 3, of: 4, round: "up" },
      3: { keep: 7, of: 8, round: "up" },
      4: { keep: 1, of: 1, round: "down" },
    },
    scatterJitter: EXPLOSIVE_SCATTER_JITTER,
    grenade: {
      exactDistance: 4,
      nearDistance: 8,
      midDistance: 12,
      flightBaseTicks: GRENADE_FLIGHT.baseTicks,
      flightTicksPerTile: GRENADE_FLIGHT.ticksPerTile,
    },
    missile: {
      exactDistance: 12,
      offArcNearDistance: 8,
      flightBaseTicks: MISSILE_FLIGHT.baseTicks,
      flightTicksPerTwoTiles: MISSILE_FLIGHT.ticksPerTwoTiles,
    },
    lowWallPass: Array.from(
      { length: LOW_WALL_PASS_ENTRIES },
      (_, index) =>
        EXPLOSIVE_LOW_WALL_PASS_THRESHOLDS.find((row) => index <= row.maxPathIndex)!.threshold,
    ),
  },
  spotting: {
    thresholds: SPOTTING_THRESHOLDS,
    coverBase: SPOTTING_COVER_BASE,
    sightPenalty: bySight((sight) => 4 - (sight >> 2)),
    movedBonus: 4,
    activeBonus: 2,
    distanceTilesPerStep: 4,
    distanceFreeSteps: 2,
    refreshBaseTicks: SPOTTING_REFRESH.baseTicks,
    refreshMask: SPOTTING_REFRESH.mask,
  },
  zap: {
    impactTicks: ZAP_IMPACT_DELAY_TICKS,
    cooldownTicks: ZAP_COOLDOWN_TICKS,
    damageRoll: ZAP_DAMAGE_ROLL,
  },
  timeBomb: { placeTicks: PLACE_BOMB_COST_TICKS, blast: TIME_BOMB_BLAST },
  selfDestruct: {
    commandTicks: SELF_DESTRUCT_COST_TICKS,
    impactTicks: SELF_DESTRUCT_IMPACT_DELAY_TICKS,
  },
  lastKnown: { deathsNeedWitness: false },
};

/** Table lookup where the last entry stands for every larger index. */
export const tableAt = (table: readonly number[], index: number): number =>
  table[Math.min(index, table.length - 1)] ?? 0;
