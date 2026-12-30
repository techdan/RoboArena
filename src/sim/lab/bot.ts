/**
 * Balance-lab players (docs/balance-lab.md).
 *
 * A bot plans from a participant view only: the same filtered state the server
 * sends that player (`projectMatchState`). Hidden robots are absent from its
 * input, so it cannot use them. Like a person it remembers a little between
 * turns: how long it has been quiet and which corners it has searched.
 *
 * Every random choice comes from the seeded engine `Rng`, and every timeline
 * passes the client planner's own validation before it is submitted.
 */

import { TICKS_PER_SECOND } from "../../engine/constants";
import { resolveCover } from "../../engine/cover";
import { floorEuclideanDistance, isWithinFrontArc, scanSightStrength } from "../../engine/geometry";
import { chunkMovementPath } from "../../engine/movementChunking";
import { explosiveFlightTicks, explosivePathTiles } from "../../engine/originalTiming";
import { createRng, type Rng } from "../../engine/rng";
import type { Ruleset } from "../../engine/ruleset";
import { TUNED_RULES } from "../../engine/tunedRules";
import { canTraverse } from "../../engine/traversal";
import type {
  Arena,
  CommandTimeline,
  Heading,
  MatchState,
  Posture,
  RobotCommandSegment,
  RobotState,
  TeamState,
  TileCoord,
  TurnOrders,
  WeaponId,
} from "../../engine/types";
import { availableWeapons, previewAim } from "../../planner/firingHelpers";
import { segmentDuration, validatedTimelinePrefix } from "../../planner/segments";
import { headingToward } from "../autoplay";
import { distanceField, reachableWithin, type ReachableTile } from "./paths";
import { parseStyle, type Traits } from "./styles";

export interface Bot {
  /** Plans the Team's orders from its own view of the match. */
  readonly plan: (view: MatchState) => TurnOrders;
  /** Segments the client planner would have refused; a bot bug if it is ever above 0. */
  readonly droppedSegments: () => number;
}

export interface BotOptions {
  readonly teamId: string;
  readonly style: string;
  readonly seed: string;
  readonly rules?: Ruleset;
}

/** An enemy the Team can see now, or the spot where it last saw one. */
interface Contact {
  readonly at: TileCoord;
  readonly seen: boolean;
  readonly hp: number;
}

/** Scan distance when nothing is known about where the enemy is. */
const BLIND_SCAN_DISTANCE = 10;
/** Quiet turns a `wait` bot sits through before it goes looking. */
const PATIENCE_TURNS = 2;
/** Time spent on aimed shots at an enemy in view before it has probably moved. */
const OPENING_FIRE_TICKS = 60;
/** Tiles a teammate may cover while a shell is on its way. */
const TEAMMATE_MARGIN = 3;
/** Shortest Scan & Fire distance worth using a launcher for. */
const MIN_LAUNCHER_SCAN = 5;
/** Share of shots a bot expects to land when it weighs a gun against a launcher. */
const EXPECTED_GUN_HITS = 0.6;
const EXPECTED_SHELL_HITS = 0.7;
/** Candidate tiles that get the expensive cover check. */
const SHORTLIST = 20;

const onArena = (robot: RobotState): robot is RobotState & { readonly position: TileCoord } =>
  robot.hp > 0 && robot.position !== "dock";

const centerOf = (tiles: readonly TileCoord[]): TileCoord => ({
  x: Math.floor(tiles.reduce((sum, tile) => sum + tile.x, 0) / tiles.length),
  y: Math.floor(tiles.reduce((sum, tile) => sum + tile.y, 0) / tiles.length),
});

/** Nearest tile an upright robot can stand on, by growing square rings. */
const standableNear = (arena: Arena, goal: TileCoord): TileCoord => {
  for (let radius = 0; radius < Math.max(arena.width, arena.height); radius += 1)
    for (let dy = -radius; dy <= radius; dy += 1)
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const tile = { x: goal.x + dx, y: goal.y + dy };
        const terrain = arena.tiles[tile.y]?.[tile.x]?.terrain;
        if (terrain !== undefined && canTraverse("upright", terrain)) return tile;
      }
  return goal;
};

