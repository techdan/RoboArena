/**
 * The turn as shots rather than events: each shot with who it was aimed at,
 * where it came down and whom it hurt. The log, the recap, the on-board
 * call-outs and the camera all read this one account, so they always agree.
 *
 * Built only from what the viewer may know (see `viewerEvents`).
 */

import { TICKS_PER_SECOND } from "../../engine/constants";
import type { MatchState, TileCoord, WeaponId } from "../../engine/types";
import type { ParticipantResolutionEvent } from "../net/protocol";
import {
  buildMovieTimeline,
  type MovieRobotSnapshot,
  type MovieTimeline,
} from "../../renderer/animations";
import { buildRoster, type MovieRoster } from "./roster";
import { viewerEvents } from "./viewerEvents";

export interface ShotHit {
  readonly robotId: string;
  readonly amount: number;
  readonly tick: number;
}

export type MissReason = Extract<
  ParticipantResolutionEvent,
  { readonly kind: "shot-missed" }
>["reason"];

export interface Shot {
  readonly id: string;
  readonly shooterId: string;
  readonly weapon: WeaponId;
  readonly fireMode: "aim" | "scan";
  readonly firedAt: number;
  readonly landsAt: number;
  readonly from: TileCoord;
  /** The tile the shooter chose. */
  readonly aimedAt: TileCoord;
  /** Where the viewer sees it come down. */
  readonly landedAt: TileCoord;
  /** The enemy of the shooter's that the viewer could see there as it was fired. */
  readonly targetId: string | null;
  readonly explosive: boolean;
  readonly hits: readonly ShotHit[];
  /** Why a bullet did not hit; null for hits, blasts and unseen targets. */
  readonly miss: { readonly reason: MissReason; readonly score?: number } | null;
}

export interface DamageEntry {
  readonly tick: number;
  readonly robotId: string;
  readonly amount: number;
  readonly damageKind: "direct" | "blast" | "zap";
  /** Absent when the viewer could not see who did it. */
  readonly sourceId?: string;
  readonly hpAfter: number;
}

export interface KillEntry {
  readonly tick: number;
  readonly robotId: string;
  /** Who landed the last hit, when the viewer saw them. */
  readonly killerId?: string;
  /** Set when the robot blew itself up on purpose. */
  readonly selfDestruct: boolean;
}

export interface ContactEntry {
  readonly tick: number;
  readonly robotId: string;
  readonly at: TileCoord;
  readonly kind: "spotted" | "lost";
}

export interface TurnStory {
  readonly turnNumber: number;
  readonly initialState: MatchState;
  readonly timeline: MovieTimeline;
  readonly roster: MovieRoster;
  readonly viewerTeamId: string | null;
  readonly shots: readonly Shot[];
  readonly damage: readonly DamageEntry[];
  readonly kills: readonly KillEntry[];
  readonly contacts: readonly ContactEntry[];
  /** Last tick on which anything the viewer can see happens. */
  readonly lastActionTick: number;
}

export const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

export const secondsOf = (tick: number): number => tick / TICKS_PER_SECOND;

/** Index of the snapshot on screen at `tick`. */
export const indexAtTick = (ticks: readonly number[], tick: number): number => {
  let low = 0;
  let high = ticks.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((ticks[middle] ?? Infinity) <= tick) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
};

/** The robot the viewer sees standing on a tile, a live one before a wreck. */
export const robotSeenAt = (
  timeline: MovieTimeline,
  tick: number,
  tile: TileCoord,
): MovieRobotSnapshot | null => {
  const robots = Object.values(
    timeline.snapshots[indexAtTick(timeline.ticks, tick)]?.robots ?? {},
  ).filter((robot) => robot.position !== "dock" && sameTile(robot.position, tile));
  return robots.find((robot) => !robot.destroyed) ?? robots[0] ?? null;
};

const EXPLOSIVE: ReadonlySet<WeaponId> = new Set(["missile-launcher", "grenade-launcher"]);

type Launched = Extract<ParticipantResolutionEvent, { readonly kind: "projectile-launched" }>;
type Fired = Extract<ParticipantResolutionEvent, { readonly kind: "fired" }>;

interface OpenShot {
  readonly launched: Launched;
  readonly fired: Fired | undefined;
  readonly targetId: string | null;
  landsAt: number;
  landedAt: TileCoord;
  hits: ShotHit[];
  miss: Shot["miss"];
}

/** Events that are bookkeeping rather than something to watch. */
const SILENT: ReadonlySet<ParticipantResolutionEvent["kind"]> = new Set([
  "turn-start",
  "turn-end",
  "command-start",
  "command-aborted",
  "last-known-marker",
]);

