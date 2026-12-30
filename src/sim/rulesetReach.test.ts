/**
 * Every tunable rule must reach the engine. Each field of the ruleset is
 * changed on its own and corpus turns are resolved again with the same orders
 * and dice; a field that changes nothing was never wired up.
 */

import { describe, expect, it } from "vitest";
import { createHomeAreas } from "../engine/arena";
import { createReplayLog } from "../engine/replay";
import { resolveTurn } from "../engine/resolver";
import { ORIGINAL_RULES, type Ruleset } from "../engine/ruleset";
import type {
  Arena,
  Heading,
  MatchState,
  Posture,
  ReplayLog,
  RobotClass,
  RobotCommandSegment,
  RobotState,
  Terrain,
  TileCoord,
  WeaponId,
} from "../engine/types";
import { loadArena } from "../lib/arenas";
import { createSurvivalMatchState } from "../lib/setup/matchState";
import { CORPUS_CASES, playCorpusCase } from "./rulesCorpus";

/** Labels, the custom-game price, and the deferred Stealth class do not affect a match. */
const INERT = /^name$|\.displayName$|\.kind$|\.id$|\.class$|\.rating$|^robots\.stealth\.|Weapons?$/;
/** Applied when a match is created rather than while a turn resolves. */
const AT_SETUP = /^robots\.|^formations\.|\.startingAmmo$/;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Paths of every scalar and every list of scalars (a list is changed as one). */
const fieldPaths = (value: Json, path = ""): string[] => {
  if (Array.isArray(value) && value.every((entry) => typeof entry !== "object")) return [path];
  if (typeof value !== "object" || value === null) return [path];
  return Object.entries(value).flatMap(([key, child]) =>
    fieldPaths(child as Json, path === "" ? key : `${path}.${key}`),
  );
};

const changed = (value: Json, path: string): Json => {
  if (Array.isArray(value)) return value.map((entry) => changed(entry, path));
  if (typeof value === "boolean") return !value;
  if (value === "down") return "up";
  if (value === "up") return "down";
  if (value === "unlimited") return 1;
  if (value === "rifle") return "auto";
  if (typeof value !== "number") return value === "burst" ? "rifle" : "burst";
  if (/mask$/i.test(path)) return value === 0 ? 7 : value >> 1;
  if (/^cover\./.test(path)) return value === 4 ? 1 : 4;
  if (/decayIdleTicks$/.test(path)) return 900; // Never decays within a turn.
  if (/ticks/i.test(path)) return value + 5;
  if (/thresholds|lowWallPass|radius$/i.test(path)) return value >> 1;
  if (/accuracy$/.test(path)) return value === 0 ? 2 : 0;
  if (/maxRange$|nearDistance|exactDistance|midDistance/i.test(path)) return value >> 1;
  if (/\.keep$/.test(path)) return 0;
  return value + 2;
};

const withChange = (path: string): Ruleset => {
  const copy = JSON.parse(JSON.stringify(ORIGINAL_RULES)) as { [key: string]: Json };
  const keys = path.split(".");
  const parent = keys
    .slice(0, -1)
    .reduce<{ [key: string]: Json }>((node, key) => node[key] as { [key: string]: Json }, copy);
  const key = keys.at(-1)!;
  parent[key] = changed(parent[key]!, path);
  return copy as unknown as Ruleset;
};

const PATHS = fieldPaths(JSON.parse(JSON.stringify(ORIGINAL_RULES)) as Json).filter(
  // Class 4 keeps 1/1 of a blast, so its rounding direction cannot matter.
  (path) => !INERT.test(path) && path !== "explosives.coverCut.4.round",
);

// ──────────────────────────────────────────────────────────────────────────
// Firing range: tiny situations that reach the rules ordinary turns rarely do.

interface RangeRobot {
  readonly robotClass: RobotClass;
  readonly at: TileCoord;
  readonly posture?: Posture;
  readonly heading?: Heading;
  readonly orders?: readonly RobotCommandSegment[];
  readonly timeBombs?: number;
  /** Armor left, for a robot that has to die. */
  readonly hp?: number;
}

const SIZE = 20;

