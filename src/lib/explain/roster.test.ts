/** Names in the movie match the names in the planner. */

import { describe, expect, it } from "vitest";
import { makeFfaMatch, makeRobot } from "../../engine/__fixtures__/match";
import { participantRobotDisplayName, robotDisplayNames } from "../../planner/presentation";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { buildRoster, nameOf, UNSEEN_ROBOT } from "./roster";

const state = (names: readonly [string, string, string]) => {
  const match = makeFfaMatch([
    {
      id: "me",
      robots: [
        makeRobot("me-r1", "me", "rifle", { x: 1, y: 1 }),
        makeRobot("me-r2", "me", "rifle", { x: 2, y: 1 }, { hp: 0 }),
        makeRobot("me-r3", "me", "missile", { x: 3, y: 1 }),
      ],
    },
    { id: "b", robots: [makeRobot("b-r2", "b", "auto", { x: 5, y: 5 })] },
    { id: "c", robots: [] },
  ]);
  return {
    ...match,
    teams: match.teams.map((team, index) => ({ ...team, name: names[index] ?? team.name })),
  };
};

const spotted: ParticipantResolutionEvent = {
  tick: 10,
  seq: 0,
  kind: "enemy-spotted",
  teamId: "me",
  enemyId: "c-r4",
  at: { x: 6, y: 6 },
  contact: {
    id: "c-r4",
    teamId: "c",
    teamColor: "green",
    robotClass: "burst",
    position: { x: 6, y: 6 },
    hp: 80,
    armor: 120,
    posture: "upright",
    scanHeading: "N",
    destroyed: false,
  },
};

describe("movie roster", () => {
  it("calls the player's own robots what the planner calls them", () => {
    const match = state(["Ember Unit", "Azure Unit", "Moss Unit"]);
    const roster = buildRoster(match, [], "me");
    const planner = robotDisplayNames(match.teams[0]!.robots);
    for (const [id, name] of planner) expect(nameOf(roster, id)).toBe(name);
    expect(nameOf(roster, "me-r2")).toBe("Rifle 2");
    expect(roster.get("me-r1")?.own).toBe(true);
  });

  it("calls an enemy what the planner calls that contact, from the moment it is met", () => {
    const match = state(["Ember Unit", "Azure Unit", "Moss Unit"]);
    const roster = buildRoster(match, [spotted], "me");
    expect(nameOf(roster, "c-r4")).toBe(participantRobotDisplayName("Moss Unit", "c-r4", "burst"));
    expect(roster.get("c-r4")).toMatchObject({ tag: "Moss R4", own: false, teamColor: "green" });
    expect(nameOf(buildRoster(match, [], "me"), "c-r4")).toBe(UNSEEN_ROBOT);
  });

  it("keeps tags short, and tells apart teams that share a first word", () => {
    const shared = buildRoster(state(["Us", "The Owls", "The Foxes"]), [spotted], "me");
    expect(shared.get("b-r2")?.tag).toBe("The Owls R2");
    expect(shared.get("c-r4")?.tag).toBe("The Foxes R4");
    const long = buildRoster(state(["Us", "Constantinople", "C"]), [], "me");
    expect(long.get("b-r2")?.tag).toBe("Constant… R2");
  });

  it("favours nobody when there is no viewer", () => {
    const roster = buildRoster(state(["Ember Unit", "Azure Unit", "Moss Unit"]), [], null);
    expect([...roster.values()].every((robot) => !robot.own)).toBe(true);
    expect(nameOf(roster, "me-r1")).toBe("Ember Unit R1");
  });
});
