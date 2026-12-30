/**
 * What the squad watches together at one moment of the plan.
 *
 * A tile is watched when some robot faces it with a clear line of sight. Being
 * watched is no promise: a robot in cover can still go unnoticed.
 */

import { floorEuclideanDistance, isWithinScanCone } from "../../engine/geometry";
import type { Heading, TileCoord } from "../../engine/types";
import { tileFromIndex, type IntelBoard } from "./board";
import { stateAtTick, type RobotTrack } from "./robotTrack";

export interface CoverageField {
  /** How many robots watch the tile, by tile index. */
  readonly watchers: Uint8Array;
  /** 1 where a robot in Scan & Fire would shoot at an enemy it notices. */
  readonly firing: Uint8Array;
}

/** 1 for every tile inside a robot's facing half with a clear line of sight. */
export const watchedFrom = (board: IntelBoard, from: TileCoord, heading: Heading): Uint8Array =>
  board.remember(`watch:${heading}:${from.x},${from.y}`, () => {
    const sight = board.sightFrom(from);
    const watched = new Uint8Array(board.tileCount);
    for (let index = 0; index < watched.length; index += 1)
      if (sight[index]! > 0 && isWithinScanCone(from, heading, tileFromIndex(board.arena, index)))
        watched[index] = 1;
    return watched;
  });

export const coverageAt = (
  board: IntelBoard,
  tracks: readonly RobotTrack[],
  tick: number,
): CoverageField => {
  const watchers = new Uint8Array(board.tileCount);
  const firing = new Uint8Array(board.tileCount);
  for (const track of tracks) {
    const state = stateAtTick(track, tick);
    if (state.position === "dock") continue;
    const from = state.position;
    const watched = watchedFrom(board, from, state.heading);
    const scan = track.scans.find((entry) => entry.startTick <= tick && tick < entry.endTick);
    for (let index = 0; index < watched.length; index += 1) {
      if (watched[index] === 0) continue;
      watchers[index]! += 1;
      if (
        scan !== undefined &&
        floorEuclideanDistance(from, tileFromIndex(board.arena, index)) <= scan.maxDistance
      )
        firing[index] = 1;
    }
  }
  return { watchers, firing };
};

/** Changes only when what the squad watches changes, so scrubbing redraws rarely. */
export const coverageKey = (tracks: readonly RobotTrack[], tick: number): string =>
  tracks
    .map((track) => {
      const state = stateAtTick(track, tick);
      const scanning = track.scans.findIndex(
        (entry) => entry.startTick <= tick && tick < entry.endTick,
      );
      return state.position === "dock"
        ? "dock"
        : `${state.position.x},${state.position.y},${state.heading},${scanning}`;
    })
    .join(";");
