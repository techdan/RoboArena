import { describe, expect, it } from "vitest";
import { scanSightStrength } from "../../engine/geometry";
import type { Arena, TileCoord } from "../../engine/types";
import { ARENA_NAMES, loadArena } from "../../lib/arenas";
import { createIntelBoard, tileFromIndex } from "./board";

const arenas = await Promise.all(ARENA_NAMES.map((name) => loadArena(name)));

const engineField = (arena: Arena, from: TileCoord): number[] =>
  Array.from({ length: arena.width * arena.height }, (_, index) =>
    scanSightStrength(arena, from, tileFromIndex(arena, index)),
  );

describe("the sight field", () => {
  it("is the engine's own sight value on every tile", () => {
    for (const arena of arenas) {
      const board = createIntelBoard(arena);
      // Spread over the arena, so walls, bushes and all four edges are looked from.
      for (let index = 0; index < board.tileCount; index += 97) {
        const from = tileFromIndex(arena, index);
        expect([...board.sightFrom(from)]).toEqual(engineField(arena, from));
      }
    }
  });

  it("sees nothing from outside the arena", () => {
    const board = createIntelBoard(arenas[0]!);
    expect(board.sightFrom({ x: -1, y: 0 }).every((value) => value === 0)).toBe(true);
  });
});
