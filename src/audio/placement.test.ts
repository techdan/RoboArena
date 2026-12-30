import { describe, expect, it } from "vitest";
import { CENTRED, placeSound } from "./placement";

describe("placing a sound on the screen", () => {
  it("follows the picture from left to right without leaving one ear empty", () => {
    expect(placeSound({ x: 0, y: 0 }).pan).toBe(0);
    expect(placeSound({ x: -1, y: 0 }).pan).toBe(-0.75);
    expect(placeSound({ x: 9, y: 0 }).pan).toBe(0.75);
  });

  it("softens steadily away from the middle but never to nothing", () => {
    const gains = [0, 0.5, 1, 2, 5, 50].map((x) => placeSound({ x, y: 0 }).gain);
    expect(gains[0]).toBe(1);
    expect(gains).toEqual([...gains].sort((left, right) => right - left));
    expect(gains.at(-1)).toBeGreaterThan(0.2);
  });

  it("dulls only what is off the screen", () => {
    expect(placeSound({ x: 0.9, y: 0.7 }).cutoff).toBeUndefined();
    expect(placeSound({ x: 3, y: 0 }).cutoff).toBeLessThan(3000);
  });

  it("plays from the middle when there is no picture to ask", () => {
    expect(placeSound(undefined)).toEqual(CENTRED);
    expect(placeSound({ x: Number.NaN, y: 0 })).toEqual(CENTRED);
  });
});
