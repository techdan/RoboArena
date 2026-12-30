/** Name tags stay on screen, next to their robot, and off each other. */

import { describe, expect, it } from "vitest";
import { overlapArea, placeTags, type TagRequest } from "./tagLayout";

const BOUNDS = { width: 1000, height: 600 };
const tag = (id: string, x: number, y: number, priority = 0): TagRequest => ({
  id,
  x,
  y,
  width: 84,
  height: 24,
  priority,
});

describe("name tag placement", () => {
  it("rests a lone tag centred just above its robot", () => {
    expect(placeTags([tag("a", 500, 300)], BOUNDS)).toEqual([
      { id: "a", left: 458, top: 276, slot: 0, crowded: false },
    ]);
  });

  it("keeps a squad standing shoulder to shoulder apart", () => {
    const places = placeTags(
      [tag("a", 500, 300), tag("b", 530, 304), tag("c", 556, 298), tag("d", 520, 320)],
      BOUNDS,
    );
    const boxes = places.map((place) => ({ ...place, width: 84, height: 24 }));
    for (const [index, box] of boxes.entries())
      for (const other of boxes.slice(index + 1)) expect(overlapArea(box, other)).toBe(0);
    expect(places.every((place) => !place.crowded)).toBe(true);
  });

  it("gives the player's own robots the best place", () => {
    const places = placeTags([tag("enemy", 500, 300, 1), tag("mine", 505, 300, 2)], BOUNDS);
    expect(places.find((place) => place.id === "mine")?.slot).toBe(0);
    expect(places.find((place) => place.id === "enemy")?.slot).not.toBe(0);
  });

  it("keeps last frame's place rather than flickering to another", () => {
    const crowd = [tag("mine", 505, 300, 2), tag("enemy", 500, 300, 1)];
    const last = new Map([["enemy", 3]]);
    expect(placeTags(crowd, BOUNDS, last).find((place) => place.id === "enemy")?.slot).toBe(3);
  });

  it("stays inside the picture and off what is already there", () => {
    const [corner] = placeTags([tag("a", 5, 4)], BOUNDS);
    expect(corner?.left).toBeGreaterThanOrEqual(0);
    expect(corner?.top).toBeGreaterThanOrEqual(0);
    const button = { left: 450, top: 270, width: 100, height: 40 };
    const [moved] = placeTags([tag("a", 500, 300)], BOUNDS, new Map(), [button]);
    expect(overlapArea({ ...moved!, width: 84, height: 24 }, button)).toBe(0);
  });
});
