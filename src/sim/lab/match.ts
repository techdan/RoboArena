/** Plays one balance-lab match between bots and records it (docs/balance-lab.md). */

import { resolveTurn } from "../../engine/resolver";
import { ORIGINAL_DEPLOY_RULES_REVISION, TUNED_RULES_REVISION } from "../../engine/constants";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import { TUNED_RULES, rulesFor } from "../../engine/tunedRules";
import type { SupportedFormation } from "../../engine/formations";
import { resolveSurvivalOutcome } from "../../engine/survival";
import type {
  Arena,
  HomeSlot,
  MatchState,
  ResolutionEvent,
  RobotClass,
  TurnOrders,
} from "../../engine/types";
import type { ArenaName } from "../../lib/arenas";
import { createSurvivalMatchState } from "../../lib/setup/matchState";
import { projectMatchState } from "../../../server/view";
import { combineTeamOrders } from "../autoplay";
import { createBot, type Bot } from "./bot";
import { Recorder, type MatchRecord } from "./record";

export interface TeamSpec {
  readonly style: string;
  readonly roster: readonly RobotClass[];
  readonly homeSlot: HomeSlot;
}

export interface MatchSpec {
  readonly seed: string;
  readonly arena: ArenaName;
  readonly formation: SupportedFormation;
  readonly turnLengthSeconds: number;
  /** A match still undecided after this many turns is stopped and counted as capped. */
  readonly maxTurns: number;
  /** False takes away every missile and grenade. */
  readonly explosives: boolean;
  readonly teams: readonly TeamSpec[];
}

export interface PlayedTurn {
  readonly seed: string;
  readonly orders: TurnOrders;
  readonly events: readonly ResolutionEvent[];
  readonly after: MatchState;
}

export interface PlayedMatch {
  readonly initialState: MatchState;
  readonly turns: readonly PlayedTurn[];
  readonly record: MatchRecord;
  readonly recorder: Recorder;
  /** Orders the client planner would have refused; anything above 0 is a bot bug. */
  readonly droppedSegments: number;
}

/** How new matches start (`src/lib/setup/matchState.ts`), whatever this checkout does. */
const FACING_THE_MIDDLE = { NW: "SE", NE: "SW", SE: "NW", SW: "NE" } as const;

export const createMatch = (
  spec: MatchSpec,
  arena: Arena,
  rules: Ruleset = TUNED_RULES,
): MatchState => {
  const state = createSurvivalMatchState({
    arena,
    formation: spec.formation,
    length: "melee",
    turnLengthSeconds: spec.turnLengthSeconds,
    teams: spec.teams.map((team, index) => ({
      id: `t${index + 1}`,
      name: `Team ${index + 1}`,
      color: ["azure", "amber", "crimson", "jade"][index]!,
      side: (index + 1) as 1 | 2 | 3 | 4,
      homeSlot: team.homeSlot,
      roster: team.roster,
    })),
    rules,
  });
  return {
    ...state,
    config: {
      ...state.config,
      rulesRevision:
        rules === ORIGINAL_RULES ? ORIGINAL_DEPLOY_RULES_REVISION : TUNED_RULES_REVISION,
    },
    teams: state.teams.map((team) => ({
      ...team,
      robots: team.robots.map((robot) => ({
        ...robot,
        scanHeading: FACING_THE_MIDDLE[arena.homeAreas[team.homeSlot]!.corner],
        ...(spec.explosives
          ? {}
          : { ammo: { ...robot.ammo, "missile-launcher": 0, "grenade-launcher": 0 } }),
      })),
    })),
  };
};

/** Supplies one Team's orders from its own view of the match. */
export type Planner = (view: MatchState, turnIndex: number) => TurnOrders;

/** Plays turns until the match is decided or `maxTurns` have passed. */
export const playTurns = (input: {
  readonly initialState: MatchState;
  readonly planners: readonly Planner[];
  readonly seed: string;
  readonly maxTurns: number;
  readonly rules?: Ruleset;
  /** Keep going after one Side is left; one-off situations may have a single Team. */
  readonly ignoreOutcome?: boolean;
}): { readonly turns: readonly PlayedTurn[]; readonly recorder: Recorder } => {
  const rules = input.rules ?? rulesFor(input.initialState.config);
  const recorder = new Recorder(input.initialState, rules);
  const turns: PlayedTurn[] = [];
  let state = input.initialState;
  while (
    turns.length < input.maxTurns &&
    (input.ignoreOutcome === true || resolveSurvivalOutcome(state.teams).status === "ongoing")
  ) {
    const orders = combineTeamOrders(
      state,
      state.teams.map((team, index) =>
        input.planners[index]!(projectMatchState(state, team.id), turns.length),
      ),
    );
    const seed = `${input.seed}:turn:${state.turnNumber}`;
    const result = resolveTurn({ state, orders, seed, rules });
    if (result.outcome !== "resolved") {
      throw new Error(
        `Seed "${input.seed}", turn ${state.turnNumber}: ${result.code}: ${result.message} ` +
          `(robot ${result.robotId ?? "?"}, command ${String(result.commandIndex ?? "?")})`,
      );
    }
    recorder.turn(orders, result.events, result.nextState);
    turns.push({ seed, orders, events: result.events, after: result.nextState });
    state = result.nextState;
  }
  return { turns, recorder };
};

export const playMatch = (
  spec: MatchSpec,
  arena: Arena,
  rules: Ruleset = TUNED_RULES,
): PlayedMatch => {
  const initialState = createMatch(spec, arena, rules);
  const bots: readonly Bot[] = spec.teams.map((team, index) =>
    createBot({ teamId: `t${index + 1}`, style: team.style, seed: spec.seed, rules }),
  );
  const { turns, recorder } = playTurns({
    initialState,
    planners: bots.map((bot) => bot.plan),
    seed: spec.seed,
    maxTurns: spec.maxTurns,
    rules,
  });
  return {
    initialState,
    turns,
    recorder,
    record: recorder.finish(),
    droppedSegments: bots.reduce((sum, bot) => sum + bot.droppedSegments(), 0),
  };
};
