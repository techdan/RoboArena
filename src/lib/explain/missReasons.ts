/**
 * Why a shot missed, in the terms the planner uses: chance, cover, posture,
 * range, scan distance, facing, or nobody there.
 *
 * The movie carries the score a shot was rolled at but not the scan distance
 * behind it, so that one term is worked back from the score. The odds come from
 * the planner's own `previewAim` under the match's rules, so the two screens can
 * never disagree.
 */

import { floorEuclideanDistance, sightWalkTiles } from "../../engine/geometry";
import {
  calculateLiveFireBreakdownFromFactors,
  type LiveFireScoreBreakdown,
} from "../../engine/liveFireMath";
import { tableAt, type Ruleset } from "../../engine/ruleset";
import { rulesFor } from "../../engine/tunedRules";
import type { Posture, RobotState, TileCoord } from "../../engine/types";
import { previewAim, type HitEstimate } from "../../planner/firingHelpers";
import { indexAtTick, robotSeenAt, sameTile, type Shot, type TurnStory } from "./turnStory";

export type MissKind =
  | "empty"
  | "moved"
  | "wall"
  | "behind"
  | "range"
  | "odds"
  | "unlucky"
  | "stopped"
  | "drifted"
  | "nobody-near";

export interface MissExplanation {
  readonly kind: MissKind;
  /** The shot's chance to hit, when there was a robot to hit. */
  readonly chancePercent?: number;
  /** One plain sentence without the shooter's name, e.g. "It was crouching behind a low wall." */
  readonly text: string;
}

/** A factor is worth naming once it cost this many points of chance. */
const WORTH_NAMING = 10;
const MAX_FACTORS = 2;
/** A shot this likely that still missed is luck, whatever chipped at it. */
const LUCKY_CHANCE = 75;

const POSTURE_WORDS: Readonly<Record<Posture, string>> = {
  upright: "standing",
  ducking: "ducking",
  crouching: "crouching",
};

const coverWords = (estimate: HitEstimate): string => {
  const posture = POSTURE_WORDS[estimate.posture];
  switch (estimate.coverSource) {
    case "target-low-wall":
      return `${posture} on a low wall`;
    case "adjacent-low-wall":
      return `${posture} behind a low wall`;
    case "target-bush":
      return `${posture} in a bush`;
    case "adjacent-bush":
      return `${posture} behind a bush`;
    case "none":
      return `${posture} in the open`;
  }
};

const chanceOf = (
  { directFire }: Ruleset,
  score: LiveFireScoreBreakdown,
  change: Partial<{
    coverAdjustment: number;
    distanceAccuracyAdjustment: number;
    fireControlAdjustment: number;
    scanStrength: number;
    targetInFrontArc: boolean;
  }>,
): number =>
  calculateLiveFireBreakdownFromFactors({
    fireMode: score.fireMode,
    coverAdjustment: score.coverAdjustment,
    distanceAccuracyAdjustment: score.distanceAccuracyAdjustment,
    fireControlAdjustment: score.fireControlAdjustment,
    scanStrength: score.scanStrength,
    damageStaggered: score.damageStaggered,
    targetInFrontArc: score.targetInFrontArc,
    hitThresholds: directFire.hitThresholds,
    ...change,
  }).chancePercent;

const shooterWhenFired = (story: TurnStory, shot: Shot): RobotState | null => {
  const seen =
    story.timeline.snapshots[indexAtTick(story.timeline.ticks, shot.firedAt)]?.robots[
      shot.shooterId
    ];
  const robot = story.initialState.teams
    .flatMap((team) => team.robots)
    .find((candidate) => candidate.id === shot.shooterId);
  return robot === undefined || seen === undefined
    ? null
    : { ...robot, position: shot.from, posture: seen.posture, scanHeading: seen.scanHeading };
};

