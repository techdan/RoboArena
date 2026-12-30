/** Durable authoritative match phase machine for the private online turn loop. */

import { secondsToTicks } from "../src/engine/constants.js";
import { createReplayLog, REPLAY_FORMAT_VERSION, verifyReplay } from "../src/engine/replay.js";
import { canTraverseTile } from "../src/engine/movement.js";
import { resolveTurn } from "../src/engine/resolver.js";
import {
  resolveSurvivalOutcome,
  survivalCeremonyScores,
  type SurvivalOutcome,
} from "../src/engine/survival.js";
import type {
  MatchState,
  ReplayLog,
  ReplayTurn,
  ResolutionEvent,
  TileCoord,
  TurnOrders,
} from "../src/engine/types.js";
import type { ProtocolErrorCode } from "../src/lib/net/protocol.js";
import { validatePrivateTimeline } from "./orderValidation.js";

export interface CanonicalTurnRecord {
  readonly turnNumber: number;
  readonly seed: string;
  readonly resolutionNonce: string;
  readonly orders: TurnOrders;
  readonly participantOrders: Readonly<Record<string, TurnOrders>>;
  readonly initialState: MatchState;
  readonly events: readonly ResolutionEvent[];
  readonly eventDigest: string;
  readonly nextStateDigest: string;
  /** Teams the others agreed to play on without; their orders here are the server's hold-still ones. */
  readonly absentPlayerIds?: readonly string[];
}

export interface PendingResolution {
  readonly turnNumber: number;
  readonly seed: string;
  readonly resolutionNonce: string;
  readonly orders: TurnOrders;
  /** Hold-still orders standing in for absent teams. Their own drafts stay untouched until commit. */
  readonly absentOrders?: Readonly<Record<string, TurnOrders>>;
}

/**
 * An open proposal to play the current turn without new orders from the named
 * teams. It has no clock. Every other team still playing must agree, and it ends
 * unused if a named team locks, anyone resigns, or a voter closes it.
 */
export interface PlayOnVote {
  readonly id: string;
  readonly turnNumber: number;
  readonly proposedBy: string;
  readonly absentPlayerIds: readonly string[];
  readonly agreedPlayerIds: readonly string[];
}

export interface AuthoritativeMatchRecord {
  readonly initialState: MatchState;
  state: MatchState;
  phase: "planning" | "resolving" | "finished";
  revision: number;
  readonly playerIds: readonly string[];
  drafts: Record<string, TurnOrders>;
  lockedPlayerIds: string[];
  acknowledgedThrough: Record<string, number>;
  playbackPositions: Record<string, { readonly turnNumber: number; readonly tick: number }>;
  turns: CanonicalTurnRecord[];
  pendingResolution?: PendingResolution;
  outcome: SurvivalOutcome;
  resignedPlayerIds: string[];
  /** Private drafts survived a rejected pending turn; participants must review and relock. */
  needsOrderReview?: boolean;
  playOnVote?: PlayOnVote;
}

/** Only non-resigned Teams with surviving robots gate turn resolution. */
export const activePlayerIds = (match: AuthoritativeMatchRecord): readonly string[] =>
  match.playerIds.filter(
    (playerId) =>
      !match.resignedPlayerIds.includes(playerId) &&
      match.state.teams.some(
        (team) => team.id === playerId && team.robots.some((robot) => robot.hp > 0),
      ),
  );

/**
 * A resignation-aware view of the teams for outcome and ceremony math only. A
 * resigned Team is scored as if wiped out. This never mutates authoritative
 * state, so the deterministic replay of the simulated turns stays byte-identical.
 */
const effectiveTeams = (
  teams: MatchState["teams"],
  resignedPlayerIds: readonly string[],
): MatchState["teams"] =>
  teams.map((team) =>
    resignedPlayerIds.includes(team.id)
      ? { ...team, robots: team.robots.map((robot) => ({ ...robot, hp: 0 })) }
      : team,
  );

