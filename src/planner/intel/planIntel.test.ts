import { describe, expect, it } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type {
  Arena,
  MatchState,
  RobotCommandSegment,
  RobotState,
  Terrain,
  TileCoord,
} from "../../engine/types";
import { createIntelBoard } from "./board";
import { tilesInTicks } from "./enemyCards";
import { planIntel } from "./planIntel";
import {
  DEFAULT_INTEL_PREFERENCES,
  loadIntelPreferences,
  saveIntelPreferences,
  toggleIntelView,
} from "./preferences";
import { chanceText } from "./turnCheck";

const paint = (
  arena: Arena,
  spots: readonly (readonly [x: number, y: number, terrain: Terrain])[],
): Arena => ({
  ...arena,
  tiles: arena.tiles.map((row, y) =>
    row.map((tile, x) => {
      const spot = spots.find(([sx, sy]) => sx === x && sy === y);
      return spot === undefined ? tile : { terrain: spot[2] };
    }),
  ),
});

const read = (input: {
  readonly own: readonly RobotState[];
  readonly enemies?: readonly RobotState[];
  readonly arena?: Arena;
  readonly plans?: Readonly<Record<string, readonly RobotCommandSegment[]>>;
  readonly draft?: { robotId: string; segments: readonly RobotCommandSegment[] };
  readonly markers?: readonly { enemyId: string; at: TileCoord }[];
}) => {
  const base = makeMatch({
    arena: input.arena ?? makeOpenArena(30, 20),
    teamOneRobots: input.own,
    teamTwoRobots: input.enemies ?? [],
  });
  const match: MatchState = {
    ...base,
    config: { ...base.config, formation: "standard", rulesRevision: 5 },
    lastKnownMarkers: new Map([["team-1", input.markers ?? []]]),
  };
  return planIntel({
    board: createIntelBoard(match.arena),
    match,
    playerId: "team-1",
    orders: {
      turnNumber: 1,
      timelines: Object.entries(input.plans ?? {}).map(([robotId, segments]) => ({
        robotId,
        segments,
      })),
    },
    draft: input.draft ?? null,
  });
};

const own = (at: TileCoord | "dock", overrides: Parameters<typeof makeRobot>[4] = {}) =>
  makeRobot("team-1-r1", "team-1", "rifle", at, overrides);
const enemyAt = (at: TileCoord, overrides: Parameters<typeof makeRobot>[4] = {}) =>
  makeRobot("team-2-r1", "team-2", "rifle", at, overrides);
const textOf = (intel: ReturnType<typeof read>) => intel.notes.map((note) => note.text);

