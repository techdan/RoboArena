import { describe, expect, it } from "vitest";
import { makeRobot } from "../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../engine/ruleset";
import { orderSlots as slotsFor } from "./orderSlots";
import type { RobotState } from "../engine/types";
import { appendSegment, projectRobotAtTick, timelineForRobot, type PlannerRules } from "./segments";

const orderSlots = (orders: PlannerRules, robots: readonly RobotState[]) =>
  slotsFor(orders, robots, ORIGINAL_RULES);
const armed = { zapArmed: true, rulesRevision: 5, liveTeamRobots: 4 } as const;
const carrier = { ...makeRobot("r1", "t1", "rifle", { x: 0, y: 0 }), timeBombs: 1 };
const empty = { ...makeRobot("r2", "t1", "missile", { x: 1, y: 0 }), timeBombs: 0 };

describe("order slots", () => {
  it("gives Zap and Bomb a place before anyone is deployed", () => {
    const docked = [carrier, empty].map((robot) => ({ ...robot, position: "dock" as const }));
    expect(orderSlots(armed, docked)).toEqual({ zap: true, placeBomb: true, selfDestruct: false });
  });

  it("keeps the same places after the bomb is planned", () => {
    const before = orderSlots(armed, [carrier, empty]);
    const orders = appendSegment({ turnNumber: 1, timelines: [] }, "r1", {
      kind: "place-bomb",
      fuseSeconds: 3,
    });
    const planned = projectRobotAtTick(
      carrier,
      timelineForRobot(orders, "r1").segments,
      ORIGINAL_RULES,
    );
    expect(planned.timeBombs).toBe(0);
    expect(orderSlots(armed, [carrier, empty])).toEqual(before);
  });

  it("leaves out what nobody in the squad can do this turn", () => {
    const beginner = { rulesRevision: 5, liveTeamRobots: 2 } as const;
    expect(orderSlots(beginner, [empty])).toEqual({
      zap: false,
      placeBomb: false,
      selfDestruct: false,
    });
    expect(orderSlots(armed, [{ ...carrier, hp: 0 }, empty]).placeBomb).toBe(false);
  });

  it("offers Self destruct to a last robot standing, also before it deploys", () => {
    const last = { ...armed, liveTeamRobots: 1 };
    expect(orderSlots(last, [{ ...empty, position: "dock" }]).selfDestruct).toBe(true);
  });
});
