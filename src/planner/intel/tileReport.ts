/**
 * Everything the player may know about one tile: what it is, how it covers a
 * robot, how long the walk is and who could fire on it.
 */

import { coverClassForTerrain, resolveCover } from "../../engine/cover";
import { isFullSpeedTerrain } from "../../engine/traversal";
import type { CoverClass, Heading, Posture, Terrain, TileCoord } from "../../engine/types";
import { isOnArena, sameTile, tileIndex, type IntelBoard } from "./board";
import { enemyFireOn, type EnemyFire } from "./danger";
import type { KnownEnemy } from "./knowledge";
import type { TrackPoint } from "./robotTrack";
import { UNREACHABLE } from "./travel";

/** Cover classes run from 4, none at all, to 1, the best there is. */
export const COVER_WORDS: Readonly<Record<CoverClass, string>> = {
  4: "None",
  3: "Light",
  2: "Good",
  1: "Best",
};

export const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];

const NEIGHBOURS: readonly { readonly heading: Heading; readonly x: number; readonly y: number }[] =
  [
    { heading: "N", x: 0, y: -1 },
    { heading: "NE", x: 1, y: -1 },
    { heading: "E", x: 1, y: 0 },
    { heading: "SE", x: 1, y: 1 },
    { heading: "S", x: 0, y: 1 },
    { heading: "SW", x: -1, y: 1 },
    { heading: "W", x: -1, y: 0 },
    { heading: "NW", x: -1, y: -1 },
  ];

/** Far enough out for the engine to sample the neighbour as cover, not as the shooter. */
const PROBE_DISTANCE = 3;

export interface CoverSide {
  /** The side the fire comes from. */
  readonly heading: Heading;
  /** "blocked" when a Wall stands on that side. */
  readonly cover: Readonly<Record<Posture, CoverClass>> | "blocked";
}

export type TravelReport =
  | { readonly kind: "docked" | "here" | "unreachable" }
  | {
      readonly kind: "reachable";
      readonly ticks: number;
      /** When the robot gets there, counted from the start of the turn. */
      readonly arrivesAt: number;
      readonly withinTurn: boolean;
      /** The robot is crouching and must rise first; the time includes it. */
      readonly mustRise: boolean;
    };

export interface TileReport {
  readonly tile: TileCoord;
  readonly terrain: Terrain;
  /** Whether a robot can stand here, and whether it slows movement. */
  readonly ground: "normal" | "slow" | "blocked";
  readonly crouchingAllowed: boolean;
  /** Cover from the tile itself, against fire from any side. Null where nobody can stand. */
  readonly cover: Readonly<Record<Posture, CoverClass>> | null;
  /** Sides where a neighbouring tile covers better than the tile alone. */
  readonly sides: readonly CoverSide[];
  readonly travel: TravelReport | null;
  /** The posture the fire odds are worked out for. */
  readonly posture: Posture;
  /** Known enemies that could fire here now or after turning, best chance first. */
  readonly fire: readonly EnemyFire[];
}

const coverByPosture = (
  read: (posture: Posture) => CoverClass | "blocked",
): Readonly<Record<Posture, CoverClass>> | "blocked" => {
  const [upright, ducking, crouching] = POSTURES.map(read);
  return upright === "blocked" ||
    ducking === "blocked" ||
    crouching === "blocked" ||
    upright === undefined ||
    ducking === undefined ||
    crouching === undefined
    ? "blocked"
    : { upright, ducking, crouching };
};

