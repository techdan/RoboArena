/**
 * Frozen behaviour corpus for the default rules.
 *
 * Digests of autoplay turns recorded from the engine as it was before rulesets
 * became swappable (commit 53f28f7). Any change to the default rules, the order
 * of RNG draws, or the planner helpers the bots use shows up here. It covers
 * every rules revision, both formations, 2-4 Teams, and the Zap, Time Bomb and
 * Self Destruct commands that the autoplay bots never program themselves.
 *
 * Regenerate only for a deliberate rules change, never to make a refactor pass:
 *   UPDATE_RULES_CORPUS=1 npx vitest run src/sim/rulesCorpus.test.ts
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createReplayLog } from "../engine/replay";
import { resolveTurn } from "../engine/resolver";
import { createRng } from "../engine/rng";
import { resolveSurvivalOutcome } from "../engine/survival";
import type {
  CommandTimeline,
  GameConfig,
  MatchState,
  RobotClass,
  RobotCommandSegment,
  TurnOrders,
} from "../engine/types";
import { loadArena, type ArenaName } from "../lib/arenas";
import { createSurvivalMatchState } from "../lib/setup/matchState";
import { combineTeamOrders, planTeamOrders } from "./autoplay";

const CORPUS_PATH = fileURLToPath(new URL("./__golden__/rules-corpus-v1.json", import.meta.url));

interface CorpusCase {
  readonly name: string;
  readonly arena: ArenaName;
  readonly formation: "beginner" | "standard";
  readonly revision: GameConfig["rulesRevision"] | null;
  readonly teams: readonly (readonly RobotClass[])[];
  readonly turnLengthSeconds: number;
  readonly turns: number;
  /** Start every Team's first robot on one shared tile, zapping, with one left to self-destruct. */
  readonly stacked?: true;
}

const FULL: readonly RobotClass[] = ["rifle", "burst", "auto", "missile"];

const CASES: readonly CorpusCase[] = [
  ...([null, 2, 3, 4, 5] as const).flatMap((revision): CorpusCase[] => [
    {
      name: `rev-${revision ?? "none"}-standard`,
      arena: "rubble-two",
      formation: "standard",
      revision,
      teams: [FULL, FULL],
      turnLengthSeconds: 15,
      turns: 5,
    },
    {
      name: `rev-${revision ?? "none"}-beginner`,
      arena: "suburb-two",
      formation: "beginner",
      revision,
      teams: [FULL, ["auto", "auto", "rifle"], ["missile", "burst"]],
      turnLengthSeconds: 8,
      turns: 4,
    },
  ]),
  ...([3, 4, 5] as const).map((revision): CorpusCase => ({
    name: `rev-${revision}-stacked`,
    arena: "rubble-one",
    formation: "standard",
    revision,
    teams: [["rifle"], ["auto", "burst"]],
    turnLengthSeconds: 6,
    turns: 2,
    stacked: true,
  })),
  {
    name: "rev-5-four-teams",
    arena: "computer-six",
    formation: "standard",
    revision: 5,
    teams: [FULL, FULL, ["missile", "missile"], ["rifle", "auto"]],
    turnLengthSeconds: 15,
    turns: 5,
  },
  {
    name: "rev-5-small-map",
    arena: "rubble-one",
    formation: "standard",
    revision: 5,
    teams: [
      ["rifle", "auto"],
      ["burst", "missile"],
    ],
    turnLengthSeconds: 15,
    turns: 8,
  },
  {
    name: "rev-5-bushes-and-low-walls",
    arena: "suburb-one",
    formation: "standard",
    revision: 5,
    teams: [FULL, FULL],
    turnLengthSeconds: 20,
    turns: 5,
  },
];

/** Adds the commands autoplay never plans, at the end of timelines that can take them. */
const withSpecialCommands = (state: MatchState, orders: TurnOrders, seed: string): TurnOrders => {
  if ((state.config.rulesRevision ?? 0) < 3) return orders;
  const rng = createRng(`${seed}:special:${state.turnNumber}`);
  const timelines: CommandTimeline[] = orders.timelines.map((timeline) => {
    const team = state.teams.find((candidate) =>
      candidate.robots.some((robot) => robot.id === timeline.robotId),
    )!;
    const robot = team.robots.find((candidate) => candidate.id === timeline.robotId)!;
    const last = timeline.segments.at(-1);
    if (last === undefined || (last.kind === "aim-and-fire" && last.repeat)) return timeline;
    const lastStanding = team.robots.filter((candidate) => candidate.hp > 0).length === 1;
    const extra: RobotCommandSegment[] = [];
    // Early in the timeline, right after Deploy, so that they run within the turn.
    if ((robot.timeBombs ?? 0) > 0) {
      extra.push({ kind: "place-bomb", fuseSeconds: rng.intInRange(0, 6) });
    }
    if (state.config.zapArmed === true && rng.chance(0.5)) {
      extra.push({ kind: "zap", seconds: rng.intInRange(1, 3) });
    }
    if (lastStanding && rng.chance(0.4))
      return { ...timeline, segments: [{ kind: "self-destruct" }] };
    const at = timeline.segments[0]?.kind === "deploy" ? 1 : 0;
    return {
      ...timeline,
      segments: [...timeline.segments.slice(0, at), ...extra, ...timeline.segments.slice(at)],
    };
  });
  return {
    ...orders,
    timelines: timelines.map((timeline) =>
      // A docked robot cannot self-destruct; keep its original orders.
      timeline.segments[0]?.kind === "self-destruct" &&
      state.teams.some((team) =>
        team.robots.some((robot) => robot.id === timeline.robotId && robot.position === "dock"),
      )
        ? orders.timelines.find((original) => original.robotId === timeline.robotId)!
        : timeline,
    ),
  };
};

