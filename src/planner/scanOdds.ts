/**
 * The hit chance shown beside the Scan & Fire distance slider. A shorter
 * distance aims better (`directFire.fireControlAdd`), which the slider alone
 * would never reveal.
 */

import { hitChancePercent } from "../lib/help/bootCamp";
import type { V1RobotClass } from "../lib/help/content";
import type { Ruleset } from "../engine/ruleset";

export interface ScanOdds {
  /** How far away the example enemy stands. */
  readonly distance: number;
  readonly standing: number;
  readonly crouching: number;
}

/** A typical firefight range; closer when the robot only watches closer. */
export const SCAN_EXAMPLE_DISTANCE = 6;

export const scanOdds = (
  robotClass: V1RobotClass,
  maxDistance: number,
  rules: Ruleset,
): ScanOdds => {
  const distance = Math.min(SCAN_EXAMPLE_DISTANCE, maxDistance);
  const chance = (posture: "upright" | "crouching") =>
    hitChancePercent(
      {
        robotClass,
        distance,
        coverClass: rules.cover.open[posture],
        fireMode: "scan",
        scanMaxDistance: maxDistance,
      },
      rules,
    );
  return { distance, standing: chance("upright"), crouching: chance("crouching") };
};
