/**
 * One arena with its rules and the expensive per-tile fields worked out once.
 *
 * Hovering asks the same questions over and over (what does this tile see, how
 * long is the walk there), so the board remembers recent answers. It holds no
 * robots and no secrets: only terrain and rules.
 */

import { scanSightStrength } from "../../engine/geometry";
import type { Arena, ArenaTile, Posture, TileCoord } from "../../engine/types";
import { SHIPPED_INTEL_RULES, type IntelRules } from "./rules";
import { travelField } from "./travel";

/** Recent fields kept per kind; a full turn of scrubbing eight robots fits. */
const CACHE_LIMIT = 256;

export interface IntelBoard {
  readonly arena: Arena;
  readonly rules: IntelRules;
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

const sightField = (arena: Arena, from: TileCoord): Uint8Array => {
  const field = new Uint8Array(arena.width * arena.height);
  for (let y = 0; y < arena.height; y += 1)
    for (let x = 0; x < arena.width; x += 1)
      field[y * arena.width + x] = scanSightStrength(arena, from, { x, y });
  return field;
};

export const createIntelBoard = (
  arena: Arena,
  rules: IntelRules = SHIPPED_INTEL_RULES,
): IntelBoard => {
  const cache = new Map<string, unknown>();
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
    sightFrom: (from) => remember(sightKey(from), () => sightField(arena, from)),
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
