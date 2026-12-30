/** What each participant is sent: visible facts only, and nothing extra for spectators. */

import { describe, expect, it } from "vitest";
import {
  makeFfaMatch,
  makeMatch,
  makeOpenArena,
  makeRobot,
} from "../src/engine/__fixtures__/match";
import { resolveTurn } from "../src/engine/resolver";
import type { MatchState, ResolutionEvent, RobotState, TurnOrders } from "../src/engine/types";
import {
  deserializeMatchState,
  parseServerMessage,
  type MatchSnapshotMessage,
} from "../src/lib/net/protocol";
import {
  createAuthoritativeMatch,
  emptyOrders,
  isSpectating,
  lockParticipantOrders,
  participantStatus,
  resignParticipant,
  resolvePendingTurn,
  acknowledgeTurn,
  type AuthoritativeMatchRecord,
  type CanonicalTurnRecord,
} from "./matches";
import { participantMatchSnapshot, projectSpectatorTurn, projectTurnResult } from "./view";

const PUBLIC_FIELDS = [
  "armor",
  "hp",
  "id",
  "position",
  "posture",
  "robotClass",
  "scanHeading",
  "teamId",
];

const snapshotFor = (match: AuthoritativeMatchRecord, playerId: string): MatchSnapshotMessage =>
  parseServerMessage(
    participantMatchSnapshot({
      requestId: "r",
      roomCode: "ABC234",
      matchId: "m",
      playerId,
      match,
    }),
  ) as MatchSnapshotMessage;

const lockAll = (
  match: AuthoritativeMatchRecord,
  orders: Readonly<Record<string, TurnOrders>> = {},
) => {
  for (const id of match.playerIds) {
    if (match.phase === "planning" && !match.lockedPlayerIds.includes(id))
      lockParticipantOrders(
        match,
        id,
        orders[id] ?? emptyOrders(match.state.turnNumber),
        "seed",
        "nonce",
      );
  }
  resolvePendingTurn(match);
};

const record = (
  initialState: MatchState,
  events: readonly ResolutionEvent[],
  playerIds: readonly string[],
): CanonicalTurnRecord => ({
  turnNumber: initialState.turnNumber,
  seed: "seed",
  resolutionNonce: "nonce",
  orders: emptyOrders(initialState.turnNumber),
  participantOrders: Object.fromEntries(
    playerIds.map((id) => [id, emptyOrders(initialState.turnNumber)]),
  ),
  initialState,
  events,
  eventDigest: "unused",
  nextStateDigest: "unused",
});

/** A wall down the middle column hides the two halves of the board from each other. */
const walledArena = (width = 9, height = 9) => {
  const arena = makeOpenArena(width, height);
  const middle = Math.floor(width / 2);
  return {
    ...arena,
    tiles: arena.tiles.map((row) =>
      row.map((tile, x) => (x === middle ? { terrain: "wall" as const } : tile)),
    ),
  };
};

