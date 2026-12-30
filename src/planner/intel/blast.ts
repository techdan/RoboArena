/** What a blast does to a robot standing on one tile (docs/spec.md §8). */

import { resolveCover } from "../../engine/cover";
import { floorEuclideanDistance } from "../../engine/geometry";
import type { Posture, TileCoord, WeaponDefinition } from "../../engine/types";
import type { IntelBoard } from "./board";
import { blastRollDamage, mixDamage, type DamageOdds } from "./damage";
import { landingOdds, type ExplosiveShot } from "./landing";

export type BlastProfile = NonNullable<WeaponDefinition["blast"]>;

/** Null when the blast cannot hurt the robot: too far away, or a Wall in between. */
export const blastDamageAt = (
  board: IntelBoard,
  blast: BlastProfile,
  impact: TileCoord,
  robotAt: TileCoord,
  posture: Posture,
): DamageOdds | null => {
  const distance = floorEuclideanDistance(impact, robotAt);
  const roll = blast.damageAtRadius[distance];
  if (distance > blast.radius || roll === undefined) return null;
  const cover = resolveCover({
    from: impact,
    to: robotAt,
    targetPosture: posture,
    arenaTileAt: board.tileAt,
    rules: board.rules,
  });
  return cover.outcome === "blocked" ? null : blastRollDamage(roll, cover.coverClass, board.rules);
};

const NO_DAMAGE: DamageOdds = new Map([[0, 1]]);

/** Damage odds of one shell for a robot that may be somewhere else for each landing. */
export const explosiveShotDamage = (
  board: IntelBoard,
  shot: ExplosiveShot,
  robotWhen: (flightTicks: number) => { readonly at: TileCoord; readonly posture: Posture } | null,
): DamageOdds => {
  const blast = board.rules.weapons[shot.weapon].blast;
  if (blast === undefined) return NO_DAMAGE;
  return mixDamage(
    landingOdds(board, shot).map((landing) => {
      const robot = robotWhen(landing.flightTicks);
      return {
        chance: landing.chance,
        damage:
          (robot === null
            ? null
            : blastDamageAt(board, blast, landing.tile, robot.at, robot.posture)) ?? NO_DAMAGE,
      };
    }),
  );
};
