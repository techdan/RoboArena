/** Turns an effect's name into finished samples at the loudness the mix asks for. */

import { effectDefinition, type EffectId } from "../catalog";
import { createSoundRandom, type RandomSource } from "../random";
import { cleaned, edged, SAMPLE_RATE, type Signal } from "./dsp";
import * as impacts from "./impacts";
import * as controls from "./interface";
import { fromDb, loudnessOf, peakOf, truePeakOf } from "./measure";
import * as movement from "./movement";
import * as weapons from "./weapons";

/** No finished effect peaks above this, even between samples. */
export const PEAK_CEILING_DB = -1;

const RECIPES: Readonly<Record<EffectId, (random: RandomSource) => Signal>> = {
  "rifle-shot": weapons.rifleShot,
  "burst-shot": weapons.burstShot,
  "machine-gun-shot": weapons.machineGunShot,
  "missile-launch": weapons.missileLaunch,
  "missile-flight": weapons.missileFlight,
  "missile-impact": weapons.missileImpact,
  "grenade-launch": weapons.grenadeLaunch,
  "grenade-impact": weapons.grenadeImpact,
  "bomb-arm": weapons.bombArm,
  "bomb-blast": weapons.bombBlast,
  "self-destruct": weapons.selfDestruct,
  zap: weapons.zap,
  "zap-hit": weapons.zapHit,
  "armour-hit-light": impacts.armourHitLight,
  "armour-hit-heavy": impacts.armourHitHeavy,
  "miss-ground": impacts.missGround,
  "miss-wall": impacts.missWall,
  "robot-destroyed": impacts.robotDestroyed,
  "step-strider": movement.stepStrider,
  "step-hound": movement.stepHound,
  "step-crab": movement.stepCrab,
  "step-titan": movement.stepTitan,
  "posture-down": movement.postureDown,
  "posture-up": movement.postureUp,
  "servo-turn": movement.servoTurn,
  "deploy-fall": movement.deployFall,
  "deploy-landing": movement.deployLanding,
  "ui-order-added": controls.orderAdded,
  "ui-undo": controls.undo,
  "ui-locked-in": controls.lockedIn,
  "ui-turn-ready": controls.turnReady,
  "ui-victory": controls.victory,
  "ui-not-allowed": controls.notAllowed,
};

/** Straight up to 60% of the ceiling, then bends so it can never pass it. */
const soften = (value: number, ceiling: number): number => {
  const knee = ceiling * 0.6;
  const size = Math.abs(value);
  if (size <= knee) return value;
  const room = ceiling - knee;
  return Math.sign(value) * (knee + room * Math.tanh((size - knee) / room));
};

/**
 * Brings a sound to its target loudness under the peak ceiling. Softening a
 * peak costs a little loudness, so the gain is corrected a few times over.
 */
export const levelled = (input: Signal, loudness: number): Signal => {
  const ceiling = fromDb(PEAK_CEILING_DB) * 0.97;
  let gain = fromDb(loudness - loudnessOf(input));
  // Nothing reaches the bend: a plain change of level is exact.
  if (peakOf(input) * gain <= ceiling * 0.6) return input.map((value) => value * gain);
  let out = input;
  for (let pass = 0; pass < 6; pass += 1) {
    const current = gain;
    out = input.map((value) => soften(value * current, ceiling));
    const error = loudness - loudnessOf(out);
    if (Math.abs(error) < 0.05) break;
    gain *= fromDb(Math.min(3, error * 1.2));
  }
  const peak = truePeakOf(out);
  const limit = fromDb(PEAK_CEILING_DB);
  return peak > limit ? out.map((value) => (value * limit) / peak) : out;
};

/** Cuts a tail once it has fallen 58 dB below the peak and nothing follows. */
const trimmed = (input: Signal): Signal => {
  const floor = peakOf(input) * fromDb(-58);
  let end = input.length;
  while (end > 1 && Math.abs(input[end - 1] ?? 0) < floor) end -= 1;
  return input.slice(0, Math.min(input.length, end + Math.round(SAMPLE_RATE * 0.01)));
};

/**
 * Finished samples for one take of an effect. The same id and take always give
 * the same samples, so a sound the owner approves is the sound that ships.
 */
export const renderEffect = (id: EffectId, take = 0): Signal => {
  const definition = effectDefinition(id);
  const raw = RECIPES[id](createSoundRandom(`${id}#${take}`));
  // A loop must stay seamless, so it gets no trimming and no edge fades.
  if (definition.play === "loop") return levelled(raw, definition.loudness);
  const finished = edged(trimmed(cleaned(raw)), 0.0003, definition.play === "fit" ? 0.004 : 0.025);
  return levelled(finished, definition.loudness);
};
