import { describe, expect, it } from "vitest";
import { resolveTurn } from "../../engine/resolver";
import { ROBOT_DEFINITIONS } from "../../engine/catalog";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { TICKS_PER_SECOND } from "../../engine/constants";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type {
  Arena,
  ArmedBomb,
  MatchState,
  ResolutionEvent,
  RobotCommandSegment,
  RobotState,
  TileCoord,
} from "../../engine/types";
import { RULESETS } from "./__fixtures__/changedRules";
import { blastHazards, type BlastHazard } from "./blastSafety";
import { createIntelBoard } from "./board";
import { knownEnemies } from "./knowledge";
import { robotTrack } from "./robotTrack";

const TURN_SECONDS = 6;
const TURN_TICKS = TURN_SECONDS * TICKS_PER_SECOND;

/** Built for damage counting: nobody dies, so every blast lands on a living robot. */
const sturdy = (robot: RobotState): RobotState => ({
  ...robot,
  hp: 5000,
  definition: {
    ...robot.definition,
    armor: 5000,
    secondaryWeapons: ["rifle", "grenade-launcher"],
  },
  ammo: { ...robot.ammo, "grenade-launcher": 3, "missile-launcher": 3 },
  timeBombs: 1,
});

const scene = (input: {
  readonly own: readonly RobotState[];
  readonly enemies?: readonly RobotState[];
  readonly arena?: Arena;
  readonly armedBombs?: readonly ArmedBomb[];
}): MatchState => {
  const match = makeMatch({
    arena: input.arena ?? makeOpenArena(30, 20),
    teamOneRobots: input.own,
    teamTwoRobots: input.enemies ?? [sturdy(makeRobot("team-2-r1", "team-2", "rifle", FAR_AWAY))],
    turnLengthSeconds: TURN_SECONDS,
  });
  return {
    ...match,
    config: { ...match.config, formation: "standard", rulesRevision: 5, zapArmed: true },
    armedBombs: input.armedBombs ?? [],
  };
};
const FAR_AWAY = { x: 29, y: 19 };

type Plans = Readonly<Record<string, readonly RobotCommandSegment[]>>;

const hazardsOf = (
  match: MatchState,
  plans: Plans,
  rules: Ruleset = ORIGINAL_RULES,
): readonly BlastHazard[] => {
  const board = createIntelBoard(match.arena, rules);
  const robots = match.teams[0]!.robots;
  return blastHazards({
    board,
    robots,
    tracks: new Map(
      robots.map((robot) => [
        robot.id,
        robotTrack({
          robot,
          segments: plans[robot.id] ?? [],
          turnTicks: TURN_TICKS,
          rules: board.rules,
        }),
      ]),
    ),
    enemies: knownEnemies(match, "team-1", null, rules),
    armedBombs: match.armedBombs ?? [],
    turnTicks: TURN_TICKS,
  });
};

const play = (match: MatchState, plans: Plans, seed: string, rules: Ruleset = ORIGINAL_RULES) => {
  const result = resolveTurn({
    rules,
    state: match,
    orders: {
      turnNumber: match.turnNumber,
      timelines: Object.entries(plans).map(([robotId, segments]) => ({ robotId, segments })),
    },
    seed,
  });
  if (result.outcome !== "resolved") throw new Error(result.message);
  return result;
};

const blastDamage = (events: readonly ResolutionEvent[], robotId: string) =>
  events.flatMap((event) =>
    event.kind === "damaged" && event.damageKind === "blast" && event.targetId === robotId
      ? [event]
      : [],
  );

const walk = (from: TileCoord, dx: number, dy: number, steps: number): RobotCommandSegment => ({
  kind: "move",
  posture: "upright",
  path: Array.from({ length: steps }, (_, index) => ({
    via: { x: from.x + dx * (2 * index + 1), y: from.y + dy * (2 * index + 1) },
    to: { x: from.x + dx * (2 * index + 2), y: from.y + dy * (2 * index + 2) },
  })),
});

const SEEDS = 240;
/** Four standard errors either side: a right answer fails about once in 16,000 tries. */
const tolerance = (chance: number, tries: number) =>
  4 * Math.sqrt(Math.max(chance * (1 - chance), 1 / tries) / tries);

