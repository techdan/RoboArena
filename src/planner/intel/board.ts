/**
 * One arena with its rules and the expensive per-tile fields worked out once.
 *
 * Hovering asks the same questions over and over (what does this tile see, how
 * long is the walk there), so the board remembers recent answers. It holds no
 * robots and no secrets: only terrain and rules.
 */

import { scanSightStrength } from "../../engine/geometry";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Arena, ArenaTile, Posture, TileCoord } from "../../engine/types";
import { travelField } from "./travel";

/** Recent fields kept per kind; a full turn of scrubbing eight robots fits. */
const CACHE_LIMIT = 256;

export interface IntelBoard {
  readonly arena: Arena;
  readonly rules: Ruleset;
  readonly tileCount: number;
  readonly tileAt: (tile: TileCoord) => ArenaTile | undefined;
  /** Sight value 0..16 from one tile to every tile, by tile index. 0 is blocked. */
  readonly sightFrom: (from: TileCoord) => Uint8Array;
  /** The same value for one tile, without working out the whole field. */
  readonly sightBetween: (from: TileCoord, to: TileCoord) => number;
  /** Ticks to walk from one tile to every tile, by tile index. -1 is unreachable. */
  readonly travelFrom: (from: TileCoord, posture: Posture) => Int32Array;
  /** Remembers any other field worked out from this board. */
  readonly remember: <Field>(key: string, compute: () => Field) => Field;
}

export const tileIndex = (arena: Pick<Arena, "width">, tile: TileCoord): number =>
  tile.y * arena.width + tile.x;

export const tileFromIndex = (arena: Pick<Arena, "width">, index: number): TileCoord => ({
  x: index % arena.width,
  y: Math.floor(index / arena.width),
});

export const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

export const isOnArena = (arena: Pick<Arena, "width" | "height">, tile: TileCoord): boolean =>
  tile.x >= 0 && tile.y >= 0 && tile.x < arena.width && tile.y < arena.height;

/** The sight value a clear line starts with. */
const CLEAR_SIGHT = 16;

/** What each tile takes off a line that crosses it; a wall takes everything. */
const sightLosses = (arena: Arena): Uint8Array => {
  const losses = new Uint8Array(arena.width * arena.height).fill(CLEAR_SIGHT);
  arena.tiles.forEach((row, y) =>
    row.forEach(({ terrain }, x) => {
      if (terrain === "wall" || terrain === "outer-wall") return;
      losses[tileIndex(arena, { x, y })] = terrain === "low-wall" || terrain === "bush" ? 3 : 0;
    }),
  );
  return losses;
};

/**
 * `scanSightStrength` from one tile to every tile. The engine's version lists
 * the tiles of each line, which is too slow for a whole arena on every pointer
 * move; this takes the same steps (`sightWalkTiles`) without the lists.
 * `board.test.ts` holds the two together.
 */
const sightField = (arena: Arena, losses: Uint8Array, from: TileCoord): Uint8Array => {
  const { width, height } = arena;
  const field = new Uint8Array(width * height);
  if (!isOnArena(arena, from)) return field;
  // Lines run between tile centres on a grid of fifths of a tile.
  const startX = from.x * 5 + 2;
  const startY = from.y * 5 + 2;
  for (let toY = 0; toY < height; toY += 1)
    for (let toX = 0; toX < width; toX += 1) {
      const endX = toX * 5 + 2;
      const endY = toY * 5 + 2;
      const dx = Math.abs(endX - startX);
      const dy = Math.abs(endY - startY);
      const xMajor = dx > dy;
      const long = xMajor ? dx : dy;
      const short = xMajor ? dy : dx;
      const stepX = endX < startX ? -1 : 1;
      const stepY = endY < startY ? -1 : 1;
      let x = startX;
      let y = startY;
      let error = 2 * short - long;
      let previous = from.y * width + from.x;
      let sight = CLEAR_SIGHT;
      for (let count = long; count > 0 && sight > 0; count -= 1) {
        const diagonal = error >= 0;
        error += diagonal ? 2 * (short - long) : 2 * short;
        if (xMajor || diagonal) x += stepX;
        if (!xMajor || diagonal) y += stepY;
        const tileX = (x / 5) | 0;
        const tileY = (y / 5) | 0;
        const tile = tileY * width + tileX;
        if (tile === previous) continue;
        previous = tile;
        // The original compares tiles with fifths here, so it skips one tile on some lines.
        if (tileX !== endX || tileY !== endY) sight -= losses[tile]!;
      }
      field[toY * width + toX] = Math.max(0, sight);
    }
  return field;
};

export const createIntelBoard = (arena: Arena, rules: Ruleset = ORIGINAL_RULES): IntelBoard => {
  const cache = new Map<string, unknown>();
  const losses = sightLosses(arena);
  const remember = <Field>(key: string, compute: () => Field): Field => {
    const known = cache.get(key);
    if (known !== undefined) {
      // Re-insert so the map's oldest entry is always the least recently used.
      cache.delete(key);
      cache.set(key, known);
      return known as Field;
    }
    const field = compute();
    cache.set(key, field);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    return field;
  };
  const sightKey = (from: TileCoord) => `sight:${tileIndex(arena, from)}`;
  return {
    arena,
    rules,
    tileCount: arena.width * arena.height,
    tileAt: (tile) => arena.tiles[tile.y]?.[tile.x],
    sightFrom: (from) => remember(sightKey(from), () => sightField(arena, losses, from)),
    sightBetween: (from, to) =>
      (cache.get(sightKey(from)) as Uint8Array | undefined)?.[tileIndex(arena, to)] ??
      scanSightStrength(arena, from, to),
    travelFrom: (from, posture) =>
      // Only crouching changes which terrain may be entered.
      remember(`travel:${posture === "crouching"}:${tileIndex(arena, from)}`, () =>
        travelField(arena, from, posture, rules),
      ),
    remember,
  };
};
