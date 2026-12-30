import { describe, expect, it } from "vitest";
import { resolveTurn } from "../../engine/resolver";
import { TICKS_PER_SECOND } from "../../engine/constants";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { ResolutionEvent, RobotCommandSegment, RobotState } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { buildAutoplayState, combineTeamOrders, planTeamOrders } from "../../sim/autoplay";
import { RULESETS } from "./__fixtures__/changedRules";
import { robotTrack, stateAtTick, statesBetween } from "./robotTrack";

const arena = await loadArena("rubble-two");

const track = (
  robot: RobotState,
  segments: readonly RobotCommandSegment[],
  turnTicks: number,
  rules: Ruleset = ORIGINAL_RULES,
) => robotTrack({ robot, segments, turnTicks, rules });

/** What the engine reported for one robot, in the same terms as a track. */
const engineChanges = (events: readonly ResolutionEvent[], robotId: string, before: number) =>
  events.flatMap((event): string[] => {
    if (!("robotId" in event) || event.robotId !== robotId || event.tick >= before) return [];
    switch (event.kind) {
      case "deployed":
      case "move-step":
        return [`${event.tick} at ${event.to.x},${event.to.y}`];
      case "posture-changed":
        return [`${event.tick} ${event.posture}`];
      case "scan-rotated":
        return [`${event.tick} faces ${event.heading}`];
      case "bomb-placed":
        return [`${event.tick} bomb ${event.at.x},${event.at.y} for ${event.detonatesAt}`];
      default:
        return [];
    }
  });

const trackChanges = (result: ReturnType<typeof track>, before: number) => {
  const changes: { tick: number; text: string }[] = [];
  result.points.forEach((point, index) => {
    const last = result.points[index - 1];
    const start = index === 0;
    if (point.position !== "dock" && (start ? false : point.position !== last!.position))
      changes.push({ tick: point.tick, text: `at ${point.position.x},${point.position.y}` });
    if (!start && point.posture !== last!.posture)
      changes.push({ tick: point.tick, text: point.posture });
    if (!start && point.heading !== last!.heading)
      changes.push({ tick: point.tick, text: `faces ${point.heading}` });
  });
  return changes.filter(({ tick }) => tick < before).map(({ tick, text }) => `${tick} ${text}`);
};

describe("a robot's track against the engine", () => {
  // Short turns cut orders off mid-command, long ones let them all run.
  it.each([4, 7, 15])(
    "matches every change in real matches with %i s turns",
    (seconds) => {
      let compared = 0;
      let shotsCompared = 0;
      for (const seed of ["a", "b", "c"]) {
        let state = buildAutoplayState(
          {
            seed: `track-${seed}`,
            arena: "rubble-two",
            turnLengthSeconds: 15,
            teams: [
              { id: "p1", color: "red", robots: ["rifle", "burst", "auto", "missile"] },
              { id: "p2", color: "blue", robots: ["rifle", "burst", "auto", "missile"] },
            ],
          },
          arena,
        );
        for (let turn = 0; turn < 5; turn += 1) {
          // The bots plan for the full 15 seconds; the turn itself may be shorter.
          const orders = combineTeamOrders(
            state,
            state.teams.map((team) => planTeamOrders(state, team.id, seed).orders),
          );
          const played = { ...state, config: { ...state.config, turnLengthSeconds: seconds } };
          const result = resolveTurn({ state: played, orders, seed: `${seed}:${turn}` });
          if (result.outcome !== "resolved") throw new Error(result.message);
          for (const robot of state.teams.flatMap((team) => team.robots)) {
            if (robot.hp <= 0) continue;
            const segments =
              orders.timelines.find((timeline) => timeline.robotId === robot.id)?.segments ?? [];
            const own = track(robot, segments, seconds * TICKS_PER_SECOND);
            // A destroyed robot stops following its plan from the hit that kills it.
            let hp = robot.hp;
            let killedAt = Number.POSITIVE_INFINITY;
            for (const event of result.events)
              if (event.kind === "damaged" && event.targetId === robot.id) {
                hp -= event.damage;
                if (hp <= 0) killedAt = Math.min(killedAt, event.tick);
              }
            const deployedAtStart = robot.position === "dock" ? 1 : 0;
            const actual = engineChanges(result.events, robot.id, killedAt);
            const planned = [
              ...(deployedAtStart === 1 && own.points[0]!.position !== "dock" && killedAt > 0
                ? [`0 at ${own.points[0]!.position.x},${own.points[0]!.position.y}`]
                : []),
              ...trackChanges(own, killedAt),
            ];
            expect(planned, `${seed} turn ${turn} ${robot.id}`).toEqual(
              actual.filter((line) => !line.includes("bomb")),
            );
            const aimed = result.events.flatMap((event) =>
              event.kind === "fired" &&
              event.fireMode === "aim" &&
              event.shooterId === robot.id &&
              event.tick < killedAt
                ? [`${event.tick} ${event.weapon} ${event.target.x},${event.target.y}`]
                : [],
            );
            expect(
              own.shots
                .filter((shot) => shot.tick < killedAt)
                .map((shot) => `${shot.tick} ${shot.weapon} ${shot.target.x},${shot.target.y}`),
            ).toEqual(aimed);
            compared += planned.length;
            shotsCompared += aimed.length;
          }
          state = { ...result.nextState, config: state.config };
        }
      }
      expect(compared).toBeGreaterThan(100);
      expect(shotsCompared).toBeGreaterThan(0);
    },
    30_000,
  );
});

