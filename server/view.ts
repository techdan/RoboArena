/** Participant-specific state and event projection. Hidden enemy state never crosses this boundary. */

import { createHash } from "node:crypto";
import { computeVisibility, robotCanSeeTile } from "../src/engine/visibility.js";
import type { MatchState, ResolutionEvent, RobotState, TileCoord } from "../src/engine/types.js";
import {
  observeRobot,
  serializeMatchState,
  type MatchSnapshotMessage,
  type ParticipantResolutionEvent,
  type ParticipantRobotContact,
  type ParticipantTurnResult,
  type PlayOnStatus,
  type RematchInvitation,
  type SerializedMatchState,
  type TurnPlayedWithoutYou,
} from "../src/lib/net/protocol.js";
import {
  activePlayerIds,
  ceremonyScores,
  emptyOrders,
  isSpectating,
  participantStatus,
  playOnTerms,
  spectatedTurn,
  type AuthoritativeMatchRecord,
  type CanonicalTurnRecord,
} from "./matches.js";

export const projectMatchState = (state: MatchState, playerId: string): MatchState => {
  const observer = state.teams.find((team) => team.id === playerId);
  if (observer === undefined) throw new Error("Participant Team is missing from match state.");
  const visibility = computeVisibility(state, playerId);
  const ownMarkers = state.lastKnownMarkers.get(playerId) ?? [];
  // Spotting masks are authority-only; the filtered robots already carry them.
  const publicState: MatchState = { ...state };
  delete (publicState as { spottedEnemies?: unknown }).spottedEnemies;
  // Only the Team that placed a Time Bomb knows where it is.
  const ownBombs = state.armedBombs?.filter((bomb) => bomb.teamId === playerId);
  delete (publicState as { armedBombs?: unknown }).armedBombs;
  return {
    ...publicState,
    ...(ownBombs === undefined ? {} : { armedBombs: ownBombs }),
    teams: state.teams.map((team) => ({
      ...team,
      robots:
        team.side === observer.side
          ? team.robots
          : team.robots.filter((robot) => visibility.visibleEnemies.has(robot.id)),
    })),
    lastKnownMarkers: new Map(ownMarkers.length === 0 ? [] : [[playerId, ownMarkers]]),
  };
};

/** Nothing, everything, or observed damage with its unseen source removed. */
type EventAccess = "none" | "full" | "source-hidden";

const updateRobotState = (robots: Map<string, RobotState>, event: ResolutionEvent): void => {
  const replace = (robotId: string, update: (robot: RobotState) => RobotState) => {
    const robot = robots.get(robotId);
    if (robot !== undefined) robots.set(robotId, update(robot));
  };
  switch (event.kind) {
    case "deployed":
    case "move-step":
      replace(event.robotId, (robot) => ({ ...robot, position: event.to }));
      return;
    case "posture-changed":
      replace(event.robotId, (robot) => ({ ...robot, posture: event.posture }));
      return;
    case "scan-rotated":
      replace(event.robotId, (robot) => ({ ...robot, scanHeading: event.heading }));
      return;
    case "damaged":
      replace(event.targetId, (robot) => ({ ...robot, hp: Math.max(0, robot.hp - event.damage) }));
      return;
    case "destroyed":
      replace(event.robotId, (robot) => ({ ...robot, hp: 0 }));
      return;
    default:
      return;
  }
};

const participantContact = (
  robot: RobotState | undefined,
  teamColor: string | undefined,
  at: ParticipantRobotContact["position"],
): ParticipantRobotContact | undefined =>
  robot === undefined || teamColor === undefined
    ? undefined
    : {
        id: robot.id,
        teamId: robot.teamId,
        teamColor,
        robotClass: robot.definition.class,
        position: at,
        hp: robot.hp,
        armor: robot.definition.armor,
        posture: robot.posture,
        scanHeading: robot.scanHeading,
        destroyed: robot.hp === 0,
      };

/**
 * One participant's knowledge while a resolved turn plays: which robots they
 * can see after each event, and how much of that event they may be told.
 */
class TurnLens {
  /** Robots this participant can currently see, their own included. */
  readonly visibleRobotIds: Set<string>;
  readonly #ownRobotIds: ReadonlySet<string>;
  readonly #authorizedProjectileIds = new Set<string>();
  readonly #ownProjectileIds = new Set<string>();
  readonly #hiddenMoveBoundaries: ReadonlySet<string>;
  readonly #arena: MatchState["arena"];
  readonly #playerId: string;
  readonly #robots: ReadonlyMap<string, RobotState>;