describe("turn notes", () => {
  it("counts the time left over", () => {
    expect(textOf(read({ own: [own({ x: 2, y: 2 })] }))).toEqual(["No orders this turn"]);
    const duck: RobotCommandSegment = {
      kind: "scan-and-fire",
      weapon: "rifle",
      maxDistance: 10,
      seconds: 9,
    };
    expect(textOf(read({ own: [own({ x: 2, y: 2 })], plans: { "team-1-r1": [duck] } }))).toEqual([
      "6.00s unused",
    ]);
    expect(
      textOf(
        read({
          own: [own({ x: 2, y: 2 })],
          plans: { "team-1-r1": [{ ...duck, seconds: 15 }] },
        }),
      ),
    ).toEqual([]);
  });

  it("says when a robot stays in its dock", () => {
    expect(textOf(read({ own: [own("dock")] }))).toEqual(["Stays in the dock this turn"]);
  });

  it("names the enemy with the best shot at a robot left in the open", () => {
    const intel = read({
      own: [own({ x: 10, y: 10 })],
      enemies: [enemyAt({ x: 15, y: 10 }, { scanHeading: "W" })],
    });
    const shot = intel.inspect({ x: 10, y: 10 }, "team-1-r1")!.fire[0]!.now;
    if (shot?.status !== "eligible") throw new Error("The enemy must have a shot.");
    expect(textOf(intel)[0]).toBe(
      `Ends the turn in the open: team-2 R1 has a ${shot.chancePercent}% shot`,
    );
  });

  it("stays quiet about a robot behind a Low Wall or out of the enemy's facing", () => {
    const behindWall = read({
      own: [own({ x: 10, y: 10 }, { posture: "crouching" })],
      enemies: [enemyAt({ x: 15, y: 10 }, { scanHeading: "W" })],
      arena: paint(makeOpenArena(30, 20), [[11, 10, "low-wall"]]),
    });
    expect(behindWall.notes.filter((note) => note.kind === "exposed")).toEqual([]);
    const behindEnemy = read({
      own: [own({ x: 10, y: 10 })],
      enemies: [enemyAt({ x: 15, y: 10 }, { scanHeading: "E" })],
    });
    expect(behindEnemy.notes.filter((note) => note.kind === "exposed")).toEqual([]);
  });

  it("says when a robot ends facing away from every known enemy, seen or remembered", () => {
    const facing = (heading: "E" | "W") =>
      read({
        own: [own({ x: 10, y: 10 }, { scanHeading: heading })],
        enemies: [enemyAt({ x: 15, y: 10 }, { scanHeading: "E" })],
        markers: [{ enemyId: "team-2-r2", at: { x: 20, y: 4 } }],
      }).notes.filter((note) => note.kind === "facing-away");
    expect(facing("W").map((note) => note.text)).toEqual([
      "Ends facing W, away from every known enemy",
    ]);
    expect(facing("E")).toEqual([]);
    expect(
      read({ own: [own({ x: 10, y: 10 })] }).notes.some((note) => note.kind === "facing-away"),
    ).toBe(false);
  });

  it("names the robot whose shell can reach another, including one not confirmed yet", () => {
    const thrower = own({ x: 5, y: 10 });
    const friend = makeRobot("team-1-r2", "team-1", "burst", { x: 9, y: 10 });
    const grenade: RobotCommandSegment = {
      kind: "aim-and-fire",
      target: { x: 8, y: 10 },
      weapon: "grenade-launcher",
      repeat: false,
    };
    const armed = {
      ...thrower,
      ammo: { ...thrower.ammo, "grenade-launcher": 3 },
    };
    const intel = read({
      own: [armed, friend],
      draft: { robotId: "team-1-r1", segments: [grenade] },
    });
    const notes = intel.notes.filter((note) => note.kind === "own-blast");
    // 3 tiles of flight: 5 × 3 + 20 ticks.
    expect(notes).toEqual([
      {
        robotId: "team-1-r2",
        kind: "own-blast",
        text: "In the blast of Rifle's grenade at 0.58s: 25–40 damage",
      },
    ]);
    expect(read({ own: [armed, friend] }).hazards).toEqual([]);
  });

  it("never tells the player what to do", () => {
    const intel = read({
      own: [own({ x: 10, y: 10 }, { scanHeading: "W" }), own("dock")],
      enemies: [enemyAt({ x: 15, y: 10 }, { scanHeading: "W" })],
    });
    for (const text of textOf(intel))
      expect(text).not.toMatch(/should|try|consider|better|move to/i);
  });
});

