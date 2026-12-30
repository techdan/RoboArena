/**
 * Fast routing for balance-lab bots.
 *
 * The planner's A* answers one route at a time. Bots ask about hundreds of
 * tiles per turn on a map that never changes, so this keeps one travel-time
 * field per goal and floods outward for the tiles in reach. A tile costs half
 * a two-tile move on open ground and a one-tile move elsewhere.
 */

import type { Ruleset } from "../../engine/ruleset";
import { canTraverse, isFullSpeedTerrain } from "../../engine/traversal";
import type { Arena, TileCoord } from "../../engine/types";

const DIRECTIONS = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
] as const;

export interface ReachableTile {
  readonly tile: TileCoord;
  readonly ticks: number;
  /** Unit steps from the start, ending with `tile`; empty for the start itself. */
  readonly steps: readonly TileCoord[];
}

interface CostGrid {
  readonly width: number;
  readonly height: number;
  /** Ticks to enter each tile, or 0 where a standing robot cannot go. */
  readonly enter: Uint16Array;
  readonly fields: Map<number, Float64Array>;
}

const grids = new WeakMap<Arena, Map<string, CostGrid>>();

const costGrid = (arena: Arena, { movement }: Ruleset): CostGrid => {
  const key = `${movement.singleTicks}/${movement.doubleTicks}`;
  let byCost = grids.get(arena);
  if (byCost === undefined) {
    byCost = new Map();
    grids.set(arena, byCost);
  }
  let grid = byCost.get(key);
  if (grid === undefined) {
    const openTicks = Math.min(movement.singleTicks, movement.doubleTicks / 2);
    grid = {
      width: arena.width,
      height: arena.height,
      enter: Uint16Array.from(
        arena.tiles.flatMap((row) =>
          row.map(({ terrain }) =>
            canTraverse("upright", terrain)
              ? isFullSpeedTerrain(terrain)
                ? openTicks
                : movement.singleTicks
              : 0,
          ),
        ),
      ),
      fields: new Map(),
    };
    byCost.set(key, grid);
  }
  return grid;
};

/**
 * Dijkstra from `start`, up to `limit` ticks. Costs are small integers, so
 * buckets by tick replace a heap. `reverse` measures travel toward `start`.
 */
const flood = (
  grid: CostGrid,
  start: number,
  limit: number,
  reverse: boolean,
): { readonly ticks: Float64Array; readonly previous: Int32Array; readonly order: number[] } => {
  const { width, height, enter } = grid;
  const ticks = new Float64Array(width * height).fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(width * height).fill(-1);
  const order: number[] = [];
  const buckets: number[][] = [[start]];
  ticks[start] = 0;
  for (let now = 0; now < buckets.length; now += 1) {
    for (const tile of buckets[now] ?? []) {
      if (ticks[tile] !== now) continue;
      if (order.at(-1) !== tile) order.push(tile);
      const x = tile % width;
      const y = (tile - x) / width;
      for (const [dx, dy] of DIRECTIONS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        const cost = enter[next]!;
        if (cost === 0) continue;
        const arrive = now + (reverse ? enter[tile] || cost : cost);
        if (arrive > limit || arrive >= ticks[next]!) continue;
        ticks[next] = arrive;
        previous[next] = tile;
        (buckets[arrive] ??= []).push(next);
      }
    }
  }
  return { ticks, previous, order };
};

/** Most goals remembered per map; a match rarely uses more than a few dozen. */
const MAX_FIELDS = 256;

/** Travel ticks from any tile to `goal`; Infinity where there is no way. */
export const distanceField = (
  arena: Arena,
  goal: TileCoord,
  rules: Ruleset,
): ((from: TileCoord) => number) => {
  const grid = costGrid(arena, rules);
  const key = goal.y * grid.width + goal.x;
  let field = grid.fields.get(key);
  if (field === undefined) {
    field = flood(grid, key, Number.POSITIVE_INFINITY, true).ticks;
    if (grid.fields.size >= MAX_FIELDS) grid.fields.clear();
    grid.fields.set(key, field);
  }
  const ticks = field;
  return (from) => ticks[from.y * grid.width + from.x] ?? Number.POSITIVE_INFINITY;
};

/** Every tile within `limitTicks`, nearest first, with the way there. */
export const reachableWithin = (
  arena: Arena,
  from: TileCoord,
  limitTicks: number,
  rules: Ruleset,
): readonly ReachableTile[] => {
  const grid = costGrid(arena, rules);
  const start = from.y * grid.width + from.x;
  const { ticks, previous, order } = flood(grid, start, limitTicks, false);
  const coord = (tile: number): TileCoord => ({
    x: tile % grid.width,
    y: Math.floor(tile / grid.width),
  });
  return order.map((tile) => {
    const steps: TileCoord[] = [];
    for (let at = tile; at !== start; at = previous[at]!) steps.push(coord(at));
    return { tile: coord(tile), ticks: ticks[tile]!, steps: steps.reverse() };
  });
};
