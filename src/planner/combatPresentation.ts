/** Planner-facing firing counts, and blast damage under a match's own rules. */

import { WEAPON_CATALOG_DATA } from "../engine/catalogData";
import type { Ruleset } from "../engine/ruleset";
import type { WeaponId } from "../engine/types";

export interface FireActionCount {
  readonly primary: string;
  readonly projectiles: string | null;
}

const counted = (count: number, singular: string, plural = `${singular}s`): string =>
  `${count} ${count === 1 ? singular : plural}`;

/** Labels firing actions. A Burst action is one hit roll and one damage roll. */
export const fireActionCount = (weapon: WeaponId, actions: number): FireActionCount => {
  // What a weapon fires is its identity, not a number any ruleset changes.
  if (WEAPON_CATALOG_DATA[weapon].kind === "burst") {
    return { primary: counted(actions, "burst", "bursts"), projectiles: null };
  }
  if (weapon === "missile-launcher") {
    return { primary: counted(actions, "missile"), projectiles: null };
  }
  if (weapon === "grenade-launcher") {
    return { primary: counted(actions, "grenade"), projectiles: null };
  }
  return { primary: counted(actions, "shot"), projectiles: null };
};

export interface BlastDamagePresentation {
  readonly radius: number;
  readonly bands: string;
}

export const blastDamagePresentation = (
  weapon: WeaponId,
  rules: Ruleset,
): BlastDamagePresentation | null => {
  const { blast } = rules.weapons[weapon];
  if (blast === undefined) return null;
  return {
    radius: blast.radius,
    bands: blast.damageAtRadius
      .map(
        (damage, radius) =>
          `${radius === 0 ? "impact" : `radius ${radius}:`} ${damage.base}–${damage.base + damage.mask}`,
      )
      .join(" · "),
  };
};
