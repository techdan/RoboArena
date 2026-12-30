/**
 * The tile under the pointer, kept outside React state so that moving across
 * the board redraws one small card and not the whole planner.
 */

import type { TileCoord } from "../../../engine/types";

export interface InspectedTile {
  readonly get: () => TileCoord | null;
  /** The same tile, or null once its card was closed. */
  readonly getOpen: () => TileCoord | null;
  /** A mouse leaving the board gives null. A held finger never does, so its tile stays. */
  readonly point: (tile: TileCoord | null) => void;
  /** Puts the card away until a tile is pointed at again. */
  readonly close: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export const createInspectedTile = (): InspectedTile => {
  let current: TileCoord | null = null;
  let closed = false;
  const listeners = new Set<() => void>();
  const change = (next: TileCoord | null, close = false) => {
    if (next?.x === current?.x && next?.y === current?.y && close === closed) return;
    current = next;
    closed = close;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    getOpen: () => (closed ? null : current),
    point: (tile) => change(tile),
    close: () => change(current, true),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};
