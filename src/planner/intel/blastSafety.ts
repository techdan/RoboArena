/**
 * Own explosives against own robots, at the moment each blast goes off.
 *
 * A shell takes time to land and can scatter, and every robot follows its own
 * timeline, so each possible landing is checked against where each robot is
 * planned to be at that landing's own tick.
 */

import { floorEuclideanDistance, isWithinScanCone } from "../../engine/geometry";
import type { ArmedBomb, RobotState, TileCoord, WeaponId } from "../../engine/types";
import { blastDamageAt, explosiveShotDamage } from "./blast";
import { tileIndex, type IntelBoard } from "./board";
import { damageAfterEachShot, damageRange, type DamageOdds, type DamageOutcome } from "./damage";
import { isSeen, type KnownEnemy, type SeenEnemy } from "./knowledge";
import { isExplosiveWeapon, landingOdds, type ExplosiveShot, type Landing } from "./landing";
import {
  finalState,
  statesBetween,
  stateAtTick,
  type RobotTrack,
  type TrackPoint,
  type TrackShot,
} from "./robotTrack";

export type BlastSource = "grenade" | "missile" | "time-bomb" | "self-destruct";

/** One own robot inside a blast. */
export interface BlastExposure extends DamageOutcome {
  readonly robotId: string;
  /** Damage of a single blast that does reach the robot. */
  readonly damage: { readonly minimum: number; readonly maximum: number };
  /** Where the robot is when the blast is most likely to reach it. */
  readonly at: TileCoord;
  readonly tick: number;
}

export interface BlastHazard {
  readonly id: string;
  readonly sourceRobotId: string;
  readonly source: BlastSource;
  /** The order that causes it; null for a bomb placed in an earlier turn. */
  readonly segmentIndex: number | null;
  /** "possible": only if Scan & Fire picks this enemy where it stands now. */
  readonly certainty: "planned" | "possible";
  readonly shots: number;
  readonly target: TileCoord;
  /** The enemy a "possible" Scan & Fire shot is aimed at. */
  readonly targetEnemyId: string | null;
  /** Where one blast can be centred, most likely first. */
  readonly landings: readonly Pick<Landing, "tile" | "chance">[];
  readonly radius: number;
  /** First and last moment it can go off, in ticks of the turn it goes off in. */
  readonly firstTick: number;
  readonly lastTick: number;
  /** 0 for this turn, 1 for a bomb that goes off next turn, and so on. */
  readonly turnsAhead: number;
  readonly exposures: readonly BlastExposure[];
}

export interface BlastSafetyInput {
  readonly board: IntelBoard;
  readonly robots: readonly RobotState[];
  readonly tracks: ReadonlyMap<string, RobotTrack>;
  readonly enemies: readonly KnownEnemy[];
  /** The player's own armed bombs, timed from the start of this turn. */
  readonly armedBombs?: readonly ArmedBomb[];
  readonly turnTicks: number;
}

const SOURCE_BY_WEAPON = {
  "grenade-launcher": "grenade",
  "missile-launcher": "missile",
} as const satisfies Partial<Record<WeaponId, BlastSource>>;

/** The engine never carries a bomb over with less than this left (docs/spec.md §8). */
const CARRIED_BOMB_MINIMUM_TICKS = 5;

const standing = (state: TrackPoint) =>
  state.position === "dock" ? null : { at: state.position, posture: state.posture };

/** Folds a robot's damage odds into an exposure, or null when nothing can reach it. */
const exposure = (
  robot: RobotState,
  blasts: readonly DamageOdds[],
  where: { readonly at: TileCoord; readonly tick: number } | null,
): BlastExposure | null => {
  if (where === null) return null;
  const ranges = blasts.flatMap((blast) => damageRange(blast) ?? []);
  if (ranges.length === 0) return null;
  const outcome = damageAfterEachShot(blasts, robot.hp).at(-1)!;
  return {
    ...outcome,
    robotId: robot.id,
    damage: {
      minimum: Math.min(...ranges.map((range) => range.minimum)),
      maximum: Math.max(...ranges.map((range) => range.maximum)),
    },
    ...where,
  };
};

