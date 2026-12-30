/**
 * Turns a turn movie into timed sound cues.
 *
 * The timing copies the 3D scene (`BattleScene3D.playEvents`): a cue belongs to
 * the beat its event is on, plus the same delay the picture uses for a shot in
 * flight, a robot dropping in or a wreck going up.
 *
 * What may be heard is decided here, and there are three rules:
 *
 *  1. Only events already sent to this viewer are read, never anything else.
 *  2. `command-start` is never used. It names what a visible enemy is about to
 *     do, including arming a Time Bomb, which only its owner may know.
 *  3. A player's own shot can be marked "hit" when it struck a robot they
 *     cannot see. Unless they were also sent the damage, it sounds like a miss.
 */

import { TICKS_PER_SECOND } from "../engine/constants";
import type { Arena, Posture, RobotClass, TileCoord, WeaponId } from "../engine/types";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import {
  projectileFlightSeconds,
  type MovieRobotSnapshot,
  type MovieTimeline,
} from "../renderer/animations";
import { planMovement } from "../renderer/motion";
import {
  grenadeFlightSeconds,
  missileFlightSeconds,
  tracerFlightSeconds,
} from "../renderer3d/kinematics";
import type { EffectId } from "./catalog";

export interface SoundCue {
  /** Tick of the beat this belongs to. */
  readonly tick: number;
  /** Seconds after the beat begins, at normal speed. */
  readonly delay: number;
  readonly effect: EffectId;
  /** 0 to 1, on top of the effect's own level. */
  readonly gain: number;
  readonly at: TileCoord;
  /** Where a moving sound ends up. */
  readonly to?: TileCoord;
  /** How long a lasting sound goes on, at normal speed. */
  readonly seconds?: number;
}

export type SoundCues = ReadonlyMap<number, readonly SoundCue[]>;

/** Gap the scene leaves between rounds fired on one tick. */
const ROUND_GAP_SECONDS = 0.05;
/** How long a deploying robot falls (`DEPLOY_DROP_SECONDS` in the scene). */
const DEPLOY_DROP_SECONDS = 0.7;
/** How long after the killing hit the scene blows a wreck up. */
const WRECK_DELAY_SECONDS = 0.08;
/** A direct hit from here up rings the heavy plate. Shots do 6 to 23 damage. */
const HEAVY_HIT_DAMAGE = 16;
/** Turret or posture changes closer than this are one movement. */
const SAME_MOVEMENT_TICKS = 12;

const SHOTS: Readonly<Record<WeaponId, EffectId>> = {
  rifle: "rifle-shot",
  "burst-gun": "burst-shot",
  "auto-rifle": "machine-gun-shot",
  "missile-launcher": "missile-launch",
  "grenade-launcher": "grenade-launch",
};

/**
 * Footstep and the moments in a one-tile walk when it is heard, as fractions of
 * the walk. They sit on landings measured from the rigs, but only the main
 * strides: a rig pads four to ten feet a tile, which as sound is a rattle.
 */
const STEPS: Readonly<
  Record<RobotClass, { readonly effect: EffectId; readonly falls: readonly number[] }>
> = {
  rifle: { effect: "step-strider", falls: [0.25, 0.75] },
  burst: { effect: "step-hound", falls: [0.15, 0.55, 0.95] },
  auto: { effect: "step-crab", falls: [0.25, 0.55, 0.85] },
  missile: { effect: "step-titan", falls: [0.2, 0.75] },
  stealth: { effect: "step-hound", falls: [0.15, 0.55, 0.95] },
};

const HEIGHT: Readonly<Record<Posture, number>> = { upright: 2, ducking: 1, crouching: 0 };

const flightSeconds = (
  timeline: MovieTimeline,
  event: Extract<ParticipantResolutionEvent, { readonly kind: "projectile-launched" }>,
): number => {
  const tiles = Math.hypot(event.target.x - event.from.x, event.target.y - event.from.y);
  return (
    projectileFlightSeconds(timeline.projectileImpactTicks, event) ??
    (event.weapon === "missile-launcher"
      ? missileFlightSeconds(tiles)
      : event.weapon === "grenade-launcher"
        ? grenadeFlightSeconds(tiles)
        : tracerFlightSeconds(tiles))
  );
};

const sameTile = (left: TileCoord | undefined, right: TileCoord): boolean =>
  left !== undefined && left.x === right.x && left.y === right.y;

/** Louder for harder hits: a graze is about 0.55, anything from 20 damage is full. */
const hitGain = (damage: number): number =>
  Math.min(1, Math.max(0.5, Math.sqrt(Math.max(0, damage) / 20)));