describe("the tile report", () => {
  const arena = paint(makeOpenArena(30, 20), [
    [10, 10, "bush"],
    [12, 10, "low-wall"],
    [12, 9, "wall"],
    [14, 10, "rough"],
    [16, 10, "crevice"],
  ]);

  it("gives the cover of the tile itself for each posture", () => {
    const intel = read({ own: [own({ x: 2, y: 2 })], arena });
    const cover = (x: number, y: number) => intel.inspect({ x, y }, null)!.cover;
    expect(cover(2, 5)).toEqual({ upright: 4, ducking: 4, crouching: 3 });
    expect(cover(10, 10)).toEqual({ upright: 4, ducking: 3, crouching: 2 });
    expect(cover(12, 10)).toEqual({ upright: 3, ducking: 2, crouching: 1 });
    expect(cover(16, 10)).toBeNull();
    expect(intel.inspect({ x: 14, y: 10 }, null)).toMatchObject({
      ground: "slow",
      crouchingAllowed: false,
    });
    expect(intel.inspect({ x: 99, y: 0 }, null)).toBeNull();
  });

  it("names the sides a neighbour covers, and the sides a Wall closes", () => {
    const intel = read({ own: [own({ x: 2, y: 2 })], arena });
    const sides = intel.inspect({ x: 11, y: 10 }, null)!.sides;
    expect(sides.find((side) => side.heading === "E")!.cover).toEqual({
      upright: 3,
      ducking: 2,
      crouching: 1,
    });
    expect(sides.find((side) => side.heading === "NE")!.cover).toBe("blocked");
    expect(sides.find((side) => side.heading === "S")).toBeUndefined();
  });

  it("times the walk from where the robot's orders leave it", () => {
    const intel = read({
      own: [own({ x: 2, y: 2 })],
      arena,
      plans: {
        "team-1-r1": [
          {
            kind: "move",
            posture: "upright",
            path: [{ via: { x: 3, y: 2 }, to: { x: 4, y: 2 } }],
          },
        ],
      },
    });
    expect(intel.inspect({ x: 9, y: 2 }, "team-1-r1")!.travel).toEqual({
      kind: "reachable",
      // Five tiles: two doubles and a single.
      ticks: 110,
      arrivesAt: 150,
      withinTurn: true,
      mustRise: false,
    });
    expect(intel.inspect({ x: 4, y: 2 }, "team-1-r1")!.travel).toEqual({ kind: "here" });
  });

  it("adds the time to rise when a crouching robot cannot enter the tile", () => {
    const intel = read({ own: [own({ x: 9, y: 10 }, { posture: "crouching" })], arena });
    expect(intel.inspect({ x: 10, y: 10 }, "team-1-r1")!.travel).toMatchObject({
      ticks: 40,
      mustRise: true,
    });
    expect(
      read({ own: [own("dock")], arena }).inspect({ x: 5, y: 5 }, "team-1-r1")!.travel,
    ).toEqual({ kind: "docked" });
  });

  it("lists who could fire there, best chance first, and who would have to turn", () => {
    const intel = read({
      own: [own({ x: 2, y: 2 })],
      enemies: [
        enemyAt({ x: 20, y: 15 }, { scanHeading: "N" }),
        makeRobot("team-2-r2", "team-2", "rifle", { x: 8, y: 15 }, { scanHeading: "E" }),
        makeRobot("team-2-r3", "team-2", "burst", { x: 5, y: 15 }, { scanHeading: "W" }),
      ],
    });
    const fire = intel.inspect({ x: 10, y: 15 }, "team-1-r1")!.fire;
    expect(fire.map((entry) => entry.enemy.id)).toEqual(["team-2-r2", "team-2-r1", "team-2-r3"]);
    expect(fire[2]).toMatchObject({ now: { status: "angle-blocked" } });
    expect(fire[2]!.afterTurning!.threshold).toBeGreaterThan(0);
  });
});

describe("small print", () => {
  it("never rounds a chance into a certainty", () => {
    expect([0, 0.001, 0.5, 0.999, 1].map(chanceText)).toEqual([
      "0%",
      "under 1%",
      "50%",
      "over 99%",
      "100%",
    ]);
  });

  it("counts tiles two at a time over open ground", () => {
    expect(
      [0, 29, 30, 40, 70, 900].map((ticks) => tilesInTicks(ticks, ORIGINAL_RULES.movement)),
    ).toEqual([0, 0, 1, 2, 3, 44]);
  });

  it("starts with the shaded views off and remembers the player's choice", () => {
    expect(DEFAULT_INTEL_PREFERENCES).toEqual({
      inspector: true,
      warnings: true,
      notes: true,
      danger: false,
      coverage: false,
      sight: false,
    });
    let saved: string | null = null;
    const storage = {
      getItem: () => saved,
      setItem: (_key: string, value: string) => {
        saved = value;
      },
    };
    const danger = toggleIntelView(DEFAULT_INTEL_PREFERENCES, "danger");
    const coverage = toggleIntelView(danger, "coverage");
    // One shaded view at a time: two would hide the ground and each other.
    expect(coverage).toMatchObject({ danger: false, coverage: true, inspector: true });
    saveIntelPreferences(storage, coverage);
    expect(loadIntelPreferences(storage)).toEqual(coverage);
    expect(loadIntelPreferences({ getItem: () => "{oops" })).toEqual(DEFAULT_INTEL_PREFERENCES);
    expect(loadIntelPreferences({ getItem: () => '{"danger":"yes"}' })).toEqual(
      DEFAULT_INTEL_PREFERENCES,
    );
    expect(loadIntelPreferences(null)).toEqual(DEFAULT_INTEL_PREFERENCES);
  });
});
