/**
 * Where a robot will be, how it will stand and what it will fire, tick by tick.
 *
 * Follows the engine's timing for current matches (rules revision 5,
 * docs/spec.md §8): a mover occupies its next tile partway through the step,
 * turns and posture changes take effect one record at a time, and nothing new
 * starts once the turn time is up. It assumes the robot survives, because the
 * plan cannot know otherwise.
 */

import { TICKS_PER_SECOND } from "../../engine/constants";
import { headingTurnSteps, postureChangeSteps } from "../../engine/orientation";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type {
  Heading,
  Posture,
  RobotCommandSegment,
  RobotState,
  TileCoord,
  WeaponId,
} from "../../engine/types";

export interface TrackState {
  readonly position: TileCoord | "dock";
  readonly posture: Posture;
  readonly heading: Heading;
}

export interface TrackPoint extends TrackState {
  readonly tick: number;
}

interface TrackAction {
  readonly segmentIndex: number;
  readonly startTick: number;
  readonly endTick: number;
}

/** One Aim & Fire shot. */
export interface TrackShot {
  readonly segmentIndex: number;
  readonly tick: number;
  readonly weapon: WeaponId;
  readonly from: TileCoord;
  readonly heading: Heading;
  readonly target: TileCoord;
}

/** A Scan & Fire stretch; the robot stands still throughout. */
export interface TrackScan extends TrackAction {
  readonly weapon: WeaponId;
  readonly maxDistance: number;
  readonly from: TileCoord;
  readonly heading: Heading;
}

export interface TrackBomb {
  readonly segmentIndex: number;
  readonly at: TileCoord;
  /** Ticks from the start of this turn; may lie in a later one. */
  readonly detonatesAt: number;
}

export interface TrackSelfDestruct {
  readonly segmentIndex: number;
  readonly at: TileCoord;
  readonly impactTick: number;
}

export interface RobotTrack {
  readonly robotId: string;
  /** Every change of place, posture or facing, in order; the first is at tick 0. */
  readonly points: readonly TrackPoint[];
  readonly shots: readonly TrackShot[];
  readonly scans: readonly TrackScan[];
  readonly bombs: readonly TrackBomb[];
  readonly selfDestructs: readonly TrackSelfDestruct[];
  /** When the robot runs out of orders; can pass the end of the turn. */
  readonly ordersEndTick: number;
}

export const robotTrack = (input: {
  readonly robot: RobotState;
  readonly segments: readonly RobotCommandSegment[];
  readonly turnTicks: number;
  readonly rules?: Ruleset;
}): RobotTrack => {
  const { robot, segments, turnTicks, rules = ORIGINAL_RULES } = input;
  const { movement } = rules;
  const shots: TrackShot[] = [];
  const scans: TrackScan[] = [];
  const bombs: TrackBomb[] = [];
  const selfDestructs: TrackSelfDestruct[] = [];
  const points: TrackPoint[] = [
    { tick: 0, position: robot.position, posture: robot.posture, heading: robot.scanHeading },
  ];
  const now = (): TrackPoint => points[points.length - 1]!;
  const change = (tick: number, next: Partial<TrackState>): void => {
    const point = { ...now(), ...next, tick };
    if (now().tick === tick) points[points.length - 1] = point;
    else points.push(point);
  };
  const ammo = { ...robot.ammo };
  let tick = 0;

  for (const [segmentIndex, segment] of segments.entries()) {
    if (tick >= turnTicks) break;
    const { position, heading } = now();
    if (segment.kind === "deploy") {
      change(tick, { position: segment.to });
      tick += movement.deployTicks;
      continue;
    }
    // The engine refuses every other order from a robot still in its dock.
    if (position === "dock") break;
    switch (segment.kind) {
      case "move": {
        let from = position;
        for (const { to } of segment.path) {
          if (tick >= turnTicks) break;
          const double = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) === 2;
          if (double) {
            const midpoint = {
              x: Math.floor((from.x + to.x) / 2),
              y: Math.floor((from.y + to.y) / 2),
            };
            change(tick + movement.doubleMidpointTicks, { position: midpoint });
            change(tick + movement.doubleSwitchTicks, { position: to });
          } else {
            change(tick + movement.singleSwitchTicks, { position: to });
          }
          tick += double ? movement.doubleTicks : movement.singleTicks;
          from = to;
        }
        break;
      }
      case "set-posture":
        for (const posture of postureChangeSteps(now().posture, segment.posture)) {
          if (tick >= turnTicks) break;
          tick += movement.postureTicks;
          change(tick, { posture });
        }
        break;
      case "set-scan-direction":
        for (const step of headingTurnSteps(heading, segment.heading)) {
          if (tick >= turnTicks) break;
          tick += movement.scanTurnTicks;
          change(tick, { heading: step });
        }
        break;
      case "aim-and-fire": {
        const { weapon, target } = segment;
        const interval = rules.weapons[weapon].firingIntervalTicks;
        do {
          const left = ammo[weapon];
          if (left === undefined || left === 0) break;
          if (left !== "unlimited") ammo[weapon] = left - 1;
          shots.push({ segmentIndex, tick, weapon, from: position, heading, target });
          tick += interval;
        } while (segment.repeat && tick < turnTicks);
        break;
      }
      case "scan-and-fire": {
        const endTick = tick + segment.seconds * TICKS_PER_SECOND;
        scans.push({
          segmentIndex,
          startTick: tick,
          endTick: Math.min(endTick, turnTicks),
          weapon: segment.weapon,
          maxDistance: segment.maxDistance,
          from: position,
          heading,
        });
        tick = endTick;
        break;
      }
      case "zap":
        tick += segment.seconds * TICKS_PER_SECOND;
        break;
      case "place-bomb":
        bombs.push({
          segmentIndex,
          at: position,
          detonatesAt: tick + segment.fuseSeconds * TICKS_PER_SECOND + rules.timeBomb.placeTicks,
        });
        tick += rules.timeBomb.placeTicks;
        break;
      case "self-destruct":
        selfDestructs.push({
          segmentIndex,
          at: position,
          impactTick: tick + rules.selfDestruct.impactTicks,
        });
        tick += rules.selfDestruct.commandTicks;
        break;
    }
  }
  return {
    robotId: robot.id,
    points,
    shots,
    scans,
    bombs,
    selfDestructs,
    ordersEndTick: tick,
  };
};

/** The robot's state once everything due at `tick` has happened. */
export const stateAtTick = (track: RobotTrack, tick: number): TrackPoint => {
  let state = track.points[0]!;
  for (const point of track.points) {
    if (point.tick > tick) break;
    state = point;
  }
  return state;
};

/** Where and how the robot is left standing when the turn is over. */
export const finalState = (track: RobotTrack): TrackPoint => track.points[track.points.length - 1]!;

/** Every distinct state the robot is in at some moment between two ticks, inclusive. */
export const statesBetween = (
  track: RobotTrack,
  firstTick: number,
  lastTick: number,
): readonly TrackPoint[] => [
  stateAtTick(track, firstTick),
  ...track.points.filter((point) => point.tick > firstTick && point.tick <= lastTick),
];
