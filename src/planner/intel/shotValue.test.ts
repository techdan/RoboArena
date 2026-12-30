import { describe, expect, it } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type { MatchState, TileCoord } from "../../engine/types";
import { createIntelBoard } from "./board";
import { knownEnemies } from "./knowledge";
import { EMPTY_SIGHTINGS } from "./memory";
import { shotValue, shotValueOnEnemies } from "./shotValue";

const arena = makeOpenArena(24, 15);
const board = createIntelBoard(arena);
const base = makeMatch({
  arena,
  teamOneRobots: [makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 7 })],
  teamTwoRobots: [
    makeRobot("team-2-r1", "team-2", "rifle", { x: 9, y: 7 }, { hp: 50 }),
    makeRobot("team-2-r2", "team-2", "rifle", { x: 11, y: 7 }),
  ],
});
const match: MatchState = {
  ...base,
  config: { ...base.config, formation: "standard", rulesRevision: 5 },
  lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r4", at: { x: 9, y: 11 } }]]]),
};
const enemies = knownEnemies(match, "team-1", EMPTY_SIGHTINGS, ORIGINAL_RULES);
const shooter = { at: { x: 4, y: 7 }, heading: "E", accuracy: 0 } as const;
const worth = (weapon: "rifle" | "grenade-launcher", aimAt: TileCoord) =>
  shotValueOnEnemies({ board, enemies, shooter, weapon, shots: 3, aimAt });

describe("shot value against whoever is there", () => {
  it("counts a direct shot only against the robot on the aimed tile", () => {
    const hit = worth("rifle", { x: 9, y: 7 })!;
    expect(hit.enemy.id).toBe("team-2-r1");
    expect(hit.value).toEqual(
      shotValue({ board, shooter, weapon: "rifle", shots: 3, target: hit.enemy }),
    );
    expect(worth("rifle", { x: 9, y: 8 })).toBeNull();
  });

  it("counts a shell against a robot beside where it is aimed", () => {
    const near = worth("grenade-launcher", { x: 9, y: 8 })!;
    expect(near.enemy.id).toBe("team-2-r1");
    expect(near.value.status).toBe("eligible");
    expect(worth("grenade-launcher", { x: 4, y: 1 })).toBeNull();
  });

  it("never puts odds on an enemy only remembered from earlier", () => {
    expect(enemies.some((enemy) => enemy.certainty === "remembered")).toBe(true);
    expect(worth("rifle", { x: 9, y: 11 })).toBeNull();
  });

  it("only rises with every further shot and never promises more than the health left", () => {
    const { value } = worth("rifle", { x: 9, y: 7 })!;
    if (value.status !== "eligible") throw new Error("the shot should be possible");
    value.outcomes.forEach((outcome, index) => {
      const before = value.outcomes[index - 1];
      expect(outcome.destroyChance).toBeGreaterThanOrEqual(before?.destroyChance ?? 0);
      expect(outcome.expectedDamage).toBeGreaterThan(before?.expectedDamage ?? 0);
      expect(outcome.expectedDamage).toBeLessThanOrEqual(50);
    });
  });
});
