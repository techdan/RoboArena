/**
 * The tile under the pointer, kept outside React state so that moving across
 * the board redraws one small card and not the whole planner.
 */

import type { TileCoord } from "../../../engine/types";

export interface InspectedTile {
  readonly get: () => TileCoord | null;
  /** Leaving the board keeps the last tile, so its card can be read and used. */
  readonly point: (tile: TileCoord | null) => void;
  readonly clear: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export const createInspectedTile = (): InspectedTile => {
  let current: TileCoord | null = null;
  const listeners = new Set<() => void>();
  const change = (next: TileCoord | null) => {
    if (next?.x === current?.x && next?.y === current?.y) return;
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    point: (tile) => {
      if (tile !== null) change(tile);
    },
    clear: () => change(null),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