/** One robot's program under construction, with where it leaves the robot. */
class Program {
  readonly segments: RobotCommandSegment[] = [];
  position: TileCoord | "dock";
  posture: Posture;
  heading: Heading;
  tick = 0;

  constructor(
    readonly robot: RobotState,
    readonly budget: number,
    private readonly rules: Ruleset,
  ) {
    this.position = robot.position;
    this.posture = robot.posture;
    this.heading = robot.scanHeading;
  }

  get remaining(): number {
    return this.budget - this.tick;
  }

  private add(segment: RobotCommandSegment): void {
    this.tick += segmentDuration(
      segment,
      {
        position: this.position,
        posture: this.posture,
        scanHeading: this.heading,
        tick: this.tick,
        timeBombs: 0,
      },
      this.rules,
    );
    this.segments.push(segment);
  }

  deploy(to: TileCoord): void {
    this.add({ kind: "deploy", to });
    this.position = to;
  }

  setPosture(posture: Posture): void {
    if (posture === this.posture) return;
    this.add({ kind: "set-posture", posture });
    this.posture = posture;
  }

  face(target: TileCoord): void {
    if (this.position === "dock") return;
    const heading = headingToward(this.position, target);
    if (heading === this.heading || floorEuclideanDistance(this.position, target) === 0) return;
    this.add({ kind: "set-scan-direction", heading });
    this.heading = heading;
  }

  move(arena: Arena, steps: readonly TileCoord[], posture: Posture): void {
    if (steps.length === 0 || this.position === "dock") return;
    this.setPosture(posture);
    const path = chunkMovementPath(this.position, steps, (tile) => arena.tiles[tile.y]?.[tile.x]);
    if (path === null) return;
    this.add({ kind: "move", path, posture });
    this.position = steps.at(-1)!;
  }

  aim(weapon: WeaponId, target: TileCoord): void {
    this.add({ kind: "aim-and-fire", weapon, target, repeat: false });
  }

  scan(weapon: WeaponId, maxDistance: number, ticks: number): void {
    const seconds = Math.max(1, Math.min(40, Math.ceil(ticks / TICKS_PER_SECOND)));
    this.add({ kind: "scan-and-fire", weapon, maxDistance, seconds });
  }

  /** The robot as it will stand when the next command starts. */
  projected(): RobotState {
    return {
      ...this.robot,
      position: this.position,
      posture: this.posture,
      scanHeading: this.heading,
    };
  }
}

class LabBot implements Bot {
  private readonly rules: Ruleset;
  private readonly traits: Traits;
  private quietTurns = 0;
  private searchIndex = 0;
  private dropped = 0;

  constructor(private readonly options: BotOptions) {
    this.rules = options.rules ?? TUNED_RULES;
    this.traits = parseStyle(options.style);
  }

  droppedSegments(): number {
    return this.dropped;
  }

  plan(view: MatchState): TurnOrders {
    const team = view.teams.find((candidate) => candidate.id === this.options.teamId);
    if (team === undefined) throw new Error(`Unknown team ${this.options.teamId}.`);
    const rng = createRng(`${this.options.seed}:${team.id}:${view.turnNumber}`);
    const contacts = this.contacts(view, team);
    this.quietTurns = contacts.some((contact) => contact.seen) ? 0 : this.quietTurns + 1;
    const search = this.searchPoint(view, team);
    // Launcher robots lead: planning last, they would always have a teammate in front.
    const own = team.robots.filter((robot) => robot.hp > 0);
    const order = own.filter((robot) => robot.definition.primaryWeapon === "missile-launcher");
    order.push(...own.filter((robot) => !order.includes(robot)));
    const planned: TileCoord[] = [];

    const timelines: CommandTimeline[] = [];
    for (const robot of order) {
      const program = new Program(
        robot,
        Math.round(view.config.turnLengthSeconds * TICKS_PER_SECOND),
        this.rules,
      );
      this.planRobot({ view, team, rng, contacts, search, own, planned, program });
      if (program.position !== "dock") planned.push(program.position);
      const validated = validatedTimelinePrefix(
        view.arena,
        robot,
        team.homeSlot,
        program.segments,
        view.config,
        this.rules,
      );
      this.dropped += validated.droppedCount;
      if (validated.segments.length > 0) {
        timelines.push({ robotId: robot.id, segments: validated.segments });
      }
    }
    return { turnNumber: view.turnNumber, timelines };
  }

