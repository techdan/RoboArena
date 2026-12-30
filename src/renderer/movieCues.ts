/**
 * What happens on one beat of the movie, as cues with the moment each is seen.
 *
 * The delays match the ones the scene draws with: a shot that lands on a later
 * tick arrives with its own beat; an older one is given the flight time the
 * scene picks for it, and what it does waits for that.
 */

import type { TileCoord, WeaponId } from "../engine/types";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import {
  grenadeFlightSeconds,
  missileFlightSeconds,
  tracerFlightSeconds,
} from "../renderer3d/kinematics";
import { projectileFlightSeconds, type MovieTimeline } from "./animations";
import type { MovieCue } from "./movieFeed";
import { planMovement } from "./motion";

export interface TimedCue {
  readonly cue: MovieCue;
  /** Seconds after the beat starts, at 1x. */
  readonly delay: number;
}

/** Shots of one burst leave the barrel this far apart. */
export const SHOT_STAGGER_SECONDS = 0.05;
/** A wreck goes up this long after the shot that caused it. */
export const DEATH_DELAY_SECONDS = 0.08;
/** How long a deploying robot takes to fall. */
export const DEPLOY_DROP_SECONDS = 0.7;

const EXPLOSIVE: ReadonlySet<WeaponId> = new Set(["missile-launcher", "grenade-launcher"]);

type Launched = Extract<ParticipantResolutionEvent, { readonly kind: "projectile-launched" }>;

/** Seconds at 1x from muzzle to target, however the shot is timed. */
export const flightSeconds = (timeline: MovieTimeline, launch: Launched): number => {
  const tiles = Math.hypot(launch.target.x - launch.from.x, launch.target.y - launch.from.y);
  return (
    projectileFlightSeconds(timeline.projectileImpactTicks, launch) ??
    (launch.weapon === "missile-launcher"
      ? missileFlightSeconds(tiles)
      : launch.weapon === "grenade-launcher"
        ? grenadeFlightSeconds(tiles)
        : tracerFlightSeconds(tiles))
  );
};