describe("enemies on the wire", () => {
  const enemy: RobotState = {
    ...makeRobot("r2", "team-2", "missile", { x: 4, y: 1 }, { damageStaggerActionsRemaining: 2 }),
    timeBombs: 1,
  };
  const spent: RobotState = {
    ...enemy,
    ammo: Object.fromEntries(
      Object.entries(enemy.ammo).map(([weapon, count]) => [
        weapon,
        typeof count === "number" ? Math.max(0, count - 1) : count,
      ]),
    ) as RobotState["ammo"],
    damageStaggerActionsRemaining: 0,
    timeBombs: 0,
  };
  const matchWith = (robot: RobotState) =>
    createAuthoritativeMatch(
      makeMatch({
        teamOneRobots: [makeRobot("r1", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "E" })],
        teamTwoRobots: [robot],
      }),
      ["team-1", "team-2"],
    );

  it("sends a visible enemy as identity, class, team, place, posture, facing and health", () => {
    const snapshot = snapshotFor(matchWith(enemy), "team-1");
    const [own, seen] = snapshot.match.teams.map((team) => team.robots[0]!);
    expect(Object.keys(seen!).sort()).toEqual(PUBLIC_FIELDS);
    // The player's own robot keeps the full record the planner needs.
    expect(own).toHaveProperty("ammo");
    expect(own).toHaveProperty("damageStaggerActionsRemaining");
  });

  it("sends the same bytes whatever the enemy has left", () => {
    const before = matchWith(enemy);
    const after = matchWith(spent);
    expect(snapshotFor(after, "team-1")).toEqual(snapshotFor(before, "team-1"));
    lockAll(before);
    lockAll(after);
    expect(snapshotFor(after, "team-1")).toEqual(snapshotFor(before, "team-1"));
    expect(
      Object.keys(
        snapshotFor(before, "team-1").unseenTurns[0]!.initialState.teams[1]!.robots[0]!,
      ).sort(),
    ).toEqual(PUBLIC_FIELDS);
  });

  it("gives planner and movie code a complete robot with the public starting loadout", () => {
    const state = deserializeMatchState(snapshotFor(matchWith(spent), "team-1").match);
    const robot = state.teams[1]!.robots[0]!;
    expect(robot).toMatchObject({ id: "r2", position: { x: 4, y: 1 }, hp: enemy.hp });
    expect(robot.damageStaggerActionsRemaining).toBe(0);
    expect(robot.definition.class).toBe("missile");
  });
});

describe("hidden enemies", () => {
  const hiddenAt = (x: number, y: number, extra: Partial<RobotState> = {}) => ({
    ...makeRobot("h1", "team-2", "rifle", { x, y }),
    ...extra,
  });
  const play = (hidden: RobotState, orders: TurnOrders) => {
    const match = createAuthoritativeMatch(
      makeMatch({
        arena: walledArena(),
        teamOneRobots: [makeRobot("r1", "team-1", "rifle", { x: 1, y: 4 }, { scanHeading: "E" })],
        teamTwoRobots: [hidden],
      }),
      ["team-1", "team-2"],
    );
    const planning = snapshotFor(match, "team-1");
    lockAll(match, { "team-2": orders });
    expect(match.turns).toHaveLength(1);
    return { planning, movie: snapshotFor(match, "team-1") };
  };

  it("changes nothing for the other player when a hidden enemy stands or acts elsewhere", () => {
    const still = play(hiddenAt(7, 4), emptyOrders(1));
    const moved = play(hiddenAt(6, 1, { hp: 5, posture: "ducking" }), {
      turnNumber: 1,
      timelines: [
        {
          robotId: "h1",
          segments: [
            { kind: "set-posture", posture: "upright" },
            { kind: "move", path: [{ to: { x: 6, y: 2 } }], posture: "upright" },
          ],
        },
      ],
    });
    expect(moved.planning).toEqual(still.planning);
    expect(moved.movie).toEqual(still.movie);
    expect(JSON.stringify(moved)).not.toContain("h1");
  });
});

