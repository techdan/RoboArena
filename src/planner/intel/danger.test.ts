import { describe, expect, it } from "vitest";
import { resolveTurn } from "../../engine/resolver";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type { Arena, MatchState, Posture, RobotState, TileCoord } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { previewAim } from "../firingHelpers";
import { createIntelBoard, tileFromIndex, tileIndex } from "./board";
import { coverageAt } from "./coverage";
import { dangerField, enemyFireOn, possibleWhereabouts } from "./danger";
import { knownEnemies, ticksSinceSeen, type KnownEnemy } from "./knowledge";
import { robotTrack } from "./robotTrack";

const standard = (match: MatchState): MatchState => ({
  ...match,
  config: { ...match.config, formation: "standard", rulesRevision: 5 },
});

const rubble = await loadArena("rubble-five");
const openTiles = (arena: Arena): readonly TileCoord[] =>
  Array.from({ length: arena.width * arena.height }, (_, index) =>
    tileFromIndex(arena, index),
  ).filter((tile) => arena.tiles[tile.y]![tile.x]!.terrain === "open");

const withEnemies = (arena: Arena, enemies: readonly RobotState[]): MatchState =>
  standard(
    makeMatch({
      arena,
      teamOneRobots: [makeRobot("team-1-r1", "team-1", "rifle", { x: 1, y: 1 })],
      teamTwoRobots: enemies,
    }),
  );

const only = (match: MatchState): KnownEnemy => knownEnemies(match, "team-1")[0]!;

describe("what an enemy in sight can fire on", () => {
  const board = createIntelBoard(rubble);
  // Spots with a view, so the comparison covers real shots and not just walls.
  const spots = openTiles(rubble)
    .filter((_, index) => index % 13 === 0)
    .map((tile) => ({
      tile,
      view: board.sightFrom(tile).reduce((sum, sight) => sum + Number(sight > 0), 0),
    }))
    .sort((a, b) => b.view - a.view)
    .map(({ tile }) => tile);
  const shooters = [
    makeRobot("team-2-r1", "team-2", "rifle", spots[0]!, { scanHeading: "NE" }),
    makeRobot("team-2-r2", "team-2", "burst", spots[1]!, { scanHeading: "S" }),
    makeRobot("team-2-r4", "team-2", "missile", spots[2]!, { scanHeading: "W" }),
  ];

  it.each(["upright", "ducking", "crouching"] as const)(
    "gives the odds that enemy's own planner would show, %s",
    (posture: Posture) => {
      let compared = 0;
      for (const shooter of shooters) {
        const enemy = only(withEnemies(rubble, [shooter]));
        const weapon = shooter.definition.class === "burst" ? "burst-gun" : "rifle";
        for (let index = 0; index < board.tileCount; index += 1) {
          const target = tileFromIndex(rubble, index);
          const { now } = enemyFireOn(board, enemy, target, posture);
          const base = {
            arena: rubble,
            shooter,
            target,
            weapon,
            authorizedContacts: [],
            assumedPostures: [posture],
          } as const;
          const aimed = previewAim(base, ORIGINAL_RULES);
          expect(now!.status).toBe(aimed.status);
          if (now?.status !== "eligible") continue;
          const chances = [
            aimed,
            ...Array.from({ length: 18 }, (_, distance) =>
              previewAim({ ...base, fireMode: "scan", maxDistance: distance + 1 }, ORIGINAL_RULES),
            ),
          ].flatMap((preview) => preview.estimates.map((estimate) => estimate.threshold));
          expect(now.threshold).toBe(Math.max(...chances));
          compared += 1;
        }
      }
      expect(compared).toBeGreaterThan(100);
    },
    20_000,
  );

  it("keeps the best chance per tile and counts the shooters", () => {
    const enemies = knownEnemies(withEnemies(rubble, shooters), "team-1");
    const field = dangerField(board, enemies, "upright");
    for (let index = 0; index < board.tileCount; index += 11) {
      const tile = tileFromIndex(rubble, index);
      const terrain = board.tileAt(tile)!.terrain;
      const standable = !["wall", "outer-wall", "crevice"].includes(terrain);
      const thresholds = enemies.flatMap((enemy) => {
        const { now } = enemyFireOn(board, enemy, tile, "upright");
        return standable && now?.status === "eligible" && now.threshold > 0 ? [now.threshold] : [];
      });
      expect(field.seen[index]).toBe(Math.max(0, ...thresholds));
      expect(field.shooters[index]).toBe(thresholds.length);
      expect(field.remembered[index]).toBe(0);
    }
  });

  it("says what a turn towards the tile would give", () => {
    const arena = makeOpenArena(20, 20);
    const openBoard = createIntelBoard(arena);
    const enemy = only(
      withEnemies(arena, [
        makeRobot("team-2-r1", "team-2", "rifle", { x: 10, y: 10 }, { scanHeading: "N" }),
      ]),
    );
    const behind = enemyFireOn(openBoard, enemy, { x: 10, y: 14 }, "upright");
    const ahead = enemyFireOn(openBoard, enemy, { x: 10, y: 6 }, "upright");
    expect(behind.now?.status).toBe("angle-blocked");
    expect(ahead.now).toMatchObject({ status: "eligible" });
    expect(behind.afterTurning).toEqual(ahead.now);
    expect(ahead.afterTurning).toBeNull();
  });

  it("flags the reach of robots that may carry shells, by class and formation only", () => {
    const arena = makeOpenArena(30, 30);
    const openBoard = createIntelBoard(arena);
    const rifle = makeRobot("team-2-r1", "team-2", "rifle", { x: 15, y: 15 });
    const inStandard = withEnemies(arena, [rifle]);
    const inBeginner: MatchState = {
      ...inStandard,
      config: { ...inStandard.config, formation: "beginner" },
    };
    const tile = tileIndex(arena, { x: 20, y: 15 });
    expect(
      dangerField(openBoard, knownEnemies(inStandard, "team-1"), "upright").explosives[tile],
    ).toBe(1);
    expect(
      dangerField(createIntelBoard(arena), knownEnemies(inBeginner, "team-1"), "upright")
        .explosives[tile],
    ).toBe(0);
  });
});

