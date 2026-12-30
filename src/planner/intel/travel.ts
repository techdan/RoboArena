/**
 * How long it takes to walk from one tile to every other tile.
 *
 * Same moves and costs as the planner's route finder (docs/spec.md §5): one
 * tile, or two tiles over Open Ground in a single step. A whole-map field costs
 * little more than one route, so hovering reads a number instead of searching.
 */

import { canTraverse } from "../../engine/traversal";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Arena, Posture, TileCoord } from "../../engine/types";

const DIRECTIONS = [-1, 0, 1]
  .flatMap((y) => [-1, 0, 1].map((x) => ({ x, y })))
  .filter(({ x, y }) => x !== 0 || y !== 0);

export const UNREACHABLE = -1;

/** Dijkstra with one bucket per tick count, since every cost is a small integer. */
export const travelField = (
  arena: Arena,
  from: TileCoord,
  posture: Posture,
  rules: Pick<Ruleset, "movement"> = ORIGINAL_RULES,
): Int32Array => {
  const { width, height } = arena;
  const { singleTicks, doubleTicks } = rules.movement;
  const best = new Int32Array(width * height).fill(UNREACHABLE);
  const terrain = (x: number, y: number) => arena.tiles[y]?.[x]?.terrain;
  const settled = new Uint8Array(width * height);
  const buckets: number[][] = [[from.y * width + from.x]];
  best[from.y * width + from.x] = 0;

  const offer = (index: number, ticks: number): void => {
    const known = best[index]!;
    if (known !== UNREACHABLE && known <= ticks) return;
    best[index] = ticks;
    (buckets[ticks] ??= []).push(index);
  };

  for (let ticks = 0; ticks < buckets.length; ticks += 1) {
    for (const index of buckets[ticks] ?? []) {
      if (settled[index] === 1 || best[index] !== ticks) continue;
      settled[index] = 1;
      const x = index % width;
      const y = (index - x) / width;
      for (const first of DIRECTIONS) {
        const fx = x + first.x;
        const fy = y + first.y;
        const firstTerrain = terrain(fx, fy);
        if (firstTerrain === undefined || !canTraverse(posture, firstTerrain)) continue;
        offer(fy * width + fx, ticks + singleTicks);
        if (firstTerrain !== "open") continue;
        for (const second of DIRECTIONS) {
          const sx = fx + second.x;
          const sy = fy + second.y;
          if (Math.max(Math.abs(sx - x), Math.abs(sy - y)) !== 2) continue;
          if (terrain(sx, sy) === "open") offer(sy * width + sx, ticks + doubleTicks);
        }
      }
    }
  }
  return best;
};
