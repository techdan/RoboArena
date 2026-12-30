import { describe, expect, it } from "vitest";
import { createLineupMovie } from "./showcaseMovie";

describe("the robot lineup used for the Boot Camp portraits", () => {
  const robots = createLineupMovie().initialState.teams.flatMap((team) =>
    team.robots.map((robot) => ({ color: team.color, teamId: team.id, robot })),
  );

  it("shows one robot of each class, in the order the capture script crops them", () => {
    expect(robots.map(({ robot }) => robot.definition.class)).toEqual([
      "rifle",
      "burst",
      "auto",
      "missile",
    ]);
    expect(robots.map(({ robot }) => robot.position)).toEqual([
      { x: 8, y: 12 },
      { x: 10, y: 12 },
      { x: 12, y: 12 },
      { x: 14, y: 12 },
    ]);
  });

  it("puts them all in one team, because colour means team and never class", () => {
    expect(new Set(robots.map(({ color }) => color)).size).toBe(1);
    for (const { robot, teamId } of robots) expect(robot.teamId).toBe(teamId);
    expect(new Set(robots.map(({ robot }) => robot.id)).size).toBe(4);
  });
});
