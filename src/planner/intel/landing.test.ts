import { describe, expect, it } from "vitest";
import { makeOpenArena } from "../../engine/__fixtures__/match";
import {
  explosiveFlightTicks,
  explosiveLanding,
  scatterGrenade,
  scatterMissile,
} from "../../engine/originalTiming";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Arena, Terrain, TileCoord } from "../../engine/types";
import { RULESETS } from "./__fixtures__/changedRules";
import { createIntelBoard } from "./board";
import { landingOdds, type ExplosiveShot } from "./landing";

const withTerrain = (arena: Arena, terrain: Terrain, tiles: readonly TileCoord[]): Arena => ({
  ...arena,
  tiles: arena.tiles.map((row, y) =>
    row.map((tile, x) => (tiles.some((at) => at.x === x && at.y === y) ? { terrain } : tile)),
  ),
});

class NeedsAnotherDraw extends Error {}

/**
 * Walks every sequence of dice the real engine can ask for. Scatter reads the
 * low three bits, and every Low Wall threshold is a multiple of 8, so 8 values
 * and 32 values stand for all of them.
 */
const enumerateEngine = (
  arena: Arena,
  shot: ExplosiveShot,
  rules: Ruleset,
): Map<string, number> => {
  const scatter = shot.weapon === "grenade-launcher" ? scatterGrenade : scatterMissile;
  const odds = new Map<string, number>();
  const explore = (dice: readonly number[], chance: number): void => {
    let used = 0;
    let scattering = true;
    const draw = () => {
      if (used >= dice.length) throw new NeedsAnotherDraw();
      return dice[used++]!;
    };
    try {
      const scattered = scatter({
        shooter: shot.from,
        heading: shot.heading,
        target: shot.target,
        draw,
        rules,
      });
      scattering = false;
      const landing = explosiveLanding({
        arena,
        from: shot.from,
        scattered,
        aim: shot.target,
        draw,
        rules,
      });
      const key = `${landing.x},${landing.y}`;
      odds.set(key, (odds.get(key) ?? 0) + chance);
    } catch (error) {
      if (!(error instanceof NeedsAnotherDraw)) throw error;
      const values = scattering ? 8 : 32;
      for (let value = 0; value < values; value += 1)
        explore([...dice, scattering ? value : value * 8], chance / values);
    }
  };
  explore([], 1);
  return odds;
};

const expectSameOdds = (
  arena: Arena,
  shot: ExplosiveShot,
  rules: Ruleset = ORIGINAL_RULES,
): void => {
  const actual = enumerateEngine(arena, shot, rules);
  const landings = landingOdds(createIntelBoard(arena, rules), shot);
  expect(landings.reduce((sum, landing) => sum + landing.chance, 0)).toBeCloseTo(1, 12);
  expect(landings.map(({ tile }) => `${tile.x},${tile.y}`).sort()).toEqual(
    [...actual.keys()].sort(),
  );
  for (const { tile, chance, flightTicks } of landings) {
    expect(chance).toBeCloseTo(actual.get(`${tile.x},${tile.y}`)!, 12);
    expect(flightTicks).toBe(explosiveFlightTicks(shot.weapon, shot.from, tile, rules));
  }
};

describe("where a shell lands", () => {
  const open = makeOpenArena(30, 30);
  const from = { x: 4, y: 14 };

  it("lands a close grenade exactly where it was aimed", () => {
    expect(
      landingOdds(createIntelBoard(open), {
        weapon: "grenade-launcher",
        from,
        heading: "E",
        target: { x: 8, y: 14 },
      }),
    ).toEqual([{ tile: { x: 8, y: 14 }, chance: 1, flightTicks: 40 }]);
  });

  it.each([
    ["a grenade 7 tiles ahead", "grenade-launcher", "E", { x: 11, y: 14 }],
    ["a grenade 11 tiles ahead", "grenade-launcher", "E", { x: 15, y: 13 }],
    ["a grenade 11 tiles off to the side", "grenade-launcher", "N", { x: 15, y: 13 }],
    ["a missile 15 tiles ahead", "missile-launcher", "E", { x: 19, y: 15 }],
    ["a missile 10 tiles off to the side", "missile-launcher", "N", { x: 14, y: 13 }],
  ] as const)("matches every dice result for %s", (_, weapon, heading, target) => {
    for (const [, rules] of RULESETS)
      expectSameOdds(open, { weapon, from, heading, target }, rules);
  });

  it("matches every dice result for a long, off-side grenade", () => {
    expectSameOdds(open, {
      weapon: "grenade-launcher",
      from,
      heading: "N",
      target: { x: 20, y: 12 },
    });
  });

  it("lets Low Walls stop some shells and Walls stop all of them", () => {
    const lowWall = withTerrain(open, "low-wall", [
      { x: 11, y: 12 },
      { x: 11, y: 13 },
      { x: 11, y: 14 },
      { x: 11, y: 15 },
      { x: 11, y: 16 },
    ]);
    for (const [, rules] of RULESETS)
      expectSameOdds(
        lowWall,
        { weapon: "missile-launcher", from, heading: "E", target: { x: 14, y: 14 } },
        rules,
      );
    expectSameOdds(withTerrain(lowWall, "wall", [{ x: 13, y: 14 }]), {
      weapon: "grenade-launcher",
      from,
      heading: "E",
      target: { x: 12, y: 14 },
    });
  });

  it.each([1, 2, 3])("follows the rules for a Low Wall %i tiles from the shooter", (away) => {
    const near = withTerrain(open, "low-wall", [{ x: from.x + away, y: from.y }]);
    for (const [, rules] of RULESETS)
      for (const weapon of ["grenade-launcher", "missile-launcher"] as const)
        expectSameOdds(
          near,
          { weapon, from, heading: "E", target: { x: from.x + 6, y: from.y } },
          rules,
        );
  });

  it("shows a shell blocked right away coming down on the shooter's own tile", () => {
    const boxedIn = withTerrain(open, "wall", [{ x: 5, y: 14 }]);
    const shot: ExplosiveShot = {
      weapon: "missile-launcher",
      from,
      heading: "E",
      target: { x: 9, y: 14 },
    };
    expect(landingOdds(createIntelBoard(boxedIn), shot)[0]).toMatchObject({
      tile: from,
      chance: 1,
    });
    expectSameOdds(boxedIn, shot);
  });

  it("clamps a throw past the edge of the map", () => {
    expectSameOdds(open, {
      weapon: "missile-launcher",
      from: { x: 14, y: 14 },
      heading: "E",
      target: { x: 29, y: 1 },
    });
  });
});
