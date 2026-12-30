/**
 * The whole tactical read of one plan, from one player's point of view.
 *
 * One entry point for the interface and for the test that proves hidden robots
 * change nothing. Cheap facts are worked out at once; whole-map views only when
 * a view asks for them.
 */

import { TICKS_PER_SECOND } from "../../engine/constants";
import type {
  MatchState,
  Posture,
  RobotCommandSegment,
  RobotState,
  TileCoord,
  TurnOrders,
} from "../../engine/types";
import { robotDisplayNames } from "../presentation";
import { timelineForRobot } from "../segments";
import { blastHazards, type BlastHazard } from "./blastSafety";
import type { IntelBoard } from "./board";
import { coverageAt, type CoverageField } from "./coverage";
import { dangerField, possibleWhereabouts, type DangerField } from "./danger";
import { enemyCards, type EnemyCard } from "./enemyCards";
import { isSeen, knownEnemies, ticksSinceSeen, type KnownEnemy } from "./knowledge";
import type { SightingMemory } from "./memory";
import { finalState, robotTrack, type RobotTrack } from "./robotTrack";
import { tileReport, type TileReport } from "./tileReport";
import { turnNotes, type TurnNote } from "./turnCheck";

export interface PlanIntelInput {
  readonly board: IntelBoard;
  /** The participant's own projected state. */
  readonly match: MatchState;
  readonly playerId: string;
  readonly orders: TurnOrders;
  readonly memory?: SightingMemory | null;
  /** Orders being shaped but not confirmed yet, tried out after a robot's own. */
  readonly draft?: {
    readonly robotId: string;
    readonly segments: readonly RobotCommandSegment[];
  } | null;
}

export interface PlanIntel {
  readonly turnTicks: number;
  readonly robots: readonly RobotState[];
  readonly names: ReadonlyMap<string, string>;
  readonly enemies: readonly KnownEnemy[];
  readonly cards: readonly EnemyCard[];
  readonly tracks: ReadonlyMap<string, RobotTrack>;
  readonly hazards: readonly BlastHazard[];
  readonly notes: readonly TurnNote[];
  readonly danger: (posture: Posture) => DangerField;
  readonly coverage: (tick: number) => CoverageField;
  /** Where each remembered enemy could be by now; absent when nothing is ruled out. */
  readonly whereabouts: () => ReadonlyMap<string, Uint8Array>;
  /** The posture defaults to how the selected robot ends its orders. */
  readonly inspect: (
    tile: TileCoord,
    selectedRobotId: string | null,
    posture?: Posture,
  ) => TileReport | null;
}

export const planIntel = (input: PlanIntelInput): PlanIntel => {
  const { board, match, playerId, orders, draft } = input;
  const turnTicks = Math.round(match.config.turnLengthSeconds * TICKS_PER_SECOND);
  const robots = match.teams.find((team) => team.id === playerId)?.robots ?? [];
  const names = robotDisplayNames(robots);
  const enemies = knownEnemies(match, playerId, input.memory ?? null, board.rules);
  const tracks = new Map(
    robots
      .filter((robot) => robot.hp > 0)
      .map((robot) => {
        const own = timelineForRobot(orders, robot.id).segments;
        const segments = draft?.robotId === robot.id ? [...own, ...draft.segments] : own;
        return [robot.id, robotTrack({ robot, segments, turnTicks, rules: board.rules })] as const;
      }),
  );
  const hazards = blastHazards({
    board,
    robots,
    tracks,
    enemies,
    armedBombs: (match.armedBombs ?? []).filter((bomb) => bomb.teamId === playerId),
    turnTicks,
  });
  return {
    turnTicks,
    robots,
    names,
    enemies,
    cards: enemyCards(enemies, match, turnTicks, board.rules),
    tracks,
    hazards,
    notes: turnNotes({
      board,
      robots,
      tracks,
      enemies,
      hazards,
      turnTicks,
      nameOf: (robotId) => names.get(robotId) ?? "a robot",
    }),
    danger: (posture) => dangerField(board, enemies, posture),
    coverage: (tick) => coverageAt(board, [...tracks.values()], tick),
    whereabouts: () =>
      new Map(
        enemies.flatMap((enemy) => {
          if (isSeen(enemy)) return [];
          const reach = possibleWhereabouts(board, enemy, ticksSinceSeen(enemy, match, turnTicks));
          return reach === null ? [] : [[enemy.id, reach] as const];
        }),
      ),
    inspect: (tile, selectedRobotId, posture) => {
      const track = selectedRobotId === null ? undefined : tracks.get(selectedRobotId);
      const state = track === undefined ? null : finalState(track);
      return tileReport({
        board,
        tile,
        posture: posture ?? state?.posture ?? "upright",
        enemies,
        robot:
          track === undefined || state === null ? null : { state, readyAt: track.ordersEndTick },
        turnTicks,
      });
    },
  };
};