describe("an enemy that dies after leaving sight", () => {
  /** A gap in row 1 is the only way through, and team-1 watches it. */
  const arena = () => {
    const walled = walledArena(14, 9);
    return {
      ...walled,
      tiles: walled.tiles.map((row, y) =>
        y === 1 ? row.map(() => ({ terrain: "open" as const })) : row,
      ),
    };
  };
  const runAway: TurnOrders = {
    turnNumber: 1,
    timelines: [
      {
        robotId: "runner",
        segments: [
          {
            kind: "move",
            posture: "upright",
            path: [
              { to: { x: 8, y: 1 }, via: { x: 7, y: 1 } },
              { to: { x: 9, y: 3 }, via: { x: 9, y: 2 } },
              { to: { x: 9, y: 5 }, via: { x: 9, y: 4 } },
              { to: { x: 9, y: 6 } },
            ],
          },
        ],
      },
    ],
  };
  /** What team-1 is sent for this turn and the next, with or without a hidden bomb. */
  const watch = (detonatesAt: number | null) => {
    const base = makeMatch({
      arena: arena(),
      teamOneRobots: [makeRobot("watcher", "team-1", "rifle", { x: 1, y: 1 })],
      teamTwoRobots: [
        makeRobot("runner", "team-2", "rifle", { x: 6, y: 1 }, { hp: 60 }),
        // Keeps team-2 in the match, clear of the blast.
        makeRobot("reserve", "team-2", "rifle", { x: 13, y: 3 }),
      ],
    });
    const match = createAuthoritativeMatch(
      {
        ...base,
        config: { ...base.config, formation: "standard", rulesRevision: 6 },
        spottedEnemies: [
          { teamId: "team-1", enemyIds: ["runner"] },
          { teamId: "team-2", enemyIds: [] },
        ],
        armedBombs:
          detonatesAt === null
            ? []
            : [
                {
                  id: "bomb",
                  ownerId: "reserve",
                  teamId: "team-2",
                  at: { x: 9, y: 6 },
                  detonatesAt,
                },
              ],
      },
      ["team-1", "team-2"],
    );
    lockAll(match, { "team-2": runAway });
    const first = snapshotFor(match, "team-1");
    acknowledgeTurn(match, "team-1", 1);
    acknowledgeTurn(match, "team-2", 1);
    lockAll(match);
    return {
      died: match.state.teams[1]!.robots[0]!.hp === 0,
      first,
      second: snapshotFor(match, "team-1"),
    };
  };

  it.each([
    ["in the middle of the turn", 600],
    ["just before the turn ends", 895],
  ])("changes nothing that team receives when it dies %s", (_when, detonatesAt) => {
    const alive = watch(null);
    const dead = watch(detonatesAt);
    expect([alive.died, dead.died]).toEqual([false, true]);
    // The team did lose sight of it, so there is a marker to give away.
    expect(alive.first.match.lastKnownMarkers).toEqual([
      { teamId: "team-1", markers: [expect.objectContaining({ enemyId: "runner" })] },
    ]);
    expect(dead.first).toEqual(alive.first);
    expect(dead.second).toEqual(alive.second);
  });

  it("ends the movie as late as the last thing that team saw, and no later", () => {
    const enemy = makeRobot("r2", "team-2", "rifle", { x: 3, y: 1 });
    const state = makeMatch({
      teamOneRobots: [makeRobot("r1", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "E" })],
      teamTwoRobots: [enemy, makeRobot("far", "team-2", "rifle", { x: 7, y: 7 })],
    });
    const endTickAfter = (damage: number) => {
      const turn = record(
        state,
        [
          {
            tick: 895,
            seq: 0,
            kind: "damaged",
            damageKind: "direct",
            sourceId: "r1",
            targetId: "r2",
            shotIndex: 0,
            score: 1,
            damage,
          },
          // Something nobody on team-1 saw kept the turn running.
          { tick: 1100, seq: 1, kind: "turn-end", turnNumber: 1 },
        ],
        ["team-1", "team-2"],
      );
      return projectTurnResult(turn, "team-1").events.at(-1);
    };
    expect(endTickAfter(5)).toMatchObject({ kind: "turn-end", tick: 900 });
    expect(endTickAfter(enemy.hp)).toMatchObject({ kind: "turn-end", tick: 960 });
  });
});

