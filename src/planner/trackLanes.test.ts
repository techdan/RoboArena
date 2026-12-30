import { describe, expect, it } from "vitest";
import { allLanesFit } from "./trackLanes";

describe("timeline lanes", () => {
  it("opens every lane where the board keeps more than half the window", () => {
    expect(allLanesFit({ robots: 4, windowHeight: 900, touch: false })).toBe(true);
    expect(allLanesFit({ robots: 6, windowHeight: 900, touch: false })).toBe(true);
    expect(allLanesFit({ robots: 4, windowHeight: 820, touch: true })).toBe(true);
    expect(allLanesFit({ robots: 4, windowHeight: 768, touch: false })).toBe(true);
  });

  it("starts with the selected robot's lane where all of them would crowd out the board", () => {
    expect(allLanesFit({ robots: 4, windowHeight: 768, touch: true })).toBe(false);
    expect(allLanesFit({ robots: 6, windowHeight: 820, touch: true })).toBe(false);
    expect(allLanesFit({ robots: 6, windowHeight: 768, touch: false })).toBe(false);
  });
});
