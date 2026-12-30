/** Which robots would do nothing this turn, and how the lock prompt says so. */

import type { RobotState, TurnOrders } from "../engine/types";

/** Living robots without a single order in the draft. */
export const idleRobots = (
  robots: readonly RobotState[],
  orders: TurnOrders,
): readonly RobotState[] => {
  const ordered = new Set(
    orders.timelines
      .filter((timeline) => timeline.segments.length > 0)
      .map((timeline) => timeline.robotId),
  );
  return robots.filter((robot) => robot.hp > 0 && !ordered.has(robot.id));
};

const listNames = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

export interface IdleRobotsMessage {
  readonly title: string;
  readonly lines: readonly string[];
}

/** The prompt shown before locking, or null when every living robot has orders. */
export const idleRobotsMessage = (
  robots: readonly RobotState[],
  orders: TurnOrders,
  names: ReadonlyMap<string, string>,
): IdleRobotsMessage | null => {
  const idle = idleRobots(robots, orders);
  if (idle.length === 0) return null;
  const line = (group: readonly RobotState[], outcome: string): readonly string[] =>
    group.length === 0
      ? []
      : [
          `${listNames(group.map((robot) => names.get(robot.id) ?? "A robot"))} ${
            group.length === 1 ? "has" : "have"
          } no orders and will ${outcome}.`,
        ];
  return {
    title: `Lock with ${idle.length} robot${idle.length === 1 ? "" : "s"} idle?`,
    lines: [
      ...line(
        idle.filter((robot) => robot.position !== "dock"),
        "stand still",
      ),
      ...line(
        idle.filter((robot) => robot.position === "dock"),
        "stay off the field",
      ),
    ],
  };
};
