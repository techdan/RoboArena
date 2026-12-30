/**
 * The rule that matters most: a tactical view may only use what the server
 * sends that player. Everything the views can produce is worked out twice, once
 * from the real match and once after changing every fact the player must not
 * know, and the two have to be identical.
 */

import { describe, expect, it } from "vitest";
import { projectMatchState, projectTurnResult } from "../../../server/view";
import { HEADINGS } from "../presentation";
import { deserializeMatchState, serializeMatchState } from "../../lib/net/protocol";
import type { MatchState, RobotState, TurnOrders } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { planTeamOrders, runAutoplayMatch } from "../../sim/autoplay";
import { createIntelBoard, tileFromIndex } from "./board";
import { EMPTY_SIGHTINGS, rememberSnapshot, rememberTurn, type SightingMemory } from "./memory";
import { planIntel } from "./planIntel";

const PLAYER = "p1";
const arena = await loadArena("rubble-three");
const played = runAutoplayMatch(
  {
    seed: "hidden-info",
    arena: "rubble-three",
    maxTurns: 6,
    teams: [
      { id: "p1", color: "red", robots: ["rifle", "rifle", "burst", "auto", "missile"] },
      { id: "p2", color: "blue", robots: ["rifle", "rifle", "burst", "auto", "missile"] },
      { id: "p3", color: "green", robots: ["rifle", "rifle", "burst", "auto", "missile"] },
    ],
  },
  arena,
);

/** Everything the interface could show, as plain data. */
const everything = (state: MatchState, orders: TurnOrders, memory: SightingMemory) => {
  // The same trip through the network the browser gets.
  const match = deserializeMatchState(serializeMatchState(projectMatchState(state, PLAYER)));
  const board = createIntelBoard(match.arena);
  const intel = planIntel({ board, match, playerId: PLAYER, orders, memory });
  const { danger, coverage, whereabouts, inspect, ...facts } = intel;
  return {
    ...facts,
    robots: null,
    danger: [danger("upright"), danger("crouching")],
    coverage: [coverage(0), coverage(450)],
    whereabouts: whereabouts(),
    inspected: Array.from({ length: Math.ceil(board.tileCount / 23) }, (_, index) =>
      inspect(tileFromIndex(board.arena, index * 23), intel.robots[0]?.id ?? null),
    ),
  };
};

const visibleEnemyIds = (state: MatchState): ReadonlySet<string> =>
  new Set(
    projectMatchState(state, PLAYER)
      .teams.filter((team) => team.id !== PLAYER)
      .flatMap((team) => team.robots.map((robot) => robot.id)),
  );

/** Changes everything about a robot the player cannot see. */
const disguiseHidden = (robot: RobotState, salt: number): RobotState => ({
  ...robot,
  // Off somewhere else entirely, or back in its dock.
  position:
    salt % 4 === 0
      ? "dock"
      : tileFromIndex(arena, (salt * 7919 + 13) % (arena.width * arena.height)),
  // Some of them dead: a kill nobody on the team saw is a secret as well.
  hp: salt % 3 === 0 ? 0 : 1 + ((salt * 31) % robot.definition.armor),
  posture: (["crouching", "upright", "ducking"] as const)[salt % 3]!,
  scanHeading: HEADINGS[(HEADINGS.indexOf(robot.scanHeading) + 3) % 8]!,
});

/** Changes only what stays secret about a robot in plain sight. */
const disguiseSecrets = (robot: RobotState): RobotState => ({
  ...robot,
  damageStaggerActionsRemaining: robot.damageStaggerActionsRemaining + 2,
  ammo: { ...robot.ammo, "grenade-launcher": 0, "missile-launcher": 0 },
  timeBombs: (robot.timeBombs ?? 0) === 0 ? 1 : 0,
});