describe("own blasts against real engine turns", () => {
  const shooter = sturdy(makeRobot("team-1-r1", "team-1", "missile", { x: 2, y: 10 }));
  const crossing = sturdy(makeRobot("team-1-r2", "team-1", "rifle", { x: 15, y: 1 }));
  const bystander = sturdy(
    makeRobot("team-1-r3", "team-1", "burst", { x: 17, y: 12 }, { posture: "crouching" }),
  );
  const distant = sturdy(makeRobot("team-1-r4", "team-1", "auto", { x: 2, y: 1 }));
  const own = [shooter, crossing, bystander, distant];

  it.each([
    ["a long grenade throw", "grenade-launcher", 0, { x: 16, y: 10 }],
    ["a grenade thrown a little later", "grenade-launcher", 2, { x: 15, y: 11 }],
    ["a missile at long range", "missile-launcher", 1, { x: 17, y: 10 }],
  ] as const)(
    "predicts who is hit, how often and how hard by %s",
    (_, weapon, waitTurns, target) => {
      const match = scene({ own });
      const plans: Plans = {
        "team-1-r1": [
          // Waiting is done by firing a rifle into the ground, as a player would.
          ...Array.from({ length: waitTurns }, () => ({
            kind: "aim-and-fire" as const,
            target: { x: 3, y: 10 },
            weapon: "rifle" as const,
            repeat: false,
          })),
          { kind: "aim-and-fire", target, weapon, repeat: false },
        ],
        "team-1-r2": [walk({ x: 15, y: 1 }, 0, 1, 8)],
      };
      const [hazard, ...others] = hazardsOf(match, plans);
      if (hazard === undefined) throw new Error("The shot must be a hazard.");
      expect(others).toEqual([]);
      expect(hazard).toMatchObject({ certainty: "planned", sourceRobotId: "team-1-r1" });

      const landed = new Map(
        hazard.landings.map(({ tile, chance }) => [`${tile.x},${tile.y}`, chance]),
      );
      const hits = new Map(own.map((robot) => [robot.id, 0]));
      const dealt = new Map(own.map((robot) => [robot.id, 0]));
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const { events } = play(match, plans, `blast-${seed}`);
        const impact = events.find(
          (event) => event.kind === "projectile-impacted" && event.outcome === "blast",
        );
        if (impact?.kind !== "projectile-impacted") throw new Error("The shell must land.");
        expect(landed.has(`${impact.target.x},${impact.target.y}`)).toBe(true);
        expect(impact.tick).toBeGreaterThanOrEqual(hazard.firstTick);
        expect(impact.tick).toBeLessThanOrEqual(hazard.lastTick);
        for (const robot of own) {
          const damage = blastDamage(events, robot.id);
          if (damage.length === 0) continue;
          hits.set(robot.id, hits.get(robot.id)! + 1);
          dealt.set(robot.id, dealt.get(robot.id)! + damage[0]!.damage);
          const exposure = hazard.exposures.find((entry) => entry.robotId === robot.id);
          if (exposure === undefined) throw new Error(`${robot.id} was hit without a warning.`);
          expect(damage[0]!.damage).toBeGreaterThanOrEqual(exposure.damage.minimum);
          expect(damage[0]!.damage).toBeLessThanOrEqual(exposure.damage.maximum);
        }
      }
      for (const robot of own) {
        const exposure = hazard.exposures.find((entry) => entry.robotId === robot.id);
        const chance = exposure?.anyDamageChance ?? 0;
        expect(Math.abs(hits.get(robot.id)! / SEEDS - chance), robot.id).toBeLessThanOrEqual(
          tolerance(chance, SEEDS),
        );
        // No blast of these weapons does more than 91, which bounds the spread of the mean.
        expect(
          Math.abs(dealt.get(robot.id)! / SEEDS - (exposure?.expectedDamage ?? 0)),
        ).toBeLessThanOrEqual((4 * 91) / Math.sqrt(SEEDS));
      }
      expect(hazard.exposures.map((entry) => entry.robotId)).toContain("team-1-r3");
      expect(hazard.exposures.map((entry) => entry.robotId)).not.toContain("team-1-r4");
    },
    30_000,
  );

  it.each(RULESETS)(
    "checks a robot on the move where it is at the moment of the blast, under %s",
    (_, rules) => {
      // 3 tiles away a grenade lands exactly where it was aimed.
      const thrower = sturdy(makeRobot("team-1-r1", "team-1", "rifle", { x: 5, y: 10 }));
      const target = { x: 8, y: 10 };
      const grenade: RobotCommandSegment = {
        kind: "aim-and-fire",
        target,
        weapon: "grenade-launcher",
        repeat: false,
      };
      // Straight past the target: near it early on, gone from it later.
      const start = { x: 9, y: 10 };
      const runner = sturdy(makeRobot("team-1-r2", "team-1", "rifle", start));
      const match = scene({ own: [thrower, runner] });
      for (const shotsFirst of [0, 1, 2, 3]) {
        const plans: Plans = {
          "team-1-r1": [
            ...Array.from({ length: shotsFirst }, () => ({
              kind: "aim-and-fire" as const,
              target: { x: 6, y: 10 },
              weapon: "rifle" as const,
              repeat: false,
            })),
            grenade,
          ],
          "team-1-r2": [walk(start, 1, 0, 6)],
        };
        const [hazard] = hazardsOf(match, plans, rules);
        const { events } = play(match, plans, "runner", rules);
        const impact = events.find(
          (event) => event.kind === "projectile-impacted" && event.outcome === "blast",
        )!;
        expect(hazard!.firstTick).toBe(impact.tick);
        expect(hazard!.lastTick).toBe(impact.tick);
        const damage = blastDamage(events, runner.id);
        const exposure = hazard!.exposures.find((entry) => entry.robotId === runner.id);
        expect(exposure !== undefined, `${shotsFirst} shots first`).toBe(damage.length > 0);
        if (exposure !== undefined) {
          expect(exposure.anyDamageChance).toBe(1);
          expect(exposure.tick).toBe(impact.tick);
          expect(damage[0]!.damage).toBeGreaterThanOrEqual(exposure.damage.minimum);
          expect(damage[0]!.damage).toBeLessThanOrEqual(exposure.damage.maximum);
        }
      }
    },
  );

  it("warns about a blocked shell that comes down on the shooter", () => {
    const arena = makeOpenArena(30, 20);
    const walled: Arena = {
      ...arena,
      tiles: arena.tiles.map((row, y) =>
        row.map((tile, x) => (x === 5 && y >= 9 && y <= 11 ? { terrain: "wall" } : tile)),
      ),
    };
    const thrower = sturdy(makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 10 }));
    const match = scene({ own: [thrower], arena: walled });
    const plans: Plans = {
      "team-1-r1": [
        {
          kind: "aim-and-fire",
          target: { x: 8, y: 10 },
          weapon: "grenade-launcher",
          repeat: false,
        },
      ],
    };
    const [hazard] = hazardsOf(match, plans);
    expect(hazard!.landings).toMatchObject([{ tile: { x: 4, y: 10 }, chance: 1 }]);
    expect(hazard!.exposures).toMatchObject([
      { robotId: "team-1-r1", anyDamageChance: 1, damage: { minimum: 45, maximum: 76 } },
    ]);
    const [damage] = blastDamage(play(match, plans, "wall").events, thrower.id);
    expect(damage!.damage).toBeGreaterThanOrEqual(45);
    expect(damage!.damage).toBeLessThanOrEqual(76);
  });

  it("adds up repeated shots of one order", () => {
    const thrower = sturdy(makeRobot("team-1-r1", "team-1", "rifle", { x: 5, y: 10 }));
    const friend = sturdy(makeRobot("team-1-r2", "team-1", "rifle", { x: 9, y: 10 }));
    const match = scene({ own: [thrower, friend] });
    const plans: Plans = {
      "team-1-r1": [
        {
          kind: "aim-and-fire",
          target: { x: 8, y: 10 },
          weapon: "grenade-launcher",
          repeat: true,
        },
      ],
    };
    const [hazard] = hazardsOf(match, plans);
    expect(hazard).toMatchObject({ shots: 3 });
    expect(blastDamage(play(match, plans, "repeat").events, friend.id)).toHaveLength(3);
    const exposure = hazard!.exposures.find((entry) => entry.robotId === friend.id)!;
    // Radius 1: 25 + 0..15 a shell, in the open.
    expect(exposure.damage).toEqual({ minimum: 25, maximum: 40 });
    expect(exposure.expectedDamage).toBeCloseTo(3 * 32.5, 10);
  });
});

