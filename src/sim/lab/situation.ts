/**
 * One-off situations: a set-up position played many times (docs/balance-lab.md).
 *
 * This is the tool for questions about one mechanic ("how often does a Rifle hit
 * a crouching robot behind a low wall at 8 tiles?") that would drown in the noise
 * of whole matches. Robots follow scripted orders, a bot style, or both. Every
 * trial uses the current rules and its own dice.
 */

import { readFileSync } from "node:fs";
import { z } from "zod";
import { createHomeAreas } from "../../engine/arena";
import { deserializeReplay } from "../../engine/replay";
import { resolveTurn } from "../../engine/resolver";
import type { Ruleset } from "../../engine/ruleset";
import { rulesFor } from "../../engine/tunedRules";
import type {
  Arena,
  CommandTimeline,
  HomeSlot,
  MatchState,
  RobotState,
  TurnOrders,
} from "../../engine/types";
import { ARENA_NAMES, loadArena, type ArenaName } from "../../lib/arenas";
import { turnOrdersSchema } from "../../lib/net/protocol";
import { createSurvivalMatchState } from "../../lib/setup/matchState";
import { createBot } from "./bot";
import { playTurns, type PlayedTurn, type Planner } from "./match";
import type { Recorder } from "./record";
import { SHIPPED_RULES, baseSchema, changeRules, readJson } from "./rulesFile";
import type { Interval } from "./stats";
import { wilson } from "./stats";
import { parseStyle } from "./styles";

const whole = z.number().int().nonnegative();
const tile = z.tuple([whole, whole]);
const segmentsSchema = turnOrdersSchema.shape.timelines.element.shape.segments;
const terrain = z.enum(["open", "wall", "outer-wall", "low-wall", "bush"]);
const weapon = z.enum(["rifle", "burst-gun", "auto-rifle", "missile-launcher", "grenade-launcher"]);

const robotSchema = z.strictObject({
  /** Also the name used in `vary` paths and metrics. */
  id: z.string().regex(/^[\w-]+$/, "use letters, digits, - and _"),
  class: z.enum(["rifle", "burst", "auto", "missile"]).optional(),
  /** `[x, y]`, or "dock" to deploy during the turn. */
  at: z.union([tile, z.literal("dock")]).optional(),
  posture: z.enum(["upright", "ducking", "crouching"]).optional(),
  heading: z.enum(["N", "NE", "E", "SE", "S", "SW", "W", "NW"]).optional(),
  hp: whole.optional(),
  timeBombs: whole.optional(),
  ammo: z.partialRecord(weapon, z.union([whole, z.literal("unlimited")])).optional(),
  /** Scripted commands per turn; turns without a script follow the Team's style. */
  orders: z.array(segmentsSchema).optional(),
});

const teamSchema = z.strictObject({
  corner: z.enum(["NW", "NE", "SE", "SW"]).optional(),
  /** Bot style for robots without scripted orders; omitted, they stand still. */
  style: z.string().optional(),
  robots: z.array(robotSchema).max(8).default([]),
});