const disguise = (state: MatchState): MatchState => {
  const visible = visibleEnemyIds(state);
  let salt = 0;
  return {
    ...state,
    teams: state.teams.map((team) =>
      team.id === PLAYER
        ? team
        : {
            ...team,
            robots: team.robots.map((robot) => {
              salt += 1;
              const secret = disguiseSecrets(robot);
              return visible.has(robot.id) || robot.hp <= 0 ? secret : disguiseHidden(secret, salt);
            }),
          },
    ),
    // What the others have placed and spotted is theirs to know.
    armedBombs: [
      ...(state.armedBombs ?? []),
      { id: "x", ownerId: "p2-r1", teamId: "p2", at: { x: 5, y: 5 }, detonatesAt: 100 },
    ],
    lastKnownMarkers: new Map([
      ...state.lastKnownMarkers,
      ["p2", [{ enemyId: "p1-r1", at: { x: 1, y: 1 } }]],
    ]),
    ...(state.spottedEnemies === undefined
      ? {}
      : {
          spottedEnemies: state.spottedEnemies.map((entry) =>
            entry.teamId === PLAYER ? entry : { ...entry, enemyIds: [] },
          ),
        }),
  };
};

describe("tactical views and hidden information", () => {
  it("do not change when anything the player may not know changes", () => {
    let hidden = 0;
    let visible = 0;
    let remembered = 0;
    let memory = EMPTY_SIGHTINGS;
    const states = [played.initialState, ...played.turns.map((turn) => turn.stateAfter)];
    states.forEach((state, index) => {
      const own = state.teams.find((team) => team.id === PLAYER)!;
      const turn = played.turns[index - 1];
      if (turn !== undefined)
        memory = rememberTurn(
          memory,
          projectTurnResult(
            {
              turnNumber: turn.turnNumber,
              seed: turn.seed,
              resolutionNonce: "",
              orders: turn.orders,
              participantOrders: {},
              initialState: states[index - 1]!,
              events: turn.events,
              eventDigest: "",
              nextStateDigest: "",
            },
            PLAYER,
          ),
          PLAYER,
        );
      memory = rememberSnapshot(memory, projectMatchState(state, PLAYER), PLAYER);
      if (own.robots.every((robot) => robot.hp <= 0)) return;
      const { orders } = planTeamOrders(state, PLAYER, "plan");
      const real = everything(state, orders, memory);
      const disguised = disguise(state);
      expect(everything(disguised, orders, memory)).toEqual(real);

      const seen = visibleEnemyIds(state);
      visible += seen.size;
      remembered += real.enemies.filter((enemy) => enemy.certainty === "remembered").length;
      hidden += state.teams
        .filter((team) => team.id !== PLAYER)
        .flatMap((team) => team.robots)
        .filter((robot) => robot.hp > 0 && !seen.has(robot.id)).length;
    });
    // The match has to contain all three kinds, or the comparison proves little.
    expect(hidden).toBeGreaterThan(10);
    expect(visible).toBeGreaterThan(3);
    expect(remembered).toBeGreaterThan(0);
  }, 60_000);

  it("never read an enemy's ammunition, bombs or damage state", () => {
    const state = played.turns
      .map((turn) => turn.stateAfter)
      .find(
        (candidate) =>
          visibleEnemyIds(candidate).size > 0 &&
          candidate.teams[0]!.robots.some((robot) => robot.hp > 0),
      )!;
    const secrets = ["ammo", "timeBombs", "damageStaggerActionsRemaining"];
    const projected = projectMatchState(state, PLAYER);
    const guarded: MatchState = {
      ...projected,
      teams: projected.teams.map((team) =>
        team.id === PLAYER
          ? team
          : {
              ...team,
              robots: team.robots.map(
                (robot) =>
                  new Proxy(robot, {
                    get: (target, key, receiver) => {
                      if (secrets.includes(String(key)))
                        throw new Error(`A view read an enemy's ${String(key)}.`);
                      return Reflect.get(target, key, receiver) as unknown;
                    },
                  }),
              ),
            },
      ),
    };
    const { orders } = planTeamOrders(state, PLAYER, "plan");
    const board = createIntelBoard(arena);
    const intel = planIntel({ board, match: guarded, playerId: PLAYER, orders });
    expect(intel.cards.some((card) => card.certainty === "seen")).toBe(true);
    expect(() => {
      intel.danger("upright");
      intel.coverage(0);
      intel.whereabouts();
      for (let index = 0; index < board.tileCount; index += 31)
        intel.inspect(tileFromIndex(arena, index), intel.robots[0]!.id);
    }).not.toThrow();
  });
});