export class MatchLifecycleError extends Error {
  constructor(
    readonly code: ProtocolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const emptyOrders = (turnNumber: number): TurnOrders => ({ turnNumber, timelines: [] });

export const createAuthoritativeMatch = (
  state: MatchState,
  playerIds: readonly string[],
): AuthoritativeMatchRecord => ({
  initialState: state,
  state,
  phase: "planning",
  revision: 1,
  playerIds: [...playerIds],
  drafts: {},
  lockedPlayerIds: [],
  acknowledgedThrough: Object.fromEntries(playerIds.map((playerId) => [playerId, 0])),
  playbackPositions: {},
  turns: [],
  outcome: { status: "ongoing" },
  resignedPlayerIds: [],
});

const requireCurrentPlanningTurn = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  orders: TurnOrders,
): void => {
  if (match.resignedPlayerIds.includes(playerId)) {
    throw new MatchLifecycleError("WRONG_PHASE", "You have resigned from this match.");
  }
  if (match.playerIds.includes(playerId) && !activePlayerIds(match).includes(playerId)) {
    throw new MatchLifecycleError(
      "WRONG_PHASE",
      "Your Team is eliminated; no further orders are required.",
    );
  }
  if (match.phase !== "planning") {
    throw new MatchLifecycleError("WRONG_PHASE", "This match is not accepting orders.");
  }
  if (orders.turnNumber !== match.state.turnNumber) {
    throw new MatchLifecycleError(
      "STALE_TURN",
      `Orders for turn ${orders.turnNumber} cannot replace turn ${match.state.turnNumber}.`,
    );
  }
  if ((match.acknowledgedThrough[playerId] ?? 0) < match.state.turnNumber - 1) {
    throw new MatchLifecycleError(
      "WRONG_PHASE",
      "Watch and acknowledge the previous turn before programming the next one.",
    );
  }
  if (match.lockedPlayerIds.includes(playerId)) {
    throw new MatchLifecycleError("ORDERS_LOCKED", "Locked orders are immutable.");
  }
};

export const validateParticipantOrders = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  orders: TurnOrders,
): void => {
  requireCurrentPlanningTurn(match, playerId, orders);
  const team = match.state.teams.find((candidate) => candidate.id === playerId);
  if (team === undefined) {
    throw new MatchLifecycleError("UNAUTHORIZED", "That participant does not own a Team.");
  }
  const ownedRobotIds = new Set(team.robots.map((robot) => robot.id));
  const timelineIds = new Set<string>();
  for (const timeline of orders.timelines) {
    if (!ownedRobotIds.has(timeline.robotId)) {
      throw new MatchLifecycleError(
        "INVALID_ORDERS",
        `Robot ${timeline.robotId} is not owned by this participant.`,
      );
    }
    if (timelineIds.has(timeline.robotId)) {
      throw new MatchLifecycleError(
        "INVALID_ORDERS",
        `Robot ${timeline.robotId} has more than one timeline.`,
      );
    }
    timelineIds.add(timeline.robotId);
    const error = validatePrivateTimeline(
      match.state.arena,
      team.homeSlot,
      team.robots.find((robot) => robot.id === timeline.robotId)!,
      timeline.segments,
      match.state.config,
      team.robots,
    );
    if (error !== null) throw new MatchLifecycleError("INVALID_ORDERS", error);
  }
};

export const submitParticipantOrders = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  orders: TurnOrders,
): void => {
  validateParticipantOrders(match, playerId, orders);
  if (JSON.stringify(match.drafts[playerId]) === JSON.stringify(orders)) return;
  match.drafts[playerId] = structuredClone(orders);
  match.revision += 1;
};

