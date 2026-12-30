/**
 * Pure command timing helpers for the Phase 2 resolver.
 *
 * Sourced from `docs/spec.md` §§3–6 and
 * `tasks/phase2-resolver-design.md`.
 */

import { TICKS_PER_SECOND } from "./constants.js";
import { chebyshevDistance } from "./geometry.js";
import { moveStepCostTicks } from "./movement.js";
import { headingTurnSteps, postureChangeSteps } from "./orientation.js";
import { ORIGINAL_RULES, type Ruleset } from "./ruleset.js";
import type { Heading, Posture, RobotCommandSegment, RobotState, TileCoord } from "./types.js";

/**
 * Selectors 70..72 cost 10 ticks per record. With `stepped` (rules revision 2)
 * Upright↔Crouching is two records via Ducking; otherwise one record.
 */
export const postureChangeCostTicks = (
  from: Posture,
  to: Posture,
  stepped = false,
  rules: Ruleset = ORIGINAL_RULES,
): number =>
  from === to
    ? 0
    : (stepped ? postureChangeSteps(from, to).length : 1) * rules.movement.postureTicks;

/**
 * Selectors 24..31 cost 5 ticks per record. With `stepped` (rules revision 2)
 * a turn is one record per octant; otherwise one record.
 */
export const scanRotationCostTicks = (
  from: Heading,
  to: Heading,
  stepped = false,
  rules: Ruleset = ORIGINAL_RULES,
): number =>
  from === to
    ? 0
    : (stepped ? headingTurnSteps(from, to).length : 1) * rules.movement.scanTurnTicks;

export const moveStepSize = (from: TileCoord, to: TileCoord): 1 | 2 | null => {
  const distance = chebyshevDistance(from, to);
  return distance === 1 || distance === 2 ? distance : null;
};

export const moveStepDurationTicks = (
  from: TileCoord,
  to: TileCoord,
  rules: Ruleset = ORIGINAL_RULES,
): number | null => {
  const size = moveStepSize(from, to);
  return size === null ? null : moveStepCostTicks(size, rules);
};

/** Duration of a non-move command when it starts from the supplied robot state. */
export const commandDurationTicks = (
  command: Exclude<RobotCommandSegment, { readonly kind: "move" }>,
  robot: RobotState,
  firingIntervalTicks?: number,
  stepped = false,
  rules: Ruleset = ORIGINAL_RULES,
): number | null => {
  switch (command.kind) {
    case "deploy":
      return rules.movement.deployTicks;
    case "set-posture":
      return postureChangeCostTicks(robot.posture, command.posture, stepped, rules);
    case "set-scan-direction":
      return scanRotationCostTicks(robot.scanHeading, command.heading, stepped, rules);
    case "aim-and-fire":
      return firingIntervalTicks ?? null;
    case "scan-and-fire":
      return null;
    case "zap":
      return command.seconds * TICKS_PER_SECOND;
    case "place-bomb":
      return rules.timeBomb.placeTicks;
    case "self-destruct":
      return rules.selfDestruct.commandTicks;
  }
};
