/**
 * When and how each enemy was last seen, remembered on the player's device.
 *
 * The server's last-known marker says only where. The movie the player watched
 * says when, and how healthy the robot looked, so this folds the events the
 * server already sent that player. Everything here comes from those two
 * participant-safe sources.
 */

import { isWithinScanCone, scanSightStrength } from "../../engine/geometry";
import type {
  LastKnownMarker,
  MatchState,
  Posture,
  RobotClass,
  TileCoord,
} from "../../engine/types";
import type { ParticipantTurnResult } from "../../lib/net/protocol";

export interface Sighting {
  readonly enemyId: string;
  readonly at: TileCoord;
  /** Null when the marker was already there the first time this device looked. */
  readonly turn: number | null;
  /** Null when the device knows the turn but did not see the movie. */
  readonly tick: number | null;
  readonly robotClass: RobotClass | null;
  readonly hp: number | null;
  readonly posture: Posture | null;
}

export interface SightingMemory {
  readonly version: 1;
  /** Last turn whose planning snapshot was recorded. */
  readonly snapshotTurn: number;
  /** Last turn whose movie was folded in. */
  readonly movieTurn: number;
  readonly sightings: Readonly<Record<string, Sighting>>;
  /**
   * Enemies this player watched being destroyed. The server's marker from an
   * earlier turn outlives them, so without this a wreck would go on counting
   * as an enemy last seen somewhere else.
   */
  readonly destroyed: readonly string[];
}

export const EMPTY_SIGHTINGS: SightingMemory = {
  version: 1,
  snapshotTurn: 0,
  movieTurn: 0,
  sightings: {},
  destroyed: [],
};

const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

/** The remembered sighting behind a server marker, or null when they disagree. */
export const sightingAt = (memory: SightingMemory, marker: LastKnownMarker): Sighting | null => {
  const sighting = memory.sightings[marker.enemyId];
  return sighting !== undefined && sameTile(sighting.at, marker.at) ? sighting : null;
};

/** Learns when enemies dropped out of sight from the movie of one resolved turn. */
export const rememberTurn = (
  memory: SightingMemory,
  result: Pick<ParticipantTurnResult, "turnNumber" | "events"> & {
    readonly initialState: Pick<ParticipantTurnResult["initialState"], "teams">;
  },
  playerId: string,
): SightingMemory => {
  interface InSight {
    robotClass: RobotClass;
    hp: number;
    posture: Posture;
  }
  const inSight = new Map<string, InSight>();
  const ownRobotIds = new Set(
    result.initialState.teams.find((team) => team.id === playerId)?.robots.map(({ id }) => id),
  );
  for (const team of result.initialState.teams) {
    if (team.id === playerId) continue;
    for (const robot of team.robots)
      inSight.set(robot.id, {
        // Other teams' robots come without the details only their owner may know.
        robotClass: "definition" in robot ? robot.definition.class : robot.robotClass,
        hp: robot.hp,
        posture: robot.posture,
      });
  }
  const sightings: Record<string, Sighting> = { ...memory.sightings };
  const destroyed = new Set(memory.destroyed);
  for (const event of result.events) {
    if (event.kind === "enemy-spotted" && event.teamId === playerId) {
      const contact = event.contact;
      if (contact !== undefined)
        inSight.set(event.enemyId, {
          robotClass: contact.robotClass,
          hp: contact.hp,
          posture: contact.posture,
        });
      delete sightings[event.enemyId];
    } else if (event.kind === "enemy-lost" && event.teamId === playerId) {
      const last = inSight.get(event.enemyId);
      inSight.delete(event.enemyId);
      // A robot shot to pieces also drops out of sight; it is not out there any more.
      if (last?.hp === 0) {
        destroyed.add(event.enemyId);
        continue;
      }
      sightings[event.enemyId] = {
        enemyId: event.enemyId,
        at: event.lastSeenAt,
        turn: result.turnNumber,
        tick: event.tick,
        robotClass: last?.robotClass ?? null,
        hp: last?.hp ?? null,
        posture: last?.posture ?? null,
      };
    } else if (event.kind === "destroyed") {
      inSight.delete(event.robotId);
      delete sightings[event.robotId];
      if (!ownRobotIds.has(event.robotId)) destroyed.add(event.robotId);
    } else if (event.kind === "posture-changed") {
      const robot = inSight.get(event.robotId);
      if (robot !== undefined) robot.posture = event.posture;
    } else if (event.kind === "damaged") {
      const robot = inSight.get(event.targetId);
      if (robot !== undefined) robot.hp = Math.max(0, robot.hp - event.damage);
    }
  }
  return {
    ...memory,
    movieTurn: result.turnNumber,
    sightings,
    destroyed: [...destroyed].sort(),
  };
};

