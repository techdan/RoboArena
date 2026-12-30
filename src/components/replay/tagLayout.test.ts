/** Name tags stay on screen, off each other, and nearest the robot they name. */

import { describe, expect, it } from "vitest";
import { createRng } from "../../engine/rng";
import {
  overlapArea,
  placeTags,
  placeWords,
  type Box,
  type TagPlace,
  type TagRequest,
} from "./tagLayout";

const BOUNDS = { width: 1000, height: 600 };
const NAME = { width: 84, height: 24 };
const SHORT = { width: 40, height: 24 };
const BAR = { width: 34, height: 10 };
const SIZES = [NAME, SHORT, BAR];
const tag = (id: string, x: number, y: number, priority = 0): TagRequest => ({
  id,
  x,
  y,
  sizes: SIZES,
  priority,
});
const boxOf = (place: TagPlace): Box => ({ ...place, ...SIZES[place.level]! });
const named = (places: readonly TagPlace[], id: string) => places.find((place) => place.id === id);

/** Whether another robot, not on the same spot as its own, stands nearer to the tag. */
const misplaced = (place: TagPlace, robots: readonly TagRequest[]): boolean => {
  const box = boxOf(place);
  const own = robots.find(({ id }) => id === place.id)!;
  const far = (robot: TagRequest) =>
    Math.hypot(robot.x - (box.left + box.width / 2), robot.y - (box.top + box.height));
  return robots.some(
    (other) => Math.hypot(other.x - own.x, other.y - own.y) >= 10 && far(other) <= far(own),
  );
};

const covered = (places: readonly TagPlace[]): number => {
  const boxes = places.map(boxOf);
  return boxes.reduce(
    (sum, box, index) =>
      boxes.slice(index + 1).reduce((area, other) => area + overlapArea(box, other), sum),
    0,
  );
};

describe("name tag placement", () => {
  it("rests a lone tag centred just above its robot", () => {
    expect(placeTags([tag("a", 500, 300)], BOUNDS)).toMatchObject([
      { id: "a", left: 458, top: 276, level: 0 },
    ]);
  });

  it("lets one of two names step aside, only as far as it must", () => {
    const places = placeTags([tag("a", 500, 300), tag("b", 567, 300)], BOUNDS);
    expect(named(places, "a")).toMatchObject({ left: 458, top: 276, level: 0 });
    const aside = named(places, "b")!;
    expect(aside).toMatchObject({ top: 276, level: 0 });
    expect(aside.left).toBeGreaterThanOrEqual(545);
    expect(aside.left).toBeLessThan(560);
  });

  it("stacks the names of robots that share a tile over it", () => {
    // Robots may walk through each other and stand on one tile.
    const pile = [
      tag("a", 500, 300, 2),
      tag("b", 501, 302, 2),
      tag("c", 499, 301, 1),
      tag("d", 500, 301, 1),
    ];
    const places = placeTags(pile, BOUNDS);
    expect(places.map(({ level }) => level)).toEqual([0, 0, 0, 0]);
    expect(covered(places)).toBe(0);
    for (const place of places) {
      expect(Math.abs(place.left + NAME.width / 2 - 500)).toBeLessThanOrEqual(NAME.width / 2 + 1);
      expect(place.top).toBeGreaterThan(300 - 4 * (NAME.height + 4));
    }
  });

  it("has a neighbour step aside before a robot loses its name", () => {
    // "late" fits only if "early", placed first, leaves its best place.
    const robots = [tag("early", 500, 300), tag("late", 530, 312)];
    const wall = [
      { left: 575, top: 200, width: 200, height: 200 },
      { left: 380, top: 200, width: 240, height: 48 },
    ];
    const places = placeTags(robots, BOUNDS, new Map(), wall);
    expect(places.map(({ level }) => level)).toEqual([0, 0]);
    expect(covered(places)).toBe(0);
    for (const place of places) expect(misplaced(place, robots)).toBe(false);
  });

  it("keeps a squad standing shoulder to shoulder apart, each tag with its robot", () => {
    const squad = [tag("a", 500, 300), tag("b", 548, 304), tag("c", 596, 298), tag("d", 524, 334)];
    const places = placeTags(squad, BOUNDS);
    expect(places).toHaveLength(4);
    expect(covered(places)).toBe(0);
    for (const place of places) expect(misplaced(place, squad)).toBe(false);
  });

  it("never sets a tag nearer to another robot, however tight the crowd", () => {
    const rng = createRng("tags");
    const strayed: string[] = [];
    for (let round = 0; round < 300; round += 1) {
      const crowd = Array.from({ length: rng.intInRange(2, 15) }, (_, index) =>
        tag(`r${index}`, rng.intInRange(380, 620), rng.intInRange(220, 380), rng.intInRange(0, 2)),
      );
      const places = placeTags(crowd, BOUNDS);
      expect(covered(places)).toBe(0);
      expect(places.filter((place) => misplaced(place, crowd))).toEqual([]);
      for (const place of places) {
        const box = boxOf(place);
        const robot = crowd.find(({ id }) => id === place.id)!;
        // Still over its robot: it covers the head's own column of the picture.
        if (robot.x < box.left - 1 || robot.x > box.left + box.width + 1) strayed.push(place.id);
      }
    }
    expect(strayed).toEqual([]);
  });

  it("shows every robot's health bar, and names by importance where they fit", () => {
    // Seven in a row, with room for no more than two names' widths and two storeys.
    const crowd = [-60, -40, -20, 0, 20, 40, 60].map((x) =>
      tag(x === 0 ? "mine" : `enemy${x}`, 500 + x, 300, x === 0 ? 2 : 1),
    );
    const places = placeTags(crowd, BOUNDS);
    expect(places.map((place) => place.id).sort()).toEqual(crowd.map((robot) => robot.id).sort());
    const others = places.filter((place) => place.id !== "mine");
    // The player's own robot still says who it is; another gives way for it.
    expect(named(places, "mine")?.level).toBeLessThan(2);
    expect(others.filter((place) => place.level === 2).length).toBeGreaterThanOrEqual(1);
    for (const place of places) expect(misplaced(place, crowd)).toBe(false);
  });

  it("changes places only a few times while one robot walks past another", () => {
    let last: ReadonlyMap<string, TagPlace> = new Map();
    let changes = 0;
    for (let step = 0; step <= 200; step += 1) {
      const robots = [tag("mine", 500, 300, 2), tag("enemy", 400 + step, 284, 1)];
      const places = placeTags(robots, BOUNDS, last);
      expect(places.map(({ level }) => level)).toEqual([0, 0]);
      for (const now of places) {
        const before = last.get(now.id);
        if (before !== undefined && (before.aside !== now.aside || before.up !== now.up))
          changes += 1;
      }
      last = new Map(places.map((place) => [place.id, place]));
    }
    expect(changes).toBeLessThanOrEqual(8);
  });

  it("keeps clear of a wreck, which has no tag of its own", () => {
    const wreck = { ...tag("wreck", 520, 296), sizes: [] };
    const robots = [tag("a", 500, 300), tag("b", 478, 300, 1), wreck];
    const places = placeTags(robots, BOUNDS);
    expect(named(places, "wreck")).toBeUndefined();
    for (const place of places) expect(misplaced(place, robots)).toBe(false);
  });

  it("does not flicker between a name and a bar at the edge of fitting", () => {
    let last: ReadonlyMap<string, TagPlace> = new Map();
    const levels: (number | undefined)[] = [];
    for (let step = 0; step < 40; step += 1) {
      const wobble = step % 2;
      const places = placeTags(
        [
          tag("a", 440, 300, 2),
          tag("b", 562 + wobble, 300, 2),
          { ...tag("mid", 500, 300, 1), sizes: [SHORT, BAR] },
        ],
        BOUNDS,
        last,
      );
      levels.push(named(places, "mid")?.level);
      last = new Map(places.map((place) => [place.id, place]));
    }
    expect(new Set(levels.slice(2)).size).toBe(1);
  });

  it("stays inside the picture and off what is already there", () => {
    const [corner] = placeTags([tag("a", 5, 4)], BOUNDS);
    expect(corner?.left).toBeGreaterThanOrEqual(0);
    expect(corner?.top).toBeGreaterThanOrEqual(0);
    const button = { left: 510, top: 250, width: 100, height: 40 };
    const [moved] = placeTags([tag("a", 500, 300)], BOUNDS, new Map(), [button]);
    expect(overlapArea(boxOf(moved!), button)).toBe(0);
  });

  it("keeps the tag of a robot outside the picture at the edge", () => {
    const [away] = placeTags([{ ...tag("a", -300, 300, 2), away: true }], BOUNDS);
    expect(away).toMatchObject({ left: 3, level: 0 });
  });
});