  private contacts(view: MatchState, team: TeamState): readonly Contact[] {
    const seen = view.teams
      .filter((other) => other.side !== team.side)
      .flatMap((other) => other.robots.filter(onArena))
      .map((robot): Contact => ({ at: robot.position, seen: true, hp: robot.hp }));
    const remembered = (view.lastKnownMarkers.get(team.id) ?? []).map((marker): Contact => ({
      at: marker.at,
      seen: false,
      hp: Number.POSITIVE_INFINITY,
    }));
    return [...seen, ...remembered];
  }

  /**
   * Where to look with no contact: each opponent's Home Area, the middle, then
   * the remaining corners, moving on once a robot has got there.
   */
  private searchPoint(view: MatchState, team: TeamState): TileCoord {
    const { arena } = view;
    const corner = (slot: number): TileCoord => centerOf(arena.homeAreas[slot]!.tiles);
    const opponents = view.teams.filter((other) => other.side !== team.side);
    const points = [
      ...opponents.map((other) => corner(other.homeSlot)),
      { x: Math.floor(arena.width / 2), y: Math.floor(arena.height / 2) },
      ...[0, 1, 2, 3]
        .filter((slot) => slot !== team.homeSlot)
        .filter((slot) => !opponents.some((other) => other.homeSlot === slot))
        .map(corner),
      corner(team.homeSlot),
    ].map((point) => standableNear(arena, point));
    const reached = team.robots.some(
      (robot) =>
        onArena(robot) &&
        floorEuclideanDistance(robot.position, points[this.searchIndex % points.length]!) <= 3,
    );
    if (reached) this.searchIndex += 1;
    return points[this.searchIndex % points.length]!;
  }

  private planRobot(context: RobotContext): void {
    const { view, program, contacts, search } = context;
    const { arena } = view;
    const nearest = (from: TileCoord): Contact | null =>
      contacts.reduce<Contact | null>(
        (best, contact) =>
          best === null || this.interest(from, contact) < this.interest(from, best)
            ? contact
            : best,
        null,
      );

    if (program.position === "dock") {
      const home = arena.homeAreas[context.team.homeSlot]!.tiles.filter((tile) =>
        canTraverse(program.posture, arena.tiles[tile.y]![tile.x]!.terrain),
      );
      if (home.length === 0) return;
      const target = nearest(centerOf(home));
      const goal = standableNear(arena, target?.at ?? search);
      const field = distanceField(arena, goal, this.rules);
      program.deploy(
        this.pickTile(
          context,
          home.map((tile) => ({ tile, ticks: 0, steps: [] })),
          target,
          goal,
          field(home[0]!),
        ).tile,
      );
    } else {
      const target = nearest(program.position);
      if (target !== null) this.openFire(context, target);
    }

    // Each pass moves and then scans; the last scan runs out the turn.
    for (let hop = 0; hop < 8 && program.remaining > 0; hop += 1) {
      const position = program.position as TileCoord;
      const target = nearest(position);
      const goal = standableNear(arena, target?.at ?? search);
      const hopTicks = this.hopTicks(program, target, hop);
      if (hopTicks > 0) {
        const here = distanceField(arena, goal, this.rules)(position);
        const choice = this.pickTile(
          context,
          reachableWithin(arena, position, hopTicks, this.rules),
          target,
          goal,
          here,
        );
        program.move(arena, choice.steps, this.traits.posture ? "ducking" : "upright");
      }
      const last =
        hopTicks === 0 || program.remaining <= this.scanTicks() + 2 * TICKS_PER_SECOND || hop === 7;
      this.scan(context, nearest(program.position as TileCoord), goal, last);
      if (last) return;
    }
  }