/** Whether one of the player's own robots faces this tile with a clear line of sight. */
const watchesTile = (
  match: Pick<MatchState, "arena" | "teams">,
  playerId: string,
  tile: TileCoord,
): boolean =>
  (match.teams.find((team) => team.id === playerId)?.robots ?? []).some(
    (robot) =>
      robot.hp > 0 &&
      robot.position !== "dock" &&
      isWithinScanCone(robot.position, robot.scanHeading, tile) &&
      scanSightStrength(match.arena, robot.position, tile) > 0,
  );

/**
 * Reconciles memory with the snapshot a turn is planned from.
 *
 * A device that saw last turn's movie already knows everything the markers can
 * say, so it goes by its own record. The engine stops updating the markers of
 * robots that died, and following them would tell the player about a kill
 * nobody on their team saw. A sighting ends only for reasons the player can see
 * too: the robot is in view, was destroyed in view, or was seen before last
 * turn on a tile that is now watched and empty. The markers fill in when this
 * device missed the movie.
 */
export const rememberSnapshot = (
  memory: SightingMemory,
  match: Pick<MatchState, "turnNumber" | "lastKnownMarkers" | "arena" | "teams">,
  playerId: string,
): SightingMemory => {
  const previousTurn = match.turnNumber - 1;
  const sawPreviousSnapshot =
    memory.snapshotTurn === previousTurn || memory.snapshotTurn === match.turnNumber;
  const accountedFor = new Set([
    ...memory.destroyed,
    ...match.teams.flatMap((team) => (team.id === playerId ? [] : team.robots.map(({ id }) => id))),
  ]);
  const sightings: Record<string, Sighting> = {};
  if (sawPreviousSnapshot)
    for (const known of Object.values(memory.sightings)) {
      if (accountedFor.has(known.enemyId)) continue;
      // A robot lost only last turn may be sitting unnoticed on a watched tile.
      if (known.turn === previousTurn || !watchesTile(match, playerId, known.at))
        sightings[known.enemyId] = known;
    }
  const complete = sawPreviousSnapshot && memory.movieTurn === previousTurn;
  for (const marker of complete ? [] : (match.lastKnownMarkers.get(playerId) ?? [])) {
    if (accountedFor.has(marker.enemyId)) continue;
    sightings[marker.enemyId] = sightingAt(memory, marker) ?? {
      enemyId: marker.enemyId,
      at: marker.at,
      // Turn 1 has no markers, so one seen on turn 2 must date from turn 1.
      turn: sawPreviousSnapshot || previousTurn === 1 ? previousTurn : null,
      tick: null,
      robotClass: null,
      hp: null,
      posture: null,
    };
  }
  return {
    version: 1,
    snapshotTurn: match.turnNumber,
    movieTurn: memory.movieTurn,
    sightings,
    destroyed: memory.destroyed,
  };
};

export const sightingsKey = (matchId: string, playerId: string): string =>
  `roboarena:sightings:v1:${matchId}:${playerId}`;

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "setItem">;

const isSighting = (value: unknown): value is Sighting => {
  if (typeof value !== "object" || value === null) return false;
  const sighting = value as Partial<Sighting>;
  const numberOrNull = (field: unknown) => field === null || Number.isFinite(field);
  return (
    typeof sighting.enemyId === "string" &&
    Number.isInteger(sighting.at?.x) &&
    Number.isInteger(sighting.at?.y) &&
    numberOrNull(sighting.turn) &&
    numberOrNull(sighting.tick) &&
    numberOrNull(sighting.hp)
  );
};

/** Reads memory back, treating anything damaged as nothing remembered. */
export const loadSightings = (storage: ReadStorage, key: string): SightingMemory => {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? "null") as Partial<SightingMemory> | null;
    if (parsed?.version !== 1 || !Number.isInteger(parsed.snapshotTurn)) return EMPTY_SIGHTINGS;
    return {
      version: 1,
      snapshotTurn: parsed.snapshotTurn!,
      movieTurn: Number.isInteger(parsed.movieTurn) ? parsed.movieTurn! : 0,
      sightings: Object.fromEntries(
        Object.entries(parsed.sightings ?? {}).filter(([, value]) => isSighting(value)),
      ),
      destroyed: Array.isArray(parsed.destroyed)
        ? parsed.destroyed.filter((id) => typeof id === "string")
        : [],
    };
  } catch {
    return EMPTY_SIGHTINGS;
  }
};

export const saveSightings = (storage: WriteStorage, key: string, memory: SightingMemory): void => {
  try {
    storage.setItem(key, JSON.stringify(memory));
  } catch {
    // A full or blocked store only costs the "last seen" detail.
  }
};