const combineOrders = (
  match: AuthoritativeMatchRecord,
  ordersByPlayer: Readonly<Record<string, TurnOrders>>,
): TurnOrders => {
  const timelineByRobot = new Map(
    Object.values(ordersByPlayer).flatMap((orders) =>
      orders.timelines.map((timeline) => [timeline.robotId, timeline] as const),
    ),
  );
  return {
    turnNumber: match.state.turnNumber,
    timelines: match.state.teams.flatMap((team) =>
      team.robots.flatMap((robot) => {
        const timeline = timelineByRobot.get(robot.id);
        return timeline === undefined ? [] : [timeline];
      }),
    ),
  };
};

/**
 * Orders for a team whose player is absent: robots on the board get none and hold
 * still. Robots still docked are placed on free tiles of their own home corner,
 * because a robot that never enters can never be destroyed and the match could
 * not end. Tiles are only shared if the corner has no free one left.
 */
export const holdStillOrders = (match: AuthoritativeMatchRecord, playerId: string): TurnOrders => {
  const { arena, teams, turnNumber } = match.state;
  const team = teams.find((candidate) => candidate.id === playerId);
  if (team === undefined) return emptyOrders(turnNumber);
  const key = (tile: TileCoord) => `${tile.x},${tile.y}`;
  const taken = new Set(
    teams.flatMap((candidate) =>
      candidate.robots.flatMap((robot) =>
        robot.hp > 0 && robot.position !== "dock" ? [key(robot.position)] : [],
      ),
    ),
  );
  return {
    turnNumber,
    timelines: team.robots.flatMap((robot) => {
      if (robot.hp <= 0 || robot.position !== "dock") return [];
      const enterable = (arena.homeAreas[team.homeSlot]?.tiles ?? []).filter((tile) => {
        const terrain = arena.tiles[tile.y]?.[tile.x];
        return terrain !== undefined && canTraverseTile(robot.posture, terrain);
      });
      const to = enterable.find((tile) => !taken.has(key(tile))) ?? enterable[0];
      if (to === undefined) return [];
      taken.add(key(to));
      return [{ robotId: robot.id, segments: [{ kind: "deploy" as const, to }] }];
    }),
  };
};

/** Freeze the turn's canonical orders; `resolvePendingTurn` can finish it after any restart. */
const beginResolution = (
  match: AuthoritativeMatchRecord,
  seed: string,
  resolutionNonce: string,
  absentPlayerIds: readonly string[] = [],
): void => {
  const absentOrders = Object.fromEntries(
    absentPlayerIds.map((playerId) => [playerId, holdStillOrders(match, playerId)]),
  );
  const lockedOrders = Object.fromEntries(
    match.lockedPlayerIds.flatMap((playerId) => {
      const orders = match.drafts[playerId];
      return orders === undefined ? [] : [[playerId, orders] as const];
    }),
  );
  match.pendingResolution = {
    turnNumber: match.state.turnNumber,
    seed,
    resolutionNonce,
    orders: combineOrders(match, { ...lockedOrders, ...absentOrders }),
    ...(absentPlayerIds.length === 0 ? {} : { absentOrders }),
  };
  match.phase = "resolving";
  delete match.needsOrderReview;
  delete match.playOnVote;
  match.revision += 1;
};

export const lockParticipantOrders = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  orders: TurnOrders,
  seed: string,
  resolutionNonce: string,
): void => {
  if (orders.turnNumber < match.state.turnNumber) {
    const resolved = match.turns.find((turn) => turn.turnNumber === orders.turnNumber);
    const recorded = resolved?.participantOrders[playerId];
    if (recorded !== undefined && JSON.stringify(recorded) === JSON.stringify(orders)) return;
  }
  if (match.lockedPlayerIds.includes(playerId)) {
    if (JSON.stringify(match.drafts[playerId]) === JSON.stringify(orders)) return;
    throw new MatchLifecycleError("ORDERS_LOCKED", "Locked orders are immutable.");
  }
  submitParticipantOrders(match, playerId, orders);
  match.lockedPlayerIds.push(playerId);
  // A proposal names every team that had not locked, so this one was named.
  delete match.playOnVote;
  match.revision += 1;
  if (!activePlayerIds(match).every((id) => match.lockedPlayerIds.includes(id))) return;
  beginResolution(match, seed, resolutionNonce);
};