describe("enemies seen earlier", () => {
  const arena = makeOpenArena(40, 40);
  const board = createIntelBoard(arena);
  const match: MatchState = {
    ...withEnemies(arena, []),
    turnNumber: 4,
    lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r1", at: { x: 20, y: 20 } }]]]),
  };
  const memory = {
    version: 1,
    snapshotTurn: 4,
    movieTurn: 3,
    destroyed: [],
    sightings: {
      "team-2-r1": {
        enemyId: "team-2-r1",
        at: { x: 20, y: 20 },
        turn: 3,
        tick: 780,
        robotClass: "rifle",
        hp: 90,
        posture: "ducking",
      },
    },
  } as const;

  it("are shaded apart, as if still there and able to face anywhere", () => {
    const field = dangerField(board, knownEnemies(match, "team-1", memory), "upright");
    expect(Math.max(...field.seen)).toBe(0);
    for (const tile of [
      { x: 20, y: 15 },
      { x: 20, y: 25 },
      { x: 25, y: 20 },
    ])
      expect(field.remembered[tileIndex(arena, tile)]).toBeGreaterThan(0);
  });

  it("could be as far as they can walk in the time since", () => {
    const enemy = knownEnemies(match, "team-1", memory)[0]!;
    // Turn 3 lasted 900 ticks and it went out of sight at 780: three double steps.
    const ticks = ticksSinceSeen(enemy, match, 900);
    expect(ticks).toBe(120);
    const reach = possibleWhereabouts(board, enemy, ticks)!;
    expect(reach[tileIndex(arena, { x: 26, y: 20 })]).toBe(1);
    expect(reach[tileIndex(arena, { x: 27, y: 20 })]).toBe(0);
    expect(ticksSinceSeen(enemy, { turnNumber: 6 }, 900)).toBe(120 + 2 * 900);
  });

  it("rule nothing out when the time is unknown or long", () => {
    const enemy = knownEnemies(match, "team-1")[0]!;
    expect(enemy.lastSeen).toEqual({ kind: "unknown" });
    expect(ticksSinceSeen(enemy, match, 900)).toBeNull();
    expect(possibleWhereabouts(board, enemy, null)).toBeNull();
    expect(possibleWhereabouts(board, enemy, 5000)).toBeNull();
  });
});