  /** Lower is more interesting: near, visible and nearly destroyed. */
  private interest(from: TileCoord, contact: Contact): number {
    return (
      floorEuclideanDistance(from, contact.at) +
      (contact.seen ? Math.min(contact.hp, 200) / 100 : 4)
    );
  }

  /** How long this robot moves next, or 0 to stay where it is. */
  private hopTicks(program: Program, target: Contact | null, hop: number): number {
    const spare = program.remaining - TICKS_PER_SECOND;
    if (spare <= 0) return 0;
    const distance =
      target === null
        ? Number.POSITIVE_INFINITY
        : floorEuclideanDistance(program.position as TileCoord, target.at);
    switch (this.traits.advance) {
      case "charge":
        return target?.seen === true && distance <= 4 ? 0 : Math.min(spare, 160);
      case "bound":
        return target?.seen === true && distance <= 6 ? 0 : Math.min(spare, 160);
      case "wait":
        if (hop > 0) return 0;
        // Shift into better cover nearby, or go looking after a quiet spell.
        return Math.min(
          spare,
          target?.seen !== true && this.quietTurns > PATIENCE_TURNS ? 300 : 80,
        );
    }
  }

  private scanTicks(): number {
    return (this.traits.advance === "charge" ? 1 : 3) * TICKS_PER_SECOND;
  }

  /**
   * Chooses where to stand. Distances are in tiles; the weights only have to
   * order the options sensibly, since every style shares them.
   */
  private pickTile(
    context: RobotContext,
    options: readonly ReachableTile[],
    target: Contact | null,
    goal: TileCoord,
    ticksFromHere: number,
  ): ReachableTile {
    const { view, rng, planned } = context;
    const { arena } = view;
    const field = distanceField(arena, goal, this.rules);
    const preferred = this.traits.advance === "charge" ? 4 : 7;
    const holding = this.traits.advance === "wait" && this.quietTurns <= PATIENCE_TURNS;
    const rough = options.map((option) => {
      const crowding = planned.reduce((sum, tile) => {
        const gap = floorEuclideanDistance(tile, option.tile);
        return sum + (gap === 0 ? 3 : gap === 1 ? 2 : gap === 2 ? 0.5 : 0);
      }, 0);
      const distance = target === null ? 0 : floorEuclideanDistance(option.tile, target.at);
      const progress = (ticksFromHere - field(option.tile)) / this.rules.movement.doubleTicks;
      const place =
        target?.seen === true
          ? -Math.abs(distance - preferred)
          : holding
            ? -option.ticks / this.rules.movement.doubleTicks
            : 2 * progress;
      return { option, score: place - crowding + rng.next() * 0.5 };
    });
    rough.sort((a, b) => b.score - a.score);
    const threat = target?.at ?? this.threatOnTheWay(arena, context, goal);
    if (!this.traits.cover && target?.seen !== true) return rough[0]!.option;
    let best = rough[0]!;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const candidate of rough.slice(0, SHORTLIST)) {
      const sight = scanSightStrength(arena, candidate.option.tile, threat);
      let score = candidate.score;
      if (target?.seen === true && sight === 0) score -= 4;
      if (this.traits.cover && sight > 0) {
        const cover = resolveCover({
          from: threat,
          to: candidate.option.tile,
          targetPosture: this.traits.posture ? "crouching" : "upright",
          arenaTileAt: (tile) => arena.tiles[tile.y]?.[tile.x],
          rules: this.rules,
        });
        if (cover.outcome === "cover") score -= 1.5 * (cover.coverClass - 1);
      }
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return best.option;
  }

  /** With no contact, expect trouble about 8 tiles ahead in the direction of travel. */
  private threatOnTheWay(arena: Arena, context: RobotContext, goal: TileCoord): TileCoord {
    const from =
      context.program.position === "dock"
        ? centerOf(arena.homeAreas[context.team.homeSlot]!.tiles)
        : context.program.position;
    const distance = Math.max(1, floorEuclideanDistance(from, goal));
    const ahead = Math.min(1, 8 / distance);
    return {
      x: Math.round(from.x + (goal.x - from.x) * ahead),
      y: Math.round(from.y + (goal.y - from.y) * ahead),
    };
  }