/** Every scan distance that gives exactly the score this shot was rolled at. */
const matchingAims = (story: TurnStory, shot: Shot, shooter: RobotState, posture: Posture) => {
  const rules = rulesFor(story.initialState.config);
  const { maxRange } = rules.weapons[shot.weapon];
  const distance = floorEuclideanDistance(shot.from, shot.aimedAt);
  const at = (maxDistance: number) =>
    previewAim(
      {
        arena: story.initialState.arena,
        shooter,
        target: shot.aimedAt,
        weapon: shot.weapon,
        authorizedContacts: [],
        assumedPostures: [posture],
        fireMode: shot.fireMode,
        maxDistance,
      },
      rules,
    ).estimates[0];
  const settings =
    shot.fireMode === "aim"
      ? [maxRange]
      : Array.from({ length: maxRange }, (_, index) => index + 1).filter(
          (setting) => setting >= distance,
        );
  const matches = settings.flatMap((setting) => {
    const estimate = at(setting);
    return estimate !== undefined && estimate.score === shot.miss?.score
      ? [{ setting, estimate }]
      : [];
  });
  return { distance, matches, tight: at(Math.max(1, distance)) };
};

const oddsExplanation = (story: TurnStory, shot: Shot): MissExplanation => {
  const rules = rulesFor(story.initialState.config);
  const score = shot.miss?.score;
  const chancePercent =
    score === undefined
      ? undefined
      : Math.round(((rules.directFire.hitThresholds[score] ?? 0) / 256) * 100);
  const plain: MissExplanation = {
    kind: "unlucky",
    ...(chancePercent === undefined ? {} : { chancePercent }),
    text: "The roll went against it.",
  };
  const shooter = shooterWhenFired(story, shot);
  const target =
    shot.targetId === null
      ? undefined
      : story.timeline.snapshots[indexAtTick(story.timeline.ticks, shot.firedAt)]?.robots[
          shot.targetId
        ];
  if (chancePercent === undefined || shooter === null || target === undefined) return plain;
  if (chancePercent >= LUCKY_CHANCE)
    return { kind: "unlucky", chancePercent, text: "Bad luck: that was a good shot." };

  const { distance, matches, tight } = matchingAims(story, shot, shooter, target.posture);
  const used = matches[0];
  if (used === undefined) return { ...plain, kind: "odds" };
  const breakdown = used.estimate.breakdown;
  const settings = matches.map((match) => match.setting);
  const widest = Math.max(...settings);
  const narrowest = Math.min(...settings);

  const factors: { readonly cost: number; readonly text: string }[] = [
    {
      cost:
        chanceOf(rules, breakdown, { coverAdjustment: rules.directFire.coverScore[4] }) -
        chancePercent,
      text: `it was ${coverWords(used.estimate)}`,
    },
    {
      cost:
        chanceOf(rules, breakdown, {
          distanceAccuracyAdjustment: Math.max(
            breakdown.distanceAccuracyAdjustment,
            tableAt(rules.directFire.distanceScore[shooter.definition.accuracy], 7),
          ),
        }) - chancePercent,
      text: `it was ${distance} tiles away`,
    },
    {
      cost: chanceOf(rules, breakdown, { targetInFrontArc: true }) - chancePercent,
      text: "it stood off to the side of where the robot was facing",
    },
    {
      cost: chanceOf(rules, breakdown, { scanStrength: 16 }) - chancePercent,
      text: "bushes or low walls on the way partly hid it",
    },
  ];
  if (shot.fireMode === "scan" && tight !== undefined)
    factors.push({
      cost: tight.chancePercent - chancePercent,
      text:
        widest === narrowest
          ? `the scan distance was ${widest} (at ${distance} it would have been ${tight.chancePercent}%)`
          : widest - narrowest <= 2
            ? `the scan distance was ${narrowest} to ${widest} (at ${distance} it would have been ${tight.chancePercent}%)`
            : `the scan distance was wider than the ${distance} tiles needed (${tight.chancePercent}% if set to match)`,
    });

  const named = factors
    .filter((factor) => factor.cost >= WORTH_NAMING)
    .sort((left, right) => right.cost - left.cost)
    .slice(0, MAX_FACTORS)
    .map((factor) => factor.text);
  if (named.length === 0) return { ...plain, kind: "odds" };
  const sentence = named.join(", and ");
  return {
    kind: "odds",
    chancePercent,
    text: `${sentence.slice(0, 1).toUpperCase()}${sentence.slice(1)}.`,
  };
};

