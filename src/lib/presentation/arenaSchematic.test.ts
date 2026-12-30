import { describe, expect, it } from "vitest";
import { createHomeAreas } from "../../engine/arena";
import type { Arena, Terrain } from "../../engine/types";
import { loadArena } from "../arenas";
import {
  blockComponents,
  cornerAtTile,
  homeRects,
  isStreet,
  outsideCorners,
  runDirection,
  showsSouthFace,
  terrainCounts,
  tileNoise,
  terrainLinks,
} from "./arenaSchematic";

const CHAR: Readonly<Record<string, Terrain>> = {
  ".": "open",
  W: "wall",
  L: "low-wall",
  O: "outer-wall",
  B: "bush",
  R: "rough",
  C: "crevice",
};

const arenaFrom = (rows: readonly string[]): Arena => ({
  type: "rubble",
  sizeName: "Test",
  width: rows[0]!.length,
  height: rows.length,
  tiles: rows.map((row) => [...row].map((char) => ({ terrain: CHAR[char]! }))),
  homeAreas: createHomeAreas(rows[0]!.length, rows.length),
});

describe("outsideCorners", () => {
  it("rounds all four corners of a lone wall", () => {
    const arena = arenaFrom(["...", ".W.", "..."]);
    expect(outsideCorners(arena, 1, 1)).toEqual([true, true, true, true]);
  });

  it("keeps the joined side of a horizontal run square", () => {
    const arena = arenaFrom(["....", ".WW.", "...."]);
    expect(outsideCorners(arena, 1, 1)).toEqual([true, false, false, true]);
    expect(outsideCorners(arena, 2, 1)).toEqual([false, true, true, false]);
  });

  it("treats outer walls as the same slab as walls, but not low walls", () => {
    const arena = arenaFrom(["OW.", "L..", "..."]);
    expect(outsideCorners(arena, 1, 0)).toEqual([false, true, true, false]);
    expect(outsideCorners(arena, 0, 1)).toEqual([true, true, true, true]);
  });

  it("gives open ground no south face", () => {
    const arena = arenaFrom(["..", ".."]);
    expect(showsSouthFace(arena, 0, 0)).toBe(false);
  });
});

describe("showsSouthFace", () => {
  it("shows the face only at the bottom of a vertical run", () => {
    const arena = arenaFrom([".W.", ".W.", "..."]);
    expect(showsSouthFace(arena, 1, 0)).toBe(false);
    expect(showsSouthFace(arena, 1, 1)).toBe(true);
  });
});

describe("home corners", () => {
  it("matches the engine's home areas", () => {
    const rects = homeRects(24, 24);
    const engine = createHomeAreas(24, 24);
    for (const area of engine) {
      const rect = rects[area.corner];
      for (const tile of area.tiles) {
        expect(tile.x >= rect.x && tile.x < rect.x + rect.width).toBe(true);
        expect(tile.y >= rect.y && tile.y < rect.y + rect.height).toBe(true);
      }
      expect(area.tiles).toHaveLength(rect.width * rect.height);
    }
  });

  it("finds the corner under a tile", () => {
    expect(cornerAtTile(24, 24, 0, 0)).toBe("NW");
    expect(cornerAtTile(24, 24, 23, 0)).toBe("NE");
    expect(cornerAtTile(24, 24, 23, 23)).toBe("SE");
    expect(cornerAtTile(24, 24, 0, 23)).toBe("SW");
    expect(cornerAtTile(24, 24, 12, 12)).toBeNull();
  });
});

describe("decoration and summaries", () => {
  it("produces stable noise in [0, 1)", () => {
    const value = tileNoise(5, 9, 2);
    expect(value).toBe(tileNoise(5, 9, 2));
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(1);
    expect(tileNoise(5, 9, 3)).not.toBe(value);
  });

  it("counts interior terrain on a real map", async () => {
    const counts = terrainCounts(await loadArena("rubble-two"));
    expect(counts.walls).toBeGreaterThan(0);
    expect(counts.bushes).toBeGreaterThan(0);
    const total = counts.walls + counts.lowWalls + counts.bushes + counts.rough + counts.crevices;
    expect(total).toBeLessThanOrEqual(24 * 24);
  });
});

describe("runDirection", () => {
  it("follows the longer axis of a block's neighbours", () => {
    const arena = arenaFrom([".L..", ".LLL", ".L.."]);
    expect(runDirection(arena, 2, 1)).toBe("horizontal");
    expect(runDirection(arena, 1, 0)).toBe("vertical");
    // A T-junction follows its longer arm.
    expect(runDirection(arena, 1, 1)).toBe("vertical");
  });

  it("calls a lone block single and ignores other block groups", () => {
    const arena = arenaFrom(["...", "WL.", "..."]);
    expect(runDirection(arena, 1, 1)).toBe("single");
    expect(runDirection(arena, 1, 0)).toBe("single");
  });
});

describe("blockComponents", () => {
  it("numbers each connected building once, in reading order", () => {
    const arena = arenaFrom(["WW.W", "...W", "W..."]);
    const { ids, count } = blockComponents(arena, "wall");
    expect(count).toBe(3);
    expect(ids[0]).toEqual([0, 0, -1, 1]);
    expect(ids[1]).toEqual([-1, -1, -1, 1]);
    expect(ids[2]).toEqual([2, -1, -1, -1]);
  });

  it("joins outer walls with walls but not with low walls", () => {
    const arena = arenaFrom(["OWL"]);
    expect(blockComponents(arena, "wall").ids[0]).toEqual([0, 0, -1]);
    expect(blockComponents(arena, "low-wall").ids[0]).toEqual([-1, -1, 0]);
  });
});

describe("terrainLinks", () => {
  it("links a tile to orthogonal neighbours of the same terrain only", () => {
    const arena = arenaFrom(["RR.", "RW.", ".R."]);
    expect(terrainLinks(arena, 0, 0)).toEqual([false, true, true, false]);
    expect(terrainLinks(arena, 1, 2)).toEqual([false, false, false, false]);
  });

  it("treats the map edge as no link", () => {
    const arena = arenaFrom(["R"]);
    expect(terrainLinks(arena, 0, 0)).toEqual([false, false, false, false]);
  });
});

describe("isStreet", () => {
  it("marks the open channel between two pavements as road", () => {
    const arena = arenaFrom(["RRRR", "....", "....", "RRRR", "...."]);
    expect(isStreet(arena, 1, 1)).toBe(true);
    expect(isStreet(arena, 1, 2)).toBe(true);
    expect(isStreet(arena, 1, 4)).toBe(false);
  });

  it("keeps yards lawn: a wall or bush between breaks the street", () => {
    const arena = arenaFrom(["R.R", "W.B", "...", "R.R"]);
    expect(isStreet(arena, 1, 2)).toBe(false);
    expect(isStreet(arena, 0, 2)).toBe(false);
  });

  it("finds the streets on a real suburb map", async () => {
    const arena = await loadArena("suburb-two");
    let streets = 0;
    for (let y = 0; y < arena.height; y += 1)
      for (let x = 0; x < arena.width; x += 1) if (isStreet(arena, x, y)) streets += 1;
    expect(streets).toBeGreaterThan(60);
  });
});
