import { describe, expect, it } from "vitest";
import type { RobotCommandSegment, TurnOrders } from "../../engine/types";
import { soundForAdding, soundForHistory } from "./plannerSounds";

const face = (heading: "N" | "E" | "S"): RobotCommandSegment => ({
  kind: "set-scan-direction",
  heading,
});
const plan = (...robots: readonly (readonly RobotCommandSegment[])[]): TurnOrders => ({
  turnNumber: 1,
  timelines: robots.map((segments, index) => ({ robotId: `r${index}`, segments })),
});

describe("the sound for an order the player gives", () => {
  it("is heard as added when it joins the robot's orders", () => {
    expect(soundForAdding(plan(), plan([face("N")]))).toBe("order-added");
    expect(soundForAdding(plan([face("N")]), plan([face("N"), face("E")]))).toBe("order-added");
  });

  it("is one sound for several shots added together, and when only some of them fit", () => {
    const before = plan([face("N")], [face("S")]);
    expect(soundForAdding(before, plan([face("N"), face("E"), face("S")], [face("S")]))).toBe(
      "order-added",
    );
  });

  it("is a refusal when the order could not be kept", () => {
    const before = plan([face("N")]);
    expect(soundForAdding(before, plan([face("N")]))).toBe("not-allowed");
    // A robot's first order, refused, leaves an empty timeline behind.
    expect(soundForAdding(plan(), plan([]))).toBe("not-allowed");
  });
});

describe("the sound for going back and forth", () => {
  const before = plan([face("N"), face("E")]);
  const after = plan([face("N")]);

  it("is heard for an undo, whether it takes an order away or brings one back", () => {
    expect(soundForHistory("undo", before, after)).toBe("undo");
    expect(soundForHistory("undo", after, before)).toBe("undo");
  });

  it("is silent when there is nothing to undo", () => {
    expect(soundForHistory("undo", before, before)).toBeNull();
  });

  it("is silent for a redo", () => {
    expect(soundForHistory("redo", after, before)).toBeNull();
  });
});
