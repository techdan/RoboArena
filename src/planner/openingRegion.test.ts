import { describe, expect, it } from "vitest";
import { createHomeAreas } from "../engine/arena";
import type { RobotState, TileCoord } from "../engine/types";
import { createDockedRobot } from "../lib/setup/matchState";
import { openingRegion } from "./openingRegion";

const home = createHomeAreas(24, 24)[1]!.tiles; // NE: x 16-23, y 0-7
const robot = (index: number, position: TileCoord | "dock", hp = 10): RobotState => ({
  ...createDockedRobot("red", "rifle", index),
  position,
  hp,
});

describe("openingRegion", () => {
  it("shows the whole home corner before anyone has deployed", () => {
    expect(openingRegion([robot(0, "dock"), robot(1, "dock")], home)).toEqual({
      minX: 16,
      minZ: 0,
      maxX: 24,
      maxZ: 8,
    });
  });

  it("keeps the home corner and the fielded robots while one robot still has to deploy", () => {
    expect(openingRegion([robot(0, { x: 10, y: 12 }), robot(1, "dock")], home)).toEqual({
      minX: 10,
      minZ: 0,
      maxX: 24,
      maxZ: 13,
    });
  });

  it("centres on the squad once everyone is out, ignoring destroyed robots", () => {
    const robots = [
      robot(0, { x: 4, y: 4 }),
      robot(1, { x: 8, y: 10 }),
      robot(2, "dock", 0),
      robot(3, { x: 20, y: 20 }, 0),
    ];
    expect(openingRegion(robots, home)).toEqual({ minX: 6, minZ: 7, maxX: 7, maxZ: 8 });
  });
});