const shotHazard = (
  input: BlastSafetyInput,
  robotId: string,
  shots: readonly TrackShot[],
): BlastHazard | null => {
  const { board, robots, tracks } = input;
  const first = shots[0];
  if (first === undefined || !isExplosiveWeapon(first.weapon)) return null;
  const weapon = first.weapon;
  const blast = board.rules.weapons[weapon].blast;
  if (blast === undefined) return null;
  const shell: ExplosiveShot = {
    weapon,
    from: first.from,
    heading: first.heading,
    target: first.target,
  };
  const landings = landingOdds(board, shell);
  const flights = landings.map((landing) => landing.flightTicks);
  const exposures = robots.flatMap((robot) => {
    const track = tracks.get(robot.id);
    if (track === undefined || robot.hp <= 0) return [];
    let where: { at: TileCoord; tick: number } | null = null;
    let likeliest = 0;
    const blasts = shots.map((shot) => {
      for (const landing of landings) {
        const tick = shot.tick + landing.flightTicks;
        const robotNow = standing(stateAtTick(track, tick));
        if (robotNow === null || landing.chance <= likeliest) continue;
        if (blastDamageAt(board, blast, landing.tile, robotNow.at, robotNow.posture) === null)
          continue;
        likeliest = landing.chance;
        where = { at: robotNow.at, tick };
      }
      return explosiveShotDamage(board, shell, (flightTicks) =>
        standing(stateAtTick(track, shot.tick + flightTicks)),
      );
    });
    return exposure(robot, blasts, where) ?? [];
  });
  return {
    id: `${robotId}:${first.segmentIndex}`,
    sourceRobotId: robotId,
    source: SOURCE_BY_WEAPON[weapon],
    segmentIndex: first.segmentIndex,
    certainty: "planned",
    shots: shots.length,
    target: first.target,
    targetEnemyId: null,
    landings,
    radius: blast.radius,
    firstTick: first.tick + Math.min(...flights),
    lastTick: shots.at(-1)!.tick + Math.max(...flights),
    turnsAhead: 0,
    exposures,
  };
};

/** A blast at a known place and time: a Time Bomb or a Self Destruct. */
const fixedHazard = (
  input: BlastSafetyInput,
  bomb: Pick<BlastHazard, "id" | "sourceRobotId" | "source" | "segmentIndex" | "target"> & {
    /** Ticks from the start of this turn. */
    readonly goesOffAt: number;
    /** A Self Destruct still lands when its command started in the last ticks. */
    readonly landsAfterTurnEnd: boolean;
  },
): BlastHazard => {
  const { board, robots, tracks, turnTicks } = input;
  const { goesOffAt, landsAfterTurnEnd, ...identity } = bomb;
  const { blast } = board.rules.timeBomb;
  const turnsAhead = landsAfterTurnEnd ? 0 : Math.floor(goesOffAt / turnTicks);
  const tick =
    turnsAhead === 0
      ? goesOffAt
      : Math.max(CARRIED_BOMB_MINIMUM_TICKS, goesOffAt - turnsAhead * turnTicks);
  const exposures = robots.flatMap((robot) => {
    const track = tracks.get(robot.id);
    if (track === undefined || robot.hp <= 0) return [];
    // Later turns are not planned yet, so a robot is taken where this one leaves it.
    const robotThen = standing(turnsAhead === 0 ? stateAtTick(track, tick) : finalState(track));
    if (robotThen === null) return [];
    const damage = blastDamageAt(board, blast, identity.target, robotThen.at, robotThen.posture);
    return damage === null ? [] : (exposure(robot, [damage], { at: robotThen.at, tick }) ?? []);
  });
  return {
    ...identity,
    targetEnemyId: null,
    certainty: "planned",
    shots: 1,
    landings: [{ tile: identity.target, chance: 1 }],
    radius: blast.radius,
    firstTick: tick,
    lastTick: tick,
    turnsAhead,
    exposures,
  };
};