describe("shots at robots a player cannot see", () => {
  const aimed = { x: 7, y: 4 };
  const shooter = makeRobot("r1", "team-1", "rifle", { x: 1, y: 4 }, { scanHeading: "E" });
  const hidden = (at: { readonly x: number; readonly y: number }) =>
    makeRobot("h1", "team-2", "rifle", at);
  const board = (robot: RobotState) =>
    makeMatch({ arena: walledArena(), teamOneRobots: [shooter], teamTwoRobots: [robot] });
  const shot = (robot: RobotState, results: readonly Readonly<Record<string, unknown>>[]) => {
    const events = [
      {
        tick: 5,
        kind: "projectile-launched",
        projectileId: "p",
        shooterId: "r1",
        shotIndex: 0,
        weapon: "rifle",
        from: { x: 1, y: 4 },
        target: aimed,
      },
      ...results.map((result) => ({ tick: 10, ...result })),
      { tick: 11, kind: "turn-end", turnNumber: 1 },
    ].map((event, seq) => ({ ...event, seq })) as unknown as readonly ResolutionEvent[];
    return record(board(robot), events, ["team-1", "team-2"]);
  };
  const impact = (target: { readonly x: number; readonly y: number }, outcome: "hit" | "miss") =>
    ({
      kind: "projectile-impacted",
      projectileId: "p",
      weapon: "rifle",
      target,
      outcome,
    }) as const;
  const miss = { kind: "shot-missed", shooterId: "r1", shotIndex: 0 } as const;
  const atNobody = shot(hidden({ x: 7, y: 8 }), [
    impact(aimed, "miss"),
    { ...miss, target: aimed, reason: "no-target" },
  ]);
  const toldTo = (turn: CanonicalTurnRecord, playerId: string) =>
    projectTurnResult(turn, playerId).events;

  it("looks the same whether or not somebody hidden stands on the aimed tile", () => {
    const movedTo = { x: 7, y: 5 };
    const damage = {
      kind: "damaged",
      damageKind: "direct",
      sourceId: "r1",
      shotIndex: 0,
      targetId: "h1",
      damage: 9,
      score: 41,
    } as const;
    const secrets: readonly (readonly [string, CanonicalTurnRecord])[] = [
      ["hit", shot(hidden(aimed), [impact(aimed, "hit"), damage])],
      ["hit after it moved on", shot(hidden(movedTo), [impact(movedTo, "hit"), damage])],
      [
        "missed roll",
        shot(hidden(aimed), [
          impact(aimed, "miss"),
          { ...miss, target: aimed, reason: "hit-roll", score: 41 },
        ]),
      ],
      [
        "missed after it moved on",
        shot(hidden(movedTo), [
          impact(movedTo, "miss"),
          { ...miss, target: movedTo, reason: "hit-roll", score: 41 },
        ]),
      ],
      [
        "wall in the way, which only a robot there makes the engine say",
        shot(hidden(aimed), [
          impact(aimed, "miss"),
          { ...miss, target: aimed, reason: "sight-blocked" },
        ]),
      ],
    ];
    for (const [name, turn] of secrets)
      expect(toldTo(turn, "team-1"), name).toEqual(toldTo(atNobody, "team-1"));
  });

  it("changes nothing in a resolved turn when a hidden enemy stands on the aimed tile", () => {
    const orders: TurnOrders = {
      turnNumber: 1,
      timelines: [
        {
          robotId: "r1",
          segments: [{ kind: "aim-and-fire", weapon: "rifle", target: aimed, repeat: false }],
        },
      ],
    };
    const movie = (robot: RobotState) => {
      const match = createAuthoritativeMatch(board(robot), ["team-1", "team-2"]);
      lockAll(match, { "team-1": orders });
      return snapshotFor(match, "team-1");
    };
    const there = movie(hidden(aimed));
    expect(there.unseenTurns[0]!.events.map((event) => event.kind)).toContain("shot-missed");
    expect(there).toEqual(movie(hidden({ x: 7, y: 8 })));
  });

  it("still tells the whole result about a robot the player can see", () => {
    const turn = shot(hidden({ x: 3, y: 4 }), [
      impact({ x: 3, y: 4 }, "miss"),
      { ...miss, target: { x: 3, y: 4 }, reason: "hit-roll", score: 41 },
    ]);
    const events = toldTo(turn, "team-1");
    expect(events).toContainEqual(expect.objectContaining({ reason: "hit-roll", score: 41 }));
    expect(events).toContainEqual(
      expect.objectContaining({ kind: "projectile-impacted", target: { x: 3, y: 4 } }),
    );
  });

  it("does not say whose Time Bomb went off when its owner is out of sight", () => {
    const turn = record(
      board(hidden(aimed)),
      [
        {
          tick: 5,
          seq: 0,
          kind: "bomb-exploded",
          bombId: "1:h1:0",
          ownerId: "h1",
          at: shooter.position,
        },
      ] as readonly ResolutionEvent[],
      ["team-1", "team-2"],
    );
    const [seen] = toldTo(turn, "team-1");
    expect(seen).toMatchObject({ kind: "bomb-exploded", at: shooter.position });
    expect(JSON.stringify(seen)).not.toContain("h1");
    expect(toldTo(turn, "team-2")[0]).toMatchObject({ ownerId: "h1", bombId: "1:h1:0" });
  });
});

