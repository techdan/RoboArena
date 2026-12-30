/**
 * Which tiles known enemies can fire on, and how well.
 *
 * Enemies in sight are taken where they stand and facing as they face. Enemies
 * seen earlier are kept apart: they may have moved, and nobody knows which way
 * they look, so theirs is the chance if they were still there and turned.
 */

import type { Posture, TileCoord } from "../../engine/types";
import { tileFromIndex, tileIndex, type IntelBoard } from "./board";
import { isSeen, type EnemyClass, type KnownEnemy } from "./knowledge";
import { isExplosiveWeapon } from "./landing";
import { bestShotOdds, type EligibleShot, type ShotOdds } from "./odds";

/** What one enemy could do to a robot on one tile. */
export interface EnemyFire {
  readonly enemy: KnownEnemy;
  /** Best direct-fire odds as the enemy stands and faces now. */
  readonly now: ShotOdds | null;
  /** Best odds once it has turned to face the tile; null when it already does or never can. */
  readonly afterTurning: EligibleShot | null;
  /** It may carry grenades or missiles and has a line of fire. */
  readonly explosives: boolean;
}

const directWeapon = (board: IntelBoard, kind: EnemyClass) =>
  kind.weapons.map((id) => board.rules.weapons[id]).find((weapon) => !isExplosiveWeapon(weapon.id));

export const enemyFireOn = (
  board: IntelBoard,
  enemy: KnownEnemy,
  tile: TileCoord,
  posture: Posture,
): EnemyFire => {
  const nothing: EnemyFire = { enemy, now: null, afterTurning: null, explosives: false };
  if (enemy.kind === null) return nothing;
  const weapon = directWeapon(board, enemy.kind);
  const base = { board, from: enemy.at, to: tile, posture, accuracy: enemy.kind.accuracy };
  const heading = isSeen(enemy) ? enemy.heading : null;
  const carriesExplosives = enemy.kind.weapons.some(isExplosiveWeapon);
  // Every class carries a direct-fire weapon today; a ruleset may change that.
  const probe = weapon ?? board.rules.weapons.rifle;
  const now = bestShotOdds({ ...base, heading, weapon: probe });
  const turned =
    now.status === "angle-blocked" ? bestShotOdds({ ...base, heading: null, weapon: probe }) : null;
  return {
    enemy,
    now: weapon === undefined ? null : now,
    afterTurning: weapon !== undefined && turned?.status === "eligible" ? turned : null,
    explosives: carriesExplosives && now.status === "eligible",
  };
};

export interface DangerField {
  readonly posture: Posture;
  /** Best chance out of 256 from any enemy in sight, by tile index. */
  readonly seen: Uint16Array;
  /** The same for enemies seen earlier, if they were still there and facing the tile. */
  readonly remembered: Uint16Array;
  /** How many enemies in sight can fire on the tile. */
  readonly shooters: Uint8Array;
  /** 1 where an enemy in sight that may carry grenades or missiles has a line of fire. */
  readonly explosives: Uint8Array;
}

interface EnemyField {
  readonly chance: Uint16Array;
  readonly eligible: Uint8Array;
}

const enemyField = (board: IntelBoard, enemy: KnownEnemy, posture: Posture): EnemyField => {
  const kind = enemy.kind;
  const heading = isSeen(enemy) ? enemy.heading : "any";
  const key = `danger:${tileIndex(board.arena, enemy.at)}:${heading}:${kind?.robotClass}:${posture}`;
  return board.remember(key, () => {
    const sight = board.sightFrom(enemy.at);
    const chance = new Uint16Array(board.tileCount);
    const eligible = new Uint8Array(board.tileCount);
    for (let index = 0; index < board.tileCount; index += 1) {
      // Most of the map is out of sight; no need to work out odds there.
      if (sight[index] === 0) continue;
      const terrain = board.tileAt(tileFromIndex(board.arena, index))!.terrain;
      // Nobody can stand here, so it is not dangerous ground.
      if (terrain === "wall" || terrain === "outer-wall" || terrain === "crevice") continue;
      const { now } = enemyFireOn(board, enemy, tileFromIndex(board.arena, index), posture);
      if (now?.status !== "eligible") continue;
      chance[index] = now.threshold;
      eligible[index] = 1;
    }
    return { chance, eligible };
  });
};

export const dangerField = (
  board: IntelBoard,
  enemies: readonly KnownEnemy[],
  posture: Posture,
): DangerField => {
  const field: DangerField = {
    posture,
    seen: new Uint16Array(board.tileCount),
    remembered: new Uint16Array(board.tileCount),
    shooters: new Uint8Array(board.tileCount),
    explosives: new Uint8Array(board.tileCount),
  };
  for (const enemy of enemies) {
    const { chance, eligible } = enemyField(board, enemy, posture);
    const target = isSeen(enemy) ? field.seen : field.remembered;
    const explosive = isSeen(enemy) && enemy.kind.weapons.some(isExplosiveWeapon);
    for (let index = 0; index < board.tileCount; index += 1) {
      if (chance[index]! > target[index]!) target[index] = chance[index]!;
      if (!isSeen(enemy) || eligible[index] === 0) continue;
      if (chance[index]! > 0) field.shooters[index]! += 1;
      if (explosive) field.explosives[index] = 1;
    }
  }
  return field;
};

/**
 * Tiles a remembered enemy could be standing on by now, by tile index: 1 for
 * reachable. Null when it has been out of sight so long that nothing is ruled out.
 */
export const possibleWhereabouts = (
  board: IntelBoard,
  enemy: KnownEnemy,
  ticksSince: number | null,
): Uint8Array | null => {
  if (ticksSince === null) return null;
  const travel = board.travelFrom(enemy.at, "upright");
  const reach = new Uint8Array(board.tileCount);
  let ruledOut = false;
  for (let index = 0; index < reach.length; index += 1) {
    const ticks = travel[index]!;
    if (ticks < 0) continue;
    if (ticks <= ticksSince) reach[index] = 1;
    else ruledOut = true;
  }
  return ruledOut ? reach : null;
};