  private gun(context: RobotContext): WeaponId | null {
    return (
      availableWeapons(context.program.robot, context.program.segments).find(
        (weapon) => this.rules.weapons[weapon].damageRoll !== undefined,
      ) ?? null
    );
  }

  private canAim(context: RobotContext, weapon: WeaponId, target: TileCoord): boolean {
    return (
      previewAim(
        {
          arena: context.view.arena,
          shooter: context.program.projected(),
          target,
          weapon,
          authorizedContacts: [],
        },
        this.rules,
      ).status === "eligible"
    );
  }

  /**
   * Shoot from where the robot already stands: shells at an enemy in view or at
   * its last known tile, bullets only at an enemy in view.
   */
  private openFire(context: RobotContext, target: Contact): void {
    const { program, view } = context;
    const position = program.position as TileCoord;
    if (scanSightStrength(view.arena, position, target.at) === 0) return;
    if (!this.traits.explosives && !(this.traits.aim && target.seen)) return;
    program.face(target.at);
    if (this.traits.explosives) this.throwExplosives(context, target);
    if (!this.traits.aim || !target.seen) return;
    const gun = this.gun(context);
    if (gun === null || !this.canAim(context, gun, target.at)) return;
    const shots = Math.ceil(OPENING_FIRE_TICKS / this.rules.weapons[gun].firingIntervalTicks);
    for (let shot = 0; shot < shots && program.remaining > 0; shot += 1) {
      program.aim(gun, target.at);
    }
  }

  private throwExplosives(context: RobotContext, target: Contact): void {
    const { program } = context;
    const weapon = availableWeapons(program.robot, program.segments).find(
      (candidate) => this.rules.weapons[candidate].blast !== undefined,
    );
    if (weapon !== "missile-launcher" && weapon !== "grenade-launcher") return;
    if (!this.canAim(context, weapon, target.at)) return;
    if (!this.blastIsSafe(context, weapon, target.at)) return;
    program.aim(weapon, target.at);
    // Stay put until the shell has landed instead of walking after it.
    const flight = explosiveFlightTicks(
      weapon,
      program.position as TileCoord,
      target.at,
      this.rules,
    );
    const wait = flight - this.rules.weapons[weapon].firingIntervalTicks;
    const gun = this.gun(context);
    if (!this.traits.aim && gun !== null && wait > 0) {
      program.scan(gun, this.scanDistance(context, target), wait);
    }
  }

  /**
   * True when no robot of the Team can be inside the blast, wherever the shell
   * may land: only straight throws with a clear path and little scatter.
   */
  private blastIsSafe(
    context: RobotContext,
    weapon: "missile-launcher" | "grenade-launcher",
    target: TileCoord,
  ): boolean {
    const { program, view, own, planned } = context;
    const from = program.position as TileCoord;
    const { explosives, weapons } = this.rules;
    const distance = floorEuclideanDistance(from, target);
    if (!isWithinFrontArc(from, program.heading, target)) return false;
    const exact = weapon === "missile-launcher" ? explosives.missile : explosives.grenade;
    const scatter =
      distance <= exact.exactDistance
        ? 0
        : weapon === "grenade-launcher" && distance <= explosives.grenade.nearDistance
          ? Math.max(...explosives.scatterJitter.slice(0, 4).map(Math.abs))
          : null;
    if (scatter === null) return false;
    const pathIsClear = explosivePathTiles(from, target).every((tile) => {
      const terrain = view.arena.tiles[tile.y]?.[tile.x]?.terrain;
      return terrain !== undefined && !["wall", "outer-wall", "low-wall"].includes(terrain);
    });
    if (!pathIsClear) return false;
    const danger = weapons[weapon].blast!.radius + scatter;
    if (distance <= danger + 1) return false;
    const teammates = own.filter((robot) => robot.id !== program.robot.id).filter(onArena);
    return (
      teammates.every(
        (robot) => floorEuclideanDistance(robot.position, target) > danger + TEAMMATE_MARGIN,
      ) && planned.every((tile) => floorEuclideanDistance(tile, target) > danger + 1)
    );
  }

