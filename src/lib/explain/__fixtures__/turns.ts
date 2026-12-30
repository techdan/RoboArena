/** Test-only: real autoplay turns, as each player's own screen receives them. */

import { projectTurnResult } from "../../../../server/view";
import type { CanonicalTurnRecord } from "../../../../server/matches";
import type { RobotClass } from "../../../engine/types";
import { runAutoplayMatch } from "../../../sim/autoplay";
import { loadArena } from "../../arenas";
import { deserializeMatchState } from "../../net/protocol";
import { buildTurnStory, type TurnStory } from "../turnStory";

export interface WatchedTurn {
  readonly label: string;
  readonly viewerId: string;
  /** What really happened, hidden robots included. */
  readonly truth: CanonicalTurnRecord;
  readonly events: ReturnType<typeof projectTurnResult>["events"];
  readonly story: TurnStory;
}

const TEAMS = [
  { id: "Ember Unit", color: "red" },
  { id: "Azure Unit", color: "blue" },
  { id: "Moss Unit", color: "green" },
  { id: "Amber Unit", color: "yellow" },
] as const;

const ROSTER: RobotClass[] = ["rifle", "burst", "auto", "missile"];

/** The first turns of one bot match, once for every player watching. */
export const watchedTurns = async (
  players: 2 | 3 | 4,
  seed: string,
  maxTurns = 4,
): Promise<readonly WatchedTurn[]> => {
  const arenaName = players === 2 ? "rubble-two" : "suburb-two";
  const match = runAutoplayMatch(
    {
      seed,
      arena: arenaName,
      teams: TEAMS.slice(0, players).map((team) => ({ ...team, robots: [...ROSTER] })),
      maxTurns,
    },
    await loadArena(arenaName),
  );
  let state = match.initialState;
  return match.turns.flatMap((turn) => {
    const truth: CanonicalTurnRecord = {
      turnNumber: turn.turnNumber,
      seed: turn.seed,
      initialState: state,
      orders: turn.orders,
      events: turn.events,
    } as CanonicalTurnRecord;
    state = turn.stateAfter;
    return truth.initialState.teams.map((team): WatchedTurn => {
      const seen = projectTurnResult(truth, team.id);
      return {
        label: `${players}p ${seed} turn ${turn.turnNumber} as ${team.id}`,
        viewerId: team.id,
        truth,
        events: seen.events,
        story: buildTurnStory(deserializeMatchState(seen.initialState), seen.events, team.id),
      };
    });
  });
};