describe("orders the bots rarely give", () => {
  const base = buildAutoplayState(
    {
      seed: "special",
      arena: "rubble-two",
      turnLengthSeconds: 3,
      teams: [
        { id: "p1", color: "red", robots: ["rifle", "burst"] },
        { id: "p2", color: "blue", robots: ["rifle", "burst"] },
      ],
    },
    arena,
  );
  const home = arena.homeAreas[base.teams[0]!.homeSlot]!.tiles.find(
    (tile) => arena.tiles[tile.y]![tile.x]!.terrain === "open",
  )!;

  it.each([
    [
      "a bomb, a long posture change and a cut-off turn",
      [
        { kind: "deploy", to: home },
        { kind: "set-posture", posture: "crouching" },
        { kind: "set-scan-direction", heading: "W" },
        { kind: "place-bomb", fuseSeconds: 0 },
      ],
    ],
    [
      "grenades fired until they run out",
      [
        { kind: "deploy", to: home },
        { kind: "set-scan-direction", heading: "S" },
        {
          kind: "aim-and-fire",
          target: { x: home.x, y: home.y + 1 },
          weapon: "grenade-launcher",
          repeat: true,
        },
      ],
    ],
  ] satisfies readonly (readonly [string, readonly RobotCommandSegment[]])[])(
    "match the engine: %s",
    (_, segments) => {
      const robot = base.teams[0]!.robots[0]!;
      for (const seconds of [2, 3, 5]) {
        const state = { ...base, config: { ...base.config, turnLengthSeconds: seconds } };
        const result = resolveTurn({
          state,
          orders: { turnNumber: 1, timelines: [{ robotId: robot.id, segments }] },
          seed: "special",
        });
        if (result.outcome !== "resolved") throw new Error(result.message);
        const own = track(robot, segments, seconds * TICKS_PER_SECOND);
        expect(
          own.bombs.map((bomb) => `bomb ${bomb.at.x},${bomb.at.y} for ${bomb.detonatesAt}`),
        ).toEqual(
          engineChanges(result.events, robot.id, Number.POSITIVE_INFINITY)
            .filter((line) => line.includes("bomb"))
            .map((line) => line.replace(/^\d+ /, "")),
        );
        const fired = result.events.flatMap((event) =>
          event.kind === "fired" && event.shooterId === robot.id ? [event.tick] : [],
        );
        expect(own.shots.map((shot) => shot.tick)).toEqual(fired);
      }
    },
  );
});