const emptyExplanation = (story: TurnStory, shot: Shot): MissExplanation => {
  // Who the player last saw on that tile, up to the moment the shot came down.
  const { timeline, roster } = story;
  const until = indexAtTick(timeline.ticks, shot.landsAt);
  for (let index = until; index >= 0; index -= 1) {
    const robots = timeline.snapshots[index]?.robots ?? {};
    const there = Object.values(robots).find(
      (robot) =>
        robot.position !== "dock" &&
        sameTile(robot.position, shot.aimedAt) &&
        robot.id !== shot.shooterId &&
        roster.get(robot.id)?.own !== true,
    );
    if (there === undefined) continue;
    const name = roster.get(there.id)?.name ?? "The target";
    if (there.destroyed) return { kind: "empty", text: `${name} was already destroyed.` };
    // Lost from sight is not the same as gone, and the player must not be told which.
    return timeline.snapshots[until]?.robots[there.id] === undefined
      ? { kind: "empty", text: `${name} was out of sight by then.` }
      : { kind: "moved", text: `${name} had moved off that tile.` };
  }
  const friend = robotSeenAt(timeline, shot.landsAt, shot.aimedAt);
  return {
    kind: "empty",
    text:
      friend === null || friend.id === shot.shooterId
        ? "No robot could be seen on that tile."
        : `Only ${roster.get(friend.id)?.name ?? "a robot of its own side"} was on that tile.`,
  };
};

const isSolid = (story: TurnStory, tile: TileCoord): boolean => {
  const terrain = story.initialState.arena.tiles[tile.y]?.[tile.x]?.terrain;
  return (
    terrain === undefined ||
    terrain === "wall" ||
    terrain === "outer-wall" ||
    terrain === "low-wall"
  );
};

const blastExplanation = (story: TurnStory, shot: Shot): MissExplanation => {
  const off = floorEuclideanDistance(shot.aimedAt, shot.landedAt);
  if (off > 0) {
    const next = sightWalkTiles(shot.landedAt, shot.aimedAt)[0];
    if (next !== undefined && isSolid(story, next))
      return {
        kind: "stopped",
        text: `A wall stopped it ${off} ${off === 1 ? "tile" : "tiles"} short.`,
      };
    return {
      kind: "drifted",
      text: `It came down ${off} ${off === 1 ? "tile" : "tiles"} from where it was aimed.`,
    };
  }
  const left = emptyExplanation(story, shot);
  return left.kind === "moved"
    ? left
    : { kind: "nobody-near", text: "No robot in sight was close enough to be hurt." };
};

/** Null when the shot hurt an enemy, or nothing can be said about it. */
export const explainMiss = (story: TurnStory, shot: Shot): MissExplanation | null => {
  const team = story.roster.get(shot.shooterId)?.teamId;
  if (shot.hits.some((hit) => story.roster.get(hit.robotId)?.teamId !== team)) return null;
  if (shot.explosive) return blastExplanation(story, shot);
  if (shot.targetId === null) return emptyExplanation(story, shot);
  switch (shot.miss?.reason) {
    case undefined:
      return null;
    case "no-target":
      return emptyExplanation(story, shot);
    case "sight-blocked":
      return { kind: "wall", text: "A wall stood in the way." };
    case "angle-blocked":
      return { kind: "behind", text: "It was behind the robot." };
    case "out-of-range":
      return {
        kind: "range",
        text: `It was ${floorEuclideanDistance(shot.from, shot.aimedAt)} tiles away; weapons reach ${rulesFor(story.initialState.config).weapons[shot.weapon].maxRange}.`,
      };
    case "hit-roll":
      return robotSeenAt(story.timeline, shot.firedAt, shot.aimedAt) === null
        ? emptyExplanation(story, shot)
        : oddsExplanation(story, shot);
  }
};