export interface PlayOnTerms {
  readonly absentPlayerIds: readonly string[];
  readonly voterIds: readonly string[];
}

/**
 * Who would be played on without, and who has to agree. Undefined when it is not
 * on offer: two-player matches, and any moment when fewer than two teams would
 * decide, so that no player can ever skip another alone.
 */
export const playOnTerms = (match: AuthoritativeMatchRecord): PlayOnTerms | undefined => {
  if (match.playerIds.length < 3 || match.phase !== "planning") return undefined;
  const active = activePlayerIds(match);
  const voterIds = active.filter((id) => match.lockedPlayerIds.includes(id));
  const absentPlayerIds = active.filter((id) => !match.lockedPlayerIds.includes(id));
  return voterIds.length < 2 || absentPlayerIds.length === 0
    ? undefined
    : { absentPlayerIds, voterIds };
};

const requirePlayOnVoter = (match: AuthoritativeMatchRecord, playerId: string): PlayOnTerms => {
  const terms = playOnTerms(match);
  if (terms === undefined || !terms.voterIds.includes(playerId)) {
    throw new MatchLifecycleError(
      "PLAY_ON_CHANGED",
      "Playing on is not available now. The turn has moved on since you opened that choice.",
    );
  }
  return terms;
};

const requireOpenVote = (match: AuthoritativeMatchRecord, voteId: string): PlayOnVote => {
  if (match.playOnVote?.id !== voteId) {
    throw new MatchLifecycleError(
      "PLAY_ON_CHANGED",
      "That proposal is no longer open. The turn has moved on since you opened that choice.",
    );
  }
  return match.playOnVote;
};

export const agreeToPlayOn = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  voteId: string,
  seed: string,
  resolutionNonce: string,
): void => {
  const terms = requirePlayOnVoter(match, playerId);
  const vote = requireOpenVote(match, voteId);
  if (!vote.agreedPlayerIds.includes(playerId)) {
    match.playOnVote = { ...vote, agreedPlayerIds: [...vote.agreedPlayerIds, playerId] };
    match.revision += 1;
  }
  const agreed = match.playOnVote!.agreedPlayerIds;
  if (terms.voterIds.every((id) => agreed.includes(id))) {
    beginResolution(match, seed, resolutionNonce, vote.absentPlayerIds);
  }
};

/** Open a proposal, or agree to an identical one that another player opened first. */
export const proposePlayOn = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  input: {
    readonly turnNumber: number;
    readonly absentPlayerIds: readonly string[];
    readonly voteId: string;
  },
  seed: string,
  resolutionNonce: string,
): void => {
  const terms = requirePlayOnVoter(match, playerId);
  const named = new Set(input.absentPlayerIds);
  if (
    input.turnNumber !== match.state.turnNumber ||
    named.size !== terms.absentPlayerIds.length ||
    !terms.absentPlayerIds.every((id) => named.has(id))
  ) {
    throw new MatchLifecycleError(
      "PLAY_ON_CHANGED",
      "Another team locked its orders in the meantime, so that proposal no longer fits.",
    );
  }
  if (match.playOnVote === undefined) {
    match.playOnVote = {
      id: input.voteId,
      turnNumber: match.state.turnNumber,
      proposedBy: playerId,
      absentPlayerIds: terms.absentPlayerIds,
      agreedPlayerIds: [],
    };
  }
  agreeToPlayOn(match, playerId, match.playOnVote.id, seed, resolutionNonce);
};