describe("bombs", () => {
  const carrier = sturdy(makeRobot("team-1-r1", "team-1", "rifle", { x: 10, y: 10 }));
  const friend = sturdy(makeRobot("team-1-r2", "team-1", "rifle", { x: 12, y: 10 }));

  it.each(
    RULESETS.flatMap(([name, rules]) => [0, 1, 3, 4].map((fuse) => [fuse, name, rules] as const)),
  )("times a %i s fuse like the engine under %s", (fuseSeconds, _, rules) => {
    const match = scene({ own: [carrier, friend] });
    const plans: Plans = {
      "team-1-r1": [{ kind: "place-bomb", fuseSeconds }, walk({ x: 10, y: 10 }, -1, 0, 4)],
      "team-1-r2": [walk({ x: 12, y: 10 }, 1, 0, 3)],
    };
    const [hazard] = hazardsOf(match, plans, rules);
    const { events } = play(match, plans, "bomb", rules);
    const blast = events.find((event) => event.kind === "bomb-exploded")!;
    expect(hazard).toMatchObject({ source: "time-bomb", turnsAhead: 0, firstTick: blast.tick });
    for (const robot of [carrier, friend])
      expect(hazard!.exposures.some((entry) => entry.robotId === robot.id)).toBe(
        blastDamage(events, robot.id).length > 0,
      );
  });

  it("carries a long fuse into the next turn, at the time the engine gives it", () => {
    const match = scene({ own: [carrier, friend] });
    const plans: Plans = { "team-1-r1": [{ kind: "place-bomb", fuseSeconds: 6 }] };
    const [hazard] = hazardsOf(match, plans);
    expect(hazard).toMatchObject({ turnsAhead: 1, segmentIndex: 0 });
    const { nextState, events } = play(match, plans, "carry");
    expect(events.some((event) => event.kind === "bomb-exploded")).toBe(false);
    expect(nextState.armedBombs![0]!.detonatesAt).toBe(hazard!.firstTick);
    // Seen from the next turn, the same bomb is an armed one with the same clock.
    const [armed] = hazardsOf(nextState, {});
    expect(armed).toMatchObject({
      turnsAhead: 0,
      segmentIndex: null,
      firstTick: hazard!.firstTick,
      exposures: [{ robotId: "team-1-r1" }, { robotId: "team-1-r2" }],
    });
    const next = play(nextState, {}, "carry-2").events.find(
      (event) => event.kind === "bomb-exploded",
    );
    expect(next!.tick).toBe(hazard!.firstTick);
  });

  it("gives a bomb due exactly at turn end to the next turn", () => {
    const match = scene({ own: [carrier] });
    const plans: Plans = {
      "team-1-r1": [{ kind: "place-bomb", fuseSeconds: TURN_SECONDS - 1 }],
    };
    expect(hazardsOf(match, plans)[0]).toMatchObject({ turnsAhead: 1, firstTick: 5 });
    expect(play(match, plans, "edge").nextState.armedBombs![0]!.detonatesAt).toBe(5);
  });

  it("counts a Self Destruct against the robot itself", () => {
    const last: RobotState = {
      ...makeRobot("team-1-r1", "team-1", "rifle", { x: 10, y: 10 }),
      hp: ROBOT_DEFINITIONS.rifle.armor,
    };
    const match = scene({ own: [last] });
    const plans: Plans = { "team-1-r1": [{ kind: "self-destruct" }] };
    const [hazard] = hazardsOf(match, plans);
    // 120 + 0..31 against 140 health: 12 of the 32 rolls destroy it.
    expect(hazard).toMatchObject({
      source: "self-destruct",
      firstTick: 10,
      exposures: [{ robotId: "team-1-r1", destroyChance: 12 / 32 }],
    });
    const blast = play(match, plans, "boom").events.find(
      (event) => event.kind === "self-destructed",
    );
    expect(blast!.tick).toBe(10);
  });
});