const playCase = async (corpusCase: CorpusCase) => {
  const base = createSurvivalMatchState({
    arena: await loadArena(corpusCase.arena),
    formation: corpusCase.formation,
    length: "melee",
    turnLengthSeconds: corpusCase.turnLengthSeconds,
    teams: corpusCase.teams.map((roster, index) => ({
      id: `t${index + 1}`,
      name: `t${index + 1}`,
      color: "red",
      side: (index + 1) as 1 | 2 | 3 | 4,
      homeSlot: ([0, 2, 1, 3] as const)[index]!,
      roster,
    })),
  });
  const config: GameConfig = { ...base.config };
  if (corpusCase.revision === null) {
    delete (config as { rulesRevision?: unknown }).rulesRevision;
  } else {
    (config as { rulesRevision?: unknown }).rulesRevision = corpusCase.revision;
  }
  const stackTile = base.arena.homeAreas[0]!.tiles.find(
    ({ x, y }) => base.arena.tiles[y]![x]!.terrain === "open",
  )!;
  const initialState: MatchState = {
    ...base,
    config,
    ...(corpusCase.stacked === true
      ? {
          teams: base.teams.map((team) => ({
            ...team,
            robots: team.robots.map((robot, index) =>
              index === 0 ? { ...robot, position: stackTile } : robot,
            ),
          })),
        }
      : {}),
  };
  const turns: { seed: string; orders: TurnOrders }[] = [];
  const kinds = new Set<string>();
  let state = initialState;
  while (
    turns.length < corpusCase.turns &&
    resolveSurvivalOutcome(state.teams).status === "ongoing"
  ) {
    const planned = combineTeamOrders(
      state,
      state.teams.map((team) => planTeamOrders(state, team.id, corpusCase.name).orders),
    );
    const orders: TurnOrders =
      corpusCase.stacked === true
        ? {
            ...planned,
            timelines: [
              state.turnNumber === 1
                ? { robotId: "t1-r1", segments: [{ kind: "zap", seconds: 2 }] }
                : { robotId: "t1-r1", segments: [{ kind: "self-destruct" }] },
              { robotId: "t2-r1", segments: [{ kind: "zap", seconds: 1 }] },
            ],
          }
        : withSpecialCommands(state, planned, corpusCase.name);
    const seed = `${corpusCase.name}:${state.turnNumber}`;
    const result = resolveTurn({ state, orders, seed });
    if (result.outcome !== "resolved") throw new Error(`${corpusCase.name}: ${result.message}`);
    for (const event of result.events) {
      kinds.add(event.kind === "fired" ? `fired:${event.weapon}:${event.fireMode}` : event.kind);
    }
    turns.push({ seed, orders });
    state = result.nextState;
  }
  const replay = createReplayLog({ initialState, turns });
  return {
    digests: replay.turns.map((turn) => `${turn.eventDigest}:${turn.nextStateDigest}`),
    kinds,
  };
};

const updating = process.env.UPDATE_RULES_CORPUS === "1";
const recorded: Record<string, readonly string[]> = updating
  ? {}
  : (JSON.parse(readFileSync(CORPUS_PATH, "utf8")) as Record<string, readonly string[]>);

describe("default rules corpus", () => {
  const seenKinds = new Set<string>();

  for (const corpusCase of CASES) {
    it(`matches the recorded digests: ${corpusCase.name}`, { timeout: 30_000 }, async () => {
      const { digests, kinds } = await playCase(corpusCase);
      for (const kind of kinds) seenKinds.add(kind);
      if (updating) recorded[corpusCase.name] = digests;
      else expect(digests).toEqual(recorded[corpusCase.name]);
    });
  }

  it("exercises every weapon, fire mode and special command", () => {
    for (const kind of [
      ...["rifle", "burst-gun", "auto-rifle", "missile-launcher", "grenade-launcher"].flatMap(
        (weapon) => [`fired:${weapon}:aim`, `fired:${weapon}:scan`],
      ),
      "bomb-placed",
      "bomb-exploded",
      "zapped",
      "self-destructed",
      "destroyed",
    ]) {
      expect(seenKinds, kind).toContain(kind);
    }
  });

  afterAll(() => {
    if (updating) writeFileSync(CORPUS_PATH, `${JSON.stringify(recorded, null, 2)}\n`);
  });
});