/** A voter keeps the turn open. Closing a proposal that already ended changes nothing. */
export const closePlayOnVote = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  voteId: string,
): void => {
  if (match.playOnVote?.id !== voteId) return;
  requirePlayOnVoter(match, playerId);
  delete match.playOnVote;
  match.revision += 1;
};

export const resolvePendingTurn = (match: AuthoritativeMatchRecord): boolean => {
  const pending = match.pendingResolution;
  if (match.phase !== "resolving" || pending === undefined) return false;
  const initialState = match.state;
  const result = resolveTurn({ state: initialState, orders: pending.orders, seed: pending.seed });
  if (result.outcome !== "resolved") {
    // A legacy pending turn may predate structural validation. No partial
    // engine result was committed: preserve drafts and durably reopen planning
    // instead of retrying an invalid immutable program on every reconnect.
    match.phase = "planning";
    match.lockedPlayerIds = [];
    match.needsOrderReview = true;
    delete match.pendingResolution;
    match.revision += 1;
    return true;
  }
  // Earlier turns were checked when they were played and never change. Replaying
  // them again would make each turn slower than the last, and an engine update
  // would strand every match in progress.
  const replay = createReplayLog({
    initialState,
    turns: [{ seed: pending.seed, orders: pending.orders }],
  });
  const replayTurn = replay.turns[0]!;
  const verification = verifyReplay({
    ...replay,
    turns: [{ ...replayTurn, events: result.events }],
  });
  if (!verification.ok) {
    throw new MatchLifecycleError(
      "INTERNAL_ERROR",
      `Canonical replay verification failed at tick ${verification.firstDivergenceTick}.`,
    );
  }
  match.turns.push({
    turnNumber: pending.turnNumber,
    seed: pending.seed,
    resolutionNonce: pending.resolutionNonce,
    orders: pending.orders,
    // Only teams that played this turn have an entry; everyone else was out of the match.
    participantOrders: structuredClone({
      ...Object.fromEntries(
        Object.entries(match.drafts).filter(([id]) => match.lockedPlayerIds.includes(id)),
      ),
      ...pending.absentOrders,
    }),
    initialState,
    events: result.events,
    eventDigest: replayTurn.eventDigest,
    nextStateDigest: replayTurn.nextStateDigest,
    ...(pending.absentOrders === undefined
      ? {}
      : { absentPlayerIds: Object.keys(pending.absentOrders) }),
  });
  match.state = result.nextState;
  match.outcome = resolveSurvivalOutcome(
    effectiveTeams(result.nextState.teams, match.resignedPlayerIds),
  );
  match.phase = match.outcome.status === "ongoing" ? "planning" : "finished";
  match.drafts = {};
  match.lockedPlayerIds = [];
  delete match.needsOrderReview;
  delete match.pendingResolution;
  match.revision += 1;
  return true;
};

/**
 * Forfeit a Team. The resigner's Side is scored as eliminated and never gates
 * another turn. If that decides the match it finishes immediately; otherwise, if
 * the remaining active players were only waiting on the resigner, this begins
 * resolving with the supplied seed/nonce. Resignation touches no simulation
 * state, so recorded turns still replay byte-identically.
 */
export const resignParticipant = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  seed: string,
  resolutionNonce: string,
): void => {
  if (!match.playerIds.includes(playerId)) {
    throw new MatchLifecycleError("UNAUTHORIZED", "That participant does not own a Team.");
  }
  if (match.phase === "finished" || match.resignedPlayerIds.includes(playerId)) return;
  match.resignedPlayerIds.push(playerId);
  // A resigned player stops participating and must never gate resolution again.
  delete match.drafts[playerId];
  match.lockedPlayerIds = match.lockedPlayerIds.filter((id) => id !== playerId);
  // The teams still playing changed, so nobody's agreement carries over.
  delete match.playOnVote;
  match.revision += 1;
  // Mid-resolution: let the pending turn commit; its outcome already sees the
  // updated resignedPlayerIds through effectiveTeams.
  if (match.phase !== "planning") return;

  match.outcome = resolveSurvivalOutcome(
    effectiveTeams(match.state.teams, match.resignedPlayerIds),
  );
  if (match.outcome.status !== "ongoing") {
    match.phase = "finished";
    delete match.pendingResolution;
    // Whoever ends the match by resigning goes straight to the results.
    match.acknowledgedThrough[playerId] = match.state.turnNumber - 1;
    return;
  }
  const active = activePlayerIds(match);
  if (active.length > 0 && active.every((id) => match.lockedPlayerIds.includes(id))) {
    beginResolution(match, seed, resolutionNonce);
  }
};

