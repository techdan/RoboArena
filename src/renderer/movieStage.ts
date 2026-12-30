/**
 * What the names and call-outs drawn over the movie need from whichever
 * renderer is showing it: where things are on screen, once per drawn frame.
 */

import type { TileCoord } from "../engine/types";

export interface ScreenAnchor {
  /** Pixels from the picture's top-left corner. */
  readonly x: number;
  readonly y: number;
  /** How big one tile looks there, in pixels. */
  readonly tile: number;
  /** False when the point is outside the picture. */
  readonly inside: boolean;
}

export interface MovieStage {
  /** Just above a robot; null while it is not drawn. */
  anchorOf(robotId: string): ScreenAnchor | null;
  /** Just above the middle of a tile. */
  pointOf(tile: TileCoord): ScreenAnchor;
  /** Called straight after each drawn frame, so overlays move with the picture. */
  onFrame: (() => void) | null;
}