describe("tracks under other rules", () => {
  it.each(RULESETS)("match every change the engine makes under %s", (_, rules) => {
    const robot = makeRobot("team-1-r1", "team-1", "rifle", { x: 3, y: 5 }, { scanHeading: "N" });
    const segments: readonly RobotCommandSegment[] = [
      {
        kind: "move",
        posture: "upright",
        path: [
          { to: { x: 4, y: 5 } },
          { via: { x: 5, y: 6 }, to: { x: 6, y: 6 } },
          { to: { x: 6, y: 7 } },
        ],
      },
      { kind: "set-scan-direction", heading: "E" },
      { kind: "set-posture", posture: "crouching" },
      { kind: "aim-and-fire", target: { x: 9, y: 7 }, weapon: "rifle", repeat: false },
      { kind: "aim-and-fire", target: { x: 9, y: 7 }, weapon: "rifle", repeat: false },
      { kind: "place-bomb", fuseSeconds: 1 },
      { kind: "set-scan-direction", heading: "S" },
    ];
    const base = makeMatch({
      arena: makeOpenArena(20, 12),
      teamOneRobots: [{ ...robot, timeBombs: 1 }],
      teamTwoRobots: [makeRobot("team-2-r1", "team-2", "rifle", { x: 19, y: 0 })],
      turnLengthSeconds: 15,
    });
    const state = {
      ...base,
      config: { ...base.config, formation: "standard" as const, rulesRevision: 5 as const },
    };
    const result = resolveTurn({
      state,
      orders: { turnNumber: 1, timelines: [{ robotId: robot.id, segments }] },
      seed: "rules",
      rules,
    });
    if (result.outcome !== "resolved") throw new Error(result.message);
    const own = track({ ...robot, timeBombs: 1 }, segments, 15 * TICKS_PER_SECOND, rules);
    const actual = engineChanges(result.events, robot.id, Number.POSITIVE_INFINITY);
    expect(trackChanges(own, Number.POSITIVE_INFINITY)).toEqual(
      actual.filter((line) => !line.includes("bomb")),
    );
    expect(own.bombs.map((bomb) => `bomb 6,7 for ${bomb.detonatesAt}`)).toEqual(
      actual.filter((line) => line.includes("bomb")).map((line) => line.replace(/^\d+ /, "")),
    );
    expect(own.shots.map((shot) => shot.tick)).toEqual(
      result.events.flatMap((event) =>
        event.kind === "fired" && event.shooterId === robot.id ? [event.tick] : [],
      ),
    );
  });
});

describe("reading a track", () => {
  const robot: RobotState = {
    ...buildAutoplayState(
      {
        seed: "read",
        arena: "rubble-two",
        teams: [
          { id: "p1", color: "red", robots: ["rifle"] },
          { id: "p2", color: "blue", robots: ["rifle"] },
        ],
      },
      arena,
    ).teams[0]!.robots[0]!,
    position: { x: 5, y: 5 },
  };
  const walk = track(
    robot,
    [
      {
        kind: "move",
        posture: "upright",
        path: [{ to: { x: 7, y: 5 }, via: { x: 6, y: 5 } }, { to: { x: 8, y: 5 } }],
      },
    ],
    900,
  );

  it("moves the robot partway through each step, not at its end", () => {
    const at = (tick: number) => stateAtTick(walk, tick).position;
    expect(at(14)).toEqual({ x: 5, y: 5 });
    expect(at(15)).toEqual({ x: 6, y: 5 });
    expect(at(24)).toEqual({ x: 6, y: 5 });
    expect(at(25)).toEqual({ x: 7, y: 5 });
    expect(at(54)).toEqual({ x: 7, y: 5 });
    expect(at(55)).toEqual({ x: 8, y: 5 });
    expect(walk.ordersEndTick).toBe(70);
  });

  it("lists every place the robot passes through in a window", () => {
    expect(statesBetween(walk, 20, 55).map((state) => state.position)).toEqual([
      { x: 6, y: 5 },
      { x: 7, y: 5 },
      { x: 8, y: 5 },
    ]);
  });
});