export const buildTurnStory = (
  initialState: MatchState,
  sent: readonly ParticipantResolutionEvent[],
  viewerTeamId: string | null,
): TurnStory => {
  const events = viewerEvents(initialState, sent, viewerTeamId);
  const timeline = buildMovieTimeline(initialState, events);
  const roster = buildRoster(initialState, events, viewerTeamId);
  const shots: OpenShot[] = [];
  const open = new Map<string, OpenShot>();
  const damage: DamageEntry[] = [];
  const kills: KillEntry[] = [];
  const contacts: ContactEntry[] = [];
  const lastHitBy = new Map<string, string | undefined>();
  const selfDestructed = new Set<string>();
  let lastActionTick = 0;

  timeline.ticks.forEach((tick, index) => {
    const now = timeline.snapshots[index];
    const before = timeline.snapshots[index - 1];
    const fired = new Map<string, Fired>();
    /** The shot whose results the next damage and miss events describe. */
    let landing: OpenShot | null = null;

    // Damage is applied one event at a time, so read health as it falls.
    const hp = new Map(
      Object.values(before?.robots ?? now?.robots ?? {}).map((robot) => [robot.id, robot.hp]),
    );

    for (const event of timeline.eventsByTick.get(tick) ?? []) {
      if (!SILENT.has(event.kind)) lastActionTick = Math.max(lastActionTick, tick);
      switch (event.kind) {
        case "fired":
          fired.set(event.shooterId, event);
          break;
        case "projectile-launched": {
          const order = fired.get(event.shooterId);
          const aimed = order?.target ?? event.target;
          const target = Object.values(before?.robots ?? {})
            .concat(Object.values(now?.robots ?? {}))
            .find(
              (robot) =>
                robot.teamId !== now?.robots[event.shooterId]?.teamId &&
                !robot.destroyed &&
                robot.position !== "dock" &&
                sameTile(robot.position, aimed) &&
                now?.robots[robot.id] !== undefined,
            );
          const shot: OpenShot = {
            launched: event,
            fired: order,
            targetId: target?.id ?? null,
            landsAt: tick,
            landedAt: event.target,
            hits: [],
            miss: null,
          };
          shots.push(shot);
          open.set(event.projectileId, shot);
          break;
        }
        case "projectile-impacted": {
          const shot = open.get(event.projectileId);
          landing = shot ?? null;
          if (shot === undefined) break;
          shot.landsAt = tick;
          shot.landedAt = event.target;
          break;
        }
        case "shot-missed":
          if (landing === null || landing.launched.shooterId !== event.shooterId) break;
          landing.miss = {
            reason: event.reason,
            ...(event.score === undefined ? {} : { score: event.score }),
          };
          break;
        case "damaged": {
          const left = Math.max(0, (hp.get(event.targetId) ?? 0) - event.damage);
          hp.set(event.targetId, left);
          damage.push({
            tick,
            robotId: event.targetId,
            amount: event.damage,
            damageKind: event.damageKind,
            ...(event.sourceId === undefined ? {} : { sourceId: event.sourceId }),
            hpAfter: left,
          });
          lastHitBy.set(event.targetId, event.sourceId);
          if (
            landing !== null &&
            event.damageKind !== "zap" &&
            event.sourceId === landing.launched.shooterId
          )
            landing.hits.push({ robotId: event.targetId, amount: event.damage, tick });
          break;
        }
        case "self-destructed":
          selfDestructed.add(event.robotId);
          landing = null;
          break;
        case "bomb-exploded":
          landing = null;
          break;
        case "destroyed": {
          const killerId = lastHitBy.get(event.robotId);
          kills.push({
            tick,
            robotId: event.robotId,
            ...(killerId === undefined ? {} : { killerId }),
            selfDestruct: selfDestructed.has(event.robotId),
          });
          break;
        }
        case "enemy-spotted":
          contacts.push({ tick, robotId: event.enemyId, at: event.at, kind: "spotted" });
          hp.set(event.enemyId, event.contact?.hp ?? hp.get(event.enemyId) ?? 0);
          break;
        case "enemy-lost":
          contacts.push({ tick, robotId: event.enemyId, at: event.lastSeenAt, kind: "lost" });
          break;
        default:
          break;
      }
    }
  });

  return {
    turnNumber: initialState.turnNumber,
    initialState,
    timeline,
    roster,
    viewerTeamId,
    shots: shots.map(({ launched, fired, targetId, landsAt, landedAt, hits, miss }) => ({
      id: launched.projectileId,
      shooterId: launched.shooterId,
      weapon: launched.weapon,
      fireMode: fired?.fireMode ?? "aim",
      firedAt: launched.tick,
      landsAt,
      from: launched.from,
      aimedAt: fired?.target ?? launched.target,
      landedAt,
      targetId,
      explosive: EXPLOSIVE.has(launched.weapon),
      hits,
      miss,
    })),
    damage,
    kills,
    contacts,
    lastActionTick,
  };
};
