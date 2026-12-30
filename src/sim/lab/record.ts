/**
 * What the balance lab remembers about one match (docs/balance-lab.md).
 *
 * A `Recorder` reads the engine's event stream, so it measures bot matches,
 * one-off situations and replays of real matches the same way. It keeps totals
 * rather than events: a record is a few kilobytes, and tens of thousands of
 * them fit in memory.
 */

import { resolveCover } from "../../engine/cover";
import { floorEuclideanDistance } from "../../engine/geometry";
import type { Ruleset } from "../../engine/ruleset";
import { rulesFor } from "../../engine/tunedRules";
import { resolveSurvivalOutcome } from "../../engine/survival";
import { computeVisibility } from "../../engine/visibility";
import type {
  CoverClass,
  MatchState,
  Posture,
  ResolutionEvent,
  RobotClass,
  TileCoord,
  TurnOrders,
  WeaponId,
} from "../../engine/types";

/** What dealt damage: a weapon in one fire mode, or a special command. */
export type DamageSource = `${WeaponId}/${"aim" | "scan"}` | "zap" | "time-bomb" | "self-destruct";

export const isBlastSource = (source: string): boolean =>
  /^(missile-launcher|grenade-launcher)\/|^time-bomb$|^self-destruct$/.test(source);

export interface TeamRecord {
  /** Damage by source, to enemies and to the Team's own robots (the shooter included). */
  readonly damage: Readonly<Record<string, number>>;
  readonly friendlyDamage: Readonly<Record<string, number>>;
  readonly kills: Readonly<Record<string, number>>;
  readonly teamKills: number;
  readonly survivors: number;
  /** Armor left as a share of the armor the Team started with. */
  readonly armorLeft: number;
}

/** `[shots, hits, damage]` */
export type ShotTally = readonly [number, number, number];

export interface MatchRecord {
  /** Index of the winning Team; null for a draw or a match stopped at the turn limit. */
  readonly winner: number | null;
  readonly capped: boolean;
  readonly turns: number;
  /** Turn numbers from 1; null when it never happened. */
  readonly firstContactTurn: number | null;
  readonly firstShotTurn: number | null;
  readonly firstKillTurn: number | null;
  /** Index of the Team that lost the first robot. */
  readonly firstLossTeam: number | null;
  readonly teams: readonly TeamRecord[];
  /**
   * Direct-fire shots at a robot, keyed
   * `weapon/mode|distance band|cover class|posture|scan setting band`.
   */
  readonly shots: Readonly<Record<string, ShotTally>>;
  /** Direct-fire shots at an empty tile. */
  readonly shotsAtNothing: number;
  readonly deaths: readonly (readonly [number, number])[];
  /** Turns planned by a Team with robots on the map, and how many had an enemy in view. */
  readonly plannedTurns: number;
  readonly plannedTurnsWithEnemy: number;
}

export const DISTANCE_BANDS = ["1-4", "5-8", "9-12", "13+"] as const;
export type DistanceBand = (typeof DISTANCE_BANDS)[number];

export const distanceBand = (distance: number): DistanceBand =>
  distance <= 4 ? "1-4" : distance <= 8 ? "5-8" : distance <= 12 ? "9-12" : "13+";

export interface ShotKey {
  readonly weapon: WeaponId;
  readonly mode: "aim" | "scan";
  readonly distance: DistanceBand;
  readonly cover: CoverClass;
  readonly posture: Posture;
  /** Band of Scan & Fire's Maximum Distance; `-` for aimed shots. */
  readonly setting: DistanceBand | "-";
}

const formatShotKey = (key: ShotKey): string =>
  `${key.weapon}/${key.mode}|${key.distance}|${key.cover}|${key.posture}|${key.setting}`;

export const parseShotKey = (key: string): ShotKey => {
  const [source, distance, cover, posture, setting] = key.split("|");
  const [weapon, mode] = source!.split("/");
  return {
    weapon: weapon as WeaponId,
    mode: mode as ShotKey["mode"],
    distance: distance as DistanceBand,
    cover: Number(cover) as CoverClass,
    posture: posture as Posture,
    setting: setting as ShotKey["setting"],
  };
};

interface TrackedRobot {
  readonly team: number;
  readonly side: number;
  readonly robotClass: RobotClass;
  position: TileCoord | "dock";
  posture: Posture;
  hp: number;
}

/** Per-robot totals, used by one-off situations. */
export interface RobotTally {
  shots: number;
  hits: number;
  damageDealt: number;
  damageTaken: number;
  kills: number;
  /** Engine ticks from the start of the first recorded turn. */
  firstSpottedTick: number | null;
  destroyedTick: number | null;
}