const coverSides = (
  board: IntelBoard,
  tile: TileCoord,
  own: Readonly<Record<Posture, CoverClass>>,
): readonly CoverSide[] =>
  NEIGHBOURS.flatMap(({ heading, x, y }): CoverSide[] => {
    if (!isOnArena(board.arena, { x: tile.x + x, y: tile.y + y })) return [];
    const from = { x: tile.x + x * PROBE_DISTANCE, y: tile.y + y * PROBE_DISTANCE };
    const cover = coverByPosture((posture) => {
      const resolved = resolveCover({
        from,
        to: tile,
        targetPosture: posture,
        // Only the tile and its neighbours count; what lies further out is
        // about one shooter's line of sight, not about this tile.
        arenaTileAt: (probe) =>
          Math.max(Math.abs(probe.x - tile.x), Math.abs(probe.y - tile.y)) <= 1
            ? board.tileAt(probe)
            : { terrain: "open" },
        rules: board.rules,
      });
      return resolved.outcome === "blocked" ? "blocked" : resolved.coverClass;
    });
    if (cover === "blocked") return [{ heading, cover }];
    return POSTURES.some((posture) => cover[posture] < own[posture]) ? [{ heading, cover }] : [];
  });

/** How long the robot needs from the end of its current orders. */
export const travelReport = (
  board: IntelBoard,
  from: TrackPoint,
  readyAt: number,
  tile: TileCoord,
  turnTicks: number,
): TravelReport => {
  if (from.position === "dock") return { kind: "docked" };
  if (sameTile(from.position, tile)) return { kind: "here" };
  const index = tileIndex(board.arena, tile);
  const direct = board.travelFrom(from.position, from.posture)[index] ?? UNREACHABLE;
  const risen =
    from.posture === "crouching"
      ? (board.travelFrom(from.position, "ducking")[index] ?? UNREACHABLE)
      : UNREACHABLE;
  const afterRising =
    risen === UNREACHABLE ? UNREACHABLE : risen + board.rules.movement.postureTicks;
  const mustRise = afterRising !== UNREACHABLE && (direct === UNREACHABLE || afterRising < direct);
  const ticks = mustRise ? afterRising : direct;
  if (ticks === UNREACHABLE) return { kind: "unreachable" };
  const arrivesAt = readyAt + ticks;
  return { kind: "reachable", ticks, arrivesAt, withinTurn: arrivesAt <= turnTicks, mustRise };
};

/** Best chance out of 256 this enemy has, now or after turning. */
export const fireThreshold = (fire: EnemyFire): number =>
  fire.now?.status === "eligible" ? fire.now.threshold : 0;

export const tileReport = (input: {
  readonly board: IntelBoard;
  readonly tile: TileCoord;
  readonly posture: Posture;
  readonly enemies: readonly KnownEnemy[];
  /** The selected robot at the end of its orders; null when none is selected. */
  readonly robot: { readonly state: TrackPoint; readonly readyAt: number } | null;
  readonly turnTicks: number;
}): TileReport | null => {
  const { board, tile, posture, enemies, robot, turnTicks } = input;
  const terrain = board.tileAt(tile)?.terrain;
  if (terrain === undefined) return null;
  const blocked = terrain === "wall" || terrain === "outer-wall" || terrain === "crevice";
  const ownCover = coverByPosture((kind) => coverClassForTerrain(kind, terrain, board.rules));
  const cover = blocked || ownCover === "blocked" ? null : ownCover;
  return {
    tile,
    terrain,
    posture,
    ground: blocked ? "blocked" : isFullSpeedTerrain(terrain) ? "normal" : "slow",
    crouchingAllowed: terrain === "open",
    cover,
    sides: cover === null ? [] : coverSides(board, tile, cover),
    travel:
      robot === null || blocked
        ? null
        : travelReport(board, robot.state, robot.readyAt, tile, turnTicks),
    fire: blocked
      ? []
      : enemies
          .map((enemy) => enemyFireOn(board, enemy, tile, posture))
          .filter((fire) => fire.now?.status === "eligible" || fire.afterTurning !== null)
          .sort(
            (a, b) =>
              Number(b.enemy.certainty === "seen") - Number(a.enemy.certainty === "seen") ||
              fireThreshold(b) - fireThreshold(a) ||
              (b.afterTurning?.threshold ?? 0) - (a.afterTurning?.threshold ?? 0),
          ),
  };
};