describe("other players' programs", () => {
  const state = makeMatch({
    teamOneRobots: [makeRobot("r1", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "E" })],
    teamTwoRobots: [makeRobot("r2", "team-2", "missile", { x: 5, y: 1 }, { scanHeading: "W" })],
  });
  const target = { x: 1, y: 1 };

  it("never says which command a watched enemy is on", () => {
    const projectileId = "r2-command-7-shot-0";
    const turn = record(
      state,
      [
        {
          tick: 0,
          seq: 0,
          kind: "command-start",
          robotId: "r1",
          commandIndex: 0,
          commandKind: "set-posture",
        },
        {
          tick: 0,
          seq: 1,
          kind: "command-start",
          robotId: "r2",
          commandIndex: 4,
          commandKind: "place-bomb",
        },
        {
          tick: 5,
          seq: 2,
          kind: "fired",
          shooterId: "r2",
          commandIndex: 7,
          weapon: "missile-launcher",
          target,
          fireMode: "aim",
        },
        {
          tick: 5,
          seq: 3,
          kind: "projectile-launched",
          projectileId,
          shooterId: "r2",
          shotIndex: 0,
          weapon: "missile-launcher",
          from: { x: 5, y: 1 },
          target,
        },
        {
          tick: 9,
          seq: 4,
          kind: "projectile-impacted",
          projectileId,
          weapon: "missile-launcher",
          target,
          outcome: "blast",
        },
      ],
      ["team-1", "team-2"],
    );
    const events = projectTurnResult(turn, "team-1").events;
    expect(
      events.flatMap((event) => (event.kind === "command-start" ? [event.robotId] : [])),
    ).toEqual(["r1"]);
    expect(JSON.stringify(events)).not.toMatch(/place-bomb|command-7|"commandIndex":7/);
    const shots = events.flatMap((event) => ("projectileId" in event ? [event.projectileId] : []));
    expect(shots).toEqual(["seen-1", "seen-1"]);
    // The shooter keeps the real ids.
    expect(JSON.stringify(projectTurnResult(turn, "team-2").events)).toContain(projectileId);
  });

  it("keeps the hit score of a shot with its shooter, because stagger halves it", () => {
    const turn = record(
      state,
      [
        {
          tick: 5,
          seq: 0,
          kind: "shot-missed",
          shooterId: "r2",
          shotIndex: 0,
          target,
          reason: "hit-roll",
          score: 41,
        },
        {
          tick: 6,
          seq: 1,
          kind: "damaged",
          damageKind: "direct",
          sourceId: "r2",
          shotIndex: 1,
          targetId: "r1",
          damage: 9,
          score: 41,
        },
      ],
      ["team-1", "team-2"],
    );
    expect(JSON.stringify(projectTurnResult(turn, "team-1").events)).not.toContain("score");
    expect(projectTurnResult(turn, "team-1").events).toHaveLength(2);
    expect(
      JSON.stringify(projectTurnResult(turn, "team-2").events).match(/"score":41/g),
    ).toHaveLength(2);
  });
});

