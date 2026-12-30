/**
 * Last-known-X markers and deaths (spec §7). From rules revision 6 a marker
 * depends only on what its own Team saw; revision 5 and earlier keep dropping
 * the marker of a robot that dies unseen.
 */

import { describe, expect, it } from "vitest";

import { makeFfaMatch, makeMatch, makeOpenArena, makeRobot } from "./__fixtures__/match";
import { resolveTurn, type TurnResult } from "./resolver";
import type { GameConfig, MatchState, ResolutionEvent, TileCoord } from "./types";

type Revision = 5 | 6;

/** A wall down column 6 with one gap in row 1: whoever goes through it can leave sight. */
const gappedArena = () => {
  const arena = makeOpenArena(14, 9);
  return {
    ...arena,
    tiles: arena.tiles.map((row, y) =>
      row.map((tile, x) => (x === 6 && y !== 1 ? { terrain: "wall" as const } : tile)),
    ),
  };
};

const IN_VIEW: TileCoord = { x: 5, y: 1 };
const BEHIND_THE_WALL: TileCoord = { x: 8, y: 6 };

const watcher = () => makeRobot("watcher", "team-1", "rifle", { x: 0, y: 1 });
/** Damaged already, so a Time Bomb on its tile destroys it whatever the rolls. */
const runner = () => makeRobot("runner", "team-2", "rifle", IN_VIEW, { hp: 60 });
/** Keeps team-2 in the match, out of everybody's sight and out of the blast. */
const reserve = () => makeRobot("reserve", "team-2", "rifle", { x: 13, y: 8 });

const withRules = (
  state: MatchState,
  rulesRevision: Revision,
  extra: Partial<MatchState> = {},
): MatchState => {
  const config: GameConfig = { ...state.config, formation: "standard", rulesRevision };
  return {
    ...state,
    config,
    spottedEnemies: [
      { teamId: "team-1", enemyIds: ["runner"] },
      { teamId: "team-2", enemyIds: [] },
    ],
    ...extra,
  };
};

const duel = (rulesRevision: Revision, extra: Partial<MatchState> = {}) =>
  withRules(
    makeMatch({
      arena: gappedArena(),
      teamOneRobots: [watcher()],
      teamTwoRobots: [runner(), reserve()],
    }),
    rulesRevision,
    extra,
  );

const bombAt = (at: TileCoord, detonatesAt: number) => ({
  armedBombs: [{ id: "bomb", ownerId: "reserve", teamId: "team-2", at, detonatesAt }],
});

const play = (state: MatchState, running: boolean): TurnResult => {
  const result = resolveTurn({
    state,
    seed: "markers",
    orders: {
      turnNumber: state.turnNumber,
      timelines: running
        ? [
            {
              robotId: "runner",
              segments: [
                {
                  kind: "move",
                  posture: "upright",
                  path: [
                    { to: { x: 7, y: 1 }, via: { x: 6, y: 1 } },
                    { to: { x: 8, y: 3 }, via: { x: 8, y: 2 } },
                    { to: { x: 8, y: 5 }, via: { x: 8, y: 4 } },
                    { to: BEHIND_THE_WALL },
                  ],
                },
              ],
            },
          ]
        : [],
    },
  });
  if (result.outcome !== "resolved") throw new Error(result.message);
  return result;
};

const of = <Kind extends ResolutionEvent["kind"]>(result: TurnResult, kind: Kind) =>
  result.events.filter(
    (event): event is Extract<ResolutionEvent, { readonly kind: Kind }> => event.kind === kind,
  );

const markersOf = (result: TurnResult, teamId = "team-1") =>
  result.nextState.lastKnownMarkers.get(teamId);

const lossOf = (result: TurnResult, teamId = "team-1") =>
  of(result, "enemy-lost").filter((event) => event.teamId === teamId);