const add = (totals: Record<string, number>, key: string, amount: number): void => {
  totals[key] = (totals[key] ?? 0) + amount;
};

export class Recorder {
  private readonly robots = new Map<string, TrackedRobot>();
  private readonly teamIndex = new Map<string, number>();
  private readonly teams: {
    damage: Record<string, number>;
    friendlyDamage: Record<string, number>;
    kills: Record<string, number>;
    teamKills: number;
    armor: number;
  }[];
  private readonly shots: Record<string, [number, number, number]> = {};
  private readonly deaths: [number, number][] = [];
  readonly tallies = new Map<string, RobotTally>();
  private shotsAtNothing = 0;
  private plannedTurns = 0;
  private plannedTurnsWithEnemy = 0;
  private turns = 0;
  private elapsedTicks = 0;
  private firstContactTurn: number | null = null;
  private firstShotTurn: number | null = null;
  private firstKillTurn: number | null = null;
  private firstLossTeam: number | null = null;
  private state: MatchState;

  constructor(
    initial: MatchState,
    private readonly rules: Ruleset = rulesFor(initial.config),
  ) {
    this.state = initial;
    this.teams = initial.teams.map((team, index) => {
      this.teamIndex.set(team.id, index);
      return {
        damage: {},
        friendlyDamage: {},
        kills: {},
        teamKills: 0,
        armor: team.robots.reduce((sum, robot) => sum + robot.hp, 0),
      };
    });
    for (const team of initial.teams)
      for (const robot of team.robots)
        this.tallies.set(robot.id, {
          shots: 0,
          hits: 0,
          damageDealt: 0,
          damageTaken: 0,
          kills: 0,
          firstSpottedTick: null,
          destroyedTick: null,
        });
    this.track(initial);
  }

  private track(state: MatchState): void {
    state.teams.forEach((team, index) => {
      for (const robot of team.robots)
        this.robots.set(robot.id, {
          team: index,
          side: team.side,
          robotClass: robot.definition.class,
          position: robot.position,
          posture: robot.posture,
          hp: robot.hp,
        });
    });
  }

  /** Reads one resolved turn; `orders` supply the Scan & Fire settings. */
  turn(orders: TurnOrders, events: readonly ResolutionEvent[], after: MatchState): void {
    this.turns += 1;
    for (const team of this.state.teams) {
      if (!team.robots.some((robot) => robot.hp > 0 && robot.position !== "dock")) continue;
      this.plannedTurns += 1;
      if (computeVisibility(this.state, team.id).visibleEnemies.size > 0) {
        this.plannedTurnsWithEnemy += 1;
      }
    }
    const timelines = new Map(orders.timelines.map((entry) => [entry.robotId, entry.segments]));
    /** Mode and shot-table key of each direct-fire projectile still in the air. */
    const flying = new Map<string, { source: DamageSource; key: string | null }>();
    const lastFired = new Map<string, "aim" | "scan">();
    /** Whatever blew up or landed last; the damage events that follow belong to it. */
    let cause: { source: DamageSource; key: string | null } | null = null;
    const lastHitBy = new Map<string, { attacker: string; source: DamageSource }>();
    let lastTick = 0;

    for (const event of events) {
      lastTick = event.tick;
      switch (event.kind) {
        case "deployed":
        case "move-step": {
          const robot = this.robots.get(event.robotId);
          if (robot) robot.position = event.to;
          break;
        }
        case "posture-changed": {
          const robot = this.robots.get(event.robotId);
          if (robot) robot.posture = event.posture;
          break;
        }
        case "enemy-spotted": {
          this.firstContactTurn ??= this.turns;
          const tally = this.tallies.get(event.enemyId);
          if (tally) tally.firstSpottedTick ??= this.elapsedTicks + event.tick;
          break;
        }
        case "fired":
          this.firstShotTurn ??= this.turns;
          lastFired.set(event.shooterId, event.fireMode);
          break;
        case "projectile-launched": {
          const mode = lastFired.get(event.shooterId) ?? "aim";
          const source: DamageSource = `${event.weapon}/${mode}`;
          const tally = this.tallies.get(event.shooterId);
          if (tally) tally.shots += 1;
          const direct = this.rules.weapons[event.weapon].blast === undefined;
          const commandIndex = Number(event.projectileId.split(":").at(-3));
          const command = timelines.get(event.shooterId)?.[commandIndex];
          const key = direct
            ? this.shotKey(
                event.shooterId,
                event.weapon,
                mode,
                event.from,
                event.target,
                command?.kind === "scan-and-fire" ? command.maxDistance : null,
              )
            : null;
          if (direct && key === null) this.shotsAtNothing += 1;
          if (key !== null) (this.shots[key] ??= [0, 0, 0])[0] += 1;
          flying.set(event.projectileId, { source, key });
          break;
        }
        case "projectile-impacted":
          cause = flying.get(event.projectileId) ?? {
            source: `${event.weapon}/aim`,
            key: null,
          };
          break;
        case "bomb-exploded":
          cause = { source: "time-bomb", key: null };
          break;
        case "self-destructed":
          cause = { source: "self-destruct", key: null };
          break;
        case "damaged": {
          const source: DamageSource =
            event.damageKind === "zap" ? "zap" : (cause?.source ?? "time-bomb");
          const attacker = this.robots.get(event.sourceId);
          const target = this.robots.get(event.targetId);
          if (!attacker || !target) break;
          target.hp -= event.damage;
          const team = this.teams[attacker.team]!;
          const friendly = attacker.side === target.side;
          add(friendly ? team.friendlyDamage : team.damage, source, event.damage);
          const dealt = this.tallies.get(event.sourceId)!;
          if (!friendly) dealt.damageDealt += event.damage;
          this.tallies.get(event.targetId)!.damageTaken += event.damage;
          if (event.damageKind === "direct") {
            dealt.hits += 1;
            const cell = cause?.key == null ? undefined : this.shots[cause.key];
            if (cell) {
              cell[1] += 1;
              cell[2] += event.damage;
            }
          }
          lastHitBy.set(event.targetId, { attacker: event.sourceId, source });
          break;
        }
        case "destroyed": {
          const robot = this.robots.get(event.robotId);
          if (!robot) break;
          const victim = this.tallies.get(event.robotId)!;
          victim.destroyedTick ??= this.elapsedTicks + event.tick;
          this.firstKillTurn ??= this.turns;
          this.firstLossTeam ??= robot.team;
          if (robot.position !== "dock") this.deaths.push([robot.position.x, robot.position.y]);
          const hit = lastHitBy.get(event.robotId);
          const killer = hit && this.robots.get(hit.attacker);
          if (!hit || !killer) break;
          if (killer.side === robot.side) this.teams[killer.team]!.teamKills += 1;
          else {
            add(this.teams[killer.team]!.kills, hit.source, 1);
            this.tallies.get(hit.attacker)!.kills += 1;
          }
          break;
        }
        default:
          break;
      }
    }
    this.elapsedTicks += Math.max(lastTick, Math.round(after.config.turnLengthSeconds * 60));
    this.state = after;
    this.track(after);
  }