describe("spectators", () => {
  // a and b face each other on the left; c sits behind the wall and sees neither.
  const board = (): MatchState =>
    makeFfaMatch(
      [
        { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 1, y: 1 }, { scanHeading: "S" })] },
        { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 1, y: 4 }, { scanHeading: "N" })] },
        { id: "c", robots: [makeRobot("c1", "c", "rifle", { x: 7, y: 7 }, { scanHeading: "S" })] },
        { id: "d", robots: [makeRobot("d1", "d", "rifle", { x: 2, y: 7 }, { scanHeading: "S" })] },
      ],
      { arena: walledArena() },
    );
  const robotIds = (snapshot: MatchSnapshotMessage) =>
    snapshot.match.teams.flatMap((team) => team.robots.map((robot) => robot.id));

  it("sees only robots that every remaining player can already see", () => {
    const match = createAuthoritativeMatch(board(), ["a", "b", "c", "d"]);
    resignParticipant(match, "d", "s", "n");
    expect(isSpectating(match, "d")).toBe(true);
    // a and b see each other, but c sees neither, so d is shown neither.
    expect(robotIds(snapshotFor(match, "d"))).toEqual([]);
    resignParticipant(match, "c", "s", "n");
    // With only a and b left, their mutual sight holds nothing back.
    expect(robotIds(snapshotFor(match, "d"))).toEqual(["a1", "b1"]);
    expect(robotIds(snapshotFor(match, "c"))).toEqual(["a1", "b1"]);
  });

  it("gets a movie with no fact that some remaining player was not shown", () => {
    const match = createAuthoritativeMatch(board(), ["a", "b", "c", "d"]);
    resignParticipant(match, "d", "s", "n");
    lockAll(match, {
      a: {
        turnNumber: 1,
        timelines: [{ robotId: "a1", segments: [{ kind: "set-posture", posture: "ducking" }] }],
      },
    });
    const turn = match.turns[0]!;
    expect(turn.events.some((event) => event.kind === "posture-changed")).toBe(true);
    const watched = snapshotFor(match, "d").unseenTurns[0]!;
    expect(watched.spectated).toBe(true);
    expect(JSON.stringify(watched.initialState.teams)).not.toMatch(/"(a1|b1|c1|d1)"/);
    expect(watched.events.map((event) => event.kind)).toEqual(["turn-start", "turn-end"]);
    // The players themselves keep their own full movies.
    expect(projectTurnResult(turn, "a").events.some((e) => e.kind === "posture-changed")).toBe(
      true,
    );
  });

  it("changes nothing for a spectator when a robot some player cannot see acts", () => {
    const movie = (orders: Record<string, TurnOrders>) => {
      const match = createAuthoritativeMatch(board(), ["a", "b", "c", "d"]);
      resignParticipant(match, "d", "s", "n");
      lockAll(match, orders);
      return snapshotFor(match, "d");
    };
    const moved = movie({
      b: {
        turnNumber: 1,
        timelines: [
          {
            robotId: "b1",
            segments: [{ kind: "move", path: [{ to: { x: 2, y: 4 } }], posture: "upright" }],
          },
        ],
      },
      c: {
        turnNumber: 1,
        timelines: [{ robotId: "c1", segments: [{ kind: "set-posture", posture: "ducking" }] }],
      },
    });
    expect(moved).toEqual(movie({}));
  });

  it("shows a robot from the moment the last player spots it until the first one loses it", () => {
    const state = makeFfaMatch(
      [
        { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 1, y: 1 }, { scanHeading: "N" })] },
        { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 7, y: 1 }, { scanHeading: "N" })] },
        { id: "c", robots: [makeRobot("c1", "c", "rifle", { x: 7, y: 7 }, { scanHeading: "S" })] },
        { id: "d", robots: [makeRobot("d1", "d", "rifle", { x: 1, y: 7 }, { hp: 0 })] },
      ],
      { arena: walledArena() },
    );
    const at = { x: 6, y: 7 };
    const events: readonly ResolutionEvent[] = [
      { tick: 1, seq: 0, kind: "enemy-spotted", teamId: "a", enemyId: "c1", at },
      { tick: 2, seq: 1, kind: "posture-changed", robotId: "c1", posture: "ducking" },
      { tick: 3, seq: 2, kind: "enemy-spotted", teamId: "b", enemyId: "c1", at },
      { tick: 4, seq: 3, kind: "posture-changed", robotId: "c1", posture: "upright" },
      { tick: 5, seq: 4, kind: "enemy-lost", teamId: "a", enemyId: "c1", lastSeenAt: at },
      { tick: 6, seq: 5, kind: "posture-changed", robotId: "c1", posture: "ducking" },
      { tick: 7, seq: 6, kind: "enemy-lost", teamId: "b", enemyId: "c1", lastSeenAt: at },
    ];
    const watched = projectSpectatorTurn(record(state, events, ["a", "b", "c"]), "d");
    expect(watched.events).toMatchObject([
      { tick: 3, seq: 0, kind: "enemy-spotted", teamId: "d", contact: { posture: "ducking" } },
      { tick: 4, seq: 1, kind: "posture-changed", posture: "upright" },
      { tick: 5, seq: 2, kind: "enemy-lost", teamId: "d" },
    ]);
  });

  it("follows an eliminated player from their last turn into the next one", () => {
    const state = makeFfaMatch(
      [
        { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 1, y: 1 })] },
        { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 1, y: 4 })] },
        { id: "c", robots: [makeRobot("c1", "c", "rifle", { x: 7, y: 7 }, { hp: 0 })] },
      ],
      { arena: walledArena() },
    );
    const match = createAuthoritativeMatch(state, ["a", "b", "c"]);
    expect(isSpectating(match, "c")).toBe(true);
    for (const id of ["a", "b"]) lockParticipantOrders(match, id, emptyOrders(1), "s", "n");
    resolvePendingTurn(match);
    expect(participantStatus(match, "c")).toBe("turn-ready");
    expect(snapshotFor(match, "c").unseenTurns[0]).toMatchObject({ spectated: true });
    acknowledgeTurn(match, "c", 1);
    expect(participantStatus(match, "c")).toBe("waiting");
    // A wreck is on the record already, so a player may keep looking at their own.
    expect(robotIds(snapshotFor(match, "c"))).toContain("c1");
  });

  it("sends only observed fields, and no bombs, markers or spotting masks", () => {
    const match = createAuthoritativeMatch(
      {
        ...board(),
        armedBombs: [
          { id: "bomb", ownerId: "a1", teamId: "a", at: { x: 3, y: 3 }, detonatesAt: 9 },
        ],
        lastKnownMarkers: new Map([
          ["d", [{ enemyId: "b1", at: { x: 5, y: 5 } }]],
          ["a", [{ enemyId: "c1", at: { x: 6, y: 6 } }]],
        ]),
      },
      ["a", "b", "c", "d"],
    );
    resignParticipant(match, "c", "s", "n");
    resignParticipant(match, "d", "s", "n");
    const { match: seen } = snapshotFor(match, "d");
    for (const robot of seen.teams.flatMap((team) => team.robots))
      expect(Object.keys(robot).sort()).toEqual(PUBLIC_FIELDS);
    expect(seen).not.toHaveProperty("armedBombs");
    expect(seen).not.toHaveProperty("spottedEnemies");
    expect(deserializeMatchState(seen).lastKnownMarkers.size).toBe(0);
  });

  it("reveals nothing new when a real battle is watched", () => {
    // Every fact in the spectator's movie must be in every remaining player's movie too.
    const state = board();
    const orders: TurnOrders = {
      turnNumber: 1,
      timelines: [
        { robotId: "a1", segments: [{ kind: "set-scan-direction", heading: "E" }] },
        {
          robotId: "b1",
          segments: [{ kind: "move", path: [{ to: { x: 2, y: 4 } }], posture: "upright" }],
        },
      ],
    };
    const resolved = resolveTurn({ state, seed: "battle", orders });
    if (resolved.outcome !== "resolved") throw new Error(resolved.message);
    const playing = ["a", "b"];
    const turn = record(state, resolved.events, playing);
    const facts = (list: readonly { readonly seq: number }[]) =>
      list
        .filter((event) => !["enemy-spotted", "enemy-lost"].includes((event as never)["kind"]))
        .map((event) => JSON.stringify({ ...event, seq: 0, commandIndex: 0 }));
    const watched = facts(projectSpectatorTurn(turn, "d").events);
    for (const id of playing) {
      const known = facts(projectTurnResult(turn, id).events);
      for (const fact of watched) expect(known).toContain(fact);
    }
    expect(watched.length).toBeGreaterThan(2);
  });
});