const range = async (input: {
  readonly shooters: readonly RangeRobot[];
  readonly targets: readonly RangeRobot[];
  readonly terrain?: Readonly<Record<string, Terrain>>;
  readonly seeds?: number;
}): Promise<ReplayLog[]> => {
  const base = await loadArena("rubble-one");
  const arena: Arena = {
    ...base,
    width: SIZE,
    height: SIZE,
    homeAreas: createHomeAreas(SIZE, SIZE),
    tiles: Array.from({ length: SIZE }, (_, y) =>
      Array.from({ length: SIZE }, (_, x) => ({ terrain: input.terrain?.[`${x},${y}`] ?? "open" })),
    ),
  };
  const sides = [input.shooters, input.targets];
  const created = createSurvivalMatchState({
    arena,
    formation: "standard",
    length: "melee",
    turnLengthSeconds: 8,
    teams: sides.map((side, index) => ({
      id: `t${index}`,
      name: `t${index}`,
      color: "red",
      side: (index + 1) as 1 | 2,
      homeSlot: index as 0 | 1,
      roster: side.map((robot) => robot.robotClass),
    })),
  });
  const initialState: MatchState = {
    ...created,
    teams: created.teams.map((team, side) => ({
      ...team,
      robots: team.robots.map((robot, index): RobotState => {
        const setup = sides[side]![index]!;
        return {
          ...robot,
          // Enough armor that nobody dies early and hides later differences.
          definition: { ...robot.definition, armor: 4000 },
          hp: setup.hp ?? 4000,
          position: setup.at,
          posture: setup.posture ?? "upright",
          scanHeading: setup.heading ?? (side === 0 ? "E" : "W"),
          timeBombs: setup.timeBombs ?? 0,
        };
      }),
    })),
  };
  const orders = {
    turnNumber: 1,
    timelines: sides.flatMap((side, team) =>
      side.flatMap((robot, index) =>
        robot.orders === undefined
          ? []
          : [{ robotId: `t${team}-r${index + 1}`, segments: robot.orders }],
      ),
    ),
  };
  return Array.from({ length: input.seeds ?? 3 }, (_, seed) =>
    createReplayLog({ initialState, turns: [{ seed: `range-${seed}`, orders }] }),
  );
};

const scan = (weapon: WeaponId, maxDistance = 18, seconds = 8): RobotCommandSegment => ({
  kind: "scan-and-fire",
  weapon,
  maxDistance,
  seconds,
});
const aim = (weapon: WeaponId, target: TileCoord): RobotCommandSegment => ({
  kind: "aim-and-fire",
  weapon,
  target,
  repeat: false,
});