  constructor(
    turn: CanonicalTurnRecord,
    playerId: string,
    /** Live robot states, updated by the caller before each `observe`. */
    robots: ReadonlyMap<string, RobotState>,
  ) {
    const view = projectMatchState(turn.initialState, playerId);
    this.visibleRobotIds = new Set(
      view.teams.flatMap((team) => team.robots.map((robot) => robot.id)),
    );
    this.#ownRobotIds = robotIdsOf(turn.initialState, playerId);
    this.#hiddenMoveBoundaries = new Set(
      turn.events.flatMap((event) =>
        event.kind === "enemy-lost" && event.teamId === playerId
          ? [`${event.tick}:${event.enemyId}`]
          : [],
      ),
    );
    this.#arena = turn.initialState.arena;
    this.#playerId = playerId;
    this.#robots = robots;
  }

  /** Take the next event in order; `visibleRobotIds` afterwards reflects it. */
  observe(event: ResolutionEvent): EventAccess {
    if (event.kind === "enemy-spotted" && event.teamId === this.#playerId) {
      this.visibleRobotIds.add(event.enemyId);
    }
    const access = this.#access(event);
    if (event.kind === "enemy-lost" && event.teamId === this.#playerId) {
      this.visibleRobotIds.delete(event.enemyId);
    }
    return access;
  }

  #sees(robotId: string): boolean {
    return this.visibleRobotIds.has(robotId);
  }

  #targetIsVisible(target: TileCoord): boolean {
    return [...this.#ownRobotIds].some((id) => {
      const observer = this.#robots.get(id);
      return (
        observer !== undefined && observer.hp > 0 && robotCanSeeTile(this.#arena, observer, target)
      );
    });
  }

  #access(event: ResolutionEvent): EventAccess {
    if (event.kind !== "damaged") return this.#allows(event) ? "full" : "none";
    if (!this.#sees(event.targetId)) return "none";
    return this.#sees(event.sourceId) ? "full" : "source-hidden";
  }

  #allows(event: Exclude<ResolutionEvent, { readonly kind: "damaged" }>): boolean {
    const own = (robotId: string) => this.#ownRobotIds.has(robotId);
    switch (event.kind) {
      case "turn-start":
      case "turn-end":
        return true;
      case "enemy-spotted":
      case "enemy-lost":
      case "last-known-marker":
        return event.teamId === this.#playerId;
      case "command-start":
      case "command-aborted":
        // A program is private. Watching a robot never tells which command it
        // is on; "place-bomb" in particular would give away a hidden bomb.
        return own(event.robotId);
      case "deployed":
      case "move-step":
        return (
          this.#sees(event.robotId) &&
          !this.#hiddenMoveBoundaries.has(`${event.tick}:${event.robotId}`)
        );
      case "posture-changed":
      case "scan-rotated":
      case "destroyed":
        return this.#sees(event.robotId);
      case "scan-target-acquired":
        // Never gate on the target alone: delivering this to the target's owner
        // while the scanner is unseen would leak the hidden robot's id and exact
        // range. In 3-4 Team games a visible enemy scanner may also acquire a
        // third Team's robot this participant cannot see, so both ends must be
        // authorized.
        return this.#sees(event.shooterId) && this.#sees(event.targetId);
      case "fired":
      case "shot-missed":
        // Our own fire coordinates are known from our orders; an observed enemy's
        // target is only public while that tile is independently visible to us.
        return (
          this.#sees(event.shooterId) &&
          (own(event.shooterId) || this.#targetIsVisible(event.target))
        );
      case "projectile-launched":
        if (
          !this.#sees(event.shooterId) ||
          (!own(event.shooterId) && !this.#targetIsVisible(event.target))
        )
          return false;
        this.#authorizedProjectileIds.add(event.projectileId);
        if (own(event.shooterId)) this.#ownProjectileIds.add(event.projectileId);
        return true;
      case "projectile-impacted":
        return (
          this.#authorizedProjectileIds.has(event.projectileId) &&
          (this.#ownProjectileIds.has(event.projectileId) || this.#targetIsVisible(event.target))
        );
      case "zapped":
        return this.#sees(event.shooterId);
      case "bomb-placed":
        return own(event.robotId);
      case "bomb-exploded":
        return own(event.ownerId) || this.#targetIsVisible(event.at);
      case "self-destructed":
        return own(event.robotId) || this.#targetIsVisible(event.at);
    }
  }
}

const robotIdsOf = (state: MatchState, playerId: string): ReadonlySet<string> =>
  new Set(state.teams.find((team) => team.id === playerId)?.robots.map((robot) => robot.id));

const withoutScore = <T extends object>(event: T): Omit<T, "score"> => {
  const observed: T & { score?: unknown } = { ...event };
  delete observed.score;
  return observed;
};

/**
 * Strip what an authorized event still says about somebody else's robot. The
 * command index counts commands we never saw, and projectile ids contain it. A
 * hit score is halved while its shooter is staggered, which nobody can see.
 */
const createEventRedactor = (ownRobotIds: ReadonlySet<string>) => {
  const projectileAliases = new Map<string, string>();
  const alias = (projectileId: string): string =>
    projectileAliases.get(projectileId) ?? projectileId;
  return (event: ResolutionEvent, access: EventAccess): ParticipantResolutionEvent => {
    switch (event.kind) {
      case "damaged":
        if (access !== "full") {
          const { tick, seq, kind, damageKind, targetId, damage } = event;
          return { tick, seq, kind, damageKind, targetId, damage };
        }
        return ownRobotIds.has(event.sourceId) ? event : withoutScore(event);
      case "shot-missed":
        return ownRobotIds.has(event.shooterId) ? event : withoutScore(event);
      case "fired":
        return ownRobotIds.has(event.shooterId) ? event : { ...event, commandIndex: 0 };
      case "projectile-launched":
        if (ownRobotIds.has(event.shooterId)) return event;
        projectileAliases.set(event.projectileId, `seen-${projectileAliases.size + 1}`);
        return { ...event, projectileId: alias(event.projectileId) };
      case "projectile-impacted":
        return { ...event, projectileId: alias(event.projectileId) };
      default:
        return event;
    }
  };
};

/** Robots as they stand while the movie plays, plus each team's colour for contact cards. */
const createTurnReplay = (turn: CanonicalTurnRecord) => {
  const robots = new Map(
    turn.initialState.teams.flatMap((team) =>
      team.robots.map((robot) => [robot.id, robot] as const),
    ),
  );
  const teamColors = new Map(turn.initialState.teams.map((team) => [team.id, team.color] as const));
  return {
    robots,
    contact: (robotId: string, at: TileCoord): ParticipantRobotContact | undefined => {
      const robot = robots.get(robotId);
      return participantContact(robot, teamColors.get(robot?.teamId ?? ""), at);
    },
  };
};

const turnFacts = (turn: CanonicalTurnRecord, playbackTick: number) => ({
  turnNumber: turn.turnNumber,
  playbackTick,
  ...(turn.absentPlayerIds === undefined ? {} : { absentTeamIds: turn.absentPlayerIds }),
});

/**
 * Global sequence gaps reveal how many hidden events occurred. Participant
 * events retain their relative order without publishing those counts.
 */
const renumbered = (
  events: readonly ParticipantResolutionEvent[],
): readonly ParticipantResolutionEvent[] => events.map((event, seq) => ({ ...event, seq }));

export const projectTurnResult = (
  turn: CanonicalTurnRecord,
  playerId: string,
  playbackTick = 0,
): ParticipantTurnResult => {
  const replay = createTurnReplay(turn);
  const lens = new TurnLens(turn, playerId, replay.robots);
  const redact = createEventRedactor(robotIdsOf(turn.initialState, playerId));
  const events: ParticipantResolutionEvent[] = [];
  for (const event of turn.events) {
    updateRobotState(replay.robots, event);
    const access = lens.observe(event);
    if (access === "none") continue;
    if (event.kind === "enemy-spotted") {
      const contact = replay.contact(event.enemyId, event.at);
      events.push(contact === undefined ? event : { ...event, contact });
    } else {
      events.push(redact(event, access));
    }
  }
  return {
    ...turnFacts(turn, playbackTick),
    initialState: serializeForPlayer(projectMatchState(turn.initialState, playerId), playerId),
    events: renumbered(events),
  };
};

/**
 * The board for a player who is out of the match. They could pass on anything
 * they see to a friend still playing, so they get only robots that every one of
 * `playingIds` can already see. Their own robots follow the same rule, because
 * what happens to those is also news to the others; wrecks stay for the record.
 */
export const projectSpectatorState = (
  state: MatchState,
  spectatorId: string,
  playingIds: readonly string[],
): MatchState => {
  const shared = sharedRobotIds(
    playingIds.map(
      (id) =>
        new Set(projectMatchState(state, id).teams.flatMap((team) => team.robots.map((r) => r.id))),
    ),
  );
  const publicState: MatchState = { ...state };
  delete (publicState as { spottedEnemies?: unknown }).spottedEnemies;
  delete (publicState as { armedBombs?: unknown }).armedBombs;
  return {
    ...publicState,
    teams: state.teams.map((team) => ({
      ...team,
      robots: team.robots.filter(
        (robot) => shared.has(robot.id) || (team.id === spectatorId && robot.hp <= 0),
      ),
    })),
    lastKnownMarkers: new Map(),
  };
};

const sharedRobotIds = (views: readonly ReadonlySet<string>[]): ReadonlySet<string> => {
  const [first, ...rest] = views;
  return new Set([...(first ?? [])].filter((id) => rest.every((view) => view.has(id))));
};

/** A turn someone watches after leaving the match: the overlap of every playing team's movie. */
export const projectSpectatorTurn = (
  turn: CanonicalTurnRecord,
  spectatorId: string,
  playbackTick = 0,
): ParticipantTurnResult => {
  const playingIds = Object.keys(turn.participantOrders);
  const replay = createTurnReplay(turn);
  const lenses = playingIds.map((id) => new TurnLens(turn, id, replay.robots));
  const initialState = projectSpectatorState(turn.initialState, spectatorId, playingIds);
  const redact = createEventRedactor(new Set());
  // Docked robots are known only to their owner, so the overlap never holds one.
  const overlap = () => sharedRobotIds(lenses.map((lens) => lens.visibleRobotIds));
  let shared = overlap();
  const events: ParticipantResolutionEvent[] = [];
  for (const event of turn.events) {
    updateRobotState(replay.robots, event);
    const access = lenses.map((lens) => lens.observe(event));
    const next = overlap();
    // Only a sighting can widen the overlap and only a loss can narrow it, so
    // the triggering event already carries a position every team was shown.
    if (event.kind === "enemy-spotted" && next.has(event.enemyId) && !shared.has(event.enemyId)) {
      const contact = replay.contact(event.enemyId, event.at);
      events.push({
        ...event,
        teamId: spectatorId,
        ...(contact === undefined ? {} : { contact }),
      });
    } else if (
      event.kind === "enemy-lost" &&
      shared.has(event.enemyId) &&
      !next.has(event.enemyId)
    ) {
      events.push({ ...event, teamId: spectatorId });
    } else if (lenses.length > 0 && access.every((level) => level !== "none")) {
      events.push(redact(event, access.includes("source-hidden") ? "source-hidden" : "full"));
    }
    shared = next;
  }
  return {
    ...turnFacts(turn, playbackTick),
    initialState: serializeForSpectator(initialState),
    events: renumbered(events),
    spectated: true,
  };
};

const serializeForPlayer = (view: MatchState, playerId: string): SerializedMatchState => {
  const side = view.teams.find((team) => team.id === playerId)?.side;
  const state = serializeMatchState(view);
  return {
    ...state,
    teams: view.teams.map((team) =>
      team.side === side ? team : { ...team, robots: team.robots.map(observeRobot) },
    ),
  };
};

const serializeForSpectator = (view: MatchState): SerializedMatchState => ({
  ...serializeMatchState(view),
  teams: view.teams.map((team) => ({ ...team, robots: team.robots.map(observeRobot) })),
});

/** The turn as this player may see it now, whether they played it or only watched. */
export const participantTurn = (
  match: AuthoritativeMatchRecord,
  turn: CanonicalTurnRecord,
  playerId: string,
): ParticipantTurnResult => {
  const position = match.playbackPositions[playerId];
  const tick = position?.turnNumber === turn.turnNumber ? position.tick : 0;
  return spectatedTurn(turn, playerId)
    ? projectSpectatorTurn(turn, playerId, tick)
    : projectTurnResult(turn, playerId, tick);
};

/**
 * Changes only when this player's own turn, draft, lock or review state does.
 * Another team locking must not look like a conflicting edit to an open planner.
 */
const participantRevision = (match: AuthoritativeMatchRecord, playerId: string): string => {
  const own = JSON.stringify([
    match.drafts[playerId] ?? null,
    match.lockedPlayerIds.includes(playerId),
    match.needsOrderReview === true,
    participantStatus(match, playerId),
    match.acknowledgedThrough[playerId] ?? 0,
  ]);
  return `${match.state.turnNumber}:${createHash("sha256").update(own).digest("hex").slice(0, 16)}`;
};

const playOnStatus = (
  match: AuthoritativeMatchRecord,
  playerId: string,
): PlayOnStatus | undefined => {
  const terms = playOnTerms(match);
  if (terms === undefined) return undefined;
  const vote = match.playOnVote;
  if (vote !== undefined) {
    return {
      status: "open",
      voteId: vote.id,
      proposedBy: vote.proposedBy,
      absentPlayerIds: vote.absentPlayerIds,
      voterIds: terms.voterIds,
      agreedPlayerIds: vote.agreedPlayerIds,
    };
  }
  return terms.voterIds.includes(playerId) ? { status: "available", ...terms } : undefined;
};

/** What happened to this player's own robots in a turn played without their orders. */
const playedWithoutYou = (
  match: AuthoritativeMatchRecord,
  turn: CanonicalTurnRecord,
  playerId: string,
): readonly TurnPlayedWithoutYou[] => {
  if (turn.absentPlayerIds?.includes(playerId) !== true) return [];
  const own = robotIdsOf(turn.initialState, playerId);
  return [
    {
      turnNumber: turn.turnNumber,
      placedRobots: turn.participantOrders[playerId]?.timelines.length ?? 0,
      lostRobots: turn.events.filter(
        (event) => event.kind === "destroyed" && own.has(event.robotId),
      ).length,
    },
  ];
};

export const participantMatchSnapshot = (input: {
  readonly requestId: string;
  readonly roomCode: string;
  readonly matchId: string;
  readonly playerId: string;
  readonly match: AuthoritativeMatchRecord;
  readonly arenaTheme?: MatchSnapshotMessage["arenaTheme"] | undefined;
  readonly rematch?: RematchInvitation | undefined;
}): MatchSnapshotMessage => {
  const { match, playerId } = input;
  const acknowledged = match.acknowledgedThrough[playerId] ?? 0;
  const status = participantStatus(match, playerId);
  const outcome = match.outcome;
  const unseen = match.turns.filter((turn) => turn.turnNumber > acknowledged);
  const next = unseen[0];
  const missed = unseen.flatMap((turn) => playedWithoutYou(match, turn, playerId));
  const spectating = isSpectating(match, playerId);
  const playOn = playOnStatus(match, playerId);
  const playing = activePlayerIds(match);
  return {
    version: 1,
    requestId: input.requestId,
    kind: "MatchSnapshot",
    roomCode: input.roomCode,
    matchId: input.matchId,
    selfPlayerId: playerId,
    match:
      spectating && playing.length > 0
        ? serializeForSpectator(projectSpectatorState(match.state, playerId, playing))
        : serializeForPlayer(projectMatchState(match.state, playerId), playerId),
    status,
    revision: participantRevision(match, playerId),
    ownOrders: match.drafts[playerId] ?? emptyOrders(match.state.turnNumber),
    locked: match.lockedPlayerIds.includes(playerId),
    lockedPlayerIds: [...match.lockedPlayerIds],
    ...(input.arenaTheme === undefined ? {} : { arenaTheme: input.arenaTheme }),
    requiredPlayerIds: playing,
    ...(match.needsOrderReview ? { needsOrderReview: true } : {}),
    unseenTurns: next === undefined ? [] : [participantTurn(match, next, playerId)],
    unseenTurnNumbers: unseen.map((turn) => turn.turnNumber),
    ...(missed.length === 0 ? {} : { playedWithoutYou: missed }),
    ...(match.resignedPlayerIds.length === 0
      ? {}
      : { resignedPlayerIds: [...match.resignedPlayerIds] }),
    ...(spectating ? { spectating: true as const } : {}),
    ...(playOn === undefined ? {} : { playOn }),
    ...(status !== "finished" || outcome.status === "ongoing"
      ? {}
      : {
          outcome: outcome.status,
          ...(outcome.status === "won" ? { winningSide: outcome.side } : {}),
          ceremonyScores: ceremonyScores(match),
          ...(input.rematch === undefined ? {} : { rematch: input.rematch }),
        }),
  };
};
