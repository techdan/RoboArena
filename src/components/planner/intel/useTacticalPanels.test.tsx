import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectMatchState } from "../../../../server/view";
import { makeMatch, makeOpenArena, makeRobot } from "../../../engine/__fixtures__/match";
import type { MatchState, RobotState, TileCoord } from "../../../engine/types";
import { loadIntelPreferences } from "../../../planner/intel/preferences";
import { useTacticalPanels, type OrderInHand, type TacticalPanels } from "./useTacticalPanels";

const open = makeOpenArena(24, 15);
const wall = { x: 5, y: 8 };
const arena = {
  ...open,
  tiles: open.tiles.map((row, y) =>
    row.map((tile, x) =>
      x === wall.x && y === wall.y ? { ...tile, terrain: "wall" as const } : tile,
    ),
  ),
};
const armed = (robot: RobotState): RobotState => ({
  ...robot,
  ammo: { ...robot.ammo, "grenade-launcher": 3 },
  timeBombs: 1,
});
const matchWith = (hiddenAt: TileCoord): MatchState => {
  const base = makeMatch({
    arena,
    teamOneRobots: [
      armed(makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 7 }, { scanHeading: "E" })),
      makeRobot("team-1-r2", "team-1", "rifle", { x: 6, y: 8 }, { scanHeading: "E" }),
    ],
    teamTwoRobots: [
      makeRobot("team-2-r1", "team-2", "rifle", { x: 12, y: 7 }, { scanHeading: "W", hp: 30 }),
      makeRobot("team-2-r2", "team-2", "burst", hiddenAt, { scanHeading: "E" }),
    ],
  });
  return {
    ...base,
    config: { ...base.config, formation: "standard", rulesRevision: 5 },
    spottedEnemies: [
      { teamId: "team-1", enemyIds: ["team-2-r1"] },
      { teamId: "team-2", enemyIds: [] },
    ],
  };
};

/** Runs the hook once, as the first draw of the planner does. */
const panels = (order: OrderInHand | null, match = matchWith({ x: 1, y: 13 })): TacticalPanels => {
  let result: TacticalPanels | null = null;
  const seen = projectMatchState(match, "team-1");
  function Probe() {
    result = useTacticalPanels({
      match: seen,
      matchId: "match",
      playerId: "team-1",
      orders: { turnNumber: 1, timelines: [] },
      robot: seen.teams[0]!.robots[0]!,
      previewTick: 0,
      order,
    });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return result!;
};
const html = (node: ReactNode) => renderToStaticMarkup(<>{node}</>);
const text = (node: ReactNode) =>
  html(node)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const everything = (order: OrderInHand | null, match: MatchState) => {
  const { viewToggles, legend, side, orderFacts, notesFor, layers, marks } = panels(order, match);
  return {
    parts: [viewToggles, legend, side, orderFacts, notesFor("team-1-r1"), notesFor("team-1-r2")]
      .map(html)
      .join("\n"),
    layers: layers.map(({ id, revision }) => `${id}:${revision}`),
    marks,
  };
};
const rifle: OrderInHand = { kind: "aim", target: { x: 12, y: 7 }, weapon: "rifle", shots: 6 };
const grenade = (target: TileCoord): OrderInHand => ({
  kind: "aim",
  target,
  weapon: "grenade-launcher",
  shots: 1,
});
const bomb: OrderInHand = { kind: "place-bomb", seconds: 3 };

describe("tactical panels in the planner", () => {
  it("add the worth of the shots to a card aimed at a known enemy, and to no other", () => {
    expect(text(panels(rifle).orderFacts)).toMatch(/to destroy .+ with 6 shots/);
    expect(panels({ ...rifle, target: { x: 14, y: 3 } }).orderFacts).toBeNull();
    expect(panels({ ...rifle, target: null }).orderFacts).toBeNull();
    expect(panels(null).orderFacts).toBeNull();
  });

  it("name the robot a blast would reach, and call the one on the aimed tile it", () => {
    expect(text(panels(rifle).orderFacts)).toMatch(/to destroy it with 6 shots/);
    const beside = text(panels(grenade({ x: 12, y: 8 })).orderFacts);
    expect(beside).toMatch(/to destroy team-2 R\d with 1 shot/);
  });

  it("go by the numbers the match was created under", () => {
    const classic = matchWith({ x: 1, y: 13 });
    const tuned: MatchState = { ...classic, config: { ...classic.config, rulesRevision: 6 } };
    // The Rifle rolls 10-17 in the original and 22-29 in RoboArena's own balance.
    const perHit = (match: MatchState) =>
      text(panels(rifle, match).orderFacts)
        .match(/(\d+).(\d+) per hit/)
        ?.slice(1)
        .map(Number);
    const [low, high] = perHit(classic)!;
    expect(perHit(tuned)).toEqual([low! + 12, high! + 12]);
  });

  it("warn inside the card when a shell or a bomb would reach the player's own robots", () => {
    const near = panels(grenade({ x: 7, y: 7 }));
    expect(text(near.orderFacts)).toMatch(/Rifle 2: \d+.\d+ damage/);
    expect(text(panels(bomb).orderFacts)).toContain("Time Bomb");
    expect(text(panels(grenade({ x: 15, y: 7 })).orderFacts)).toContain("None of your robots");
  });

  it("say nothing about a shot the card refuses", () => {
    // Behind the shooter and into a wall, each close enough to catch it.
    for (const target of [{ x: 3, y: 7 }, wall]) {
      const refused = panels(grenade(target));
      expect(refused.orderFacts).toBeNull();
      expect(html(refused.notesFor("team-1-r1"))).not.toContain("grenade");
    }
    expect(html(panels(grenade({ x: 7, y: 7 })).notesFor("team-1-r2"))).toContain("grenade");
  });

  it("leave the column to an open order card", () => {
    expect(text(panels(null).side)).toContain("1 in sight");
    for (const order of [rifle, bomb]) expect(panels(order).side).toBeNull();
  });

  it("start with the shaded views off", () => {
    const { danger, coverage, sight } = loadIntelPreferences(null);
    expect([danger, coverage, sight]).toEqual([false, false, false]);
    expect(panels(null).legend).toBeNull();
  });

  it("say nothing of earlier sightings until the device's own record is read", () => {
    // The server's marker goes missing when an enemy dies unseen, so even a
    // glimpse of it before the record is there would give the death away.
    const match = matchWith({ x: 1, y: 13 });
    const marked = {
      ...match,
      turnNumber: 3,
      lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r2", at: { x: 9, y: 3 } }]]]),
    };
    expect(everything(null, marked)).toEqual(everything(null, { ...match, turnNumber: 3 }));
    expect(panels(null, marked).marks).toEqual([]);
  });

  it("do not change when a hidden enemy moves", () => {
    for (const order of [null, rifle, grenade({ x: 7, y: 7 }), bomb]) {
      const here = everything(order, matchWith({ x: 1, y: 13 }));
      expect(everything(order, matchWith({ x: 5, y: 7 }))).toEqual(here);
      expect(here.parts).toContain("team-2");
    }
  });
});