export const acknowledgeTurn = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  turnNumber: number,
): void => {
  if (!match.turns.some((turn) => turn.turnNumber === turnNumber)) {
    throw new MatchLifecycleError("STALE_TURN", "That turn result is not available.");
  }
  const current = match.acknowledgedThrough[playerId] ?? 0;
  const acknowledgedThrough = Math.max(current, turnNumber);
  if (acknowledgedThrough === current) return;
  match.acknowledgedThrough[playerId] = acknowledgedThrough;
  match.revision += 1;
};

export const setPlaybackPosition = (
  match: AuthoritativeMatchRecord,
  playerId: string,
  turnNumber: number,
  tick: number,
): void => {
  const turn = match.turns.find((candidate) => candidate.turnNumber === turnNumber);
  if (turn === undefined) {
    throw new MatchLifecycleError("STALE_TURN", "That turn result is not available.");
  }
  // A movie can run past turn length while shots in flight land (seg6:0x6330),
  // so the last processed tick is the turn-end event's.
  const turnEndTick = turn.events.reduce(
    (latest, event) => (event.kind === "turn-end" ? event.tick : latest),
    0,
  );
  const maximumTick = Math.max(
    secondsToTicks(turn.initialState.config.turnLengthSeconds),
    turnEndTick,
  );
  match.playbackPositions[playerId] = {
    turnNumber,
    tick: Math.max(0, Math.min(maximumTick, tick)),
  };
};

export const participantStatus = (
  match: AuthoritativeMatchRecord,
  playerId: string,
): "planning" | "waiting" | "turn-ready" | "finished" => {
  // A player who is out still follows each new movie until the match ends.
  if ((match.acknowledgedThrough[playerId] ?? 0) < match.state.turnNumber - 1) return "turn-ready";
  if (match.phase === "finished") return "finished";
  if (!activePlayerIds(match).includes(playerId)) return "waiting";
  return match.lockedPlayerIds.includes(playerId) ? "waiting" : "planning";
};

/** Knocked out or resigned while others are still playing. */
export const isSpectating = (match: AuthoritativeMatchRecord, playerId: string): boolean =>
  match.playerIds.length > 2 &&
  match.playerIds.includes(playerId) &&
  !activePlayerIds(match).includes(playerId);

/** Every team that played a turn has an entry in its private orders; anyone else watched it. */
export const spectatedTurn = (turn: CanonicalTurnRecord, playerId: string): boolean =>
  turn.participantOrders[playerId] === undefined;

export const canonicalReplay = (match: AuthoritativeMatchRecord): ReplayLog => ({
  formatVersion: REPLAY_FORMAT_VERSION,
  initialState: match.initialState,
  turns: match.turns.map((turn): ReplayTurn => ({
    seed: turn.seed,
    orders: turn.orders,
    events: turn.events,
    eventDigest: turn.eventDigest,
    nextStateDigest: turn.nextStateDigest,
  })),
});

export const ceremonyScores = (
  match: AuthoritativeMatchRecord,
): readonly { readonly teamId: string; readonly score: number }[] =>
  [...survivalCeremonyScores(effectiveTeams(match.state.teams, match.resignedPlayerIds))].map(
    ([teamId, score]) => ({ teamId, score }),
  );