describe("explosive Scan & Fire", () => {
  const scanner = sturdy(
    makeRobot("team-1-r1", "team-1", "missile", { x: 5, y: 10 }, { scanHeading: "E" }),
  );
  const friend = sturdy(makeRobot("team-1-r2", "team-1", "rifle", { x: 13, y: 10 }));
  const enemy = (at: TileCoord) => sturdy(makeRobot("team-2-r1", "team-2", "rifle", at));
  const plans: Plans = {
    "team-1-r1": [
      { kind: "scan-and-fire", weapon: "missile-launcher", maxDistance: 12, seconds: 5 },
    ],
  };

  it("is a possible hazard around each enemy it could pick now", () => {
    const match = scene({ own: [scanner, friend], enemies: [enemy({ x: 14, y: 10 })] });
    expect(hazardsOf(match, plans)).toMatchObject([
      {
        certainty: "possible",
        targetEnemyId: "team-2-r1",
        exposures: [{ robotId: "team-1-r2", anyDamageChance: 1 }],
      },
    ]);
  });

  it.each([
    ["closer than it will fire", { x: 6, y: 10 }],
    ["past its Maximum Distance", { x: 18, y: 10 }],
    ["behind it", { x: 1, y: 10 }],
  ])("leaves out an enemy %s", (_, at) => {
    expect(hazardsOf(scene({ own: [scanner, friend], enemies: [enemy(at)] }), plans)).toEqual([]);
  });
});
