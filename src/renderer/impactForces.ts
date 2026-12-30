/**
 * Which way each hit in a turn movie pushes its robot, and how hard.
 *
 * Direct hits push away from the shooter; blasts push away from where they went
 * off, which is often not where the shooter stood. When the viewer was not told
 * what hit a robot, the force has no direction: guessing one would tell them
 * something false. Only the events already sent to the viewer are read, so this
 * can never give away a hidden shooter.
 *
 * Computed once per timeline so that scrubbing to a wreck and watching it fall
 * read the same killing blow.
 */

import { WEAPON_CATALOG_DATA } from "../engine/catalogData";
import { TIME_BOMB_BLAST } from "../engine/constants";
import { floorEuclideanDistance } from "../engine/geometry";
import type { TileCoord } from "../engine/types";
import type { ParticipantDamageEvent } from "../lib/net/protocol";
import type { MovieTimeline } from "./animations";

export interface ImpactForce {
  /** Unit board direction of the push; null is a straight-up jolt. */
  readonly away: { readonly x: number; readonly y: number } | null;
  /** See `impactStrength`. */
  readonly strength: number;
}

export interface ImpactForces {
  /** Keyed by the event object held in the timeline. */
  readonly byEvent: ReadonlyMap<ParticipantDamageEvent, ImpactForce>;
  /** The last hit each destroyed robot took, by robot id. */
  readonly killingBlows: ReadonlyMap<string, ImpactForce>;
}

/** Strength of a typical 20-damage hit; a graze is about 0.5, a missile 1.9. */
export const TYPICAL_IMPACT = 0.9;

export const impactStrength = (damage: number): number =>
  TYPICAL_IMPACT * Math.sqrt(Math.max(0, damage) / 20);

interface Blast {
  readonly at: TileCoord;
  readonly radius: number;
  readonly sourceId: string | undefined;
  readonly shotIndex: number | undefined;
}

const awayFrom = (from: TileCoord, to: TileCoord): ImpactForce["away"] => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  return length === 0 ? null : { x: dx / length, y: dy / length };
};

/** The one blast that explains this damage, or undefined when that is unclear. */
const blastBehind = (
  event: ParticipantDamageEvent,
  target: TileCoord,
  blasts: readonly Blast[],
): Blast | undefined => {
  const candidates = blasts.filter((blast) => {
    const distance = floorEuclideanDistance(blast.at, target);
    if (distance > blast.radius) return false;
    if (event.sourceId === undefined) return true;
    return (
      blast.sourceId === event.sourceId &&
      blast.shotIndex === event.shotIndex &&
      (event.radius === undefined || event.radius === distance)
    );
  });
  return candidates.length === 1 ? candidates[0] : undefined;
};

export const buildImpactForces = (timeline: MovieTimeline): ImpactForces => {
  const byEvent = new Map<ParticipantDamageEvent, ImpactForce>();
  const lastHit = new Map<string, ImpactForce>();
  const killingBlows = new Map<string, ImpactForce>();
  const shots = new Map<string, { readonly sourceId: string; readonly shotIndex: number }>();

  timeline.ticks.forEach((tick, index) => {
    const events = timeline.eventsByTick.get(tick) ?? [];
    const blasts: Blast[] = [];
    for (const event of events) {
      if (event.kind === "projectile-launched") {
        shots.set(event.projectileId, { sourceId: event.shooterId, shotIndex: event.shotIndex });
      } else if (event.kind === "projectile-impacted" && event.outcome === "blast") {
        const shot = shots.get(event.projectileId);
        blasts.push({
          at: event.target,
          radius: WEAPON_CATALOG_DATA[event.weapon].blast?.radius ?? 0,
          sourceId: shot?.sourceId,
          shotIndex: shot?.shotIndex,
        });
      } else if (event.kind === "bomb-exploded" || event.kind === "self-destructed") {
        blasts.push({
          at: event.at,
          radius: TIME_BOMB_BLAST.radius,
          sourceId: event.kind === "bomb-exploded" ? event.ownerId : event.robotId,
          shotIndex: 0,
        });
      }
    }

    // A robot lost from sight on this tick is only in the snapshot before it.
    const tileOf = (id: string | undefined): TileCoord | undefined => {
      if (id === undefined) return undefined;
      const position = (
        timeline.snapshots[index]?.robots[id] ?? timeline.snapshots[index - 1]?.robots[id]
      )?.position;
      return position === "dock" ? undefined : position;
    };

    for (const event of events) {
      if (event.kind === "damaged") {
        const target = tileOf(event.targetId);
        const origin =
          target === undefined
            ? undefined
            : event.damageKind === "blast"
              ? blastBehind(event, target, blasts)?.at
              : tileOf(event.sourceId);
        const force: ImpactForce = {
          away: target === undefined || origin === undefined ? null : awayFrom(origin, target),
          strength: impactStrength(event.damage),
        };
        byEvent.set(event, force);
        lastHit.set(event.targetId, force);
      } else if (event.kind === "destroyed") {
        const blow = lastHit.get(event.robotId);
        if (blow !== undefined) killingBlows.set(event.robotId, blow);
      }
    }
  });
  return { byEvent, killingBlows };
};