export const situationSchema = z.strictObject({
  name: z.string().min(1),
  /** The question it answers; copied into the report. */
  question: z.string().optional(),
  /** A library map, or an open field with some tiles changed (`"x,y": terrain`). */
  map: z
    .union([
      z.enum(ARENA_NAMES),
      z.strictObject({
        size: z.tuple([whole.min(8).max(64), whole.min(8).max(64)]),
        tiles: z.record(z.string().regex(/^\d+,\d+$/), terrain).optional(),
      }),
    ])
    .optional(),
  /** Start from a recorded match instead: the position before turn `turn`. */
  from: z.strictObject({ replay: z.string(), turn: whole.min(1) }).optional(),
  formation: z.enum(["beginner", "standard"]).default("standard"),
  turnLengthSeconds: whole.min(1).max(40).default(15),
  turns: whole.min(1).max(60).default(1),
  trials: whole.min(1).max(100_000).default(1000),
  /** The shipped rules to play by; a recorded match keeps its own. */
  base: baseSchema,
  /** Rule changes by path, as in a ruleset file. */
  rules: z.record(z.string(), z.unknown()).optional(),
  teams: z.array(teamSchema).min(1).max(4),
  /**
   * Fields to try several values for: `robotId.field`, `rules.<path>` or a
   * top-level field. `a.posture + b.posture` gives both fields the same value.
   */
  vary: z.record(z.string(), z.array(z.unknown()).min(1)).optional(),
  /** Metrics to report; by default the telling ones for every robot. */
  measure: z.array(z.string()).optional(),
  expect: z
    .array(
      z.strictObject({
        metric: z.string(),
        min: z.number().optional(),
        max: z.number().optional(),
        /** Only the cases with these varied values. */
        when: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
});

export type Situation = z.infer<typeof situationSchema>;

/** One combination of varied values, ready to play. */
export interface SituationCase {
  readonly label: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly situation: Situation;
}

type Tree = Record<string, unknown>;

const changedRules = (base: Ruleset, { name, rules }: Situation): Ruleset =>
  rules === undefined ? base : changeRules(base, name, rules);

const parse = (raw: unknown, source: string): Situation => {
  const parsed = situationSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${source}: ${z.prettifyError(parsed.error)}`);
  const situation = parsed.data;
  if ((situation.map === undefined) === (situation.from === undefined)) {
    throw new Error(`${source}: give either "map" or "from".`);
  }
  const ids = situation.teams.flatMap((team) => team.robots.map((robot) => robot.id));
  if (new Set(ids).size < ids.length) throw new Error(`${source}: robot ids must be unique.`);
  for (const team of situation.teams) {
    if (team.style !== undefined) parseStyle(team.style);
    for (const robot of team.robots) {
      if (situation.from === undefined && (robot.class === undefined || robot.at === undefined)) {
        throw new Error(`${source}: robot "${robot.id}" needs "class" and "at".`);
      }
    }
  }
  changedRules(SHIPPED_RULES[situation.base], situation);
  return situation;
};

const setPath = (raw: Tree, path: string, value: unknown, source: string): void => {
  const [head, ...rest] = path.split(".");
  if (head === "rules") {
    raw["rules"] = { ...(raw["rules"] as Tree | undefined), [rest.join(".")]: value };
    return;
  }
  const robot = ((raw["teams"] as Tree[] | undefined) ?? [])
    .flatMap((team) => (team["robots"] as Tree[] | undefined) ?? [])
    .find((candidate) => candidate["id"] === head);
  let node: Tree = robot ?? raw;
  const keys = robot ? rest : [head!, ...rest];
  const last = keys.pop();
  for (const key of keys) {
    const next = node[key];
    if (typeof next !== "object" || next === null) {
      throw new Error(`${source}: "vary" cannot find "${path}".`);
    }
    node = next as Tree;
  }
  if (last === undefined) throw new Error(`${source}: "vary" needs a field after "${path}".`);
  node[last] = value;
};

/** Every combination of the varied values. */
export const situationCases = (raw: unknown, source: string): readonly SituationCase[] => {
  const base = parse(raw, source);
  const axes = Object.entries(base.vary ?? {});
  const combinations = axes.reduce<readonly Readonly<Record<string, unknown>>[]>(
    (all, [path, values]) => all.flatMap((entry) => values.map((v) => ({ ...entry, [path]: v }))),
    [{}],
  );
  if (combinations.length > 500) {
    throw new Error(`${source}: "vary" makes ${combinations.length} cases; the limit is 500.`);
  }
  return combinations.map((values) => {
    const copy = structuredClone(raw) as Tree;
    for (const [paths, value] of Object.entries(values))
      for (const path of paths.split("+")) setPath(copy, path.trim(), value, source);
    return {
      label:
        Object.entries(values)
          .filter(([path]) => base.vary![path]!.length > 1)
          .map(
            ([path, value]) =>
              `${path} ${typeof value === "string" ? value : JSON.stringify(value)}`,
          )
          .join(", ") || base.name,
      values,
      situation: parse(copy, source),
    };
  });
};

export const loadSituation = (file: string): readonly SituationCase[] =>
  situationCases(readJson(file), file);

const CORNER_SLOTS = { NW: 0, NE: 1, SE: 2, SW: 3 } as const satisfies Record<string, HomeSlot>;
const DEFAULT_SLOTS: readonly HomeSlot[] = [0, 2, 1, 3];

const createField = (map: Exclude<Situation["map"], string | undefined>): Arena => {
  const [width, height] = map.size;
  for (const key of Object.keys(map.tiles ?? {})) {
    const [x, y] = key.split(",").map(Number) as [number, number];
    if (x >= width || y >= height)
      throw new Error(`Tile ${key} is outside the ${width}x${height} map.`);
  }
  return {
    type: "rubble",
    sizeName: "Test field",
    width,
    height,
    homeAreas: createHomeAreas(width, height),
    tiles: Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => ({ terrain: map.tiles?.[`${x},${y}`] ?? "open" })),
    ),
  };
};

export interface PreparedCase {
  readonly situation: Situation;
  readonly rules: Ruleset;
  readonly state: MatchState;
  /** Engine robot id by situation robot id. */
  readonly robotIds: ReadonlyMap<string, string>;
}

const override = (
  robot: RobotState,
  setup: Situation["teams"][number]["robots"][number],
): RobotState => ({
  ...robot,
  ...(setup.at === undefined
    ? {}
    : { position: setup.at === "dock" ? "dock" : { x: setup.at[0], y: setup.at[1] } }),
  ...(setup.posture === undefined ? {} : { posture: setup.posture }),
  ...(setup.heading === undefined ? {} : { scanHeading: setup.heading }),
  // The engine cuts hp to the class armor, so a tougher test dummy needs more armor.
  ...(setup.hp === undefined
    ? {}
    : {
        hp: setup.hp,
        definition: {
          ...robot.definition,
          armor: Math.max(robot.definition.armor, setup.hp),
        },
      }),
  timeBombs: setup.timeBombs ?? robot.timeBombs ?? 0,
  ammo: { ...robot.ammo, ...setup.ammo } as RobotState["ammo"],
});

const replayPosition = (from: NonNullable<Situation["from"]>): MatchState => {
  const log = deserializeReplay(readFileSync(from.replay, "utf8"));
  if (from.turn > log.turns.length + 1) {
    throw new Error(
      `${from.replay} has ${log.turns.length} turns; cannot start before turn ${from.turn}.`,
    );
  }
  let state = log.initialState;
  for (const turn of log.turns.slice(0, from.turn - 1)) {
    const result = resolveTurn({ state, orders: turn.orders, seed: turn.seed });
    if (result.outcome !== "resolved") throw new Error(`${from.replay}: ${result.message}`);
    state = result.nextState;
  }
  return state;
};

export const prepareCase = async (situation: Situation): Promise<PreparedCase> => {
  if (situation.from !== undefined) {
    const state = replayPosition(situation.from);
    const setups = new Map(situation.teams.flatMap((team) => team.robots).map((r) => [r.id, r]));
    const known = new Set(state.teams.flatMap((team) => team.robots.map((robot) => robot.id)));
    for (const id of setups.keys()) {
      if (!known.has(id))
        throw new Error(`The replay has no robot "${id}": ${[...known].join(", ")}.`);
    }
    return {
      situation,
      rules: changedRules(rulesFor(state.config), situation),
      robotIds: new Map([...known].map((id) => [id, id])),
      state: {
        ...state,
        teams: state.teams.map((team) => ({
          ...team,
          robots: team.robots.map((robot) => {
            const setup = setups.get(robot.id);
            return setup === undefined ? robot : override(robot, setup);
          }),
        })),
      },
    };
  }
  const { map } = situation;
  const rules = changedRules(SHIPPED_RULES[situation.base], situation);
  const arena = typeof map === "string" ? await loadArena(map as ArenaName) : createField(map!);
  const created = createSurvivalMatchState({
    arena,
    formation: situation.formation,
    length: "melee",
    turnLengthSeconds: situation.turnLengthSeconds,
    teams: situation.teams.map((team, index) => ({
      id: `team${index + 1}`,
      name: `Team ${index + 1}`,
      color: ["azure", "amber", "crimson", "jade"][index]!,
      side: (index + 1) as 1 | 2 | 3 | 4,
      homeSlot: team.corner === undefined ? DEFAULT_SLOTS[index]! : CORNER_SLOTS[team.corner],
      roster: team.robots.map((robot) => robot.class!),
    })),
    rules,
  });
  const robotIds = new Map<string, string>();
  const teams = created.teams.map((team, teamIndex) => ({
    ...team,
    robots: team.robots.map((robot, index) => {
      const setup = situation.teams[teamIndex]!.robots[index]!;
      robotIds.set(setup.id, robot.id);
      const placed = override({ ...robot, timeBombs: 0 }, setup);
      if (
        placed.position !== "dock" &&
        arena.tiles[placed.position.y]?.[placed.position.x] === undefined
      ) {
        throw new Error(`Robot "${setup.id}" stands outside the map.`);
      }
      return placed;
    }),
  }));
  return { situation, rules, state: { ...created, teams }, robotIds };
};

/** Plays one trial; the seed alone decides the dice. */
export const playTrial = (
  prepared: PreparedCase,
  seed: string,
): { readonly turns: readonly PlayedTurn[]; readonly recorder: Recorder } => {
  const { situation, rules, state, robotIds } = prepared;
  const planners = state.teams.map((team, index): Planner => {
    const setup = situation.teams[index];
    const bot =
      setup?.style === undefined
        ? null
        : createBot({ teamId: team.id, style: setup.style, seed, rules });
    return (view, turnIndex): TurnOrders => {
      const orders = bot?.plan(view) ?? { turnNumber: view.turnNumber, timelines: [] };
      const alive = new Set(
        view.teams
          .find((own) => own.id === team.id)!
          .robots.filter((robot) => robot.hp > 0)
          .map((robot) => robot.id),
      );
      const scripted = (setup?.robots ?? []).flatMap((robot): CommandTimeline[] => {
        const segments = robot.orders?.[turnIndex];
        const robotId = robotIds.get(robot.id)!;
        return segments === undefined || !alive.has(robotId)
          ? []
          : [{ robotId, segments: segments as CommandTimeline["segments"] }];
      });
      const replaced = new Set(scripted.map((timeline) => timeline.robotId));
      return {
        ...orders,
        timelines: [
          ...orders.timelines.filter((timeline) => !replaced.has(timeline.robotId)),
          ...scripted,
        ],
      };
    };
  });
  return playTurns({
    initialState: state,
    planners,
    seed,
    maxTurns: situation.turns,
    rules,
    ignoreOutcome: state.teams.length === 1,
  });
};

// ──────────────────────────────────────────────────────────────────────────
// Outcomes

/** Metric values of one trial; a pair is a numerator and its denominator. */
export type TrialResult = Readonly<Record<string, number | readonly [number, number] | null>>;

const TICKS = 60;

export const trialResult = (prepared: PreparedCase, recorder: Recorder): TrialResult => {
  const record = recorder.finish();
  const result: Record<string, number | readonly [number, number] | null> = {};
  if (record.teams.length > 1) {
    record.teams.forEach((_, index) => {
      result[`team${index + 1}.wins`] = record.winner === index ? 1 : 0;
    });
    result["undecided"] = record.winner === null ? 1 : 0;
  }
  result["turns"] = record.turns;
  result["friendly-damage"] = record.teams.reduce(
    (sum, team) => sum + Object.values(team.friendlyDamage).reduce((a, b) => a + b, 0),
    0,
  );
  const start = new Map(
    prepared.state.teams.flatMap((team) => team.robots.map((robot) => [robot.id, robot.hp])),
  );
  for (const [name, id] of prepared.robotIds) {
    const tally = recorder.tallies.get(id)!;
    result[`${name}.destroyed`] = tally.destroyedTick === null ? 0 : 1;
    result[`${name}.hp-left`] = Math.max(0, start.get(id)! - tally.damageTaken);
    result[`${name}.damage-dealt`] = tally.damageDealt;
    result[`${name}.damage-taken`] = tally.damageTaken;
    result[`${name}.kills`] = tally.kills;
    result[`${name}.shots`] = tally.shots;
    result[`${name}.hit-rate`] = tally.shots === 0 ? null : [tally.hits, tally.shots];
    result[`${name}.spotted`] = tally.firstSpottedTick === null ? 0 : 1;
    result[`${name}.seconds-until-spotted`] =
      tally.firstSpottedTick === null ? null : tally.firstSpottedTick / TICKS;
    result[`${name}.seconds-until-destroyed`] =
      tally.destroyedTick === null ? null : tally.destroyedTick / TICKS;
  }
  return result;
};

const SHARES = /\.(wins|destroyed|spotted|hit-rate)$|^undecided$/;

export const situationUnit = (metric: string): "share" | "count" =>
  SHARES.test(metric) ? "share" : "count";

export const measureTrials = (metric: string, trials: readonly TrialResult[]): Interval => {
  const values = trials.flatMap((trial) => {
    const value = trial[metric];
    return value === null || value === undefined ? [] : [value];
  });
  const n = values.length;
  if (n === 0) return { mean: Number.NaN, margin: Number.POSITIVE_INFINITY, n };
  const pairs = values.map((value) => (typeof value === "number" ? ([value, 1] as const) : value));
  const bottom = pairs.reduce((sum, pair) => sum + pair[1], 0);
  const value = pairs.reduce((sum, pair) => sum + pair[0], 0) / bottom;
  if (situationUnit(metric) === "share" && pairs.every((pair) => pair[1] === 1)) {
    // Wilson's interval stays honest near 0% and 100%, where trials show no spread.
    const [low, high] = wilson(value * n, n);
    return { mean: value, margin: Math.max(value - low, high - value), n };
  }
  const squares = pairs.reduce((sum, pair) => sum + (pair[0] - value * pair[1]) ** 2, 0);
  const error = n < 2 ? Number.POSITIVE_INFINITY : Math.sqrt((n / (n - 1)) * squares) / bottom;
  return { mean: value, margin: 1.96 * error, n };
};

/** Metrics worth showing when the situation names none. */
export const defaultMeasures = (prepared: PreparedCase): readonly string[] => {
  const { situation, robotIds } = prepared;
  const acting = situation.teams.flatMap((team) =>
    team.robots.filter((robot) => team.style !== undefined || robot.orders !== undefined),
  );
  const several = prepared.state.teams.length > 1;
  return [
    ...(several && situation.teams.filter((team) => team.style !== undefined).length > 1
      ? prepared.state.teams.map((_, index) => `team${index + 1}.wins`)
      : []),
    ...acting.map((robot) => `${robot.id}.hit-rate`),
    ...[...robotIds.keys()].flatMap((id) => [`${id}.destroyed`, `${id}.damage-taken`]),
  ];
};
