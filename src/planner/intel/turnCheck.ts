/**
 * Short facts about how each robot's turn ends. Facts only: a note never says
 * what to do about it.
 */

import { coverClassForTerrain } from "../../engine/cover";
import { isWithinScanCone } from "../../engine/geometry";
import type { RobotState } from "../../engine/types";
import { formatGameTime } from "../../lib/formatTime";
import type { BlastExposure, BlastHazard, BlastSource } from "./blastSafety";
import type { IntelBoard } from "./board";
import { enemyFireOn } from "./danger";
import { isSeen, type KnownEnemy } from "./knowledge";
import type { EligibleShot } from "./odds";
import { finalState, type RobotTrack } from "./robotTrack";

export type TurnNoteKind = "own-blast" | "exposed" | "facing-away" | "unused-time" | "docked";

export interface TurnNote {
  readonly robotId: string;
  readonly kind: TurnNoteKind;
  readonly text: string;
}

/** Less than one step's worth of time is not worth a note. */
const UNUSED_NOTE_MINIMUM_TICKS = 30;

export const BLAST_SOURCE_LABELS: Readonly<Record<BlastSource, string>> = {
  grenade: "grenade",
  missile: "missile",
  "time-bomb": "Time Bomb",
  "self-destruct": "Self Destruct",
};

/** Never rounds a real chance down to 0% or an unsure one up to 100%. */
export const chanceText = (chance: number): string => {
  if (chance <= 0) return "0%";
  if (chance >= 1) return "100%";
  const percent = Math.round(chance * 100);
  if (percent === 0) return "under 1%";
  return percent === 100 ? "over 99%" : `${percent}%`;
};

export const damageText = (range: {
  readonly minimum: number;
  readonly maximum: number;
}): string =>
  range.minimum === range.maximum ? `${range.minimum}` : `${range.minimum}–${range.maximum}`;

/** "Turn 4" style wording for when a hazard goes off. */
export const hazardMoment = (hazard: BlastHazard, tick: number): string => {
  if (hazard.turnsAhead === 0) return `at ${formatGameTime(tick)}`;
  if (hazard.turnsAhead === 1) return `next turn at ${formatGameTime(tick)}`;
  return `${hazard.turnsAhead} turns from now`;
};

/** "62% chance of 25–40 damage, 8% destroyed": what one blast can do to one robot. */
export const exposureOutcome = (exposure: BlastExposure): string => {
  const chance =
    exposure.anyDamageChance >= 1 ? "" : `${chanceText(exposure.anyDamageChance)} chance of `;
  const destroyed =
    exposure.destroyChance > 0 ? `, ${chanceText(exposure.destroyChance)} destroyed` : "";
  return `${chance}${damageText(exposure.damage)} damage${destroyed}`;
};

/** "Rifle's grenade, at 4.58s": which blast is meant, and when it goes off. */
export const blastTitle = (
  hazard: BlastHazard,
  nameOf: (robotId: string) => string,
  /** The enemy a Scan & Fire shot would be aimed at. */
  enemyName: string | null,
): string => {
  const blast = `${nameOf(hazard.sourceRobotId)}'s ${BLAST_SOURCE_LABELS[hazard.source]}`;
  if (hazard.certainty === "possible")
    return enemyName === null ? blast : `${blast}, if it picks ${enemyName}`;
  const many = hazard.shots > 1 ? `${hazard.shots} shots, ` : "";
  return `${blast}, ${many}${hazardMoment(hazard, hazard.firstTick)}`;
};

export const exposureText = (
  hazard: BlastHazard,
  exposure: BlastExposure,
  nameOf: (robotId: string) => string,
): string => {
  const own = hazard.sourceRobotId === exposure.robotId;
  const blast = `${own ? "own" : `${nameOf(hazard.sourceRobotId)}'s`} ${BLAST_SOURCE_LABELS[hazard.source]}`;
  const moment = hazard.certainty === "possible" ? "" : ` ${hazardMoment(hazard, exposure.tick)}`;
  return `In the blast of ${blast}${moment}: ${exposureOutcome(exposure)}`;
};

export const turnNotes = (input: {
  readonly board: IntelBoard;
  readonly robots: readonly RobotState[];
  readonly tracks: ReadonlyMap<string, RobotTrack>;
  readonly enemies: readonly KnownEnemy[];
  readonly hazards: readonly BlastHazard[];
  readonly turnTicks: number;
  readonly nameOf: (robotId: string) => string;
}): readonly TurnNote[] => {
  const { board, robots, tracks, enemies, hazards, turnTicks, nameOf } = input;
  return robots.flatMap((robot): TurnNote[] => {
    const track = tracks.get(robot.id);
    if (track === undefined || robot.hp <= 0) return [];
    const note = (kind: TurnNoteKind, text: string): TurnNote => ({
      robotId: robot.id,
      kind,
      text,
    });
    const end = finalState(track);
    if (end.position === "dock") return [note("docked", "Stays in the dock this turn")];
    const at = end.position;
    const notes: TurnNote[] = [];

    for (const hazard of hazards) {
      const exposure = hazard.exposures.find((entry) => entry.robotId === robot.id);
      if (exposure === undefined) continue;
      const text = exposureText(hazard, exposure, nameOf);
      const enemy = enemies.find((entry) => entry.id === hazard.targetEnemyId);
      notes.push(
        note(
          "own-blast",
          enemy !== undefined ? `If Scan & Fire picks ${enemy.label}: ${text}` : text,
        ),
      );
    }

    const openCover = coverClassForTerrain(end.posture, "open", board.rules);
    const threats = enemies
      .filter(isSeen)
      .flatMap((enemy): { readonly label: string; readonly shot: EligibleShot }[] => {
        const { now } = enemyFireOn(board, enemy, at, end.posture);
        return now?.status === "eligible" &&
          now.threshold > 0 &&
          now.coverClass >= Number(openCover)
          ? [{ label: enemy.label, shot: now }]
          : [];
      })
      .sort((a, b) => b.shot.threshold - a.shot.threshold);
    const best = threats[0];
    if (best !== undefined)
      notes.push(
        note(
          "exposed",
          threats.length === 1
            ? `Ends the turn in the open: ${best.label} has a ${best.shot.chancePercent}% shot`
            : `Ends the turn in the open: ${threats.length} enemies have a shot, the best ${best.shot.chancePercent}% (${best.label})`,
        ),
      );

    if (
      enemies.length > 0 &&
      enemies.every((enemy) => !isWithinScanCone(at, end.heading, enemy.at))
    )
      notes.push(note("facing-away", `Ends facing ${end.heading}, away from every known enemy`));

    const unused = turnTicks - track.ordersEndTick;
    if (unused >= UNUSED_NOTE_MINIMUM_TICKS)
      notes.push(
        note(
          "unused-time",
          track.ordersEndTick === 0 ? "No orders this turn" : `${formatGameTime(unused)} unused`,
        ),
      );
    return notes;
  });
};