export const buildSoundCues = (timeline: MovieTimeline, arena: Arena): SoundCues => {
  const cues = new Map<number, SoundCue[]>();
  const add = (cue: SoundCue): void => {
    const atTick = cues.get(cue.tick);
    if (atTick === undefined) cues.set(cue.tick, [cue]);
    else atTick.push(cue);
  };

  /** Rounds in the air: who fired them, so a landing can be matched to its shot. */
  const rounds = new Map<string, { readonly shot: string; readonly shotIndex: number }>();
  const lastPosture = new Map<string, { readonly tick: number; readonly rising: boolean }>();
  const turning = new Map<string, { readonly from: number; to: number; readonly at: TileCoord }>();
  const selfDestructed = new Set<string>();

  // A step is cut short when the robot's next one begins sooner.
  const nextStep = new Map<ParticipantResolutionEvent, number>();
  const openStep = new Map<string, ParticipantResolutionEvent>();
  for (const tick of timeline.ticks) {
    for (const event of timeline.eventsByTick.get(tick) ?? []) {
      if (event.kind !== "move-step") continue;
      const previous = openStep.get(event.robotId);
      if (previous !== undefined) nextStep.set(previous, tick);
      openStep.set(event.robotId, event);
    }
  }

  const finishTurn = (robotId: string): void => {
    const turn = turning.get(robotId);
    if (turn === undefined) return;
    turning.delete(robotId);
    add({
      tick: turn.from,
      delay: 0,
      effect: "servo-turn",
      gain: 1,
      at: turn.at,
      seconds: (turn.to - turn.from) / TICKS_PER_SECOND + 0.16,
    });
  };

  timeline.ticks.forEach((tick, index) => {
    const events = timeline.eventsByTick.get(tick) ?? [];
    const now = timeline.snapshots[index]?.robots ?? {};
    const before = timeline.snapshots[index - 1]?.robots ?? {};
    const tileOf = (robot: MovieRobotSnapshot | undefined): TileCoord | undefined =>
      robot === undefined || robot.position === "dock" ? undefined : robot.position;
    // A robot lost from sight on this tick is only in the snapshot before it.
    const whereIs = (id: string): TileCoord | undefined => tileOf(now[id]) ?? tileOf(before[id]);

    // How long after this beat begins each round lands: its flight time when it
    // was also fired on this tick, nothing when it was already in the air. Kept
    // per round, because a gun's next shot can leave as its last one lands.
    const flights = new Map<string, number>();
    const landings = new Map<string, number>();
    for (const event of events) {
      if (event.kind === "projectile-launched") {
        flights.set(event.projectileId, flightSeconds(timeline, event));
        rounds.set(event.projectileId, {
          shot: `${event.shooterId}#${event.shotIndex}`,
          shotIndex: event.shotIndex,
        });
      } else if (event.kind === "projectile-impacted") {
        const round = rounds.get(event.projectileId);
        if (round !== undefined) landings.set(round.shot, flights.get(event.projectileId) ?? 0);
      }
    }
    const delayOf = (sourceId: string | undefined, shotIndex: number | undefined): number =>
      landings.get(`${sourceId ?? "?"}#${shotIndex ?? "?"}`) ?? 0;

    const fired = new Set<string>();
    for (const event of events) {
      switch (event.kind) {
        case "projectile-launched": {
          // One pull of the trigger is one sound, however many rounds it sends.
          const trigger = `${event.shooterId}:${event.weapon}`;
          if (!fired.has(trigger)) {
            fired.add(trigger);
            add({ tick, delay: 0, effect: SHOTS[event.weapon], gain: 1, at: event.from });
          }
          if (event.weapon === "missile-launcher") {
            add({
              tick,
              delay: 0.05,
              effect: "missile-flight",
              gain: 1,
              at: event.from,
              to: event.target,
              seconds: Math.max(0.1, (flights.get(event.projectileId) ?? 0) - 0.05),
            });
          }
          break;
        }

        case "projectile-impacted": {
          const round = rounds.get(event.projectileId);
          const delay =
            (flights.get(event.projectileId) ?? 0) +
            ((round?.shotIndex ?? 0) % 3) * ROUND_GAP_SECONDS;
          if (event.weapon === "missile-launcher" || event.weapon === "grenade-launcher") {
            const effect =
              event.weapon === "missile-launcher" ? "missile-impact" : "grenade-impact";
            add({ tick, delay, effect, gain: 1, at: event.target });
            break;
          }
          const seenHit = events.some(
            (other) =>
              other.kind === "damaged" &&
              other.damageKind === "direct" &&
              ((other.sourceId !== undefined &&
                `${other.sourceId}#${other.shotIndex ?? "?"}` === round?.shot) ||
                sameTile(whereIs(other.targetId), event.target)),
          );
          if (event.outcome === "hit" && seenHit) break;
          const terrain = arena.tiles[event.target.y]?.[event.target.x]?.terrain;
          const blocked = events.some(
            (other) =>
              other.kind === "shot-missed" &&
              other.reason === "sight-blocked" &&
              `${other.shooterId}#${other.shotIndex}` === round?.shot,
          );
          const stone = terrain === "wall" || terrain === "low-wall" || terrain === "outer-wall";
          add({
            tick,
            delay,
            effect: blocked || stone ? "miss-wall" : "miss-ground",
            gain: 0.9,
            at: event.target,
          });
          break;
        }

        case "damaged": {
          const at = whereIs(event.targetId);
          if (at === undefined) break;
          const delay = delayOf(event.sourceId, event.shotIndex);
          if (event.damageKind === "zap") {
            add({ tick, delay, effect: "zap-hit", gain: 1, at });
          } else if (event.damageKind === "blast") {
            // The blast itself is the sound; the plate answers just behind it.
            const gain = 0.6 * hitGain(event.damage);
            add({ tick, delay: delay + 0.03, effect: "armour-hit-heavy", gain, at });
          } else {
            add({
              tick,
              delay: delay + ((event.shotIndex ?? 0) % 3) * ROUND_GAP_SECONDS,
              effect: event.damage >= HEAVY_HIT_DAMAGE ? "armour-hit-heavy" : "armour-hit-light",
              gain: hitGain(event.damage),
              at,
            });
          }
          break;
        }

        case "destroyed": {
          const at = whereIs(event.robotId);
          // A self-destructing robot's own blast already is its end.
          if (at === undefined || selfDestructed.has(event.robotId)) break;
          let delay = 0;
          for (const other of events) {
            if (other.kind === "damaged" && other.targetId === event.robotId)
              delay = Math.max(delay, delayOf(other.sourceId, other.shotIndex));
          }
          add({
            tick,
            delay: delay + WRECK_DELAY_SECONDS,
            effect: "robot-destroyed",
            gain: 1,
            at,
          });
          break;
        }

        case "zapped":
          add({ tick, delay: 0, effect: "zap", gain: 1, at: event.at });
          break;
        case "bomb-placed":
          add({ tick, delay: 0, effect: "bomb-arm", gain: 1, at: event.at });
          break;
        case "bomb-exploded":
          add({ tick, delay: 0, effect: "bomb-blast", gain: 1, at: event.at });
          break;
        case "self-destructed":
          selfDestructed.add(event.robotId);
          add({ tick, delay: 0, effect: "self-destruct", gain: 1, at: event.at });
          break;

        case "deployed":
          add({
            tick,
            delay: 0,
            effect: "deploy-fall",
            gain: 1,
            at: event.to,
            seconds: DEPLOY_DROP_SECONDS,
          });
          add({
            tick,
            delay: DEPLOY_DROP_SECONDS,
            effect: "deploy-landing",
            gain: 1,
            at: event.to,
          });
          break;

        case "move-step": {
          const robot = now[event.robotId];
          const from = tileOf(before[event.robotId]);
          const plan = from === undefined ? null : planMovement(from, event.to, 1);
          if (robot === undefined || plan === null) break;
          const next = nextStep.get(event);
          const seconds = Math.min(
            plan.durationMs / 1000,
            next === undefined ? Infinity : (next - tick) / TICKS_PER_SECOND,
          );
          const step = STEPS[robot.robotClass];
          // A leap has one landing, at the end; a walk is heard stride by stride.
          const leap = plan.kind === "double-straight";
          for (const fall of leap ? [1] : step.falls) {
            // Two tiles in quick succession must not double the strides.
            if (!leap && seconds < 0.25 && fall !== step.falls[0]) continue;
            add({ tick, delay: fall * seconds, effect: step.effect, gain: 1, at: event.to });
          }
          break;
        }

        case "posture-changed": {
          const at = whereIs(event.robotId);
          const was = before[event.robotId]?.posture;
          if (at === undefined || was === undefined || was === event.posture) break;
          const rising = HEIGHT[event.posture] > HEIGHT[was];
          const last = lastPosture.get(event.robotId);
          lastPosture.set(event.robotId, { tick, rising });
          if (
            last !== undefined &&
            last.rising === rising &&
            tick - last.tick <= SAME_MOVEMENT_TICKS
          )
            break;
          add({ tick, delay: 0, effect: rising ? "posture-up" : "posture-down", gain: 1, at });
          break;
        }

        case "scan-rotated": {
          const at = whereIs(event.robotId);
          if (at === undefined) break;
          const turn = turning.get(event.robotId);
          if (turn !== undefined && tick - turn.to <= SAME_MOVEMENT_TICKS) turn.to = tick;
          else {
            finishTurn(event.robotId);
            turning.set(event.robotId, { from: tick, to: tick, at });
          }
          break;
        }

        default:
          break;
      }
    }
  });
  for (const robotId of [...turning.keys()]) finishTurn(robotId);

  for (const list of cues.values()) list.sort((left, right) => left.delay - right.delay);
  return cues;
};
