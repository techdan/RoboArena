/**
 * Rules that differ from the shipped ones in every number the tactical views
 * read, for tests. A calculation that forgets to pass its rules on falls back
 * to the shipped game and stops matching the engine.
 */

import { ORIGINAL_RULES, type Ruleset } from "../../../engine/ruleset";
import type { WeaponDefinition } from "../../../engine/types";

const shift = (table: readonly number[], by: number) => table.map((value) => value + by);

const shell = (weapon: WeaponDefinition, interval: number): WeaponDefinition => ({
  ...weapon,
  maxRange: 16,
  firingIntervalTicks: weapon.firingIntervalTicks + interval,
  blast: {
    radius: 2,
    damageAtRadius: [
      { base: 50, mask: 7 },
      { base: 30, mask: 7 },
      { base: 12, mask: 3 },
    ],
  },
});

const { weapons, robots, formations, directFire, explosives, scanFire } = ORIGINAL_RULES;

export const CHANGED_RULES: Ruleset = {
  ...ORIGINAL_RULES,
  name: "changed-for-tests",
  weapons: {
    rifle: {
      ...weapons.rifle,
      maxRange: 11,
      firingIntervalTicks: weapons.rifle.firingIntervalTicks + 10,
      damageRoll: { base: 21, mask: 7 },
    },
    "burst-gun": { ...weapons["burst-gun"], maxRange: 9, damageRoll: { base: 6, mask: 3 } },
    "auto-rifle": { ...weapons["auto-rifle"], maxRange: 13, damageRoll: { base: 2, mask: 15 } },
    "missile-launcher": shell(weapons["missile-launcher"], 15),
    "grenade-launcher": shell(weapons["grenade-launcher"], 20),
  },
  robots: {
    ...robots,
    rifle: { ...robots.rifle, armor: 111, accuracy: 2 },
    burst: { ...robots.burst, armor: 77 },
  },
  formations: {
    ...formations,
    standard: {
      ...formations.standard,
      grenades: 0,
      rosters: { ...formations.standard.rosters, battle: ["auto", "auto", "rifle", "burst"] },
    },
  },
  movement: {
    singleTicks: 35,
    // Still quicker than two singles: the planner always pairs steps up.
    doubleTicks: 60,
    singleSwitchTicks: 10,
    doubleMidpointTicks: 20,
    doubleSwitchTicks: 45,
    deployTicks: 90,
    postureTicks: 20,
    scanTurnTicks: 15,
  },
  cover: {
    open: { upright: 3, ducking: 3, crouching: 2 },
    bush: { upright: 3, ducking: 2, crouching: 1 },
    lowWall: { upright: 2, ducking: 1, crouching: 1 },
  },
  directFire: {
    ...directFire,
    distanceScore: {
      0: shift(directFire.distanceScore[0], 1),
      1: shift(directFire.distanceScore[1], -1),
      2: shift(directFire.distanceScore[2], 2),
    },
    coverScore: { 1: 3, 2: 9, 3: 15, 4: 19 },
    // Now the longest settings aim best, so the best choice moves too.
    fireControlAdd: [2, ...Array.from({ length: 18 }, (_, index) => -3 + (index >> 1))],
    scanPenaltyBySight: directFire.scanPenaltyBySight.map((penalty) => penalty + 1),
    offArcScoreDivisor: 3,
    hitThresholds: directFire.hitThresholds.map((threshold) => Math.min(256, threshold + 9)),
    coverDamage: { 1: -9, 2: -3, 3: 2, 4: 6 },
    distanceDamage: shift(directFire.distanceDamage, -2),
  },
  scanFire: { ...scanFire, explosiveMinDistance: 5 },
  explosives: {
    ...explosives,
    coverCut: {
      1: { keep: 1, of: 4, round: "up" },
      2: { keep: 1, of: 3, round: "down" },
      3: { keep: 2, of: 3, round: "up" },
      4: { keep: 5, of: 4, round: "down" },
    },
    scatterJitter: [0, 1, -1, 2, 3, -2, 0, -3],
    grenade: {
      exactDistance: 3,
      nearDistance: 6,
      midDistance: 10,
      flightBaseTicks: 30,
      flightTicksPerTile: 10,
    },
    missile: {
      exactDistance: 7,
      offArcNearDistance: 5,
      flightBaseTicks: 25,
      flightTicksPerTwoTiles: 15,
    },
    lowWallPass: [0, 64, 128, 192, 240, 160, 96],
  },
  timeBomb: {
    placeTicks: 90,
    blast: {
      radius: 3,
      damageAtRadius: [
        { base: 70, mask: 7 },
        { base: 50, mask: 15 },
        { base: 30, mask: 7 },
        { base: 15, mask: 3 },
      ],
    },
  },
  selfDestruct: { commandTicks: 40, impactTicks: 25 },
};

/** Both rulesets, for tests that compare the views with the real engine. */
export const RULESETS = [
  ["the shipped rules", ORIGINAL_RULES],
  ["changed rules", CHANGED_RULES],
] as const satisfies readonly (readonly [string, Ruleset])[];