  /** Damage per second a weapon should do in Scan & Fire, by this bot's rules of thumb. */
  private expectedDamage(weapon: WeaponId): number {
    const { damageRoll, blast, scanFiringIntervalTicks } = this.rules.weapons[weapon];
    const roll = damageRoll ?? blast!.damageAtRadius[0]!;
    const hits = damageRoll === undefined ? EXPECTED_SHELL_HITS : EXPECTED_GUN_HITS;
    return ((roll.base + roll.mask / 2) * hits * TICKS_PER_SECOND) / scanFiringIntervalTicks;
  }

  /**
   * A launcher to scan with instead of the gun, and how far: only if it should
   * do more damage, and no farther than keeps its blast away from teammates in
   * the line of fire.
   */
  private launcherScan(
    context: RobotContext,
    target: Contact | null,
  ): { readonly weapon: WeaponId; readonly maxDistance: number } | null {
    if (!this.traits.explosives) return null;
    const { program, own, planned } = context;
    const from = program.position as TileCoord;
    const gun = this.gun(context);
    const weapon = availableWeapons(program.robot, program.segments).find(
      (candidate) => this.rules.weapons[candidate].blast !== undefined,
    );
    if (weapon === undefined) return null;
    if (gun !== null && this.expectedDamage(gun) >= this.expectedDamage(weapon)) return null;
    const { blast, maxRange } = this.rules.weapons[weapon];
    const { radius } = blast!;
    const teammates = [
      ...own
        .filter((robot) => robot.id !== program.robot.id)
        .flatMap((robot) => (onArena(robot) ? [robot.position] : [])),
      ...planned,
    ];
    // A teammate off to the side is only hit when an enemy stands right next to it.
    const maxDistance = teammates
      .filter((tile) => isWithinFrontArc(from, program.heading, tile))
      .reduce(
        (limit, tile) => Math.min(limit, floorEuclideanDistance(from, tile) - radius - 1),
        Math.min(maxRange, this.scanDistance(context, target)),
      );
    return maxDistance < MIN_LAUNCHER_SCAN ? null : { weapon, maxDistance };
  }

  private scanDistance(context: RobotContext, target: Contact | null): number {
    const gun = this.gun(context);
    const longest = gun === null ? 18 : this.rules.weapons[gun].maxRange;
    if (this.traits.fixedScan !== undefined) return Math.min(longest, this.traits.fixedScan);
    if (!this.traits.scan) return longest;
    if (target === null) return Math.min(longest, BLIND_SCAN_DISTANCE);
    const distance = floorEuclideanDistance(context.program.position as TileCoord, target.at);
    return Math.max(4, Math.min(longest, distance + (target.seen ? 3 : 4)));
  }

  private scan(
    context: RobotContext,
    target: Contact | null,
    goal: TileCoord,
    last: boolean,
  ): void {
    const { program } = context;
    const gun = this.gun(context);
    program.face(target?.at ?? goal);
    if (this.traits.posture && last) program.setPosture("crouching");
    if (program.remaining <= 0) return;
    const launcher = this.launcherScan(context, target);
    const weapon = launcher?.weapon ?? gun;
    if (weapon === null) return;
    program.scan(
      weapon,
      launcher?.maxDistance ?? this.scanDistance(context, target),
      last ? program.remaining : this.scanTicks(),
    );
  }
}

interface RobotContext {
  readonly view: MatchState;
  readonly team: TeamState;
  readonly rng: Rng;
  readonly contacts: readonly Contact[];
  readonly search: TileCoord;
  /** The Team's live robots. */
  readonly own: readonly RobotState[];
  /** Where robots planned earlier this turn will end up. */
  readonly planned: readonly TileCoord[];
  readonly program: Program;
}

export const createBot = (options: BotOptions): Bot => {
  const bot = new LabBot(options);
  return {
    plan: (view) => bot.plan(view),
    droppedSegments: () => bot.droppedSegments(),
  };
};
