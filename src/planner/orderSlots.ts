import type { RobotState } from "../engine/types";
import {
  canProgramPlaceBomb,
  canProgramSelfDestruct,
  canProgramZap,
  projectRobotAtTick,
  type PlannerRules,
} from "./segments";

/** The special orders that have a button in the order bar this turn. */
export interface OrderSlots {
  readonly zap: boolean;
  readonly placeBomb: boolean;
  readonly selfDestruct: boolean;
}

/**
 * A button is there when anyone in the squad could give that order this turn.
 * That does not depend on who is selected, deployed or already has the order in
 * their plan, so the buttons never move while a turn is planned.
 */
export const orderSlots = (rules: PlannerRules, robots: readonly RobotState[]): OrderSlots => {
  const fielded = robots
    .filter((robot) => robot.hp > 0)
    .map((robot) => projectRobotAtTick({ ...robot, position: { x: 0, y: 0 } }, [], 0));
  return {
    zap: fielded.some((robot) => canProgramZap(rules, robot)),
    placeBomb: fielded.some(canProgramPlaceBomb),
    selfDestruct: fielded.some((robot) => canProgramSelfDestruct(rules, robot)),
  };
};
