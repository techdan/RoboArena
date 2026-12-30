import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES } from "./ruleset";
import { TUNED_RULES, rulesFor } from "./tunedRules";

/** Every path where two plain values differ. */
const differences = (a: unknown, b: unknown, path = ""): readonly string[] => {
  if (a === b) return [];
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return [path];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
    differences(
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
      path === "" ? key : `${path}.${key}`,
    ),
  );
};

describe("tuned rules", () => {
  it("differ from the original only where docs/balance gives the evidence", () => {
    expect(differences(ORIGINAL_RULES, TUNED_RULES)).toEqual([
      "name",
      "weapons.rifle.damageRoll.base",
      "robots.missile.armor",
      "lastKnown.deathsNeedWitness",
    ]);
    expect(TUNED_RULES.weapons.rifle.damageRoll).toEqual({ base: 22, mask: 7 });
    expect(TUNED_RULES.robots.missile.armor).toBe(120);
  });

  it("apply to revision 6 only, so older matches and Classic keep the original's numbers", () => {
    expect(rulesFor({ rulesRevision: 6 })).toBe(TUNED_RULES);
    for (const rulesRevision of [2, 3, 4, 5] as const) {
      expect(rulesFor({ rulesRevision })).toBe(ORIGINAL_RULES);
    }
    expect(rulesFor({})).toBe(ORIGINAL_RULES);
  });
});