const firingRange = async (): Promise<ReplayLog[]> => {
  const shooter = { x: 5, y: 10 };
  const target = { x: 11, y: 10 };
  const guns = [
    ["rifle", "rifle"],
    ["burst", "burst-gun"],
    ["auto", "auto-rifle"],
  ] as const;
  const logs: ReplayLog[][] = [];
  for (const [robotClass, weapon] of guns)
    for (const posture of ["upright", "ducking", "crouching"] as const)
      for (const terrain of ["open", "low-wall", "bush"] as const)
        logs.push(
          await range({
            shooters: [{ robotClass, at: shooter, orders: [scan(weapon, 8)] }],
            targets: [{ robotClass: "rifle", at: target, posture }],
            terrain: { [`${target.x - 1},${target.y}`]: terrain },
          }),
        );
  // The nearer target stands outside the front arc, so its rank penalty decides.
  logs.push(
    await range({
      shooters: [{ robotClass: "auto", at: shooter, orders: [scan("auto-rifle")] }],
      targets: [
        { robotClass: "rifle", at: { x: 12, y: 10 } },
        { robotClass: "rifle", at: { x: 6, y: 6 } },
      ],
    }),
  );
  // A target that keeps slipping behind single wall tiles lets the shot counter decay briefly.
  logs.push(
    await range({
      shooters: [{ robotClass: "auto", at: shooter, orders: [scan("auto-rifle")] }],
      targets: [
        {
          robotClass: "rifle",
          at: { x: 11, y: 2 },
          orders: [
            {
              kind: "move",
              posture: "upright",
              path: Array.from({ length: 16 }, (_, index) => ({ to: { x: 11, y: index + 3 } })),
            },
          ],
        },
      ],
      terrain: { "10,5": "wall", "10,9": "wall", "10,12": "wall", "10,15": "wall" },
      seeds: 6,
    }),
  );
  // Long aimed fire, and explosives that pick their own targets.
  for (const [robotClass, weapon] of guns) {
    const far = { x: 17, y: 10 };
    logs.push(
      await range({
        shooters: [
          {
            robotClass,
            at: shooter,
            orders: [aim(weapon, far), aim(weapon, far), aim(weapon, far)],
          },
        ],
        targets: [{ robotClass: "rifle", at: far }],
      }),
      await range({
        shooters: [{ robotClass, at: shooter, orders: [scan(weapon)] }],
        targets: [{ robotClass: "rifle", at: far }],
      }),
    );
  }
  for (const weapon of ["grenade-launcher", "missile-launcher"] as const)
    for (const distance of [3, 10])
      logs.push(
        await range({
          shooters: [{ robotClass: "missile", at: shooter, orders: [scan(weapon)] }],
          targets: [{ robotClass: "rifle", at: { x: shooter.x + distance, y: shooter.y } }],
        }),
      );
  // Shells thrown long, and to the side.
  for (const [weapon, at, heading] of [
    ["grenade-launcher", { x: 9, y: 10 }, "E"],
    ["grenade-launcher", { x: 11, y: 10 }, "E"],
    ["grenade-launcher", { x: 15, y: 10 }, "E"],
    ["missile-launcher", { x: 15, y: 10 }, "E"],
    ["missile-launcher", { x: 6, y: 4 }, "E"],
  ] as const)
    logs.push(
      await range({
        shooters: [
          {
            robotClass: "missile",
            at: shooter,
            heading,
            orders: [aim(weapon, at), aim(weapon, at)],
          },
        ],
        targets: [
          { robotClass: "rifle", at },
          { robotClass: "rifle", at: { x: at.x + 1, y: at.y } },
        ],
        seeds: 8,
      }),
    );
  // A robot behind a Low Wall that gives itself away by turning on the spot.
  logs.push(
    await range({
      shooters: [{ robotClass: "rifle", at: shooter, orders: [scan("rifle")] }],
      targets: [
        {
          robotClass: "rifle",
          at: { x: 17, y: 10 },
          posture: "crouching",
          orders: (["E", "S", "E", "S", "E", "S"] as const).map((heading) => ({
            kind: "set-scan-direction",
            heading,
          })),
        },
      ],
      terrain: { "16,10": "low-wall" },
      seeds: 8,
    }),
  );
  // A missile that has to clear a row of Low Walls.
  logs.push(
    await range({
      shooters: [
        {
          robotClass: "missile",
          at: shooter,
          orders: [
            aim("missile-launcher", { x: 13, y: 10 }),
            aim("missile-launcher", { x: 13, y: 10 }),
          ],
        },
      ],
      targets: [{ robotClass: "rifle", at: { x: 13, y: 10 } }],
      terrain: { "9,10": "low-wall", "10,10": "low-wall", "11,10": "low-wall" },
      seeds: 8,
    }),
  );
  // A bomb among robots at every radius and behind every kind of cover.
  logs.push(
    await range({
      shooters: [
        {
          robotClass: "rifle",
          at: shooter,
          timeBombs: 1,
          orders: [{ kind: "place-bomb", fuseSeconds: 1 }],
        },
      ],
      targets: [
        { robotClass: "rifle", at: { x: 6, y: 10 } },
        { robotClass: "rifle", at: { x: 5, y: 12 }, posture: "crouching" },
        { robotClass: "rifle", at: { x: 5, y: 7 }, posture: "ducking" },
        { robotClass: "rifle", at: { x: 1, y: 10 } },
        { robotClass: "rifle", at: { x: 8, y: 10 }, posture: "crouching" },
      ],
      terrain: { "7,10": "low-wall", "5,8": "low-wall" },
      seeds: 6,
    }),
  );
  // Two robots on one tile: repeated zaps, then a survivor that carries on after self-destructing.
  logs.push(
    await range({
      shooters: [{ robotClass: "rifle", at: shooter, orders: [{ kind: "zap", seconds: 6 }] }],
      targets: [{ robotClass: "rifle", at: shooter }],
    }),
    await range({
      shooters: [
        {
          robotClass: "rifle",
          at: shooter,
          orders: [{ kind: "self-destruct" }, scan("rifle", 8, 5)],
        },
      ],
      targets: [{ robotClass: "rifle", at: { x: 8, y: 10 } }],
    }),
  );
  // A robot that is seen, runs behind a wall and blows itself up there.
  logs.push(
    await range({
      shooters: [{ robotClass: "rifle", at: shooter }],
      targets: [
        {
          robotClass: "rifle",
          at: target,
          hp: 1,
          orders: [
            {
              kind: "move",
              posture: "upright",
              path: [9, 8, 7, 6].map((y) => ({ to: { x: target.x, y } })),
            },
            { kind: "self-destruct" },
          ],
        },
      ],
      terrain: Object.fromEntries([5, 6, 7, 8, 9].map((y) => [`${target.x - 1},${y}`, "wall"])),
    }),
  );
  return logs.flat();
};

