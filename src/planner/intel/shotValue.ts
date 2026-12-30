/**
 * What a number of shots is worth against one known robot: the chance to
 * destroy it and the damage to expect, worked out exactly.
 *
 * Assumes the target stays where it is and keeps its posture.
 */

import type { AccuracyTier, Heading, Posture, TileCoord, WeaponId } from "../../engine/types";
import { explosiveShotDamage } from "./blast";
import { sameTile, type IntelBoard } from "./board";
import {
  damageAfterEachShot,
  damageRange,
  directShotDamage,
  type DamageOdds,
  type DamageOutcome,
} from "./damage";
import { isSeen, type KnownEnemy, type SeenEnemy } from "./knowledge";
import { isExplosiveWeapon } from "./landing";
import { shotOdds, type FireMode, type ShotStatus } from "./odds";

export interface ShotValueInput {
  readonly board: IntelBoard;
  readonly shooter: {
    readonly at: TileCoord;
    readonly heading: Heading;
    readonly accuracy: AccuracyTier;
  };
  readonly weapon: WeaponId;
  readonly target: { readonly at: TileCoord; readonly posture: Posture; readonly hp: number };
  /** Where the shot is aimed; the target's own tile unless given. */
  readonly aimAt?: TileCoord;
  readonly shots: number;
  readonly mode?: FireMode;
}

export type ShotValue =
  | { readonly status: Exclude<ShotStatus, "eligible"> }
  | {
      readonly status: "eligible";
      /** Outcome after 1, 2, … N shots. */
      readonly outcomes: readonly DamageOutcome[];
      readonly damagePerHit: { readonly minimum: number; readonly maximum: number } | null;
      /** Chance that one shot does any damage. */
      readonly hitChance: number;
      readonly targetHp: number;
    };

const singleShotDamage = (input: ShotValueInput): DamageOdds | Exclude<ShotStatus, "eligible"> => {
  const { board, shooter, target } = input;
  const weapon = board.rules.weapons[input.weapon];
  const aimAt = input.aimAt ?? target.at;
  // The planner only accepts an explosive shot at a tile the robot can see and
  // reach, so the same check decides whether there is a shot to value.
  const odds = shotOdds(
    {
      board,
      from: shooter.at,
      heading: shooter.heading,
      to: aimAt,
      posture: target.posture,
      accuracy: shooter.accuracy,
      weapon,
    },
    input.mode ?? { fireMode: "aim" },
  );
  if (odds.status !== "eligible") return odds.status;
  return isExplosiveWeapon(input.weapon)
    ? explosiveShotDamage(
        board,
        { weapon: input.weapon, from: shooter.at, heading: shooter.heading, target: aimAt },
        () => target,
      )
    : directShotDamage(odds, weapon.bulletsPerClick);
};

export const shotValue = (input: ShotValueInput): ShotValue => {
  const shot = singleShotDamage(input);
  if (typeof shot === "string") return { status: shot };
  return {
    status: "eligible",
    outcomes: damageAfterEachShot(
      Array.from({ length: Math.max(1, Math.floor(input.shots)) }, () => shot),
      input.target.hp,
    ),
    damagePerHit: damageRange(shot),
    hitChance: 1 - (shot.get(0) ?? 0),
    targetHp: input.target.hp,
  };
};

/**
 * The known enemy these shots are most likely to hurt and what they are worth
 * against it. A direct shot counts only against a robot on the aimed tile; a
 * shell can also reach one beside it. Null when no enemy in sight is in the way.
 */
export const shotValueOnEnemies = (
  input: Omit<ShotValueInput, "target" | "aimAt"> & {
    readonly aimAt: TileCoord;
    readonly enemies: readonly KnownEnemy[];
  },
): { readonly enemy: SeenEnemy; readonly value: ShotValue } | null => {
  const { enemies, ...shot } = input;
  const reach = isExplosiveWeapon(shot.weapon) ? enemies : enemies.filter(isOn(shot.aimAt));
  let best: { readonly enemy: SeenEnemy; readonly value: ShotValue } | null = null;
  let mostLikely = 0;
  for (const enemy of reach) {
    if (!isSeen(enemy)) continue;
    const value = shotValue({ ...shot, target: enemy });
    if (value.status !== "eligible") {
      // Say why there is no shot at a robot standing on the very tile.
      if (isOn(shot.aimAt)(enemy)) return { enemy, value };
      continue;
    }
    if (value.hitChance <= mostLikely) continue;
    mostLikely = value.hitChance;
    best = { enemy, value };
  }
  return best;
};

const isOn = (tile: TileCoord) => (enemy: KnownEnemy) => sameTile(enemy.at, tile);
