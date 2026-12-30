import { describe, expect, it } from "vitest";
import { applyExplosiveCoverCut } from "./blast";
import { WEAPON_MAX_RANGE } from "./constants";
import { calculateDirectDamageRange, calculateLiveFireScoreBreakdown } from "./firing";
import { WEAPONS } from "./catalog";
import { ORIGINAL_RULES, RULES_TABLE_MAX_DISTANCE, tableAt } from "./ruleset";
import { spottingIndex } from "./spotting";
import type { AccuracyTier, CoverClass } from "./types";

/**
 * The formulas below are written out as the engine had them before rulesets
 * existed. They must not import the tables under test.
 */
const originalDistanceScore = (distance: number, base: number): number => {
  if (distance > 12) return Math.floor(base / 2) - 4;
  if (distance >= 7) return base - 2;
  if (distance >= 3) return Math.floor(base / 2) + (6 - distance);
  return base + 2 * (3 - distance) + 2;
};
const ADDS = [4, 7, 6, 5, 4, 3, 2, 1, 0, 0, -1, -1, -2, -2, -3, -3, -4, -5, -6];
const COVER_SCORE = { 1: 4, 2: 8, 3: 12, 4: 18 };
const THRESHOLDS = [
  0, 4, 8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224, 240,
];
const DISTANCES = Array.from({ length: 65 }, (_, distance) => distance);
const ACCURACIES: readonly AccuracyTier[] = [0, 1, 2];
const COVERS: readonly CoverClass[] = [1, 2, 3, 4];

describe("ORIGINAL_RULES", () => {
  it("scores every shot exactly as the original formula does", () => {
    const mismatches: string[] = [];
    for (const accuracy of ACCURACIES)
      for (const distance of DISTANCES)
        for (const coverClass of COVERS)
          for (const targetInFrontArc of [true, false])
            for (const [fireMode, scanMaxDistance, scanStrength] of [
              ["aim", 0, 16] as const,
              ...Array.from({ length: 18 }, (_, index) =>
                [1, 4, 5, 8, 9, 16].map((strength) => ["scan", index + 1, strength] as const),
              ).flat(),
            ]) {
              const penalty = scanStrength <= 4 ? 4 : scanStrength <= 8 ? 2 : 0;
              const subtotal =
                COVER_SCORE[coverClass] +
                originalDistanceScore(distance, accuracy + 4) +
                ADDS[fireMode === "aim" ? 0 : scanMaxDistance]! -
                penalty;
              const clamped = Math.max(0, Math.min(19, subtotal));
              const expected = THRESHOLDS[targetInFrontArc ? clamped : clamped >> 1];
              const actual = calculateLiveFireScoreBreakdown({
                accuracy,
                distance,
                coverClass,
                targetInFrontArc,
                fireMode,
                scanMaxDistance,
                scanStrength,
              }).threshold;
              if (actual !== expected) {
                mismatches.push(`${accuracy}/${distance}/${coverClass}/${fireMode}`);
              }
            }
    expect(mismatches).toEqual([]);
  });

  it("adjusts direct damage by cover and distance as before", () => {
    for (const distance of DISTANCES)
      for (const coverClass of COVERS) {
        const range = calculateDirectDamageRange({ weapon: WEAPONS.rifle, coverClass, distance })!;
        const adjust =
          { 1: -4, 2: 0, 3: 0, 4: 4 }[coverClass] + (distance > 12 ? -4 : distance < 5 ? 4 : 0);
        expect([range.minimum, range.maximum]).toEqual([10 + adjust, 17 + adjust]);
      }
  });

  it("cuts every possible blast roll with the original shifts", () => {
    for (let raw = 0; raw <= 255; raw += 1) {
      expect(COVERS.map((coverClass) => applyExplosiveCoverCut(raw, coverClass))).toEqual([
        raw >> 1,
        raw - (raw >> 2),
        raw - (raw >> 3),
        raw,
      ]);
    }
  });

  it("computes every spotting index as before", () => {
    for (const coverClass of COVERS)
      for (let sight = 0; sight <= 16; sight += 1)
        for (const distance of DISTANCES)
          for (const [moved, activity] of [
            [true, 0],
            [false, 1],
            [false, 2],
            [false, 0],
          ] as const) {
            const raw =
              { 1: 2, 2: 4, 3: 6, 4: 10 }[coverClass] -
              (4 - (sight >> 2)) +
              (moved ? 4 : activity === 1 ? 2 : 0) -
              ((distance >> 2) - 2);
            expect(
              spottingIndex({ coverClass, sight, distance, moved, activity, stealth: false }),
            ).toBe(Math.min(13, Math.max(0, raw)));
          }
  });

  it("spells out the Low Wall pass thresholds by path index", () => {
    const { lowWallPass } = ORIGINAL_RULES.explosives;
    expect(Array.from({ length: 20 }, (_, index) => tableAt(lowWallPass, index))).toEqual([
      ...Array<number>(3).fill(256),
      ...Array<number>(2).fill(248),
      ...Array<number>(6).fill(224),
      ...Array<number>(9).fill(192),
    ]);
  });

  it("has a table entry for every distance a weapon can reach", () => {
    expect(RULES_TABLE_MAX_DISTANCE).toBe(WEAPON_MAX_RANGE);
  });

  it("is plain data that survives JSON, so variants can be files", () => {
    expect(JSON.parse(JSON.stringify(ORIGINAL_RULES))).toEqual(ORIGINAL_RULES);
  });
});