/** What each turn of a log did, one at a time so that a comparison can stop at the first change. */
function* turnOutcomes(log: ReplayLog, rules?: Ruleset): Generator<string> {
  let state = log.initialState;
  for (const turn of log.turns) {
    const result = resolveTurn({
      state,
      orders: turn.orders,
      seed: turn.seed,
      ...(rules === undefined ? {} : { rules }),
    });
    if (result.outcome === "resolved") state = result.nextState;
    yield result.outcome === "resolved"
      ? JSON.stringify([result.events, state.teams])
      : result.message;
  }
}

describe("every ruleset field reaches the game", () => {
  it("changes how some recorded turn resolves", { timeout: 60_000 }, async () => {
    const { replay } = await playCorpusCase(
      CORPUS_CASES.find((corpusCase) => corpusCase.name === "rev-5-small-map")!,
    );
    const situations = [...(await firingRange()), replay].map((log) => ({
      log,
      original: [...turnOutcomes(log)],
    }));
    const inert: string[] = [];
    for (const path of PATHS.filter((candidate) => !AT_SETUP.test(candidate))) {
      const rules = withChange(path);
      const revealing = situations.findIndex(({ log, original }) => {
        let turn = 0;
        for (const outcome of turnOutcomes(log, rules)) {
          if (outcome !== original[turn++]) return true;
        }
        return false;
      });
      if (revealing === -1) inert.push(path);
      // Neighbouring fields mostly show up in the same situation: try it first next time.
      else situations.unshift(...situations.splice(revealing, 1));
    }
    expect(inert).toEqual([]);
  });

  it("changes the robots a match starts with", async () => {
    const arena = await loadArena("rubble-two");
    const setup = (rules?: Ruleset): string =>
      JSON.stringify(
        (["beginner", "standard"] as const).map((formation) =>
          createSurvivalMatchState({
            arena,
            formation,
            length: "melee",
            turnLengthSeconds: 15,
            teams: ([0, 1] as const).map((index) => ({
              id: `t${index}`,
              name: `t${index}`,
              color: "red",
              side: (index + 1) as 1 | 2,
              homeSlot: index,
              roster: (rules ?? ORIGINAL_RULES).formations[formation].rosters.campaign,
            })),
            ...(rules === undefined ? {} : { rules }),
          }),
        ),
      );
    const original = setup();
    const inert = PATHS.filter((path) => AT_SETUP.test(path))
      // Only the roster of the requested length is used, and formations always
      // set their own missile and grenade counts.
      .filter((path) => !/rosters\.(skirmish|melee|battle)$/.test(path))
      .filter((path) => !/(missile|grenade)-launcher\.startingAmmo$/.test(path))
      .filter((path) => setup(withChange(path)) === original);
    expect(inert).toEqual([]);
  });
});
