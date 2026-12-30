import { describe, expect, it } from "vitest";
import { CENTRED, placeSound } from "./placement";

describe("placing a sound on the screen", () => {
  it("follows the picture from left to right without leaving one ear empty", () => {
    expect(placeSound({ pan: 0, nearness: 0.5 }).pan).toBe(0);
    expect(placeSound({ pan: -1, nearness: 0.5 }).pan).toBe(-0.75);
    expect(placeSound({ pan: 9, nearness: 0.5 }).pan).toBe(0.75);
  });

  it("is loudest close up and in the middle, and never lost far away", () => {
    const byDistance = [1, 0.5, 0].map((nearness) => placeSound({ pan: 0, nearness }).gain);
    expect(byDistance[0]).toBe(1);
    expect(byDistance).toEqual([...byDistance].sort((left, right) => right - left));
    expect(placeSound({ pan: 1, nearness: 0.5 }).gain).toBeLessThan(byDistance[1] ?? 0);
    expect(placeSound({ pan: 1, nearness: 0 }).gain).toBeGreaterThan(0.4);
  });

  it("plays the usual camera near full level, and the whole arena a little softer", () => {
    const usual = placeSound({ pan: 0, nearness: 0.35 }).gain;
    const arena = placeSound({ pan: 0, nearness: 0.05 }).gain;
    expect(usual).toBeGreaterThan(0.85);
    expect(20 * Math.log10(arena / usual)).toBeCloseTo(-1.6, 0);
  });

  it("gives a far camera more of the arena's echo", () => {
    expect(placeSound({ pan: 0, nearness: 0 }).echo).toBeGreaterThan(
      placeSound({ pan: 0, nearness: 1 }).echo,
    );
  });

  it("plays from the middle when there is no picture to ask", () => {
    expect(placeSound(undefined)).toEqual(CENTRED);
    expect(placeSound({ pan: Number.NaN, nearness: 1 })).toEqual(CENTRED);
  });
});