describe("where a hit's words stand", () => {
  const WORDS = { width: 60, height: 20 };
  const own = { x: 500, top: 276, bottom: 300 };
  const ownTag = { left: 458, top: 276, ...NAME };

  it("stacks them above the tag of the robot that was hit", () => {
    const first = placeWords(WORDS, own, [], [ownTag], BOUNDS);
    expect(first?.box).toEqual({ left: 470, top: 251, ...WORDS });
    const second = placeWords(WORDS, own, [], [ownTag, first!.box], BOUNDS);
    expect(second?.box).toEqual({ left: 470, top: 229, ...WORDS });
  });

  it("steps aside or below rather than onto another robot's tag", () => {
    const besideTag = { left: 440, top: 246, width: 40, height: 24 };
    const beside = placeWords(
      WORDS,
      own,
      [{ x: 460, top: 246, bottom: 270 }],
      [ownTag, besideTag],
      BOUNDS,
    );
    expect(beside?.box.left).toBeGreaterThan(470);
    expect(beside?.box.top).toBe(251);

    const aboveTag = { left: 458, top: 246, ...NAME };
    const above = { x: 500, top: 246, bottom: 270 };
    const below = placeWords(WORDS, own, [above], [ownTag, aboveTag], BOUNDS);
    expect(below?.box).toMatchObject({ left: 470, top: 305 });

    // Hemmed in from both sides: over either neighbour they would be its words.
    const belowTag = { left: 458, top: 306, ...NAME };
    const under = { x: 500, top: 306, bottom: 330 };
    expect(placeWords(WORDS, own, [above, under], [ownTag, aboveTag, belowTag], BOUNDS)).toBeNull();
  });

  it("shows whole words at the picture's edges", () => {
    const right = placeWords(WORDS, { x: 990, top: 276, bottom: 300 }, [], [], BOUNDS);
    expect(right!.box.left + WORDS.width).toBeLessThanOrEqual(BOUNDS.width);
    const top = placeWords(WORDS, { x: 500, top: 4, bottom: 28 }, [], [], BOUNDS);
    expect(top?.box.top).toBe(33);
  });
});
