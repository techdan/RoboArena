/**
 * The hit chance shown beside the Scan & Fire distance slider. A shorter
 * distance aims better (`FIRE_CONTROL_ACCURACY_ADDS`), which the slider alone
 * would never reveal.
 */

import { coverClassFor, hitChancePercent } from "../lib/help/bootCamp";
import type { V1RobotClass } from "../lib/help/content";

export interface ScanOdds {
  /** How far away the example enemy stands. */
  readonly distance: number;
  readonly standing: number;
  readonly crouching: number;
}

/** A typical firefight range; closer when the robot only watches closer. */
export const SCAN_EXAMPLE_DISTANCE = 6;

export const scanOdds = (robotClass: V1RobotClass, maxDistance: number): ScanOdds => {
  const distance = Math.min(SCAN_EXAMPLE_DISTANCE, maxDistance);
  const chance = (posture: "upright" | "crouching") =>
    hitChancePercent({
      robotClass,
      distance,
      coverClass: coverClassFor(posture, "open"),
      fireMode: "scan",
      scanMaxDistance: maxDistance,
    });
  return { distance, standing: chance("upright"), crouching: chance("crouching") };
};
