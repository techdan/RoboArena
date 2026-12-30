/**
 * The rule numbers the tactical views read directly.
 *
 * Field names and shapes match the engine's swappable `Ruleset`, so a full
 * ruleset can be passed wherever `IntelRules` is asked for. Everything else
 * (cover, sight, hit scores, scatter) goes through the engine's own functions.
 */

import { ROBOT_DEFINITIONS, WEAPONS } from "../../engine/catalog";
import {
  DEPLOY_COST_TICKS,
  EXPLOSIVE_LOW_WALL_PASS_THRESHOLDS,
  EXPLOSIVE_SCAN_MIN_DISTANCE,
  MOVE_DOUBLE_COST_TICKS,
  MOVE_DOUBLE_DESTINATION_SWITCH_TICKS,
  MOVE_SINGLE_COST_TICKS,
  MOVE_TILE_SWITCH_TICKS,
  PLACE_BOMB_COST_TICKS,
  POSTURE_CHANGE_COST_TICKS,
  SCAN_DIRECTION_COST_TICKS,
  SELF_DESTRUCT_COST_TICKS,
  SELF_DESTRUCT_IMPACT_DELAY_TICKS,
  TIME_BOMB_BLAST,
} from "../../engine/constants";
import type { RobotClass, RobotDefinition, WeaponDefinition, WeaponId } from "../../engine/types";

export type BlastProfile = NonNullable<WeaponDefinition["blast"]>;

export interface IntelRules {
  readonly weapons: Readonly<Record<WeaponId, WeaponDefinition>>;
  readonly robots: Readonly<Record<RobotClass, RobotDefinition>>;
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
  readonly scanFire: { readonly explosiveMinDistance: number };
  readonly explosives: {
    /** Chance out of 256 to pass a Low Wall by path index; the last entry covers the rest. */
    readonly lowWallPass: readonly number[];
  };
  readonly timeBomb: { readonly placeTicks: number; readonly blast: BlastProfile };
  readonly selfDestruct: { readonly commandTicks: number; readonly impactTicks: number };
}

/** One past the last path index the engine's Low Wall table names. */
const LOW_WALL_PASS_ENTRIES = 12;

export const SHIPPED_INTEL_RULES: IntelRules = {
  weapons: WEAPONS,
  robots: ROBOT_DEFINITIONS,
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
  scanFire: { explosiveMinDistance: EXPLOSIVE_SCAN_MIN_DISTANCE },
  explosives: {
    lowWallPass: Array.from(
      { length: LOW_WALL_PASS_ENTRIES },
      (_, index) =>
        EXPLOSIVE_LOW_WALL_PASS_THRESHOLDS.find((row) => index <= row.maxPathIndex)!.threshold,
    ),
  },
  timeBomb: { placeTicks: PLACE_BOMB_COST_TICKS, blast: TIME_BOMB_BLAST },
  selfDestruct: {
    commandTicks: SELF_DESTRUCT_COST_TICKS,
    impactTicks: SELF_DESTRUCT_IMPACT_DELAY_TICKS,
  },
};
