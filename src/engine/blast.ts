/**
 * Exact explosive base/mask rolls and Euclidean falloff (RE §7).
 */

import { floorEuclideanDistance } from "./geometry.js";
import type { Rng } from "./rng.js";
import { ORIGINAL_RULES, type Ruleset } from "./ruleset.js";
import type { CoverClass, TileCoord, WeaponDefinition } from "./types.js";

export interface BlastTarget {
  readonly robotId: string;
  readonly tile: TileCoord;
  /** Cover/posture class at the blast path, produced by the cover resolver. */
  readonly coverClass: CoverClass;
}

export interface BlastDamageRoll {
  readonly robotId: string;
  readonly damage: number;
  readonly radius: number;
}

export interface BlastContext {
  readonly impact: TileCoord;
  readonly weapon: WeaponDefinition;
  readonly potentialTargets: readonly BlastTarget[];
  readonly rng: Rng;
  readonly rules?: Ruleset;
}

/** Original cuts: raw >> 1, raw - (raw >> 2), raw - (raw >> 3) and none (RE §7). */
export const applyExplosiveCoverCut = (
  raw: number,
  coverClass: CoverClass,
  rules: Ruleset = ORIGINAL_RULES,
): number => {
  const cut = rules.explosives.coverCut[coverClass];
  const kept = raw * cut.keep;
  return cut.round === "down" ? Math.floor(kept / cut.of) : Math.ceil(kept / cut.of);
};

export const resolveBlast = ({
  impact,
  weapon,
  potentialTargets,
  rng,
  rules = ORIGINAL_RULES,
}: BlastContext): BlastDamageRoll[] => {
  if (!weapon.blast) {
    throw new Error(`resolveBlast requires an explosive weapon; received ${weapon.id}`);
  }
  return resolveBlastProfile({ impact, blast: weapon.blast, potentialTargets, rng, rules });
};

/** The shared blast loop (seg6:0x5D73) for any category, including the Time Bomb's. */
export const resolveBlastProfile = ({
  impact,
  blast,
  potentialTargets,
  rng,
  rules = ORIGINAL_RULES,
}: Omit<BlastContext, "weapon"> & {
  readonly blast: NonNullable<WeaponDefinition["blast"]>;
}): BlastDamageRoll[] => {
  const rolls: BlastDamageRoll[] = [];
  for (const target of potentialTargets) {
    const radius = floorEuclideanDistance(impact, target.tile);
    const damageRoll = blast.damageAtRadius[radius];
    if (radius > blast.radius || !damageRoll) continue;
    const raw = damageRoll.base + (rng.nextUint32() & damageRoll.mask);
    rolls.push({
      robotId: target.robotId,
      radius,
      damage: applyExplosiveCoverCut(raw, target.coverClass, rules),
    });
  }
  return rolls;
};
