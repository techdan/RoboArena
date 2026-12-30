import { describe, expect, it } from "vitest";
import type { RobotState, TurnOrders } from "../engine/types";
import { idleRobots, idleRobotsMessage } from "./lockCheck";

const robot = (id: string, hp: number, position: RobotState["position"]): RobotState =>
  ({ id, hp, position }) as RobotState;
const names = new Map([
  ["a", "Rifle"],
  ["b", "Burst"],
  ["c", "Auto"],
  ["d", "Missile"],
]);
const orders = (...ids: string[]): TurnOrders => ({
  turnNumber: 1,
  timelines: ids.map((robotId) => ({
    robotId,
    segments: [{ kind: "set-posture", posture: "crouching" }],
  })),
});
const squad = [
  robot("a", 40, { x: 1, y: 1 }),
  robot("b", 40, "dock"),
  robot("c", 0, { x: 3, y: 3 }),
  robot("d", 40, "dock"),
];

describe("locking with robots that have no orders", () => {
  it("finds living robots without a single order", () => {
    expect(idleRobots(squad, orders("a")).map((idle) => idle.id)).toEqual(["b", "d"]);
    expect(idleRobots(squad, orders()).map((idle) => idle.id)).toEqual(["a", "b", "d"]);
  });

  it("treats an emptied timeline as no orders", () => {
    const emptied: TurnOrders = {
      turnNumber: 1,
      timelines: [...orders("b", "d").timelines, { robotId: "a", segments: [] }],
    };
    expect(idleRobots(squad, emptied).map((idle) => idle.id)).toEqual(["a"]);
  });

  it("asks nothing when every living robot has orders", () => {
    expect(idleRobotsMessage(squad, orders("a", "b", "d"), names)).toBeNull();
  });

  it("names the robots and says what will happen to them", () => {
    expect(idleRobotsMessage(squad, orders("b", "d"), names)).toEqual({
      title: "Lock with 1 robot idle?",
      lines: ["Rifle has no orders and will stand still."],
    });
    expect(idleRobotsMessage(squad, orders("a"), names)).toEqual({
      title: "Lock with 2 robots idle?",
      lines: ["Burst and Missile have no orders and will stay off the field."],
    });
    expect(idleRobotsMessage(squad, orders(), names)).toEqual({
      title: "Lock with 3 robots idle?",
      lines: [
        "Rifle has no orders and will stand still.",
        "Burst and Missile have no orders and will stay off the field.",
      ],
    });
  });
});
