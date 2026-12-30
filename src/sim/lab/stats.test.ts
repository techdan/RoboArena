import { describe, expect, it } from "vitest";
import {
  bradleyTerry,
  eloFromScore,
  equilibriumMix,
  holm,
  matchesPerArm,
  median,
  normalCdf,
  pValue,
  tQuantile95,
  wilson,
} from "./stats";

describe("balance-lab statistics", () => {
  it("matches published values", () => {
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 5);
    expect(tQuantile95(5)).toBe(2.571);
    expect(tQuantile95(20)).toBeCloseTo(2.086, 2);
    expect(tQuantile95(100)).toBeCloseTo(1.984, 3);
    // Wilson interval for 8 of 10, as in Brown, Cai and DasGupta (2001).
    expect(wilson(8, 10)[0]).toBeCloseTo(0.4902, 3);
    expect(wilson(8, 10)[1]).toBeCloseTo(0.9433, 3);
    expect(matchesPerArm(0.05)).toBe(1570);
    expect(eloFromScore(0.5)).toBeCloseTo(0);
    expect(eloFromScore(0.76)).toBeCloseTo(200, -1);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  it("agrees with its own interval and claims nothing without one", () => {
    expect(pValue({ mean: 0.6, margin: 0.1, n: 100 }, 0.5)).toBeCloseTo(0.05, 3);
    expect(pValue({ mean: 0.9, margin: Number.POSITIVE_INFINITY, n: 3 }, 0.5)).toBe(1);
  });

  it("adjusts for many comparisons the way Holm describes", () => {
    const adjusted = holm([0.01, 0.04, 0.03, 0.005]);
    [0.03, 0.06, 0.06, 0.02].forEach((value, index) =>
      expect(adjusted[index]).toBeCloseTo(value, 10),
    );
  });

  it("rates players and finds the mix in known games", () => {
    const [a, b] = bradleyTerry([
      [0, 760],
      [240, 0],
    ]);
    expect(a! - b!).toBeCloseTo(200, -1);
    equilibriumMix([
      [0.5, 1, 0],
      [0, 0.5, 1],
      [1, 0, 0.5],
    ]).forEach((share) => expect(share).toBeCloseTo(1 / 3, 1));
    const dominated = equilibriumMix([
      [0.5, 0.7],
      [0.3, 0.5],
    ]);
    expect(dominated[0]).toBeGreaterThan(0.95);
  });
});