describe("what the squad watches", () => {
  it("matches where the engine's robots notice enemies", () => {
    // An enemy that walks and shoots in view is always noticed in the end; one
    // on a tile nobody watches never is.
    const arena = makeOpenArena(16, 12);
    const walled: Arena = {
      ...arena,
      tiles: arena.tiles.map((row, y) =>
        row.map((tile, x) => (x === 8 && y >= 2 && y <= 9 ? { terrain: "wall" } : tile)),
      ),
    };
    const board = createIntelBoard(walled);
    const watcher = makeRobot("team-1-r1", "team-1", "rifle", { x: 5, y: 6 }, { scanHeading: "E" });
    const track = robotTrack({
      robot: watcher,
      segments: [],
      turnTicks: 900,
      rules: ORIGINAL_RULES,
    });
    const { watchers } = coverageAt(board, [track], 0);
    for (const at of [
      { x: 7, y: 6 },
      { x: 10, y: 6 },
      { x: 2, y: 6 },
      { x: 10, y: 0 },
      { x: 5, y: 1 },
      { x: 12, y: 11 },
    ]) {
      const match = standard(
        makeMatch({
          arena: walled,
          teamOneRobots: [watcher],
          teamTwoRobots: [makeRobot("team-2-r1", "team-2", "burst", at)],
        }),
      );
      const result = resolveTurn({
        state: match,
        orders: {
          turnNumber: 1,
          timelines: [
            {
              robotId: "team-2-r1",
              segments: [
                { kind: "set-posture", posture: "crouching" },
                { kind: "set-posture", posture: "upright" },
                { kind: "aim-and-fire", target: { x: 0, y: 0 }, weapon: "burst-gun", repeat: true },
              ],
            },
          ],
        },
        seed: "watch",
      });
      if (result.outcome !== "resolved") throw new Error(result.message);
      const noticed = result.events.some(
        (event) => event.kind === "enemy-spotted" && event.teamId === "team-1",
      );
      expect(watchers[tileIndex(walled, at)]! > 0, `${at.x},${at.y}`).toBe(noticed);
    }
  });

  it("marks Scan & Fire reach only while the order runs", () => {
    const arena = makeOpenArena(24, 12);
    const board = createIntelBoard(arena);
    const track = robotTrack({
      robot: makeRobot("team-1-r1", "team-1", "rifle", { x: 5, y: 6 }, { scanHeading: "N" }),
      segments: [
        { kind: "set-scan-direction", heading: "E" },
        { kind: "scan-and-fire", weapon: "rifle", maxDistance: 6, seconds: 2 },
      ],
      turnTicks: 900,
      rules: ORIGINAL_RULES,
    });
    const near = tileIndex(arena, { x: 11, y: 6 });
    const far = tileIndex(arena, { x: 12, y: 6 });
    const during = coverageAt(board, [track], 10);
    expect([during.firing[near], during.firing[far]]).toEqual([1, 0]);
    expect([during.watchers[near], during.watchers[far]]).toEqual([1, 1]);
    expect(coverageAt(board, [track], 9).firing[near]).toBe(0);
    expect(coverageAt(board, [track], 130).firing[near]).toBe(0);
  });
});
