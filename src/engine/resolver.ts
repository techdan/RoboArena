/**
 * Deterministic Phase 2-4 turn resolver.
 *
 * Implements the completion-driven boundary order in
 * `tasks/phase2-resolver-design.md` and `docs/spec.md` §8. Projectile cues are
 * presentation-only; ordinary visibility and Scan & Fire resolve as engine state.
 */

import {
  BOMB_CARRY_MINIMUM_TICKS,
  BOMB_MAX_FUSE_SECONDS,
  MOVIE_TAIL_TICKS,
  DEATH_REMOVAL_DELAY_TICKS,
  type ScanFirePause,
  ORIGINAL_FORMATIONS_RULES_REVISION,
  ORIGINAL_TIMING_RULES_REVISION,
  ORIGINAL_DEPLOY_RULES_REVISION,
  TUNED_RULES_REVISION,
  SIMULATION_STEP_TICKS,
  TICKS_PER_SECOND,
  ZAP_MAX_SECONDS,
} from "./constants";
import { resolveBlast, resolveBlastProfile } from "./blast";
import { commandDurationTicks, moveStepDurationTicks, moveStepSize } from "./commandInterpreter";
import { resolveCover } from "./cover";
import { floorEuclideanDistance, isWithinScanCone } from "./geometry";
import { canTraverseTile, isFullSpeedTile } from "./movement";
import { headingTurnSteps, postureChangeSteps } from "./orientation";
import { createRng } from "./rng";
import type { Ruleset } from "./ruleset";
import { resolveFire } from "./firing";
import { findScanAndFireTarget } from "./scanAndFire";
import { updateSpotting, type SpottingActivity, type SpottingTeam } from "./spotting";
import { rulesFor } from "./tunedRules";
import { computeVisibility, spottedEnemyIds, visibilityTileKey } from "./visibility";
import {
  explosiveFlightTicks,
  explosiveLanding,
  insertImpact,
  scatterGrenade,
  scatterMissile,
  takeDueImpacts,
} from "./originalTiming";
import type {
  Arena,
  ArmedBomb,
  CommandTimeline,
  Heading,
  LastKnownMarker,
  MatchState,
  MovementStep,
  Posture,
  ResolutionEvent,
  RobotCommandSegment,
  RobotState,
  TeamState,
  TileCoord,
  TurnOrders,
  VisibilityState,
  WeaponDefinition,
  WeaponId,
} from "./types";

const COMMAND_KINDS: readonly RobotCommandSegment["kind"][] = [
  "deploy",
  "move",
  "set-posture",
  "set-scan-direction",
  "aim-and-fire",
  "scan-and-fire",
  "zap",
  "place-bomb",
  "self-destruct",
];
const POSTURES: readonly RobotState["posture"][] = ["upright", "ducking", "crouching"];
const HEADINGS: readonly RobotState["scanHeading"][] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export interface TurnResult {
  readonly outcome: "resolved";
  readonly nextState: MatchState;
  readonly events: readonly ResolutionEvent[];
}

export interface MalformedOrders {
  readonly outcome: "malformed-orders";
  readonly code:
    | "turn-number"
    | "duplicate-timeline"
    | "unknown-robot"
    | "illegal-command"
    | "unsupported-command";
  readonly message: string;
  readonly robotId?: string;
  readonly commandIndex?: number;
}

export type ResolveTurnResult = TurnResult | MalformedOrders;

export interface ResolveTurnInput {
  readonly state: MatchState;
  readonly orders: TurnOrders;
  readonly seed: string;
  /** Balance-lab override; omitted, the rules named by the match apply. */
  readonly rules?: Ruleset;
}

interface Actor {
  readonly robotId: string;
  readonly teamIndex: number;
  readonly rosterIndex: number;
  readonly side: number;
  readonly homeSlot: TeamState["homeSlot"];
}

interface ActiveCommand {
  readonly commandIndex: number;
  readonly command: RobotCommandSegment;
  readonly completesAt: number;
  readonly moveIndex: number;
  /**
   * Rules revision 2: the intermediate records of a stepped turn or posture
   * change; `moveIndex` counts the ones applied (re-map/commands.md §9).
   */
  readonly orientationSteps?: readonly Posture[] | readonly Heading[];
  /** Aim & Fire shoots on the command's first tick (seg6:0x4C7F dispatch). */
  readonly aimPending: boolean;
  readonly nextScanAt: number | null;
  /** Zap cooldown, program `+0x1A` (seg6:0x4005). */
  readonly nextZapAt?: number;
  /** Zap's periodic spotting refresh, program `+0x18` (seg6:0x4091). */
  readonly nextRefreshAt?: number;
  /** Revision 4: occupied-tile changes still due in the current move step. */
  readonly tileSwitches?: readonly TileSwitch[];
}

interface TileSwitch {
  readonly at: number;
  readonly to: TileCoord;
}

/**
 * Revision 4 occupied-tile switches for one move step starting at `start`
 * (seg6:0x2D59 single, seg6:0x2E04 double; `sar` floors the midpoint).
 */
const moveTileSwitches = (
  from: TileCoord,
  to: TileCoord,
  start: number,
  { movement }: Ruleset,
): TileSwitch[] =>
  Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) === 2
    ? [
        {
          at: start + movement.doubleMidpointTicks,
          to: { x: Math.floor((from.x + to.x) / 2), y: Math.floor((from.y + to.y) / 2) },
        },
        { at: start + movement.doubleSwitchTicks, to },
      ]
    : [{ at: start + movement.singleSwitchTicks, to }];

interface Cursor {
  readonly timeline: CommandTimeline;
  nextIndex: number;
  active: ActiveCommand | null;
}

type PendingDamage =
  | {
      readonly damageKind: "direct";
      readonly sourceId: string;
      readonly shotIndex: number;
      readonly targetId: string;
      readonly damage: number;
      readonly score: number;
    }
  | {
      readonly damageKind: "blast";
      readonly sourceId: string;
      readonly shotIndex: number;
      readonly targetId: string;
      readonly damage: number;
      readonly radius: number;
    }
  | {
      readonly damageKind: "zap";
      readonly sourceId: string;
      readonly targetId: string;
      readonly damage: number;
    };

/** A damage event's fields other than its target and amount. */
type DamagePayload = PendingDamage extends infer Damage
  ? Damage extends PendingDamage
    ? Omit<Damage, "targetId" | "damage">
    : never
  : never;

/** A Self Destruct blast (projectile type 3) waiting to land (seg6:0x3541). */
interface PendingSelfDestruct {
  readonly robotId: string;
  readonly at: TileCoord;
  readonly impactsAt: number;
}

/** A zap projectile (type 5) waiting to land (seg6:0x57CF). */
interface PendingZap {
  readonly shooterId: string;
  readonly side: number;
  readonly at: TileCoord;
  readonly impactsAt: number;
}

type ShotMissReason = Extract<ResolutionEvent, { readonly kind: "shot-missed" }>["reason"];

/**
 * Revision 4 projectile record (seg6:0x1A08): type, impact time, the locked
 * target robot or a tile, and the damage rolled when it was fired.
 */
type TimingProjectile =
  | {
      /** Type 4, a bullet: hit and damage were rolled at fire time (seg6:0x35D1). */
      readonly type: "bullet";
      readonly impactsAt: number;
      readonly projectileId: string;
      readonly shooterId: string;
      readonly shotIndex: number;
      readonly weapon: WeaponId;
      /** Locked target robot (`+0x0C`), or null for a shot with no robot. */
      readonly targetId: string | null;
      /** Tile aimed at when fired; the miss tile when no robot is locked. */
      readonly tile: TileCoord;
      /** Damage byte `+0x0E`; 0 is a miss. */
      readonly damage: number;
      readonly score?: number;
      readonly missReason?: ShotMissReason;
    }
  | {
      /** Type 5, a zap (seg6:0x2C9B). */
      readonly type: "zap";
      readonly impactsAt: number;
      readonly shooterId: string;
      readonly side: number;
      readonly at: TileCoord;
    }
  | {
      /** Type 1 grenade or type 2 missile: the blast is rolled when it lands (seg6:0x5629, 0x565D). */
      readonly type: "explosive";
      readonly impactsAt: number;
      readonly projectileId: string;
      readonly shooterId: string;
      readonly shotIndex: number;
      readonly weapon: "grenade-launcher" | "missile-launcher";
      readonly at: TileCoord;
    }
  | {
      /** Type 3, a Self Destruct blast (seg6:0x3541). */
      readonly type: "self-destruct";
      readonly impactsAt: number;
      readonly robotId: string;
      readonly at: TileCoord;
    };

type EventPayload = ResolutionEvent extends infer Event
  ? Event extends ResolutionEvent
    ? Omit<Event, "tick" | "seq">
    : never
  : never;

const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

const isTileCoord = (position: RobotState["position"]): position is TileCoord =>
  position !== "dock";

const tileAt = (arena: Arena, coord: TileCoord) => arena.tiles[coord.y]?.[coord.x];

const isTileCoordValue = (coord: unknown): coord is TileCoord =>
  typeof coord === "object" &&
  coord !== null &&
  "x" in coord &&
  "y" in coord &&
  typeof coord.x === "number" &&
  typeof coord.y === "number" &&
  Number.isInteger(coord.x) &&
  Number.isInteger(coord.y);

const isInBounds = (arena: Arena, coord: unknown): coord is TileCoord =>
  isTileCoordValue(coord) &&
  coord.x >= 0 &&
  coord.y >= 0 &&
  coord.x < arena.width &&
  coord.y < arena.height;

const isMovementStepValue = (step: unknown): step is MovementStep =>
  typeof step === "object" &&
  step !== null &&
  "to" in step &&
  isTileCoordValue(step.to) &&
  (!("via" in step) || step.via === undefined || isTileCoordValue(step.via));

const malformed = (
  code: MalformedOrders["code"],
  message: string,
  robotId?: string,
  commandIndex?: number,
): MalformedOrders => ({
  outcome: "malformed-orders",
  code,
  message,
  ...(robotId === undefined ? {} : { robotId }),
  ...(commandIndex === undefined ? {} : { commandIndex }),
});

const robotOwnsWeapon = (robot: RobotState, weapon: WeaponDefinition): boolean =>
  robot.definition.primaryWeapon === weapon.id ||
  (robot.definition.secondaryWeapons?.includes(weapon.id) ?? false);

const movementDestinationIsLegal = (
  arena: Arena,
  from: TileCoord,
  step: unknown,
  robot: RobotState,
): boolean => {
  if (!isMovementStepValue(step) || !isInBounds(arena, step.to)) return false;
  const stepSize = moveStepSize(from, step.to);
  if (stepSize === null) return false;
  if (stepSize === 1 && step.via !== undefined) return false;
  if (
    stepSize === 2 &&
    (step.via === undefined ||
      !isInBounds(arena, step.via) ||
      moveStepSize(from, step.via) !== 1 ||
      moveStepSize(step.via, step.to) !== 1)
  ) {
    return false;
  }
  const enteredCoords = step.via === undefined ? [step.to] : [step.via, step.to];
  const enteredTiles = enteredCoords.map((coord) => tileAt(arena, coord));
  if (enteredTiles.some((tile) => tile === undefined || !canTraverseTile(robot.posture, tile))) {
    return false;
  }
  // Original TIL movement property 2 is required for every tile entered by a
  // two-tile selector. Slow property-1 terrain must be encoded as singles.
  return (
    stepSize === 1 || enteredTiles.every((tile) => tile !== undefined && isFullSpeedTile(tile))
  );
};

