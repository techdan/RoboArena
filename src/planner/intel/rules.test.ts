import { describe, expect, it } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { resolveBlastProfile } from "../../engine/blast";
import { resolveCover } from "../../engine/cover";
import { resolveTurn } from "../../engine/resolver";
import type { Rng } from "../../engine/rng";
import type { Arena, MatchState, Posture, Terrain } from "../../engine/types";
import { CHANGED_RULES, RULESETS } from "./__fixtures__/changedRules";
import { blastDamageAt } from "./blast";
import { createIntelBoard } from "./board";
import { planIntel } from "./planIntel";

const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];
const SPOTS: readonly (readonly [x: number, y: number, terrain: Terrain])[] = [
  [8, 5, "bush"],
  [8, 8, "low-wall"],
  [13, 8, "low-wall"],
];
const arena: Arena = (() => {
  const open = makeOpenArena(26, 14);
  return {
    ...open,
    tiles: open.tiles.map((row, y) =>
      row.map((tile, x) => {
        const spot = SPOTS.find(([sx, sy]) => sx === x && sy === y);
        return spot === undefined ? tile : { terrain: spot[2] };
      }),
    ),
  };
})();
const base = makeMatch({
  arena,
  teamOneRobots: [makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 7 }, { scanHeading: "W" })],
  teamTwoRobots: [makeRobot("team-2-r1", "team-2", "rifle", { x: 12, y: 7 }, { scanHeading: "W" })],
});
const match: MatchState = {
  ...base,
  config: { ...base.config, formation: "standard", length: "battle", rulesRevision: 5 },
  lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r2", at: { x: 20, y: 11 } }]]]),
};
const orders = {
  turnNumber: 1,
  timelines: [{ robotId: "team-1-r1", segments: [{ kind: "self-destruct" }] }],
} as const;
const readWith = (rules: (typeof RULESETS)[number][1]) =>
  planIntel({ board: createIntelBoard(arena, rules), match, playerId: "team-1", orders });

/** An RNG whose every draw is the same number. */
const always = (value: number): Rng => ({ nextUint32: () => value }) as Rng;

describe.each(RULESETS)("everything the views say follows %s", (_, rules) => {
  const board = createIntelBoard(arena, rules);
  const intel = readWith(rules);

  it("gives each tile the cover the rules give it", () => {
    const coverAt = (x: number, y: number) => intel.inspect({ x, y }, null)!.cover;
    expect(coverAt(20, 3)).toEqual(rules.cover.open);
    expect(coverAt(8, 5)).toEqual(rules.cover.bush);
    expect(coverAt(8, 8)).toEqual(rules.cover.lowWall);
    // The Low Wall at 13,8 covers its western neighbour against fire from the east.
    const side = intel.inspect({ x: 12, y: 8 }, null)!.sides.find(({ heading }) => heading === "E");
    for (const posture of POSTURES) {
      const engine = resolveCover({
        from: { x: 18, y: 8 },
        to: { x: 12, y: 8 },
        targetPosture: posture,
        arenaTileAt: board.tileAt,
        rules,
      });
      if (engine.outcome !== "cover" || side === undefined || side.cover === "blocked")
        throw new Error("The Low Wall must give cover here.");
      expect(side.cover[posture]).toBe(engine.coverClass);
    }
  });

  it("does the blast damage the engine does, in and out of cover", () => {
    const { blast } = rules.timeBomb;
    const impact = { x: 10, y: 8 };
    for (const robotAt of [impact, { x: 9, y: 8 }, { x: 8, y: 8 }, { x: 7, y: 8 }, { x: 8, y: 5 }])
      for (const posture of POSTURES) {
        const cover = resolveCover({
          from: impact,
          to: robotAt,
          targetPosture: posture,
          arenaTileAt: board.tileAt,
          rules,
        });
        if (cover.outcome === "blocked") throw new Error("Nothing here blocks a blast.");
        const engine = Array.from({ length: 32 }, (__, roll) =>
          resolveBlastProfile({
            impact,
            blast,
            potentialTargets: [{ robotId: "r", tile: robotAt, coverClass: cover.coverClass }],
            rng: always(roll),
            rules,
          }).map(({ damage }) => damage),
        ).flat();
        const odds = blastDamageAt(board, blast, impact, robotAt, posture);
        expect([...(odds?.keys() ?? [])].sort((a, b) => a - b)).toEqual(
          [...new Set(engine)].sort((a, b) => a - b),
        );
      }
  });

  it("times a Self Destruct like the engine", () => {
    const result = resolveTurn({ state: match, orders, seed: "boom", rules });
    if (result.outcome !== "resolved") throw new Error(result.message);
    const blast = result.events.find((event) => event.kind === "self-destructed")!;
    expect(intel.hazards).toMatchObject([
      { source: "self-destruct", firstTick: blast.tick, lastTick: blast.tick },
    ]);
  });

  it("notes a robot left as open as these rules allow", () => {
    expect(intel.notes.some((note) => note.kind === "exposed")).toBe(true);
  });

  it("lists enemies with the weapons, range, health and class of these rules", () => {
    const [seen, remembered] = intel.cards;
    expect(seen!.health!.armor).toBe(rules.robots.rifle.armor);
    expect(seen!.weapons.find(({ id }) => id === "rifle")!.range).toBe(
      rules.weapons.rifle.maxRange,
    );
    expect(seen!.weapons.some(({ id }) => id === "grenade-launcher")).toBe(
      rules.formations.standard.grenades > 0,
    );
    expect(remembered!.robotClass).toBe(rules.formations.standard.rosters.battle[1]);
  });
});

describe("a board with changed rules", () => {
  it("never shares answers with one that has the shipped rules", () => {
    const danger = RULESETS.map(([, rules]) => readWith(rules).danger("upright").seen);
    expect(danger[0]).not.toEqual(danger[1]);
    expect(readWith(CHANGED_RULES).danger("upright").seen).toEqual(danger[1]);
  });
});
