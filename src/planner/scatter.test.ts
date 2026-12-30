import { describe, expect, it } from "vitest";
import { floorEuclideanDistance } from "../engine/geometry";
import { scatterGrenade, scatterMissile } from "../engine/originalTiming";
import { ORIGINAL_RULES, type Ruleset } from "../engine/ruleset";
import { TUNED_RULES } from "../engine/tunedRules";
import type { TileCoord } from "../engine/types";
import { explosiveSpread, SPREAD_RULE_TEXT, spreadText } from "./scatter";

const shooter: TileCoord = { x: 30, y: 30 };

/** Every point the engine can throw to, by feeding it every combination of draws. */
const everyLanding = (
  scatter: typeof scatterGrenade,
  heading: "E" | "SE",
  target: TileCoord,
  rules: Ruleset,
): readonly TileCoord[] => {
  let used = 0;
  scatter({ shooter, heading, target, draw: () => (used++, 0), rules });
  const landings: TileCoord[] = [];
  for (let code = 0; code < 8 ** used; code += 1) {
    let rest = code;
    const draw = () => {
      const value = rest % 8;
      rest = Math.floor(rest / 8);
      return value;
    };
    landings.push(scatter({ shooter, heading, target, draw, rules }));
  }
  return landings;
};

const worstMiss = (landings: readonly TileCoord[], target: TileCoord): number =>
  Math.max(...landings.map((at) => Math.max(Math.abs(at.x - target.x), Math.abs(at.y - target.y))));

describe("explosive spread", () => {
  const offsets = [
    [1, 0],
    [4, 0],
    [3, 3],
    [5, 0],
    [6, 5],
    [8, 0],
    [9, 0],
    [10, 4],
    [12, 0],
    [13, 0],
    [12, 9],
    [18, 0],
    [-3, 0],
    [-8, 1],
    [-11, 0],
    [-15, 2],
    [0, -9],
  ] as const;
  const cases = (["grenade-launcher", "missile-launcher"] as const).flatMap((weapon) =>
    (["E", "SE"] as const).flatMap((heading) =>
      offsets.map(([dx, dy]) => ({
        weapon,
        heading,
        target: { x: shooter.x + dx, y: shooter.y + dy },
      })),
    ),
  );

  // `scatter.ts` holds its own copy of these distances, so every ruleset a
  // match can have must agree with it.
  it.each(cases)("matches the engine: $weapon facing $heading at $target", (entry) => {
    const spread = explosiveSpread({ ...entry, shooter });
    for (const rules of [ORIGINAL_RULES, TUNED_RULES]) {
      const landings = everyLanding(
        entry.weapon === "grenade-launcher" ? scatterGrenade : scatterMissile,
        entry.heading,
        entry.target,
        rules,
      );
      expect(spread.tiles, rules.name).toBe(worstMiss(landings, entry.target));
    }
  });

  it("says long or short only where the range itself is off", () => {
    const at = (dx: number) =>
      explosiveSpread({
        weapon: "grenade-launcher",
        shooter,
        heading: "E",
        target: { x: shooter.x + dx, y: shooter.y },
      });
    expect(floorEuclideanDistance(shooter, { x: 34, y: 30 })).toBe(4);
    expect(spreadText(at(4))).toBe("Lands exactly here.");
    expect(spreadText(at(8))).toBe("Can land up to 1 tile off.");
    expect(spreadText(at(10))).toBe("Can land up to 4 tiles off, long or short.");
  });

  it("states the general rule the engine follows for anything in front", () => {
    const worstAt = (weapon: "grenade-launcher" | "missile-launcher", distance: number) =>
      explosiveSpread({
        weapon,
        shooter,
        heading: "E",
        target: { x: shooter.x + distance, y: shooter.y },
      });
    for (let distance = 1; distance <= 18; distance += 1) {
      const grenade = worstAt("grenade-launcher", distance);
      if (distance <= 4) expect(grenade.tiles).toBe(0);
      else if (distance <= 8) expect(grenade.tiles).toBe(1);
      else {
        expect(grenade.tiles).toBeGreaterThan(1);
        expect(grenade.rangeError).toBe(true);
      }
      expect(worstAt("missile-launcher", distance).tiles).toBe(distance <= 12 ? 0 : 1);
    }
    expect(SPREAD_RULE_TEXT["grenade-launcher"]).toMatch(/exactly up to 4 .* 1 tile off up to 8/);
    expect(SPREAD_RULE_TEXT["missile-launcher"]).toMatch(/exactly up to 12 .* 1 tile off/);
  });

  it("says when facing the target would tighten the throw", () => {
    const behind = explosiveSpread({
      weapon: "missile-launcher",
      shooter,
      heading: "E",
      target: { x: shooter.x - 3, y: shooter.y },
    });
    expect(behind.turnHelps).toBe(true);
    expect(spreadText(behind)).toBe("Can land up to 1 tile off. Face this way for a truer shot.");
  });
});
