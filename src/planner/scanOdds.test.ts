import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES } from "../engine/ruleset";
import { scanOdds } from "./scanOdds";

describe("Scan & Fire odds beside the distance slider", () => {
  it("shows how a shorter distance aims better (Rifle, open ground, 6 tiles)", () => {
    const at = (maxDistance: number) => scanOdds("rifle", maxDistance, ORIGINAL_RULES);
    expect(at(6)).toEqual({ distance: 6, standing: 94, crouching: 81 });
    expect(at(12)).toEqual({ distance: 6, standing: 94, crouching: 56 });
    expect(at(18)).toEqual({ distance: 6, standing: 69, crouching: 31 });
  });

  it("measures inside the chosen distance when it is shorter than 6 tiles", () => {
    expect(scanOdds("rifle", 3, ORIGINAL_RULES).distance).toBe(3);
  });

  it("never improves when the distance grows", () => {
    for (const robotClass of ["rifle", "burst", "auto"] as const)
      for (let maxDistance = 7; maxDistance <= 18; maxDistance += 1) {
        const near = scanOdds(robotClass, maxDistance - 1, ORIGINAL_RULES);
        const far = scanOdds(robotClass, maxDistance, ORIGINAL_RULES);
        expect(far.standing).toBeLessThanOrEqual(near.standing);
        expect(far.crouching).toBeLessThanOrEqual(near.crouching);
      }
  });
});
