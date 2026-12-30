/**
 * The planner's numbers come from the match's own rules. The first half uses
 * rules that differ in every number, so a helper that forgets to pass them on
 * gives a wrong answer. The second plays a match under the tuned rules and
 * holds the planner to what the engine then did.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { TICKS_PER_SECOND } from "../engine/constants";
import { makeOpenArena, makeRobot } from "../engine/__fixtures__/match";
import { ORIGINAL_RULES, type Ruleset } from "../engine/ruleset";
import { rulesFor, TUNED_RULES } from "../engine/tunedRules";
import type {
  MatchState,
  ResolutionEvent,
  RobotState,
  TileCoord,
  TurnOrders,
  WeaponId,
} from "../engine/types";
import { loadArena } from "../lib/arenas";
import { playMatch } from "../sim/lab/match";
import { blastDamagePresentation } from "./combatPresentation";
import {
  defaultScanSettings,
  previewAim,
  previewTargetingTiles,
  targetingOpportunityTicks,
} from "./firingHelpers";
import { CHANGED_RULES } from "./intel/__fixtures__/changedRules";
import { scanOdds } from "./scanOdds";
import {
  planMovement,
  previewParkingTick,
  projectRobotAtTick,
  timelineTiming,
  validatedTimelinePrefix,
} from "./segments";

const WEAPONS = Object.keys(ORIGINAL_RULES.weapons) as WeaponId[];

describe("planner helpers under rules that differ everywhere", () => {
  const rules: Ruleset = {
    ...CHANGED_RULES,
    weapons: Object.fromEntries(
      WEAPONS.map((id) => {
        const weapon = CHANGED_RULES.weapons[id];
        const scanFiringIntervalTicks = weapon.scanFiringIntervalTicks + 5;
        return [id, { ...weapon, scanFiringIntervalTicks }];
      }),
    ) as unknown as Ruleset["weapons"],
  };
  const arena = makeOpenArena(24, 5);
  const shooter = makeRobot("r1", "team-1", "rifle", { x: 1, y: 2 }, { scanHeading: "E" });
  const move = planMovement(arena, { x: 1, y: 2 }, { x: 4, y: 2 }, "upright", rules);
  const path = move.kind === "move" ? [move.segment] : [];

  it("times movement, turning and posture by them", () => {
    const { movement } = rules;
    const segments = [
      ...path,
      { kind: "set-posture", posture: "crouching" },
      { kind: "set-scan-direction", heading: "S" },
    ] as const;
    const walked = movement.doubleTicks + movement.singleTicks;
    const crouched = walked + 2 * movement.postureTicks;
    const turned = crouched + 2 * movement.scanTurnTicks;
    expect(timelineTiming(shooter, segments, 900, rules).map((entry) => entry.endTick)).toEqual([
      walked,
      crouched,
      turned,
    ]);
    expect(previewParkingTick(shooter, segments, 900, undefined, rules)).toBe(turned);
    expect(projectRobotAtTick(shooter, segments, undefined, rules).tick).toBe(turned);
  });

  it("takes range, pace and blast from them", () => {
    for (const weapon of WEAPONS) {
      const { maxRange, firingIntervalTicks, scanFiringIntervalTicks, blast } =
        rules.weapons[weapon];
      expect(targetingOpportunityTicks(weapon, "aim", rules)).toBe(firingIntervalTicks);
      expect(targetingOpportunityTicks(weapon, "scan", rules)).toBe(scanFiringIntervalTicks);
      expect(defaultScanSettings(weapon, 900, rules).maxDistance).toBeLessThanOrEqual(maxRange);
      const shown = blastDamagePresentation(weapon, rules);
      if (blast === undefined) expect(shown).toBeNull();
      else {
        const [centre] = blast.damageAtRadius;
        expect(shown?.radius).toBe(blast.radius);
        expect(shown?.bands).toContain(`impact ${centre!.base}–${centre!.base + centre!.mask}`);
      }
    }
  });

  it("lights the floor with the odds the aim card gives", () => {
    const input = { arena, shooter, weapon: "rifle", authorizedContacts: [] } as const;
    const { maxRange } = rules.weapons.rifle;
    const tiles = previewTargetingTiles({ ...input, fireMode: "aim", maxDistance: 18 }, rules);
    let lit = 0;
    for (const { tile, status, chancePercent } of tiles) {
      const card = previewAim({ ...input, target: tile }, rules);
      expect(status).toBe(card.status);
      if (status !== "eligible") continue;
      lit += 1;
      expect(card.distance).toBeLessThanOrEqual(maxRange);
      expect(chancePercent).toBe(card.estimates[0]?.chancePercent);
    }
    expect(lit).toBeGreaterThan(20);
  });

  it("gives the scan slider the odds of the same shot on the board", () => {
    for (const maxDistance of [6, 9, 11]) {
      const chance = (posture: "upright" | "crouching") =>
        previewAim(
          {
            arena,
            shooter,
            target: { x: 7, y: 2 },
            weapon: "rifle",
            authorizedContacts: [],
            fireMode: "scan",
            maxDistance,
            assumedPostures: [posture],
          },
          rules,
        ).estimates[0]?.chancePercent;
      expect(scanOdds("rifle", maxDistance, rules)).toEqual({
        distance: 6,
        standing: chance("upright"),
        crouching: chance("crouching"),
      });
    }
  });
});

describe("a match under the tuned rules", () => {
  interface Comparison {
    readonly weapon: WeaponId;
    readonly rolled: number;
    readonly planned: number | undefined;
    /** Damage of a hit the target survived, so that it was not cut short. */
    readonly damage: number | null;
    readonly range: { readonly minimum: number; readonly maximum: number } | null | undefined;
  }

  const sameTile = (a: TileCoord, b: RobotState["position"]) =>
    b !== "dock" && a.x === b.x && a.y === b.y;

  /** Every direct shot of one turn whose shooter and target held still while it flew. */
  const compareShots = (
    before: MatchState,
    orders: TurnOrders,
    events: readonly ResolutionEvent[],
    rules: Ruleset,
  ): readonly Comparison[] => {
    const robots = new Map(
      before.teams.flatMap((team) => team.robots.map((robot) => [robot.id, robot] as const)),
    );
    const update = (id: string, change: Partial<RobotState>) =>
      robots.set(id, { ...robots.get(id)!, ...change });
    const shots = new Map<
      string,
      {
        readonly weapon: WeaponId;
        readonly target: TileCoord;
        readonly shooter: RobotState;
        readonly enemy: RobotState | null;
        readonly fireMode: "aim" | "scan";
        readonly maxDistance: number | undefined;
      }
    >();
    let fired: Extract<(typeof events)[number], { readonly kind: "fired" }> | null = null;
    const comparisons: Comparison[] = [];
    const compare = (key: string, rolled: number, damage: number | null) => {
      const shot = shots.get(key);
      if (shot === undefined || shot.enemy === null) return;
      const enemy = robots.get(shot.enemy.id)!;
      const still =
        enemy.position === shot.enemy.position &&
        enemy.posture === shot.enemy.posture &&
        robots.get(shot.shooter.id)!.scanHeading === shot.shooter.scanHeading;
      if (!still) return;
      const estimate = previewAim(
        {
          arena: before.arena,
          shooter: shot.shooter,
          target: shot.target,
          weapon: shot.weapon,
          authorizedContacts: [],
          assumedPostures: [enemy.posture],
          fireMode: shot.fireMode,
          ...(shot.maxDistance === undefined ? {} : { maxDistance: shot.maxDistance }),
        },
        rules,
      ).estimates[0];
      comparisons.push({
        weapon: shot.weapon,
        rolled,
        planned: estimate?.score,
        damage: damage !== null && enemy.hp > damage ? damage : null,
        range: estimate?.damageRange,
      });
    };
    for (const event of events) {
      if (event.kind === "deployed" || event.kind === "move-step")
        update(event.robotId, { position: event.to });
      else if (event.kind === "posture-changed") update(event.robotId, { posture: event.posture });
      else if (event.kind === "scan-rotated") update(event.robotId, { scanHeading: event.heading });
      else if (event.kind === "fired") fired = event;
      else if (event.kind === "projectile-launched" && fired?.shooterId === event.shooterId) {
        const shooter = robots.get(event.shooterId)!;
        const there = [...robots.values()].filter(
          (robot) => robot.hp > 0 && sameTile(event.target, robot.position),
        );
        const order = orders.timelines.find(({ robotId }) => robotId === shooter.id)?.segments[
          fired.commandIndex
        ];
        shots.set(`${event.shooterId}#${event.shotIndex}`, {
          weapon: event.weapon,
          target: event.target,
          shooter,
          enemy: there.length === 1 ? there[0]! : null,
          fireMode: fired.fireMode,
          maxDistance: order?.kind === "scan-and-fire" ? order.maxDistance : undefined,
        });
      } else if (event.kind === "shot-missed" && event.reason === "hit-roll") {
        compare(`${event.shooterId}#${event.shotIndex}`, event.score ?? -1, null);
      } else if (event.kind === "damaged") {
        if (event.damageKind === "direct")
          compare(`${event.sourceId}#${event.shotIndex}`, event.score, event.damage);
        update(event.targetId, {
          hp: Math.max(0, robots.get(event.targetId)!.hp - event.damage),
        });
      }
    }
    return comparisons;
  };

  interface Turn {
    readonly before: MatchState;
    readonly orders: TurnOrders;
    readonly events: readonly ResolutionEvent[];
  }
  const turns: Turn[] = [];

  beforeAll(async () => {
    const arena = await loadArena("rubble-two");
    for (const [seed, ...styles] of [
      ["planner-a", "hold", "cover"],
      ["planner-b", "rush", "hold"],
      ["planner-c", "novice", "cover"],
    ] as const) {
      const match = playMatch(
        {
          seed,
          arena: "rubble-two",
          formation: "standard",
          turnLengthSeconds: 15,
          maxTurns: 6,
          explosives: true,
          teams: styles.map((style, index) => ({
            style,
            roster: ["rifle", "burst", "auto", "missile"],
            homeSlot: ([0, 2] as const)[index]!,
          })),
        },
        arena,
      );
      let before = match.initialState;
      for (const { orders, events, after } of match.turns) {
        turns.push({ before, orders, events });
        before = after;
      }
    }
  }, 60_000);

  const shotsUnder = (rules: Ruleset) =>
    turns.flatMap(({ before, orders, events }) => compareShots(before, orders, events, rules));
  const outOfRange = (comparisons: readonly Comparison[]) =>
    comparisons.filter(
      ({ damage, range }) =>
        damage !== null && (range == null || damage < range.minimum || damage > range.maximum),
    );

  it("is planned with the tuned rules", () => {
    expect(turns.length).toBeGreaterThan(5);
    for (const { before } of turns) expect(rulesFor(before.config)).toBe(TUNED_RULES);
    const armor = turns[0]!.before.teams[0]!.robots.map((robot) => robot.definition.armor);
    expect(armor).toEqual(
      (["rifle", "burst", "auto", "missile"] as const).map(
        (robotClass) => TUNED_RULES.robots[robotClass].armor,
      ),
    );
  });

  it("rolls every shot at the score and in the damage range the planner gives", () => {
    const comparisons = shotsUnder(TUNED_RULES);
    expect(comparisons.length).toBeGreaterThan(100);
    expect(comparisons.filter(({ rolled, planned }) => rolled !== planned)).toEqual([]);
    expect(comparisons.filter(({ damage }) => damage !== null).length).toBeGreaterThan(50);
    expect(outOfRange(comparisons)).toEqual([]);
  });

  it("would show Rifle damage the engine does not deal under the original's rules", () => {
    const wrong = outOfRange(shotsUnder(ORIGINAL_RULES));
    expect(wrong.length).toBeGreaterThan(5);
    expect(new Set(wrong.map(({ weapon }) => weapon))).toEqual(new Set(["rifle"]));
  });

  it("starts every order when the planner says it does", () => {
    let compared = 0;
    for (const { before, orders, events } of turns) {
      const budgetTicks = before.config.turnLengthSeconds * TICKS_PER_SECOND;
      for (const { robotId, segments } of orders.timelines) {
        const team = before.teams.find(({ robots }) => robots.some(({ id }) => id === robotId))!;
        const robot = team.robots.find(({ id }) => id === robotId)!;
        const legal = validatedTimelinePrefix(
          before.arena,
          robot,
          team.homeSlot,
          segments,
          before.config,
        );
        expect(legal.droppedCount).toBe(0);
        const timing = timelineTiming(robot, segments, budgetTicks, rulesFor(before.config));
        const started = new Set<number>();
        for (const event of events) {
          if (event.kind !== "command-start" || event.robotId !== robotId) continue;
          // Repeat fire starts the same order again for every shot.
          if (started.has(event.commandIndex)) continue;
          started.add(event.commandIndex);
          compared += 1;
          expect([event.commandIndex, event.tick]).toEqual([
            event.commandIndex,
            timing[event.commandIndex]?.startTick,
          ]);
        }
      }
    }
    expect(compared).toBeGreaterThan(200);
  });
});