/** Explosive Scan & Fire against each enemy it could pick where that enemy stands now. */
const scanHazards = (input: BlastSafetyInput, track: RobotTrack): readonly BlastHazard[] => {
  const { board, robots, tracks } = input;
  const enemies = input.enemies.filter(isSeen);
  return track.scans.flatMap((scan) => {
    const weapon = scan.weapon;
    if (!isExplosiveWeapon(weapon)) return [];
    const definition = board.rules.weapons[weapon];
    const blast = definition.blast;
    if (blast === undefined) return [];
    const sight = board.sightFrom(scan.from);
    const inReach = (enemy: SeenEnemy): boolean => {
      const distance = floorEuclideanDistance(scan.from, enemy.at);
      return (
        distance >= board.rules.scanFire.explosiveMinDistance &&
        distance <= Math.min(scan.maxDistance, definition.maxRange) &&
        isWithinScanCone(scan.from, scan.heading, enemy.at) &&
        sight[tileIndex(board.arena, enemy.at)]! > 0
      );
    };
    return enemies.filter(inReach).map((enemy): BlastHazard => {
      const shell: ExplosiveShot = {
        weapon,
        from: scan.from,
        heading: scan.heading,
        target: enemy.at,
      };
      const landings = landingOdds(board, shell);
      const flights = landings.map((landing) => landing.flightTicks);
      const firstTick = scan.startTick + Math.min(...flights);
      const lastTick = scan.endTick + Math.max(...flights);
      const exposures = robots.flatMap((robot) => {
        const own = tracks.get(robot.id);
        if (own === undefined || robot.hp <= 0) return [];
        // The firing moment is unknown, so take the worst place the robot passes through.
        let worst: BlastExposure | null = null;
        for (const state of statesBetween(own, firstTick, lastTick)) {
          const place = standing(state);
          if (place === null) continue;
          const found = exposure(robot, [explosiveShotDamage(board, shell, () => place)], {
            at: place.at,
            tick: Math.max(firstTick, state.tick),
          });
          if (found !== null && found.anyDamageChance > (worst?.anyDamageChance ?? 0))
            worst = found;
        }
        return worst ?? [];
      });
      return {
        id: `${track.robotId}:${scan.segmentIndex}:${enemy.id}`,
        sourceRobotId: track.robotId,
        source: SOURCE_BY_WEAPON[weapon],
        segmentIndex: scan.segmentIndex,
        certainty: "possible",
        shots: 1,
        target: enemy.at,
        targetEnemyId: enemy.id,
        landings,
        radius: blast.radius,
        firstTick,
        lastTick,
        turnsAhead: 0,
        exposures,
      };
    });
  });
};

/** Every blast the squad's plan can set off, in time order, with the own robots inside it. */
export const blastHazards = (input: BlastSafetyInput): readonly BlastHazard[] => {
  const hazards: BlastHazard[] = [];
  for (const track of input.tracks.values()) {
    const bySegment = new Map<number, TrackShot[]>();
    for (const shot of track.shots) {
      const shots = bySegment.get(shot.segmentIndex);
      if (shots === undefined) bySegment.set(shot.segmentIndex, [shot]);
      else shots.push(shot);
    }
    for (const shots of bySegment.values()) {
      const hazard = shotHazard(input, track.robotId, shots);
      if (hazard !== null) hazards.push(hazard);
    }
    hazards.push(...scanHazards(input, track));
    for (const bomb of track.bombs)
      hazards.push(
        fixedHazard(input, {
          id: `${track.robotId}:${bomb.segmentIndex}`,
          sourceRobotId: track.robotId,
          source: "time-bomb",
          segmentIndex: bomb.segmentIndex,
          target: bomb.at,
          goesOffAt: bomb.detonatesAt,
          landsAfterTurnEnd: false,
        }),
      );
    for (const blast of track.selfDestructs)
      hazards.push(
        fixedHazard(input, {
          id: `${track.robotId}:${blast.segmentIndex}`,
          sourceRobotId: track.robotId,
          source: "self-destruct",
          segmentIndex: blast.segmentIndex,
          target: blast.at,
          goesOffAt: blast.impactTick,
          landsAfterTurnEnd: true,
        }),
      );
  }
  for (const bomb of input.armedBombs ?? [])
    hazards.push(
      fixedHazard(input, {
        id: `armed:${bomb.id}`,
        sourceRobotId: bomb.ownerId,
        source: "time-bomb",
        segmentIndex: null,
        target: bomb.at,
        goesOffAt: bomb.detonatesAt,
        landsAfterTurnEnd: false,
      }),
    );
  return hazards.sort((a, b) => a.turnsAhead - b.turnsAhead || a.firstTick - b.firstTick);
};