export const resolveTurn = (input: ResolveTurnInput): ResolveTurnResult => {
  const { state, orders } = input;
  const rules = input.rules ?? rulesFor(state.config);
  if (orders.turnNumber !== state.turnNumber) {
    return malformed(
      "turn-number",
      `Orders for turn ${orders.turnNumber} cannot resolve state turn ${state.turnNumber}.`,
    );
  }

  const actors: Actor[] = [];
  const actorById = new Map<string, Actor>();
  const robots = new Map<string, RobotState>();
  state.teams.forEach((team, teamIndex) => {
    team.robots.forEach((robot, rosterIndex) => {
      const actor = {
        robotId: robot.id,
        teamIndex,
        rosterIndex,
        side: team.side,
        homeSlot: team.homeSlot,
      };
      actors.push(actor);
      actorById.set(robot.id, actor);
      robots.set(robot.id, {
        ...robot,
        hp: Math.max(0, Math.min(robot.definition.armor, robot.hp)),
      });
    });
  });
  // Original global Team order follows the non-compacting Team Name boxes.
  actors.sort((a, b) => a.homeSlot - b.homeSlot || a.rosterIndex - b.rosterIndex);

  const timelines = new Map<string, CommandTimeline>();
  for (const timeline of orders.timelines) {
    if (!actorById.has(timeline.robotId)) {
      return malformed("unknown-robot", `Unknown robot ${timeline.robotId}.`, timeline.robotId);
    }
    if (timelines.has(timeline.robotId)) {
      return malformed(
        "duplicate-timeline",
        `Robot ${timeline.robotId} has more than one timeline.`,
        timeline.robotId,
      );
    }
    timelines.set(timeline.robotId, timeline);
  }

  const cursors = new Map<string, Cursor>();
  for (const actor of actors) {
    cursors.set(actor.robotId, {
      timeline: timelines.get(actor.robotId) ?? { robotId: actor.robotId, segments: [] },
      nextIndex: 0,
      active: null,
    });
  }

  const revision = state.config.rulesRevision ?? 0;
  const originalRules = revision >= 2;
  /** Revision 3: formation weapons, Show Enemy Positions and 5-tick spotting steps. */
  const formationRules = revision >= ORIGINAL_FORMATIONS_RULES_REVISION;
  /** Revision 4: the original combat timing (mid-move tile switch and the rest). */
  const timingRules = revision >= ORIGINAL_TIMING_RULES_REVISION;
  /** Revision 5: a deploying robot lands on its tile when Deploy starts. */
  const deployAtStart = revision >= ORIGINAL_DEPLOY_RULES_REVISION;
  /** Revision 6: a last-known marker depends only on what its Team saw. */
  const witnessedMarkers = revision >= TUNED_RULES_REVISION;
  const showAllEnemies = formationRules && state.config.showEnemyPositions === true;
  const isStepTick = (tick: number): boolean => tick % SIMULATION_STEP_TICKS === 0;
  const rng = createRng(input.seed);
  const events: ResolutionEvent[] = [];
  let seq = 0;
  const emit = (tick: number, payload: EventPayload): void => {
    events.push({ tick, seq: seq++, ...payload } as ResolutionEvent);
  };

  /** Robots that fired on the tick being resolved (activity code 3, seg6:0x20B6). */
  const firedThisTick = new Set<string>();
  /** Zappers given activity code 2 by the periodic refresh (seg6:0x40F5). */
  const refreshedThisStep = new Set<string>();

  const findTargetAt = (shooter: Actor, target: TileCoord): string | null => {
    for (const candidate of actors) {
      if (candidate.side === shooter.side) continue;
      const robot = robots.get(candidate.robotId);
      if (
        robot &&
        robot.hp > 0 &&
        isTileCoord(robot.position) &&
        sameTile(robot.position, target)
      ) {
        return robot.id;
      }
    }
    return null;
  };

  /** Armed Time Bombs, in placement order (item slots 12..15, seg28:0x0D13). */
  let armedBombs: ArmedBomb[] = [...(state.armedBombs ?? [])];
  const pendingZaps: PendingZap[] = [];
  const pendingSelfDestructs: PendingSelfDestruct[] = [];
  /** Revision 4: the projectile queue `ctx+2`, sorted by impact time (seg6:0x1AD3). */
  const timingQueue: TimingProjectile[] = [];
  /** Revision 4 movie end, `ctx+0x0A` (seg6:0x4790); set when the movie starts. */
  let movieEnd = 0;
  /** seg6:0x6330: a late impact pushes the movie end out by another 150 ticks. */
  const extendMovie = (tick: number): void => {
    if (movieEnd - tick <= MOVIE_TAIL_TICKS) movieEnd += MOVIE_TAIL_TICKS;
  };
  /**
   * seg21:0x076C enables Self Destruct only while a Team has exactly one robot
   * whose damage has not reached its armor; judged from the planned position.
   */
  const lastStandingTeams = new Set(
    state.teams
      .filter((team) => team.robots.filter((robot) => robot.hp > 0).length === 1)
      .map((team) => team.id),
  );

  /**
   * Place Bomb (seg6:0x2B08 → seg28:0x0D13): arms the carried bomb on the
   * robot's tile to go off `fuse × 60 + 60` ticks after the command starts.
   */
  const placeBomb = (
    robot: RobotState,
    at: TileCoord,
    commandIndex: number,
    tick: number,
    fuseSeconds: number,
  ): void => {
    const bombId = `${state.turnNumber}:${robot.id}:${commandIndex}`;
    const detonatesAt = tick + fuseSeconds * TICKS_PER_SECOND + rules.timeBomb.placeTicks;
    robots.set(robot.id, { ...robot, timeBombs: (robot.timeBombs ?? 0) - 1 });
    armedBombs.push({ id: bombId, ownerId: robot.id, teamId: robot.teamId, at, detonatesAt });
    emit(tick, { kind: "bomb-placed", robotId: robot.id, bombId, at, detonatesAt });
  };

  const startCommand = (actor: Actor, tick: number): MalformedOrders | null => {
    const robot = robots.get(actor.robotId);
    const cursor = cursors.get(actor.robotId);
    if (!robot || !cursor || robot.hp <= 0 || cursor.active || tick >= turnDuration) return null;
    const command = cursor.timeline.segments[cursor.nextIndex];
    if (!command) return null;
    const commandIndex = cursor.nextIndex;

    if (
      !COMMAND_KINDS.includes(command.kind) ||
      ((command.kind === "zap" ||
        command.kind === "place-bomb" ||
        command.kind === "self-destruct") &&
        !formationRules)
    ) {
      return malformed(
        "unsupported-command",
        `Unknown command kind ${String(command.kind)}.`,
        robot.id,
        commandIndex,
      );
    }

    if (robot.position === "dock" && command.kind !== "deploy") {
      return malformed(
        "illegal-command",
        "A docked robot must deploy before executing other commands.",
        robot.id,
        commandIndex,
      );
    }
    if (robot.position !== "dock" && command.kind === "deploy") {
      return malformed(
        "illegal-command",
        "Only a docked robot can deploy.",
        robot.id,
        commandIndex,
      );
    }

    let completesAt: number;
    let aimPending = false;
    let nextScanAt: number | null = null;
    let orientationSteps: readonly Posture[] | readonly Heading[] | undefined;
    let nextZapAt: number | undefined;
    let tileSwitches: TileSwitch[] | undefined;
    if (command.kind === "zap") {
      if (state.config.zapArmed !== true) {
        return malformed(
          "illegal-command",
          "Zap is not armed in this formation.",
          robot.id,
          commandIndex,
        );
      }
      if (
        !Number.isInteger(command.seconds) ||
        command.seconds < 1 ||
        command.seconds > ZAP_MAX_SECONDS
      ) {
        return malformed(
          "illegal-command",
          "Zap duration must be 1-40 seconds.",
          robot.id,
          commandIndex,
        );
      }
      completesAt = tick + command.seconds * TICKS_PER_SECOND;
      nextZapAt = tick;
    } else if (command.kind === "place-bomb") {
      if (
        !Number.isInteger(command.fuseSeconds) ||
        command.fuseSeconds < 0 ||
        command.fuseSeconds > BOMB_MAX_FUSE_SECONDS
      ) {
        return malformed(
          "illegal-command",
          "Bomb fuse must be 0-40 seconds.",
          robot.id,
          commandIndex,
        );
      }
      if ((robot.timeBombs ?? 0) <= 0 || !isTileCoord(robot.position)) {
        return malformed(
          "illegal-command",
          "Only a robot carrying a Time Bomb can place one.",
          robot.id,
          commandIndex,
        );
      }
      completesAt = tick + rules.timeBomb.placeTicks;
    } else if (command.kind === "self-destruct") {
      if (!isTileCoord(robot.position) || !lastStandingTeams.has(robot.teamId)) {
        return malformed(
          "illegal-command",
          "Only a Team's last robot can self-destruct.",
          robot.id,
          commandIndex,
        );
      }
      completesAt = tick + rules.selfDestruct.commandTicks;
    } else if (command.kind === "move") {
      if (
        !Array.isArray(command.path) ||
        command.path.length === 0 ||
        !POSTURES.includes(command.posture) ||
        command.posture !== robot.posture ||
        !isTileCoord(robot.position)
      ) {
        return malformed(
          "illegal-command",
          "A move requires a non-empty path matching the robot's active posture.",
          robot.id,
          commandIndex,
        );
      }
      const first = command.path[0];
      if (!first || !movementDestinationIsLegal(state.arena, robot.position, first, robot)) {
        return malformed(
          "illegal-command",
          "Move path contains an out-of-bounds, non-adjacent, or untraversable step.",
          robot.id,
          commandIndex,
        );
      }
      const duration = moveStepDurationTicks(robot.position, first.to, rules);
      if (duration === null) {
        return malformed("illegal-command", "Move step size is invalid.", robot.id, commandIndex);
      }
      completesAt = tick + duration;
      if (timingRules) tileSwitches = moveTileSwitches(robot.position, first.to, tick, rules);
    } else if (command.kind === "deploy") {
      const home = state.arena.homeAreas[actor.homeSlot];
      if (
        !isInBounds(state.arena, command.to) ||
        !home?.tiles.some((tile) => sameTile(tile, command.to))
      ) {
        return malformed(
          "illegal-command",
          "Deploy destination must be inside the team's home area.",
          robot.id,
          commandIndex,
        );
      }
      // Home rectangles are derived from arena size and can contain Walls and
      // Crevices; the planner already refuses those, so the authority must too.
      const destinationTile = tileAt(state.arena, command.to);
      if (destinationTile === undefined || !canTraverseTile(robot.posture, destinationTile)) {
        return malformed(
          "illegal-command",
          "Deploy destination must be traversable terrain.",
          robot.id,
          commandIndex,
        );
      }
      completesAt = tick + (commandDurationTicks(command, robot, undefined, false, rules) ?? 0);
      if (deployAtStart) {
        // seg6:0x2ECF places the robot once, at dispatch; the record then runs out its cost.
        robots.set(robot.id, { ...robot, position: command.to });
        emit(tick, { kind: "deployed", robotId: robot.id, to: command.to });
      }
    } else if (command.kind === "set-posture") {
      if (!POSTURES.includes(command.posture)) {
        return malformed("illegal-command", "Posture value is invalid.", robot.id, commandIndex);
      }
      const duration = commandDurationTicks(command, robot, undefined, false, rules);
      if (duration === null) {
        return malformed(
          "illegal-command",
          "Posture command duration is invalid.",
          robot.id,
          commandIndex,
        );
      }
      if (duration === 0) {
        cursor.nextIndex += 1;
        return null;
      }
      if (originalRules) {
        orientationSteps = postureChangeSteps(robot.posture, command.posture);
        completesAt = tick + rules.movement.postureTicks;
      } else {
        completesAt = tick + duration;
      }
    } else if (command.kind === "set-scan-direction") {
      if (!HEADINGS.includes(command.heading)) {
        return malformed("illegal-command", "Scan heading is invalid.", robot.id, commandIndex);
      }
      const duration = commandDurationTicks(command, robot, undefined, false, rules);
      if (duration === null) {
        return malformed(
          "illegal-command",
          "Scan command duration is invalid.",
          robot.id,
          commandIndex,
        );
      }
      if (duration === 0) {
        cursor.nextIndex += 1;
        return null;
      }
      if (originalRules) {
        orientationSteps = headingTurnSteps(robot.scanHeading, command.heading);
        completesAt = tick + rules.movement.scanTurnTicks;
      } else {
        completesAt = tick + duration;
      }
    } else if (command.kind === "scan-and-fire") {
      const weapon = (rules.weapons as Partial<Record<string, WeaponDefinition>>)[command.weapon];
      if (!weapon || !robotOwnsWeapon(robot, weapon) || (!weapon.damageRoll && !weapon.blast)) {
        return malformed(
          "unsupported-command",
          "Scan & Fire requires an owned, supported weapon.",
          robot.id,
          commandIndex,
        );
      }
      if (
        !Number.isInteger(command.maxDistance) ||
        command.maxDistance < 1 ||
        command.maxDistance > weapon.maxRange ||
        !Number.isInteger(command.seconds) ||
        command.seconds < 1 ||
        command.seconds > 40
      ) {
        return malformed(
          "illegal-command",
          "Scan & Fire distance must be within weapon range and duration must be 1-40 seconds.",
          robot.id,
          commandIndex,
        );
      }
      const ammo = robot.ammo[weapon.id];
      if (ammo === undefined || (ammo !== "unlimited" && (!Number.isInteger(ammo) || ammo <= 0))) {
        return malformed(
          "illegal-command",
          "Scan & Fire requires available ammo.",
          robot.id,
          commandIndex,
        );
      }
      completesAt = tick + command.seconds * TICKS_PER_SECOND;
      nextScanAt = tick;
    } else {
      if (!isInBounds(state.arena, command.target)) {
        return malformed(
          "illegal-command",
          "Aim target is outside the arena.",
          robot.id,
          commandIndex,
        );
      }
      if (typeof command.repeat !== "boolean") {
        return malformed(
          "illegal-command",
          "Aim & Fire repeat must be a boolean.",
          robot.id,
          commandIndex,
        );
      }
      const weapon = (rules.weapons as Partial<Record<string, WeaponDefinition>>)[command.weapon];
      if (!weapon || !robotOwnsWeapon(robot, weapon) || (!weapon.damageRoll && !weapon.blast)) {
        return malformed(
          "unsupported-command",
          "Aim & Fire requires an owned, supported weapon.",
          robot.id,
          commandIndex,
        );
      }
      const ammo = robot.ammo[weapon.id];
      if (ammo === undefined || (ammo !== "unlimited" && (!Number.isInteger(ammo) || ammo <= 0))) {
        return malformed(
          "illegal-command",
          "Aim & Fire requires available ammo.",
          robot.id,
          commandIndex,
        );
      }
      completesAt =
        tick +
        (commandDurationTicks(command, robot, weapon.firingIntervalTicks, false, rules) ?? 0);
      aimPending = true;
    }

    cursor.active = {
      commandIndex,
      command,
      completesAt,
      moveIndex: 0,
      ...(orientationSteps === undefined ? {} : { orientationSteps }),
      aimPending,
      nextScanAt,
      ...(nextZapAt === undefined ? {} : { nextZapAt, nextRefreshAt: nextZapAt }),
      ...(tileSwitches === undefined ? {} : { tileSwitches }),
    };
    emit(tick, {
      kind: "command-start",
      robotId: robot.id,
      commandIndex,
      commandKind: command.kind,
    });
    if (command.kind === "place-bomb" && isTileCoord(robot.position)) {
      placeBomb(robot, robot.position, commandIndex, tick, command.fuseSeconds);
    }
    if (command.kind === "self-destruct" && isTileCoord(robot.position)) {
      const blast = {
        robotId: robot.id,
        at: robot.position,
        impactsAt: tick + rules.selfDestruct.impactTicks,
      };
      // Revision 4 queues it with every other projectile (seg6:0x3541 → 0x1AD3).
      if (timingRules) {
        insertImpact(timingQueue, { type: "self-destruct", ...blast });
        extendMovie(blast.impactsAt);
      } else {
        pendingSelfDestructs.push(blast);
      }
    }
    return null;
  };

  const startAvailableCommand = (actor: Actor, tick: number): MalformedOrders | null => {
    const cursor = cursors.get(actor.robotId);
    while (cursor && !cursor.active) {
      const previousIndex = cursor.nextIndex;
      const error = startCommand(actor, tick);
      if (error || cursor.active || cursor.nextIndex === previousIndex) return error;
    }
    return null;
  };

  const resolveFiringAction = (input: {
    readonly actor: Actor;
    readonly commandIndex: number;
    readonly tick: number;
    readonly weapon: WeaponDefinition;
    readonly targetTile: TileCoord;
    readonly target?: RobotState & { readonly position: TileCoord };
    readonly fireMode: "aim" | "scan";
    readonly scanStrength?: number;
    readonly scanMaxDistance?: number;
    readonly pendingDamage: PendingDamage[];
  }): number | "unlimited" => {
    const shooter = robots.get(input.actor.robotId);
    if (!shooter || shooter.hp <= 0 || !isTileCoord(shooter.position)) {
      return input.weapon.startingAmmo;
    }
    firedThisTick.add(shooter.id);
    emit(input.tick, {
      kind: "fired",
      shooterId: shooter.id,
      commandIndex: input.commandIndex,
      weapon: input.weapon.id,
      target: input.targetTile,
      fireMode: input.fireMode,
    });

    let updatedShooter = shooter;
    const currentAmmo = shooter.ammo[input.weapon.id];
    if (currentAmmo !== "unlimited") {
      updatedShooter = {
        ...updatedShooter,
        ammo: { ...updatedShooter.ammo, [input.weapon.id]: Math.max(0, currentAmmo - 1) },
      };
    }

    for (let shotIndex = 0; shotIndex < input.weapon.bulletsPerClick; shotIndex += 1) {
      const projectileId = `${state.turnNumber}:${shooter.id}:${input.commandIndex}:${input.tick}:${shotIndex}`;
      emit(input.tick, {
        kind: "projectile-launched",
        projectileId,
        shooterId: shooter.id,
        shotIndex,
        weapon: input.weapon.id,
        from: shooter.position,
        target: input.targetTile,
      });

      if (input.weapon.blast) {
        const distance = floorEuclideanDistance(shooter.position, input.targetTile);
        const trajectoryFailure =
          distance > input.weapon.maxRange
            ? "out-of-range"
            : !isWithinScanCone(shooter.position, shooter.scanHeading, input.targetTile)
              ? "angle-blocked"
              : resolveCover({
                    from: shooter.position,
                    to: input.targetTile,
                    targetPosture: "upright",
                    arenaTileAt: (coord) => tileAt(state.arena, coord),
                    rules,
                  }).outcome === "blocked"
                ? "sight-blocked"
                : null;
        if (trajectoryFailure) {
          emit(input.tick, {
            kind: "projectile-impacted",
            projectileId,
            weapon: input.weapon.id,
            target: input.targetTile,
            outcome: "miss",
          });
          emit(input.tick, {
            kind: "shot-missed",
            shooterId: shooter.id,
            shotIndex,
            target: input.targetTile,
            reason: trajectoryFailure,
          });
          continue;
        }
        const potentialTargets = actors.flatMap((candidate) => {
          const robot = robots.get(candidate.robotId);
          if (!robot || robot.hp <= 0 || !isTileCoord(robot.position)) return [];
          const cover = resolveCover({
            from: input.targetTile,
            to: robot.position,
            targetPosture: robot.posture,
            arenaTileAt: (coord) => tileAt(state.arena, coord),
            rules,
          });
          if (cover.outcome === "blocked") return [];
          return [{ robotId: robot.id, tile: robot.position, coverClass: cover.coverClass }];
        });
        const blastRolls = resolveBlast({
          impact: input.targetTile,
          weapon: input.weapon,
          potentialTargets,
          rng,
          rules,
        });
        for (const roll of blastRolls) {
          input.pendingDamage.push({
            damageKind: "blast",
            sourceId: shooter.id,
            shotIndex,
            targetId: roll.robotId,
            damage: roll.damage,
            radius: roll.radius,
          });
        }
        emit(input.tick, {
          kind: "projectile-impacted",
          projectileId,
          weapon: input.weapon.id,
          target: input.targetTile,
          outcome: "blast",
        });
        continue;
      }

      if (!input.target || input.target.hp <= 0) {
        emit(input.tick, {
          kind: "projectile-impacted",
          projectileId,
          weapon: input.weapon.id,
          target: input.targetTile,
          outcome: "miss",
        });
        emit(input.tick, {
          kind: "shot-missed",
          shooterId: shooter.id,
          shotIndex,
          target: input.targetTile,
          reason: "no-target",
        });
        continue;
      }

      const result = resolveFire({
        shooterTile: shooter.position,
        shooterHeading: shooter.scanHeading,
        shooterAccuracy: shooter.definition.accuracy,
        targetTile: input.target.position,
        targetPosture: input.target.posture,
        weapon: input.weapon,
        arenaTileAt: (coord) => tileAt(state.arena, coord),
        rules,
        rng,
        // The original stores the stagger count on the program object and
        // clears it at every command dispatch (seg6:0x4CDA) before any fire
        // handler reads it, so it never halves a shot (RE §15).
        damageStaggered: false,
        fireMode: input.fireMode,
        ...(input.scanStrength === undefined ? {} : { scanStrength: input.scanStrength }),
        ...(input.scanMaxDistance === undefined ? {} : { scanMaxDistance: input.scanMaxDistance }),
      });
      if (result.outcome === "hit") {
        input.pendingDamage.push({
          damageKind: "direct",
          sourceId: shooter.id,
          shotIndex,
          targetId: input.target.id,
          damage: result.damage,
          score: result.score,
        });
        emit(input.tick, {
          kind: "projectile-impacted",
          projectileId,
          weapon: input.weapon.id,
          target: input.targetTile,
          outcome: "hit",
        });
      } else {
        const reason = result.outcome === "miss" ? "hit-roll" : result.outcome;
        emit(input.tick, {
          kind: "projectile-impacted",
          projectileId,
          weapon: input.weapon.id,
          target: input.targetTile,
          outcome: "miss",
        });
        emit(input.tick, {
          kind: "shot-missed",
          shooterId: shooter.id,
          shotIndex,
          target: input.targetTile,
          reason,
          ...(result.outcome === "miss" ? { score: result.score } : {}),
        });
      }
    }

    if (shooter.damageStaggerActionsRemaining > 0) {
      updatedShooter = {
        ...updatedShooter,
        damageStaggerActionsRemaining: shooter.damageStaggerActionsRemaining - 1,
      };
    }
    robots.set(shooter.id, updatedShooter);
    return updatedShooter.ammo[input.weapon.id];
  };

  /**
   * Aim & Fire shoots on the first tick of its command, then the selector's
   * duration elapses (seg6:0x49F8..0x4AE2 → 0x4C7F → 0x1DCE). The shot
   * resolves against whichever enemy robot occupies the aimed tile at that
   * moment (seg18:0x03C0); with none there, the shot is wasted.
   */
  const resolveAimStarts = (tick: number, pendingDamage: PendingDamage[]): void => {
    for (const actor of actors) {
      const cursor = cursors.get(actor.robotId);
      const active = cursor?.active;
      if (!cursor || !active || !active.aimPending || active.command.kind !== "aim-and-fire") {
        continue;
      }
      cursor.active = { ...active, aimPending: false };
      const command = active.command;
      const targetId = findTargetAt(actor, command.target);
      const targetRobot = targetId ? robots.get(targetId) : undefined;
      const target =
        targetRobot && isTileCoord(targetRobot.position)
          ? { ...targetRobot, position: targetRobot.position }
          : undefined;
      resolveFiringAction({
        actor,
        commandIndex: active.commandIndex,
        tick,
        weapon: rules.weapons[command.weapon],
        targetTile: command.target,
        ...(target === undefined ? {} : { target }),
        fireMode: "aim",
        pendingDamage,
      });
    }
  };

  const resolveScanOpportunities = (tick: number, pendingDamage: PendingDamage[]): void => {
    for (const actor of actors) {
      const cursor = cursors.get(actor.robotId);
      const active = cursor?.active;
      if (
        !cursor ||
        !active ||
        active.command.kind !== "scan-and-fire" ||
        active.nextScanAt === null ||
        tick < active.nextScanAt ||
        tick >= active.completesAt
      ) {
        continue;
      }
      const shooter = robots.get(actor.robotId);
      if (!shooter || shooter.hp <= 0 || !isTileCoord(shooter.position)) continue;
      const weapon = rules.weapons[active.command.weapon];
      const acquired = findScanAndFireTarget({
        arena: state.arena,
        shooter: { ...shooter, position: shooter.position },
        shooterSide: actor.side,
        candidates: actors.flatMap((candidate) => {
          const robot = robots.get(candidate.robotId);
          return robot ? [{ side: candidate.side, robot }] : [];
        }),
        maxDistance: Math.min(active.command.maxDistance, weapon.maxRange),
        rules,
      });
      // Missile Scan & Fire holds fire while its best target is too close.
      if (
        !acquired ||
        (weapon.id === "missile-launcher" &&
          acquired.distance < rules.scanFire.explosiveMinDistance)
      ) {
        cursor.active = { ...active, nextScanAt: tick + 1 };
        continue;
      }
      emit(tick, {
        kind: "scan-target-acquired",
        shooterId: shooter.id,
        targetId: acquired.robot.id,
        distance: acquired.distance,
      });
      const remainingAmmo = resolveFiringAction({
        actor,
        commandIndex: active.commandIndex,
        tick,
        weapon,
        targetTile: acquired.robot.position,
        target: acquired.robot,
        fireMode: "scan",
        scanStrength: acquired.scanStrength,
        scanMaxDistance: active.command.maxDistance,
        pendingDamage,
      });
      if (remainingAmmo === 0) {
        cursor.nextIndex += 1;
        cursor.active = null;
      } else {
        cursor.active = {
          ...active,
          nextScanAt: tick + weapon.scanFiringIntervalTicks,
        };
      }
    }
  };

  /**
   * Zap (seg6:0x2BD9): on each simulation step while the command lasts and the
   * cooldown has passed, a live enemy-Side robot on the zapper's own tile
   * (seg18:0x05F3) triggers a type 5 projectile that lands 5 ticks later.
   */
  const resolveZapChecks = (tick: number): void => {
    if (!isStepTick(tick)) return;
    for (const actor of actors) {
      const cursor = cursors.get(actor.robotId);
      const active = cursor?.active;
      if (
        !cursor ||
        !active ||
        active.command.kind !== "zap" ||
        active.nextZapAt === undefined ||
        tick < active.nextZapAt ||
        tick >= active.completesAt
      ) {
        continue;
      }
      const zapper = robots.get(actor.robotId);
      if (!zapper || zapper.hp <= 0 || !isTileCoord(zapper.position)) continue;
      // seg6:0x4091: every 30 + 5·(rand & 15) ticks the zapper counts as active
      // (activity 2) for the spotting pass.
      if (tick >= (active.nextRefreshAt ?? tick)) {
        refreshedThisStep.add(zapper.id);
        cursor.active = {
          ...active,
          nextRefreshAt:
            tick +
            rules.spotting.refreshBaseTicks +
            SIMULATION_STEP_TICKS * (rng.nextUint32() & rules.spotting.refreshMask),
        };
      }
      if (findTargetAt(actor, zapper.position) === null) continue;
      pendingZaps.push({
        shooterId: zapper.id,
        side: actor.side,
        at: zapper.position,
        impactsAt: tick + rules.zap.impactTicks,
      });
      firedThisTick.add(zapper.id);
      emit(tick, { kind: "zapped", shooterId: zapper.id, at: zapper.position });
      cursor.active = { ...cursor.active!, nextZapAt: tick + rules.zap.cooldownTicks };
    }
  };

  /**
   * Zap impact (seg6:0x57CF → seg6:0x602B): every live enemy-Side robot on the
   * tile takes 60 + (rand & 63) with no cover or posture cut.
   */
  const resolveZapImpacts = (tick: number, pendingDamage: PendingDamage[]): void => {
    for (let index = 0; index < pendingZaps.length;) {
      const zap = pendingZaps[index]!;
      if (zap.impactsAt > tick) {
        index += 1;
        continue;
      }
      pendingZaps.splice(index, 1);
      for (const candidate of actors) {
        if (candidate.side === zap.side) continue;
        const robot = robots.get(candidate.robotId);
        if (!robot || robot.hp <= 0 || !isTileCoord(robot.position)) continue;
        if (!sameTile(robot.position, zap.at)) continue;
        pendingDamage.push({
          damageKind: "zap",
          sourceId: zap.shooterId,
          targetId: robot.id,
          damage: rules.zap.damageRoll.base + (rng.nextUint32() & rules.zap.damageRoll.mask),
        });
      }
    }
  };

  /** Category 2 blast (seg6:0x5D73) shared by Time Bomb and Self Destruct; hits every Side. */
  const resolveCategoryTwoBlast = (
    at: TileCoord,
    sourceId: string,
    pendingDamage: PendingDamage[],
  ): void => {
    const potentialTargets = actors.flatMap((candidate) => {
      const robot = robots.get(candidate.robotId);
      if (!robot || robot.hp <= 0 || !isTileCoord(robot.position)) return [];
      const cover = resolveCover({
        from: at,
        to: robot.position,
        targetPosture: robot.posture,
        arenaTileAt: (coord) => tileAt(state.arena, coord),
        rules,
      });
      if (cover.outcome === "blocked") return [];
      return [{ robotId: robot.id, tile: robot.position, coverClass: cover.coverClass }];
    });
    for (const roll of resolveBlastProfile({
      impact: at,
      blast: rules.timeBomb.blast,
      potentialTargets,
      rng,
      rules,
    })) {
      pendingDamage.push({
        damageKind: "blast",
        sourceId,
        shotIndex: 0,
        targetId: roll.robotId,
        damage: roll.damage,
        radius: roll.radius,
      });
    }
  };

  /**
   * Self Destruct impact (seg6:0x3541 → seg6:0x5675): the type-3 projectile
   * lands on the robot's tile 10 ticks after the command starts.
   */
  const resolveSelfDestructs = (tick: number, pendingDamage: PendingDamage[]): void => {
    for (let index = 0; index < pendingSelfDestructs.length;) {
      const blast = pendingSelfDestructs[index]!;
      if (blast.impactsAt > tick) {
        index += 1;
        continue;
      }
      pendingSelfDestructs.splice(index, 1);
      emit(tick, { kind: "self-destructed", robotId: blast.robotId, at: blast.at });
      resolveCategoryTwoBlast(blast.at, blast.robotId, pendingDamage);
    }
  };

  /**
   * Time Bomb detonation scan (seg6:0x542E): a bomb whose time has come and is
   * still before turn end explodes through the shared blast loop, category 2,
   * hitting every Side; the carrier is credited (seg6:0x5D34).
   */
  const resolveBombDetonations = (tick: number, pendingDamage: PendingDamage[]): void => {
    if (!isStepTick(tick)) return;
    const remaining: ArmedBomb[] = [];
    for (const bomb of armedBombs) {
      if (bomb.detonatesAt > tick || bomb.detonatesAt >= turnDuration) {
        remaining.push(bomb);
        continue;
      }
      emit(tick, { kind: "bomb-exploded", bombId: bomb.id, ownerId: bomb.ownerId, at: bomb.at });
      resolveCategoryTwoBlast(bomb.at, bomb.ownerId, pendingDamage);
    }
    armedBombs = remaining;
  };

  const applyPendingDamageAndDeaths = (tick: number, pendingDamage: PendingDamage[]): void => {
    const damagedIds = new Set<string>();
    for (const damage of pendingDamage) {
      const target = robots.get(damage.targetId);
      if (!target) continue;
      robots.set(target.id, {
        ...target,
        hp: Math.max(0, target.hp - damage.damage),
        damageStaggerActionsRemaining: (rng.nextUint32() & 3) + 1,
      });
      damagedIds.add(target.id);
      emit(tick, { kind: "damaged", ...damage });
    }

    for (const actor of actors) {
      if (!damagedIds.has(actor.robotId)) continue;
      const robot = robots.get(actor.robotId);
      if (!robot || robot.hp > 0) continue;
      robots.set(robot.id, { ...robot, hp: 0, position: "dock" });
      emit(tick, { kind: "destroyed", robotId: robot.id });
      const cursor = cursors.get(robot.id);
      if (cursor) {
        const abortedIndex = cursor.active?.commandIndex ?? cursor.nextIndex;
        if (cursor.active || cursor.timeline.segments[abortedIndex]) {
          emit(tick, {
            kind: "command-aborted",
            robotId: robot.id,
            commandIndex: abortedIndex,
            reason: "destroyed",
          });
        }
        cursor.active = null;
        cursor.nextIndex = cursor.timeline.segments.length;
      }
    }
  };

  const latestVisibility = new Map<string, VisibilityState>();
  const lastSeenByTeam = new Map<string, Map<string, TileCoord>>();
  /** Enemies each Team had in sight when their armor ran out. */
  const seenDestroyed = new Map<string, Set<string>>(
    state.teams.map((team) => [team.id, new Set()]),
  );

  const snapshotState = (): MatchState => ({
    ...state,
    teams: state.teams.map((team) => ({
      ...team,
      robots: team.robots.map((robot) => robots.get(robot.id) ?? robot),
    })),
  });

  const latestEnemies = new Map<string, ReadonlySet<string>>();

  const applyVisibleEnemies = (tick: number, teamId: string, next: ReadonlySet<string>): void => {
    const previous = latestEnemies.get(teamId);
    const lastSeen = lastSeenByTeam.get(teamId) ?? new Map<string, TileCoord>();
    for (const enemyId of next) {
      const enemy = robots.get(enemyId);
      if (!enemy || !isTileCoord(enemy.position)) continue;
      lastSeen.set(enemyId, enemy.position);
      if (!previous?.has(enemyId)) {
        emit(tick, { kind: "enemy-spotted", teamId, enemyId, at: enemy.position });
      }
    }
    if (previous) {
      for (const enemyId of previous) {
        if (next.has(enemyId)) continue;
        // Still in sight at the last pass, so the Team was shown the fatal hit.
        if ((robots.get(enemyId)?.hp ?? 0) <= 0) seenDestroyed.get(teamId)?.add(enemyId);
        const lastSeenAt = lastSeen.get(enemyId);
        if (lastSeenAt) emit(tick, { kind: "enemy-lost", teamId, enemyId, lastSeenAt });
      }
    }
    lastSeenByTeam.set(teamId, lastSeen);
    latestEnemies.set(teamId, next);
  };

  const updateVisibility = (tick: number): void => {
    // Rules revision 2 changes visibility only in the per-tick spotting pass.
    if (originalRules) return;
    const snapshot = snapshotState();
    for (const team of state.teams) {
      const next = computeVisibility(snapshot, team.id);
      applyVisibleEnemies(tick, team.id, next.visibleEnemies);
      latestVisibility.set(team.id, next);
    }
  };

  /** Carried spotting masks (seg95:0x0A51 restores them at turn start). */
  let spotted = new Map<string, Set<string>>(
    state.teams.map((team) => [team.id, new Set(spottedEnemyIds(state, team.id))]),
  );

  /** Show Enemy Positions: every robot on another Side (seg5:0x082F sets the mask to 0x0F). */
  const allEnemiesOf = (team: TeamState): Set<string> =>
    new Set(
      state.teams
        .filter((other) => other.side !== team.side)
        .flatMap((other) => other.robots.map((robot) => robot.id)),
    );

  /** Enemies a Team sees: spotted, alive and on the arena. */
  const liveSpotted = (teamId: string): Set<string> =>
    new Set(
      [...(spotted.get(teamId) ?? [])].filter((id) => {
        const robot = robots.get(id);
        return robot !== undefined && robot.hp > 0 && isTileCoord(robot.position);
      }),
    );

  /**
   * One per-tick spotting pass (seg6:0x5898). `dueKinds` holds the commands that
   * completed this tick, which were in effect for it alongside any active one.
   */
  const runSpotting = (
    tick: number,
    turnStart: boolean,
    dueKinds: ReadonlyMap<string, RobotCommandSegment["kind"]>,
    /** Revision 4: the flags written during the step, in place of the per-command table. */
    stepFlags?: {
      readonly moved: ReadonlySet<string>;
      readonly activity: ReadonlyMap<string, SpottingActivity>;
    },
  ): void => {
    const teams: SpottingTeam[] = state.teams.map((team) => {
      let dirty = turnStart;
      const live: SpottingTeam["robots"][number][] = [];
      for (const { id } of team.robots) {
        const robot = robots.get(id);
        const kinds = [dueKinds.get(id), cursors.get(id)?.active?.command.kind].filter(
          (kind): kind is RobotCommandSegment["kind"] => kind !== undefined,
        );
        // Per-tick table seg6:0x4F34: moves and deploys set the moved flag;
        // every command except Scan & Fire and Zap sets activity 1; Zap's
        // refresh sets 2 (seg6:0x40F5) and firing or zapping sets 3.
        const moved = stepFlags
          ? turnStart || stepFlags.moved.has(id)
          : turnStart || kinds.some((kind) => kind === "move" || kind === "deploy");
        const activity: SpottingActivity = stepFlags
          ? (stepFlags.activity.get(id) ?? 0)
          : firedThisTick.has(id)
            ? 3
            : kinds.some((kind) => kind !== "scan-and-fire" && kind !== "zap")
              ? 1
              : refreshedThisStep.has(id)
                ? 2
                : 0;
        if (moved || activity !== 0) dirty = true;
        // Revision 4: the pair routine (seg96:0x0484) does not check seg21:0x0AB1,
        // so a destroyed robot takes part until it leaves the map.
        if (robot && (stepFlags !== undefined || robot.hp > 0) && isTileCoord(robot.position)) {
          live.push({ robot: { ...robot, position: robot.position }, moved, activity });
        }
      }
      return {
        id: team.id,
        side: team.side,
        robotIds: team.robots.map((robot) => robot.id),
        robots: live,
        dirty,
      };
    });
    if (stepFlags) {
      // Revision 4: with Show Enemy Positions every mask bit is set, but the
      // pass still runs and rolls before the mask is set again (inferred).
      const everyone = new Map(state.teams.map((team) => [team.id, allEnemiesOf(team)]));
      const rolled = updateSpotting({
        arena: state.arena,
        teams,
        spotted: showAllEnemies ? everyone : spotted,
        rollByte: () => rng.nextUint32() & 0xff,
        rules,
        recordSight: (firstId, secondId, sight) => {
          sightCache.set(`${firstId}|${secondId}`, sight);
          sightCache.set(`${secondId}|${firstId}`, sight);
        },
      });
      spotted = showAllEnemies ? everyone : rolled;
    } else {
      spotted = showAllEnemies
        ? new Map(state.teams.map((team) => [team.id, allEnemiesOf(team)]))
        : updateSpotting({
            arena: state.arena,
            teams,
            spotted,
            rollByte: () => rng.nextUint32() & 0xff,
            rules,
          });
    }
    for (const team of state.teams) applyVisibleEnemies(tick, team.id, liveSpotted(team.id));
    firedThisTick.clear();
    refreshedThisStep.clear();
  };

  const finishActive = (cursor: Cursor): void => {
    const active = cursor.active;
    if (!active) return;
    if (active.command.kind !== "aim-and-fire" || !active.command.repeat) cursor.nextIndex += 1;
    cursor.active = null;
  };

  // ──────────────────────────────────────────────────────────────────────
  // Rules revision 4: the original movie loop (seg6:0x47DE..0x4853). Every
  // 5-tick step dispatches each robot in global order (seg6:0x4892), then
  // checks Time Bombs (seg6:0x50D3), then lands due projectiles
  // (seg6:0x556F), then runs the spotting pass (seg6:0x5898).

  /**
   * Program object fields that outlive a command within the turn: the shared
   * fire and zap cooldown `+1A` and the Scan & Fire shot counter `+1C`. Both
   * start at 0 each turn (seg12:0x0000, seg88:0x03CD).
   */
  interface TimingProgram {
    cooldownUntil: number;
    scanShots: number;
    /** Refresh timer `+18` (seg6:0x4091). */
    refreshAt: number;
    /** The tick the program reached its terminator, or null while orders remain. */
    idleSince: number | null;
  }
  const timingPrograms = new Map<string, TimingProgram>();
  const timingProgramOf = (robotId: string): TimingProgram => {
    let program = timingPrograms.get(robotId);
    if (!program) {
      program = { cooldownUntil: 0, scanShots: 0, refreshAt: 0, idleSince: null };
      timingPrograms.set(robotId, program);
    }
    return program;
  };

  /**
   * Step flags for the spotting pass: the activity code (seg96:0x0366, last
   * write wins) and the moved flag (seg96:0x0324). Cleared after each pass
   * (seg96:0x02C5).
   */
  const timingActivity = new Map<string, SpottingActivity>();
  const timingMoved = new Set<string>();

  /**
   * Pair sight cache `ctx+0x1B0`, zeroed when the movie starts
   * (seg39:0x0354) and written by the spotting pass. Scan & Fire reads it
   * during dispatch, so it holds the sight as of the previous step's pass.
   */
  const sightCache = new Map<string, number>();

  /**
   * Periodic refresh, seg6:0x4091: before turn length and once the timer is
   * due, redraw it 30 + 5·(r&15) ticks ahead and set activity 2.
   */
  const refreshTiming = (robotId: string, tick: number): void => {
    const program = timingProgramOf(robotId);
    if (tick >= turnDuration || tick < program.refreshAt) return;
    program.refreshAt =
      tick +
      rules.spotting.refreshBaseTicks +
      SIMULATION_STEP_TICKS * (rng.nextUint32() & rules.spotting.refreshMask);
    timingActivity.set(robotId, 2);
  };

  /** Commands that completed on the step being resolved, for the spotting pass. */
  const timingDueKinds = new Map<string, RobotCommandSegment["kind"]>();

  /** The damage-stagger roll `prog+0x1E = (rand & 3) + 1` (seg6:0x4060); never read. */
  const drawStagger = (): void => {
    rng.nextUint32();
  };

  /**
   * Delayed death, seg14:0x071C: lethal damage sets the death time `+20` to
   * the next step, or to the end of the move record the robot is in. From
   * that moment the robot is dead to targeting, Zap and blasts (hp 0,
   * seg21:0x0AB1), but it finishes its move and stays on the map, still
   * taking part in spotting, until it is removed 60 ticks after death
   * (seg6:0x4C37).
   */
  const timingDeaths = new Map<string, { readonly deathAt: number }>();

  const scheduleDeath = (tick: number, robotId: string): void => {
    const active = cursors.get(robotId)?.active;
    const deathAt =
      active?.command.kind === "move" && active.completesAt > tick
        ? active.completesAt
        : tick + SIMULATION_STEP_TICKS;
    timingDeaths.set(robotId, { deathAt });
  };

  /** seg14:0x0472 at death: the record in progress takes effect. */
  const applyRecordAtDeath = (tick: number, robot: RobotState, active: ActiveCommand): void => {
    const command = active.command;
    if (command.kind === "move") {
      const step = command.path[active.moveIndex];
      if (step && isTileCoord(robot.position) && !sameTile(robot.position, step.to)) {
        robots.set(robot.id, { ...robot, position: step.to });
        emit(tick, { kind: "move-step", robotId: robot.id, to: step.to });
      }
    } else if (command.kind === "set-posture") {
      const posture =
        (active.orientationSteps?.[active.moveIndex] as Posture | undefined) ?? command.posture;
      robots.set(robot.id, { ...robot, posture });
      emit(tick, { kind: "posture-changed", robotId: robot.id, posture });
    } else if (command.kind === "set-scan-direction") {
      const heading =
        (active.orientationSteps?.[active.moveIndex] as Heading | undefined) ?? command.heading;
      robots.set(robot.id, { ...robot, scanHeading: heading });
      emit(tick, { kind: "scan-rotated", robotId: robot.id, heading });
    }
  };

  /**
   * Dead-state dispatch, seg6:0x4B05: at the death time the movie end is
   * extended (seg6:0x4B49), the record in progress applies and the robot is
   * destroyed; 60 ticks later it leaves the map with activity 1 and moved
   * (seg18:0x111E, seg6:0x4C56, seg6:0x4C62). Before its death time a robot
   * in a move keeps switching tiles.
   */
  const dispatchDoomedRobot = (robotId: string, deathAt: number, tick: number): void => {
    const robot = robots.get(robotId);
    const cursor = cursors.get(robotId);
    if (!robot || !cursor) return;
    if (tick < deathAt) {
      const active = cursor.active;
      const next = active?.tileSwitches?.[0];
      if (active && next !== undefined && next.at === tick) {
        cursor.active = { ...active, tileSwitches: active.tileSwitches!.slice(1) };
        robots.set(robot.id, { ...robot, position: next.to });
        timingMoved.add(robot.id);
        emit(tick, { kind: "move-step", robotId: robot.id, to: next.to });
      }
      return;
    }
    if (tick === deathAt) {
      extendMovie(tick);
      if (cursor.active) applyRecordAtDeath(tick, robot, cursor.active);
      emit(tick, { kind: "destroyed", robotId });
      const abortedIndex = cursor.active?.commandIndex ?? cursor.nextIndex;
      if (cursor.active || cursor.timeline.segments[abortedIndex]) {
        emit(tick, {
          kind: "command-aborted",
          robotId,
          commandIndex: abortedIndex,
          reason: "destroyed",
        });
      }
      cursor.active = null;
      cursor.nextIndex = cursor.timeline.segments.length;
      return;
    }
    if (tick === deathAt + DEATH_REMOVAL_DELAY_TICKS) {
      robots.set(robotId, { ...robot, position: "dock" });
      timingActivity.set(robotId, 1);
      timingMoved.add(robotId);
      timingDeaths.delete(robotId);
    }
  };

  /**
   * Apply-damage, seg6:0x5A2B: the damage is cut to the armor the target has
   * left (seg6:0x5B09..0x5B18), so a robot already destroyed takes nothing.
   */
  const applyTimingDamage = (
    tick: number,
    targetId: string,
    damage: number,
    payload: DamagePayload,
  ): void => {
    const target = robots.get(targetId);
    if (!target || target.hp <= 0) return;
    const applied = Math.min(damage, target.hp);
    if (applied <= 0) return;
    const damaged = { ...target, hp: target.hp - applied };
    robots.set(target.id, damaged);
    emit(tick, { kind: "damaged", ...payload, targetId, damage: applied } as EventPayload);
    if (damaged.hp === 0) scheduleDeath(tick, damaged.id);
  };

  /**
   * The shared blast loop, seg6:0x5D73: each live robot in global order rolls
   * its damage, takes it, then draws the stagger roll before the next robot.
   */
  const timingBlast = (input: {
    readonly tick: number;
    readonly at: TileCoord;
    readonly blast: NonNullable<WeaponDefinition["blast"]>;
    readonly sourceId: string;
    readonly shotIndex: number;
  }): void => {
    for (const candidate of actors) {
      const robot = robots.get(candidate.robotId);
      if (!robot || robot.hp <= 0 || !isTileCoord(robot.position)) continue;
      const cover = resolveCover({
        from: input.at,
        to: robot.position,
        targetPosture: robot.posture,
        arenaTileAt: (coord) => tileAt(state.arena, coord),
        rules,
      });
      if (cover.outcome === "blocked") continue;
      const [roll] = resolveBlastProfile({
        impact: input.at,
        blast: input.blast,
        potentialTargets: [
          { robotId: robot.id, tile: robot.position, coverClass: cover.coverClass },
        ],
        rng,
        rules,
      });
      if (!roll || roll.damage === 0) continue;
      applyTimingDamage(input.tick, robot.id, roll.damage, {
        damageKind: "blast",
        sourceId: input.sourceId,
        shotIndex: input.shotIndex,
        radius: roll.radius,
      });
      drawStagger();
    }
  };

  /** Projectile queue pass, seg6:0x556F: everything due lands, in queue order. */
  const landTimingImpacts = (tick: number): void => {
    for (const impact of takeDueImpacts(timingQueue, tick)) {
      if (impact.type === "bullet") {
        // seg6:0x56CD: the shot lands on the locked robot wherever it is now.
        const target = impact.targetId === null ? undefined : robots.get(impact.targetId);
        const at = target && isTileCoord(target.position) ? target.position : impact.tile;
        const hit = impact.damage > 0 && impact.targetId !== null;
        emit(tick, {
          kind: "projectile-impacted",
          projectileId: impact.projectileId,
          weapon: impact.weapon,
          target: at,
          outcome: hit ? "hit" : "miss",
        });
        if (hit) {
          applyTimingDamage(tick, impact.targetId!, impact.damage, {
            damageKind: "direct",
            sourceId: impact.shooterId,
            shotIndex: impact.shotIndex,
            score: impact.score ?? 0,
          });
          drawStagger();
        } else {
          emit(tick, {
            kind: "shot-missed",
            shooterId: impact.shooterId,
            shotIndex: impact.shotIndex,
            target: at,
            reason: impact.missReason ?? "hit-roll",
            ...(impact.score === undefined ? {} : { score: impact.score }),
          });
        }
      } else if (impact.type === "zap") {
        // seg6:0x57CF → seg6:0x602B: every live enemy-Side robot on the tile.
        for (const candidate of actors) {
          if (candidate.side === impact.side) continue;
          const robot = robots.get(candidate.robotId);
          if (!robot || robot.hp <= 0 || !isTileCoord(robot.position)) continue;
          if (!sameTile(robot.position, impact.at)) continue;
          const damage = rules.zap.damageRoll.base + (rng.nextUint32() & rules.zap.damageRoll.mask);
          applyTimingDamage(tick, robot.id, damage, {
            damageKind: "zap",
            sourceId: impact.shooterId,
          });
          drawStagger();
        }
      } else if (impact.type === "explosive") {
        // seg6:0x5629 / 0x565D → seg6:0x5D73: the blast hits whoever is near now.
        emit(tick, {
          kind: "projectile-impacted",
          projectileId: impact.projectileId,
          weapon: impact.weapon,
          target: impact.at,
          outcome: "blast",
        });
        timingBlast({
          tick,
          at: impact.at,
          blast: rules.weapons[impact.weapon].blast!,
          sourceId: impact.shooterId,
          shotIndex: impact.shotIndex,
        });
      } else {
        // seg6:0x5675: category 2 blast on the robot's own tile.
        emit(tick, { kind: "self-destructed", robotId: impact.robotId, at: impact.at });
        timingBlast({
          tick,
          at: impact.at,
          blast: rules.timeBomb.blast,
          sourceId: impact.robotId,
          shotIndex: 0,
        });
      }
    }
  };

  /**
   * Direct fire, seg6:0x1DCE (Aim) and seg6:0x1F74 (Scan): hit and damage are
   * rolled now and stored on a type 4 projectile that lands 5 ticks later on
   * the robot it was fired at (seg6:0x3CAE).
   */
  const launchBullet = (input: {
    readonly actor: Actor;
    readonly commandIndex: number;
    readonly tick: number;
    readonly weapon: WeaponDefinition;
    readonly targetTile: TileCoord;
    readonly target?: RobotState & { readonly position: TileCoord };
    readonly fireMode: "aim" | "scan";
    readonly scanStrength?: number;
    readonly scanMaxDistance?: number;
  }): boolean => {
    const shooter = robots.get(input.actor.robotId);
    if (!shooter || shooter.hp <= 0 || !isTileCoord(shooter.position)) return false;
    firedThisTick.add(shooter.id);
    emit(input.tick, {
      kind: "fired",
      shooterId: shooter.id,
      commandIndex: input.commandIndex,
      weapon: input.weapon.id,
      target: input.targetTile,
      fireMode: input.fireMode,
    });
    const currentAmmo = shooter.ammo[input.weapon.id];
    if (currentAmmo !== "unlimited") {
      robots.set(shooter.id, {
        ...shooter,
        ammo: { ...shooter.ammo, [input.weapon.id]: Math.max(0, currentAmmo - 1) },
      });
    }
    for (let shotIndex = 0; shotIndex < input.weapon.bulletsPerClick; shotIndex += 1) {
      const projectileId = `${state.turnNumber}:${shooter.id}:${input.commandIndex}:${input.tick}:${shotIndex}`;
      emit(input.tick, {
        kind: "projectile-launched",
        projectileId,
        shooterId: shooter.id,
        shotIndex,
        weapon: input.weapon.id,
        from: shooter.position,
        target: input.targetTile,
      });
      const base = {
        type: "bullet" as const,
        impactsAt: input.tick + rules.directFire.bulletFlightTicks,
        projectileId,
        shooterId: shooter.id,
        shotIndex,
        weapon: input.weapon.id,
        tile: input.targetTile,
      };
      const target = input.target;
      if (!target || target.hp <= 0) {
        insertImpact(timingQueue, { ...base, targetId: null, damage: 0, missReason: "no-target" });
        continue;
      }
      const result = resolveFire({
        shooterTile: shooter.position,
        shooterHeading: shooter.scanHeading,
        shooterAccuracy: shooter.definition.accuracy,
        targetTile: target.position,
        targetPosture: target.posture,
        weapon: input.weapon,
        arenaTileAt: (coord) => tileAt(state.arena, coord),
        rules,
        rng,
        damageStaggered: false,
        fireMode: input.fireMode,
        ...(input.scanStrength === undefined ? {} : { scanStrength: input.scanStrength }),
        ...(input.scanMaxDistance === undefined ? {} : { scanMaxDistance: input.scanMaxDistance }),
      });
      insertImpact(
        timingQueue,
        result.outcome === "hit"
          ? { ...base, targetId: target.id, damage: result.damage, score: result.score }
          : {
              ...base,
              targetId: target.id,
              damage: 0,
              missReason: result.outcome === "miss" ? "hit-roll" : result.outcome,
              ...(result.outcome === "miss" ? { score: result.score } : {}),
            },
      );
    }
    return true;
  };

  /**
   * Grenade and missile fire, seg6:0x218D / 0x23A1 (grenade) and seg6:0x266F /
   * 0x2876 (missile). There is no range, cone or sight check: the shell is
   * scattered (seg6:0x39C7, 0x3BA6), stopped by Walls and Low Walls on its
   * path (seg87:0x2B36), and lands after a flight that grows with the
   * distance. Aim & Fire scatters around the aim tile, Scan & Fire around the
   * acquired robot's tile.
   */
  const launchExplosive = (input: Parameters<typeof launchBullet>[0]): boolean => {
    const shooter = robots.get(input.actor.robotId);
    if (!shooter || shooter.hp <= 0 || !isTileCoord(shooter.position)) return false;
    const weaponId = input.weapon.id;
    if (weaponId !== "grenade-launcher" && weaponId !== "missile-launcher") return false;
    const ammo = shooter.ammo[weaponId];
    // seg6:0x218D, seg12:0x0466: with no shells left the record does nothing.
    if (ammo === 0) return false;
    firedThisTick.add(shooter.id);
    emit(input.tick, {
      kind: "fired",
      shooterId: shooter.id,
      commandIndex: input.commandIndex,
      weapon: weaponId,
      target: input.targetTile,
      fireMode: input.fireMode,
    });
    if (ammo !== "unlimited") {
      robots.set(shooter.id, {
        ...shooter,
        ammo: { ...shooter.ammo, [weaponId]: Math.max(0, ammo - 1) },
      });
    }
    const draw = (): number => rng.nextUint32();
    const scatter = weaponId === "grenade-launcher" ? scatterGrenade : scatterMissile;
    const aim = input.targetTile;
    for (let shotIndex = 0; shotIndex < input.weapon.bulletsPerClick; shotIndex += 1) {
      const scattered = scatter({
        shooter: shooter.position,
        heading: shooter.scanHeading,
        target: aim,
        draw,
        rules,
      });
      const landing = explosiveLanding({
        arena: state.arena,
        from: shooter.position,
        scattered,
        aim,
        draw,
        rules,
      });
      const projectileId = `${state.turnNumber}:${shooter.id}:${input.commandIndex}:${input.tick}:${shotIndex}`;
      emit(input.tick, {
        kind: "projectile-launched",
        projectileId,
        shooterId: shooter.id,
        shotIndex,
        weapon: weaponId,
        from: shooter.position,
        target: landing,
      });
      const impactsAt =
        input.tick + explosiveFlightTicks(weaponId, shooter.position, landing, rules);
      extendMovie(impactsAt);
      insertImpact(timingQueue, {
        type: "explosive",
        impactsAt,
        projectileId,
        shooterId: shooter.id,
        shotIndex,
        weapon: weaponId,
        at: landing,
      });
    }
    return true;
  };

  /**
   * Fires one Aim or Scan action with the given weapon, then sets the shared
   * cooldown `+1A`. Direct fire uses the weapon's Aim duration (seg6:0x3D79)
   * and Scan & Fire also counts the shot, pausing after the seventh
   * (seg6:0x3E33); grenades and missiles wait 30, plus 50 or 40 after a scan
   * shot (seg6:0x3F43, seg6:0x3FA4).
   */
  const fireTimingWeapon = (input: Parameters<typeof launchBullet>[0]): boolean => {
    const fired = input.weapon.blast ? launchExplosive(input) : launchBullet(input);
    if (!fired) return false;
    const program = timingProgramOf(input.actor.robotId);
    const timing = input.weapon;
    program.cooldownUntil =
      input.tick +
      (input.fireMode === "scan" ? timing.scanFiringIntervalTicks : timing.firingIntervalTicks);
    const pause = (rules.scanFire.pauses as Partial<Record<WeaponId, ScanFirePause>>)[
      input.weapon.id
    ];
    if (input.fireMode !== "scan" || pause === undefined) return true;
    program.scanShots += 1;
    if (program.scanShots > rules.scanFire.pauseAfterShots) {
      program.cooldownUntil += pause.base + SIMULATION_STEP_TICKS * (rng.nextUint32() & pause.mask);
      program.scanShots = rng.nextUint32() & pause.resetMask;
    }
    return true;
  };

  /** Command-end path, seg6:0x4A29..0x4A8F: apply the finished record and advance. */
  const completeTimingRecord = (
    actor: Actor,
    active: ActiveCommand,
    tick: number,
  ): MalformedOrders | null => {
    const robot = robots.get(actor.robotId);
    const cursor = cursors.get(actor.robotId);
    if (!robot || !cursor || robot.hp <= 0) return null;
    timingDueKinds.set(robot.id, active.command.kind);
    const command = active.command;
    // End handler seg6:0x4F34: activity 1 for every record but Scan & Fire and
    // Zap (seg6:0x502B); a move step or deploy also sets moved (seg6:0x4FB4..0x500A).
    if (command.kind !== "scan-and-fire" && command.kind !== "zap") {
      timingActivity.set(robot.id, 1);
    }
    if (command.kind === "move" || command.kind === "deploy") timingMoved.add(robot.id);
    if (command.kind === "deploy") {
      if (!deployAtStart) {
        robots.set(robot.id, { ...robot, position: command.to });
        emit(tick, { kind: "deployed", robotId: robot.id, to: command.to });
      }
      finishActive(cursor);
      return null;
    }
    if (command.kind === "move") {
      const step = command.path[active.moveIndex];
      if (!step || !isTileCoord(robot.position)) {
        return malformed(
          "illegal-command",
          "Move cursor is invalid.",
          robot.id,
          active.commandIndex,
        );
      }
      const moved: RobotState = { ...robot, position: step.to };
      robots.set(robot.id, moved);
      const nextStep = command.path[active.moveIndex + 1];
      // seg6:0x4A60: a record ending at or after turn length is not advanced past.
      if (!nextStep || tick >= turnDuration) {
        finishActive(cursor);
        return null;
      }
      const duration = movementDestinationIsLegal(state.arena, step.to, nextStep, moved)
        ? moveStepDurationTicks(step.to, nextStep.to, rules)
        : null;
      if (duration === null) {
        return malformed(
          "illegal-command",
          "Move path contains an out-of-bounds, non-adjacent, or untraversable step.",
          robot.id,
          active.commandIndex,
        );
      }
      cursor.active = {
        ...active,
        moveIndex: active.moveIndex + 1,
        completesAt: tick + duration,
        tileSwitches: moveTileSwitches(step.to, nextStep.to, tick, rules),
      };
      return null;
    }
    if (command.kind === "set-posture" || command.kind === "set-scan-direction") {
      const steps = active.orientationSteps;
      if (command.kind === "set-posture") {
        const posture = (steps?.[active.moveIndex] as Posture | undefined) ?? command.posture;
        robots.set(robot.id, { ...robot, posture });
        emit(tick, { kind: "posture-changed", robotId: robot.id, posture });
      } else {
        const heading = (steps?.[active.moveIndex] as Heading | undefined) ?? command.heading;
        robots.set(robot.id, { ...robot, scanHeading: heading });
        emit(tick, { kind: "scan-rotated", robotId: robot.id, heading });
      }
      if (steps !== undefined && active.moveIndex + 1 < steps.length && tick < turnDuration) {
        cursor.active = {
          ...active,
          moveIndex: active.moveIndex + 1,
          completesAt:
            tick +
            (command.kind === "set-posture"
              ? rules.movement.postureTicks
              : rules.movement.scanTurnTicks),
        };
      } else {
        finishActive(cursor);
      }
      return null;
    }
    if (command.kind === "aim-and-fire" && command.repeat && robot.ammo[command.weapon] === 0) {
      cursor.nextIndex += 1;
    }
    finishActive(cursor);
    return null;
  };

  /** Scan & Fire on one step (seg6:0x1F74, 0x23A1, 0x2876). */
  const runTimingScan = (actor: Actor, cursor: Cursor, tick: number): void => {
    const active = cursor.active;
    if (
      !active ||
      active.command.kind !== "scan-and-fire" ||
      tick >= turnDuration ||
      active.nextScanAt === null
    ) {
      return;
    }
    const shooter = robots.get(actor.robotId);
    if (!shooter || shooter.hp <= 0 || !isTileCoord(shooter.position)) return;
    // Refresh first (seg6:0x1FCB, 0x240C, 0x28E1): dispatch has just set
    // `+18 = now`, so it fires on every step before turn length.
    refreshTiming(shooter.id, tick);
    // Shared cooldown gate `now >= +1A` (seg6:0x1FE3, 0x2424, 0x28F9).
    const program = timingProgramOf(shooter.id);
    if (tick < program.cooldownUntil) return;
    const weapon = rules.weapons[active.command.weapon];
    if (shooter.ammo[weapon.id] === 0) return;
    // seg18:0x072C through seg96:0x1FC5: only robots the shooter's Team saw
    // in the last spotting pass are candidates, at the cached sight value.
    const teamSees = spotted.get(shooter.teamId);
    const acquired = findScanAndFireTarget({
      arena: state.arena,
      shooter: { ...shooter, position: shooter.position },
      shooterSide: actor.side,
      candidates: actors.flatMap((candidate) => {
        const robot = robots.get(candidate.robotId);
        return robot ? [{ side: candidate.side, robot }] : [];
      }),
      maxDistance: Math.min(active.command.maxDistance, weapon.maxRange),
      rules,
      sightOf: (target) =>
        teamSees?.has(target.id) ? (sightCache.get(`${shooter.id}|${target.id}`) ?? 0) : 0,
    });
    if (!acquired) {
      // seg6:0x3EE6: an idle direct-fire step 20 or more ticks past the
      // cooldown takes one off the shot counter.
      if (
        !weapon.blast &&
        tick - program.cooldownUntil >= rules.scanFire.decayIdleTicks &&
        program.scanShots > 0
      ) {
        program.scanShots -= 1;
      }
      return;
    }
    // Grenade (seg6:0x24FA) and missile (seg6:0x29CF) Scan & Fire hold fire
    // while the target is closer than 2 and look again on the next step.
    if (weapon.blast && acquired.distance < rules.scanFire.explosiveMinDistance) return;
    emit(tick, {
      kind: "scan-target-acquired",
      shooterId: shooter.id,
      targetId: acquired.robot.id,
      distance: acquired.distance,
    });
    const fired = fireTimingWeapon({
      actor,
      commandIndex: active.commandIndex,
      tick,
      weapon,
      targetTile: acquired.robot.position,
      target: acquired.robot,
      fireMode: "scan",
      scanStrength: acquired.scanStrength,
      scanMaxDistance: active.command.maxDistance,
    });
    // Activity 3 on a scan shot (seg6:0x20B6, 0x251E, 0x29F3); Aim & Fire writes none.
    if (fired) timingActivity.set(shooter.id, 3);
  };

  /** Zap on one step (seg6:0x2BD9). */
  const runTimingZap = (actor: Actor, cursor: Cursor, tick: number): void => {
    const active = cursor.active;
    if (!active || active.command.kind !== "zap" || tick >= turnDuration) {
      return;
    }
    const zapper = robots.get(actor.robotId);
    if (!zapper || zapper.hp <= 0 || !isTileCoord(zapper.position)) return;
    refreshTiming(zapper.id, tick); // seg6:0x2C44
    const program = timingProgramOf(zapper.id);
    if (tick < program.cooldownUntil) return;
    if (findTargetAt(actor, zapper.position) === null) return;
    insertImpact(timingQueue, {
      type: "zap",
      shooterId: zapper.id,
      side: actor.side,
      at: zapper.position,
      impactsAt: tick + rules.zap.impactTicks,
    });
    extendMovie(tick + rules.zap.impactTicks);
    firedThisTick.add(zapper.id);
    timingActivity.set(zapper.id, 3); // seg6:0x2C93
    emit(tick, { kind: "zapped", shooterId: zapper.id, at: zapper.position });
    // seg6:0x4005: dur(3) with parameter 0 is 0, plus 60.
    program.cooldownUntil = tick + rules.zap.cooldownTicks;
  };

  /** One robot's turn in the step, seg6:0x4998. */
  const dispatchTimingRobot = (actor: Actor, tick: number): MalformedOrders | null => {
    const death = timingDeaths.get(actor.robotId);
    if (death) {
      dispatchDoomedRobot(actor.robotId, death.deathAt, tick);
      return null;
    }
    const cursor = cursors.get(actor.robotId);
    const alive = robots.get(actor.robotId);
    if (!cursor || !alive || alive.hp <= 0) return null;
    const program = timingProgramOf(actor.robotId);
    const atTerminator = (): boolean =>
      cursor.active === null && cursor.nextIndex >= cursor.timeline.segments.length;

    // Idle path seg6:0x4A91..0x4AB5: a program at its terminator refreshes.
    if (atTerminator()) {
      program.idleSince ??= tick;
      if (program.idleSince === tick) program.refreshAt = tick;
      refreshTiming(actor.robotId, tick);
    }
    const ending = cursor.active;
    if (ending && ending.completesAt <= tick) {
      const error = completeTimingRecord(actor, ending, tick);
      if (error) return error;
    }
    // No record starts at or after turn length (seg6:0x4ABB..0x4AE2).
    if (!cursor.active && tick < turnDuration) {
      const error = startAvailableCommand(actor, tick);
      if (error) return error;
    }
    // Dispatch seg6:0x4C7F sets `+18 = now`; on the terminator that restarts
    // the idle refresh timer from the step the orders ran out.
    if (atTerminator()) {
      program.idleSince ??= tick;
      if (program.idleSince === tick && tick < turnDuration) program.refreshAt = tick;
    }
    const active = cursor.active;
    const robot = robots.get(actor.robotId);
    if (!active || !robot || robot.hp <= 0) return null;

    // Move handlers seg6:0x2D59 / 0x2E04: the occupied tile switches mid-step
    // and sets the moved flag (seg6:0x2DEB, 0x2EB6).
    const next = active.tileSwitches?.[0];
    if (next !== undefined && next.at === tick) {
      cursor.active = { ...active, tileSwitches: active.tileSwitches!.slice(1) };
      robots.set(robot.id, { ...robot, position: next.to });
      timingMoved.add(robot.id);
      emit(tick, { kind: "move-step", robotId: robot.id, to: next.to });
      return null;
    }
    const command = active.command;
    if (command.kind === "aim-and-fire" && active.aimPending) {
      cursor.active = { ...active, aimPending: false };
      const targetId = findTargetAt(actor, command.target);
      const targetRobot = targetId ? robots.get(targetId) : undefined;
      fireTimingWeapon({
        actor,
        commandIndex: active.commandIndex,
        tick,
        weapon: rules.weapons[command.weapon],
        targetTile: command.target,
        ...(targetRobot && isTileCoord(targetRobot.position)
          ? { target: { ...targetRobot, position: targetRobot.position } }
          : {}),
        fireMode: "aim",
      });
    } else if (command.kind === "scan-and-fire") {
      runTimingScan(actor, cursor, tick);
    } else if (command.kind === "zap") {
      runTimingZap(actor, cursor, tick);
    }
    return null;
  };

  /** Time Bomb check, seg6:0x50D3 → seg6:0x542E, after every robot has acted. */
  const detonateTimingBombs = (tick: number): void => {
    const remaining: ArmedBomb[] = [];
    for (const bomb of armedBombs) {
      if (bomb.detonatesAt > tick || bomb.detonatesAt >= turnDuration) {
        remaining.push(bomb);
        continue;
      }
      emit(tick, { kind: "bomb-exploded", bombId: bomb.id, ownerId: bomb.ownerId, at: bomb.at });
      timingBlast({
        tick,
        at: bomb.at,
        blast: rules.timeBomb.blast,
        sourceId: bomb.ownerId,
        shotIndex: 0,
      });
    }
    armedBombs = remaining;
  };

  /**
   * Nothing left that can change the outcome: no projectile in flight and no
   * command still running except Scan & Fire and Zap, which cannot fire after
   * turn length and end without any state change.
   */
  const timingTailIsQuiet = (): boolean =>
    timingQueue.length === 0 &&
    timingDeaths.size === 0 &&
    actors.every((actor) => {
      const kind = cursors.get(actor.robotId)?.active?.command.kind;
      return kind === undefined || kind === "scan-and-fire" || kind === "zap";
    });

  /**
   * Runs the revision 4 movie and returns the last tick it processed. The
   * original keeps stepping until the movie end, turn length + 150 or later
   * (seg6:0x47DE, seg6:0x6330), so shots in flight land and moves finish
   * their current step. RoboArena stops once the tail is quiet, which
   * changes nothing but the movie length.
   */
  const runTimingTurn = (): number | MalformedOrders => {
    movieEnd = turnDuration + MOVIE_TAIL_TICKS;
    let tick = 0;
    for (; tick <= movieEnd; tick += SIMULATION_STEP_TICKS) {
      timingDueKinds.clear();
      for (const actor of actors) {
        const error = dispatchTimingRobot(actor, tick);
        if (error) return error;
      }
      detonateTimingBombs(tick);
      landTimingImpacts(tick);
      runSpotting(tick, tick === 0, timingDueKinds, {
        moved: timingMoved,
        activity: timingActivity,
      });
      timingMoved.clear();
      timingActivity.clear();
      if (tick >= turnDuration && timingTailIsQuiet()) return tick;
    }
    return tick - SIMULATION_STEP_TICKS;
  };

  const turnDuration = Math.round(state.config.turnLengthSeconds * TICKS_PER_SECOND);
  emit(0, { kind: "turn-start", turnNumber: state.turnNumber });

  let endTick = turnDuration;
  if (timingRules) {
    const timed = runTimingTurn();
    if (typeof timed !== "number") return timed;
    endTick = timed;
  } else {
    for (const actor of actors) {
      const error = startAvailableCommand(actor, 0);
      if (error) return error;
    }

    updateVisibility(0);
    const initialScanDamage: PendingDamage[] = [];
    resolveAimStarts(0, initialScanDamage);
    resolveScanOpportunities(0, initialScanDamage);
    applyPendingDamageAndDeaths(0, initialScanDamage);
    updateVisibility(0);
    for (const actor of actors) {
      const error = startAvailableCommand(actor, 0);
      if (error) return error;
    }
    const lateStartDamage: PendingDamage[] = [];
    resolveAimStarts(0, lateStartDamage);
    resolveZapChecks(0);
    resolveBombDetonations(0, lateStartDamage);
    applyPendingDamageAndDeaths(0, lateStartDamage);
    if (lateStartDamage.length > 0) updateVisibility(0);
    if (originalRules) runSpotting(0, true, new Map());

    for (let tick = 1; tick <= turnDuration; tick += 1) {
      const due = actors.flatMap((actor) => {
        const active = cursors.get(actor.robotId)?.active;
        return active?.completesAt === tick ? [{ actor, active }] : [];
      });

      for (const { actor, active } of due) {
        if (active.command.kind !== "deploy" && active.command.kind !== "move") continue;
        const robot = robots.get(actor.robotId);
        const cursor = cursors.get(actor.robotId);
        if (!robot || !cursor || robot.hp <= 0) continue;

        if (active.command.kind === "deploy") {
          if (!deployAtStart) {
            robots.set(robot.id, { ...robot, position: active.command.to });
            emit(tick, { kind: "deployed", robotId: robot.id, to: active.command.to });
          }
          finishActive(cursor);
          continue;
        }

        const step = active.command.path[active.moveIndex];
        if (!step || !isTileCoord(robot.position)) {
          return malformed(
            "illegal-command",
            "Move cursor is invalid.",
            robot.id,
            active.commandIndex,
          );
        }
        const moved: RobotState = {
          ...robot,
          position: step.to,
        };
        robots.set(robot.id, moved);
        emit(tick, { kind: "move-step", robotId: robot.id, to: step.to });

        const nextMoveIndex = active.moveIndex + 1;
        const nextStep = active.command.path[nextMoveIndex];
        if (!nextStep) {
          finishActive(cursor);
        } else {
          if (!movementDestinationIsLegal(state.arena, step.to, nextStep, moved)) {
            return malformed(
              "illegal-command",
              "Move path contains an out-of-bounds, non-adjacent, or untraversable step.",
              robot.id,
              active.commandIndex,
            );
          }
          const duration = moveStepDurationTicks(step.to, nextStep.to, rules);
          if (duration === null) {
            return malformed(
              "illegal-command",
              "Move step size is invalid.",
              robot.id,
              active.commandIndex,
            );
          }
          cursor.active = {
            ...active,
            moveIndex: nextMoveIndex,
            completesAt: tick + duration,
          };
        }
      }

      for (const { actor, active } of due) {
        if (active.command.kind !== "set-posture" && active.command.kind !== "set-scan-direction") {
          continue;
        }
        const robot = robots.get(actor.robotId);
        const cursor = cursors.get(actor.robotId);
        if (!robot || !cursor || robot.hp <= 0) continue;
        const steps = active.orientationSteps;
        if (active.command.kind === "set-posture") {
          const posture =
            (steps?.[active.moveIndex] as Posture | undefined) ?? active.command.posture;
          robots.set(robot.id, { ...robot, posture });
          emit(tick, { kind: "posture-changed", robotId: robot.id, posture });
        } else {
          const heading =
            (steps?.[active.moveIndex] as Heading | undefined) ?? active.command.heading;
          robots.set(robot.id, { ...robot, scanHeading: heading });
          emit(tick, { kind: "scan-rotated", robotId: robot.id, heading });
        }
        if (steps !== undefined && active.moveIndex + 1 < steps.length) {
          cursor.active = {
            ...active,
            moveIndex: active.moveIndex + 1,
            completesAt:
              tick +
              (active.command.kind === "set-posture"
                ? rules.movement.postureTicks
                : rules.movement.scanTurnTicks),
          };
        } else {
          finishActive(cursor);
        }
      }

      if (
        due.some(({ active }) =>
          ["deploy", "move", "set-posture", "set-scan-direction"].includes(active.command.kind),
        )
      ) {
        updateVisibility(tick);
      }
      const pendingDamage: PendingDamage[] = [];
      for (const { actor, active } of due) {
        if (active.command.kind !== "aim-and-fire") continue;
        const cursor = cursors.get(actor.robotId);
        if (cursor?.active !== active) continue;
        const ammo = robots.get(actor.robotId)?.ammo[active.command.weapon];
        if (active.command.repeat && ammo === 0) cursor.nextIndex += 1;
        finishActive(cursor);
      }

      resolveScanOpportunities(tick, pendingDamage);
      resolveZapImpacts(tick, pendingDamage);
      resolveBombDetonations(tick, pendingDamage);
      resolveSelfDestructs(tick, pendingDamage);

      for (const { actor, active } of due) {
        if (
          active.command.kind !== "scan-and-fire" &&
          active.command.kind !== "zap" &&
          active.command.kind !== "place-bomb" &&
          active.command.kind !== "self-destruct"
        ) {
          continue;
        }
        const cursor = cursors.get(actor.robotId);
        if (cursor?.active === active) finishActive(cursor);
      }

      applyPendingDamageAndDeaths(tick, pendingDamage);
      if (pendingDamage.length > 0) updateVisibility(tick);

      if (tick < turnDuration) {
        for (const actor of actors) {
          const error = startAvailableCommand(actor, tick);
          if (error) return error;
        }
        const postStartScanDamage: PendingDamage[] = [];
        resolveAimStarts(tick, postStartScanDamage);
        resolveScanOpportunities(tick, postStartScanDamage);
        resolveZapChecks(tick);
        applyPendingDamageAndDeaths(tick, postStartScanDamage);
        if (postStartScanDamage.length > 0) updateVisibility(tick);
      }
      if (originalRules && (!formationRules || isStepTick(tick))) {
        runSpotting(
          tick,
          false,
          new Map(due.map(({ actor, active }) => [actor.robotId, active.command.kind] as const)),
        );
      }
    }

    // seg6:0x6330 extends the movie so a blast launched near turn end still lands.
    for (const blast of [...pendingSelfDestructs].sort((a, b) => a.impactsAt - b.impactsAt)) {
      if (!pendingSelfDestructs.includes(blast)) continue;
      const pendingDamage: PendingDamage[] = [];
      resolveSelfDestructs(blast.impactsAt, pendingDamage);
      applyPendingDamageAndDeaths(blast.impactsAt, pendingDamage);
      if (pendingDamage.length > 0) updateVisibility(blast.impactsAt);
      endTick = blast.impactsAt;
    }
  }

  const finalTeams = state.teams.map((team) => ({
    ...team,
    robots: team.robots.map((robot) => robots.get(robot.id) ?? robot),
  }));
  const spottedEnemies = originalRules
    ? state.teams.map((team) => ({
        teamId: team.id,
        enemyIds: [...liveSpotted(team.id)].sort(),
      }))
    : undefined;
  if (originalRules) {
    const finalSnapshot: MatchState = {
      ...state,
      teams: finalTeams,
      spottedEnemies: spottedEnemies ?? [],
    };
    for (const team of state.teams) {
      latestVisibility.set(team.id, computeVisibility(finalSnapshot, team.id));
    }
  }

  const nextLastKnownMarkers = new Map<string, readonly LastKnownMarker[]>();
  for (const team of state.teams) {
    const visibility = latestVisibility.get(team.id);
    /**
     * A robot the Team no longer has to look for. Before revision 6 any death
     * ended the hunt, which told the Team about a kill nobody on it saw, while
     * a kill it did see left the marker of an earlier turn standing.
     */
    const accountedFor = (enemyId: string): boolean =>
      witnessedMarkers
        ? seenDestroyed.get(team.id)?.has(enemyId) === true
        : (robots.get(enemyId)?.hp ?? 0) <= 0;
    const markerByEnemy = new Map<string, LastKnownMarker>();
    for (const marker of state.lastKnownMarkers.get(team.id) ?? []) {
      if (
        !visibility?.visibleEnemies.has(marker.enemyId) &&
        !visibility?.visibleTiles.has(visibilityTileKey(marker.at)) &&
        !(witnessedMarkers && accountedFor(marker.enemyId))
      ) {
        markerByEnemy.set(marker.enemyId, marker);
      }
    }
    for (const [enemyId, at] of lastSeenByTeam.get(team.id) ?? []) {
      if (accountedFor(enemyId) || visibility?.visibleEnemies.has(enemyId)) continue;
      markerByEnemy.set(enemyId, { enemyId, at });
      emit(endTick, { kind: "last-known-marker", teamId: team.id, enemyId, at });
    }
    nextLastKnownMarkers.set(team.id, [...markerByEnemy.values()]);
  }

  emit(endTick, { kind: "turn-end", turnNumber: state.turnNumber });
  // seg28:0x0C1A rebases bombs still armed onto the next turn's clock.
  const carriedBombs = armedBombs.map((bomb) => ({
    ...bomb,
    detonatesAt: Math.max(BOMB_CARRY_MINIMUM_TICKS, bomb.detonatesAt - turnDuration),
  }));
  const nextState: MatchState = {
    ...state,
    turnNumber: state.turnNumber + 1,
    teams: finalTeams,
    lastKnownMarkers: nextLastKnownMarkers,
    ...(spottedEnemies === undefined ? {} : { spottedEnemies }),
    ...(formationRules ? { armedBombs: carriedBombs } : {}),
  };
  return { outcome: "resolved", nextState, events };
};
