/**
 * What the board shows when a turn opens. While any robot still has to deploy
 * the player needs the whole home corner, plus the robots already out; after
 * that the view centres on the middle of the squad.
 */

import type { RobotState, TileCoord } from "../engine/types";
import { tileRegion, type GroundRect } from "../renderer3d/cameraFraming";

export const openingRegion = (
  robots: readonly RobotState[],
  homeTiles: readonly TileCoord[],
): GroundRect | null => {
  const alive = robots.filter((robot) => robot.hp > 0);
  const fielded = alive.flatMap((robot) => (robot.position === "dock" ? [] : [robot.position]));
  if (fielded.length < alive.length || fielded.length === 0)
    return tileRegion([...homeTiles, ...fielded]);
  const mean = (values: readonly number[]) =>
    Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  return tileRegion([
    { x: mean(fielded.map((tile) => tile.x)), y: mean(fielded.map((tile) => tile.y)) },
  ]);
};