  private shotKey(
    shooterId: string,
    weapon: WeaponId,
    mode: "aim" | "scan",
    from: TileCoord,
    target: TileCoord,
    scanSetting: number | null,
  ): string | null {
    const side = this.robots.get(shooterId)?.side;
    for (const robot of this.robots.values()) {
      if (robot.hp <= 0 || robot.position === "dock" || robot.side === side) continue;
      if (robot.position.x !== target.x || robot.position.y !== target.y) continue;
      const cover = resolveCover({
        from,
        to: target,
        targetPosture: robot.posture,
        arenaTileAt: (tile) => this.state.arena.tiles[tile.y]?.[tile.x],
        rules: this.rules,
      });
      if (cover.outcome === "blocked") return null;
      return formatShotKey({
        weapon,
        mode,
        distance: distanceBand(floorEuclideanDistance(from, target)),
        cover: cover.coverClass,
        posture: robot.posture,
        setting: scanSetting === null ? "-" : distanceBand(scanSetting),
      });
    }
    return null;
  }

  finish(): MatchRecord {
    const outcome = resolveSurvivalOutcome(this.state.teams);
    const winners = this.state.teams.flatMap((team, index) =>
      outcome.status === "won" && team.side === outcome.side ? [index] : [],
    );
    return {
      winner: winners[0] ?? null,
      capped: outcome.status === "ongoing",
      turns: this.turns,
      firstContactTurn: this.firstContactTurn,
      firstShotTurn: this.firstShotTurn,
      firstKillTurn: this.firstKillTurn,
      firstLossTeam: this.firstLossTeam,
      teams: this.teams.map(({ armor, ...totals }, index) => {
        const robots = this.state.teams[index]!.robots;
        return {
          ...totals,
          survivors: robots.filter((robot) => robot.hp > 0).length,
          armorLeft:
            armor === 0 ? 0 : robots.reduce((sum, robot) => sum + Math.max(0, robot.hp), 0) / armor,
        };
      }),
      shots: this.shots,
      shotsAtNothing: this.shotsAtNothing,
      deaths: this.deaths,
      plannedTurns: this.plannedTurns,
      plannedTurnsWithEnemy: this.plannedTurnsWithEnemy,
    };
  }
}
