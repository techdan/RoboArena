/**
 * Exact damage arithmetic: every roll the engine can make, with its odds.
 *
 * The engine rolls `base + (random & mask)`, so one hit has a short list of
 * equally likely results. Folding that list over the target's health gives the
 * true chance to destroy it, with no sampling.
 */

import { applyExplosiveCoverCut } from "../../engine/blast";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { CoverClass, RandomMaskRoll } from "../../engine/types";
import { CHANCE_SCALE, type EligibleShot } from "./odds";

/** Damage of one shot and how likely it is; includes 0 for a shot that does nothing. */
export type DamageOdds = ReadonlyMap<number, number>;

/** Every value of `random & mask`, each equally likely. */
export const maskValues = (mask: number): readonly number[] => {
  const span = 2 ** (32 - Math.clz32(mask));
  return Array.from({ length: span }, (_, roll) => roll & mask);
};

const addChance = (odds: Map<number, number>, damage: number, chance: number): void => {
  odds.set(damage, (odds.get(damage) ?? 0) + chance);
};

export const directShotDamage = (shot: EligibleShot, bulletsPerClick = 1): DamageOdds => {
  const range = shot.damage;
  if (range === null) return new Map([[0, 1]]);
  const hit = shot.threshold / CHANCE_SCALE;
  const rolls = maskValues(range.rawMaximum - range.rawMinimum);
  const one = new Map<number, number>([[0, 1 - hit]]);
  for (const roll of rolls)
    addChance(
      one,
      Math.max(0, range.rawMinimum + roll + range.coverAdjustment + range.distanceAdjustment),
      hit / rolls.length,
    );
  let total: DamageOdds = one;
  for (let bullet = 1; bullet < bulletsPerClick; bullet += 1) total = addDamage(total, one);
  return total;
};

/** Blast damage for a robot at one distance from the impact, after cover. */
export const blastRollDamage = (
  roll: RandomMaskRoll,
  coverClass: CoverClass,
  rules: Ruleset = ORIGINAL_RULES,
): DamageOdds => {
  const values = maskValues(roll.mask);
  const odds = new Map<number, number>();
  for (const value of values)
    addChance(
      odds,
      applyExplosiveCoverCut(roll.base + value, coverClass, rules),
      1 / values.length,
    );
  return odds;
};

/** Damage of two independent shots together. */
export const addDamage = (first: DamageOdds, second: DamageOdds): DamageOdds => {
  const sum = new Map<number, number>();
  for (const [a, chanceA] of first)
    for (const [b, chanceB] of second) addChance(sum, a + b, chanceA * chanceB);
  return sum;
};

/** One of several outcomes happening, each with its own damage. Chances must sum to 1. */
export const mixDamage = (
  parts: readonly { readonly chance: number; readonly damage: DamageOdds }[],
): DamageOdds => {
  const mixed = new Map<number, number>();
  for (const part of parts)
    for (const [damage, chance] of part.damage) addChance(mixed, damage, chance * part.chance);
  return mixed;
};

export interface DamageOutcome {
  /** Chance that the target has no health left. */
  readonly destroyChance: number;
  /** Mean damage, never counting more than the health that was left. */
  readonly expectedDamage: number;
  /** Chance that at least one point of damage lands. */
  readonly anyDamageChance: number;
}

/** What the target looks like after each shot in turn. */
export const damageAfterEachShot = (
  shots: readonly DamageOdds[],
  health: number,
): readonly DamageOutcome[] => {
  let left = new Map<number, number>([[health, 1]]);
  return shots.map((shot) => {
    const next = new Map<number, number>();
    for (const [remaining, chance] of left) {
      if (remaining === 0) {
        addChance(next, 0, chance);
        continue;
      }
      for (const [damage, damageChance] of shot)
        addChance(next, Math.max(0, remaining - damage), chance * damageChance);
    }
    left = next;
    let expectedLeft = 0;
    for (const [remaining, chance] of left) expectedLeft += remaining * chance;
    return {
      destroyChance: Math.min(1, left.get(0) ?? 0),
      expectedDamage: health - expectedLeft,
      anyDamageChance: Math.min(1, Math.max(0, 1 - (left.get(health) ?? 0))),
    };
  });
};

/** Smallest and largest damage that can actually happen, ignoring shots that do nothing. */
export const damageRange = (
  odds: DamageOdds,
): { readonly minimum: number; readonly maximum: number } | null => {
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = 0;
  for (const [damage, chance] of odds) {
    if (damage <= 0 || chance <= 0) continue;
    minimum = Math.min(minimum, damage);
    maximum = Math.max(maximum, damage);
  }
  return maximum === 0 ? null : { minimum, maximum };
};