describe("an enemy that leaves sight alive and then dies unseen", () => {
  const died = (revision: Revision) => play(duel(revision, bombAt(BEHIND_THE_WALL, 600)), true);

  it("really does leave sight first and die later", () => {
    const result = died(6);
    const [loss] = lossOf(result);
    const [death] = of(result, "destroyed");
    expect(death).toMatchObject({ robotId: "runner" });
    expect(loss!.tick).toBeLessThan(death!.tick);
  });

  it("keeps its marker where it was last seen in revision 6", () => {
    const result = died(6);
    const at = lossOf(result)[0]!.lastSeenAt;
    expect(markersOf(result)).toEqual([{ enemyId: "runner", at }]);
    expect(of(result, "last-known-marker")).toEqual([
      expect.objectContaining({ teamId: "team-1", enemyId: "runner", at }),
    ]);
  });

  it("gives the team the same marker as if it had lived", () => {
    const lived = play(duel(6), true);
    expect(of(lived, "destroyed")).toEqual([]);
    expect(markersOf(died(6))).toEqual(markersOf(lived));
    expect(of(died(6), "last-known-marker")).toEqual(
      of(lived, "last-known-marker").map((event) => ({ ...event, seq: expect.any(Number) })),
    );
  });

  it("clears it on a later turn exactly when it would clear a living robot's", () => {
    const after = (heading: "E" | "W") => {
      const lookingAt = (state: MatchState): MatchState => ({
        ...state,
        teams: state.teams.map((team) => ({
          ...team,
          robots: team.robots.map((robot) =>
            robot.id === "watcher" ? { ...robot, scanHeading: heading } : robot,
          ),
        })),
      });
      const [dead, alive] = [died(6), play(duel(6), true)].map((result) =>
        markersOf(play(lookingAt(result.nextState), false)),
      );
      expect(dead).toEqual(alive);
      return dead;
    };
    expect(after("W")).toEqual(markersOf(died(6)));
    // Now the tile is watched, and nobody is on it.
    expect(after("E")).toEqual([]);
  });

  it("leaves no marker in revision 5", () => {
    expect(markersOf(died(5))).toEqual([]);
  });
});

describe("an enemy destroyed while the team has it in sight", () => {
  const oldMarker = new Map([["team-1", [{ enemyId: "runner", at: BEHIND_THE_WALL }]]]);
  const died = (revision: Revision, lastKnownMarkers: MatchState["lastKnownMarkers"]) =>
    play(duel(revision, { ...bombAt(IN_VIEW, 60), lastKnownMarkers }), false);

  it("gets no marker in either revision", () => {
    for (const revision of [5, 6] as const) {
      const result = died(revision, new Map());
      expect(of(result, "destroyed")).toEqual([expect.objectContaining({ robotId: "runner" })]);
      expect(markersOf(result)).toEqual([]);
      expect(of(result, "last-known-marker")).toEqual([]);
    }
  });

  it("loses the marker of an earlier turn in revision 6", () => {
    expect(markersOf(died(6, oldMarker))).toEqual([]);
  });

  it("keeps the marker of an earlier turn in revision 5", () => {
    expect(markersOf(died(5, oldMarker))).toEqual(oldMarker.get("team-1"));
  });
});

describe("one death that one team saw and another did not", () => {
  it("is remembered by each team as that team saw it", () => {
    const state = withRules(
      makeFfaMatch(
        [
          { id: "team-1", robots: [watcher()] },
          { id: "team-2", robots: [runner(), reserve()] },
          {
            id: "team-3",
            robots: [
              makeRobot("witness", "team-3", "rifle", { x: 13, y: 6 }, { scanHeading: "W" }),
            ],
          },
        ],
        { arena: gappedArena() },
      ),
      6,
      {
        ...bombAt(BEHIND_THE_WALL, 600),
        // Whatever the spotting rolls do, team-3 has the runner in sight throughout.
        spottedEnemies: [
          { teamId: "team-1", enemyIds: ["runner"] },
          { teamId: "team-2", enemyIds: [] },
          { teamId: "team-3", enemyIds: ["runner"] },
        ],
        lastKnownMarkers: new Map([["team-3", [{ enemyId: "runner", at: { x: 2, y: 8 } }]]]),
      },
    );
    const result = play(state, true);
    const death = of(result, "destroyed")[0]!;
    expect(death.robotId).toBe("runner");
    expect(lossOf(result, "team-3").at(-1)!.tick).toBeGreaterThanOrEqual(600);
    expect(markersOf(result, "team-1")).toEqual([
      { enemyId: "runner", at: lossOf(result)[0]!.lastSeenAt },
    ]);
    expect(markersOf(result, "team-3")).toEqual([]);
  });
});