export const cuesForBeat = (timeline: MovieTimeline, index: number): readonly TimedCue[] => {
  const tick = timeline.ticks[index];
  const now = timeline.snapshots[index];
  if (tick === undefined || now === undefined) return [];
  const before = timeline.snapshots[index - 1];
  const events = timeline.eventsByTick.get(tick) ?? [];
  const cues: TimedCue[] = [];
  const add = (cue: MovieCue, delay = 0) => cues.push({ cue, delay });
  const placeOf = (id: string): TileCoord | null => {
    const position = now.robots[id]?.position ?? before?.robots[id]?.position;
    return position === undefined || position === "dock" ? null : position;
  };

  /** Shots fired on this beat, for results that share it. */
  const flights = new Map<string, number>();
  const byProjectile = new Map<string, Launched>();
  const missed = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "projectile-launched") {
      // Shot numbers repeat, so a round that lands on a later beat must not
      // delay the hit of the one landing now.
      if (landsBy(timeline, event.projectileId, tick))
        flights.set(`${event.shooterId}#${event.shotIndex}`, flightSeconds(timeline, event));
      byProjectile.set(event.projectileId, event);
    } else if (event.kind === "shot-missed") {
      missed.set(`${event.shooterId}#${event.shotIndex}`, event.reason);
    }
  }
  const landsAfter = (shooterId: string | undefined, shotIndex: number | undefined): number =>
    flights.get(`${shooterId ?? "?"}#${shotIndex ?? "?"}`) ?? 0;
  const launchOf = (projectileId: string): Launched | undefined =>
    byProjectile.get(projectileId) ?? findLaunch(timeline, index, projectileId);

  const diesAfter = new Map<string, number>();
  for (const event of events) {
    const at = "robotId" in event ? placeOf(event.robotId) : null;
    switch (event.kind) {
      case "projectile-launched":
        add(
          {
            tick,
            kind: "shot",
            robotId: event.shooterId,
            weapon: event.weapon,
            at: event.from,
            toward: event.target,
          },
          (event.shotIndex % 3) * SHOT_STAGGER_SECONDS,
        );
        break;
      case "projectile-impacted": {
        const launch = launchOf(event.projectileId);
        const reason =
          launch === undefined ? undefined : missed.get(`${launch.shooterId}#${launch.shotIndex}`);
        add(
          {
            tick,
            kind: "impact",
            weapon: event.weapon,
            at: event.target,
            result: EXPLOSIVE.has(event.weapon)
              ? "blast"
              : reason === "sight-blocked"
                ? "blocked"
                : event.outcome,
            ...(launch === undefined ? {} : { shooterId: launch.shooterId }),
          },
          launch === undefined ? 0 : landsAfter(launch.shooterId, launch.shotIndex),
        );
        break;
      }
      case "damaged": {
        const target = placeOf(event.targetId);
        const armor = now.robots[event.targetId]?.armor ?? 0;
        const delay = landsAfter(event.sourceId, event.shotIndex);
        diesAfter.set(event.targetId, Math.max(delay, diesAfter.get(event.targetId) ?? 0));
        if (target === null) break;
        add(
          {
            tick,
            kind: "damage",
            robotId: event.targetId,
            at: target,
            amount: event.damage,
            share: armor > 0 ? Math.min(1, event.damage / armor) : 0,
            damageKind: event.damageKind,
            ...(event.sourceId === undefined ? {} : { sourceId: event.sourceId }),
          },
          delay,
        );
        break;
      }
      case "destroyed":
        if (at !== null)
          add(
            { tick, kind: "destroyed", robotId: event.robotId, at },
            (diesAfter.get(event.robotId) ?? 0) + DEATH_DELAY_SECONDS,
          );
        break;
      case "move-step": {
        const from = before?.robots[event.robotId]?.position;
        add({
          tick,
          kind: "move",
          robotId: event.robotId,
          at: event.to,
          double:
            from !== undefined &&
            from !== "dock" &&
            (planMovement(from, event.to, 1)?.kind ?? "single") !== "single",
        });
        break;
      }
      case "deployed":
        add({ tick, kind: "deploy", robotId: event.robotId, at: event.to });
        add({ tick, kind: "land", robotId: event.robotId, at: event.to }, DEPLOY_DROP_SECONDS);
        break;
      case "posture-changed":
        if (at !== null) add({ tick, kind: "posture", robotId: event.robotId, at });
        break;
      case "scan-rotated":
        if (at !== null) add({ tick, kind: "turn", robotId: event.robotId, at });
        break;
      case "scan-target-acquired": {
        const target = placeOf(event.targetId);
        if (target !== null) add({ tick, kind: "lock-on", robotId: event.shooterId, at: target });
        break;
      }
      case "enemy-spotted":
        add({ tick, kind: "spotted", robotId: event.enemyId, at: event.at });
        break;
      case "enemy-lost":
        add({ tick, kind: "lost", robotId: event.enemyId, at: event.lastSeenAt });
        break;
      case "zapped":
        add({ tick, kind: "zap", robotId: event.shooterId, at: event.at });
        break;
      case "bomb-placed":
        add({ tick, kind: "bomb-placed", robotId: event.robotId, at: event.at });
        break;
      case "bomb-exploded":
        add({ tick, kind: "explosion", source: "bomb", at: event.at });
        break;
      case "self-destructed":
        add({ tick, kind: "explosion", source: "self-destruct", at: event.at });
        break;
      default:
        break;
    }
  }
  return cues.sort((left, right) => left.delay - right.delay);
};

/** False for a round that is still in the air after `tick`. */
export const landsBy = (timeline: MovieTimeline, projectileId: string, tick: number): boolean =>
  (timeline.projectileImpactTicks.get(projectileId) ?? tick) <= tick;

/** A shot landing now left on an earlier beat, a second or so back. */
const findLaunch = (
  timeline: MovieTimeline,
  index: number,
  projectileId: string,
): Launched | undefined => {
  for (let back = index - 1; back >= 0; back -= 1) {
    for (const event of timeline.eventsByTick.get(timeline.ticks[back] ?? -1) ?? [])
      if (event.kind === "projectile-launched" && event.projectileId === projectileId) return event;
  }
  return undefined;
};
