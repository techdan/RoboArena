import { describe, expect, it } from "vitest";
import { resolveFire, type FireResolution } from "../../engine/firing";
import { floorEuclideanDistance, scanSightStrength } from "../../engine/geometry";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Rng } from "../../engine/rng";
import type { AccuracyTier, Heading, Posture, TileCoord, WeaponId } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { RULESETS } from "./__fixtures__/changedRules";
import { createIntelBoard, tileFromIndex } from "./board";
import { damageAfterEachShot, directShotDamage } from "./damage";
import { bestShotOdds, shotOdds, type FireMode } from "./odds";
import { shotValue } from "./shotValue";

/** An RNG that returns exactly the numbers it is given. */
const scripted = (values: readonly number[]): Rng => {
  let index = 0;
  return { nextUint32: () => values[index++] ?? 0 } as Rng;
};

const arena = await loadArena("rubble-five");
const board = createIntelBoard(arena);

interface Shot {
  readonly from: TileCoord;
  readonly heading: Heading;
  readonly to: TileCoord;
  readonly posture: Posture;
  readonly accuracy: AccuracyTier;
  readonly weapon: WeaponId;
  readonly mode: FireMode;
  readonly scanStrength: number;
}

const HEADINGS: readonly Heading[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];
const DIRECT: readonly WeaponId[] = ["rifle", "burst-gun", "auto-rifle"];

/** A spread of shots over the real map: every class, posture, facing and fire mode comes up. */
const shots: readonly Shot[] = Array.from({ length: 480 }, (_, index) => {
  // Eight targets per shooter: working out what a tile sees is the slow part.
  const from = tileFromIndex(board.arena, ((index >> 3) * 6067) % board.tileCount);
  const to = {
    x: Math.min(board.arena.width - 1, Math.max(0, from.x + ((index * 7) % 27) - 13)),
    y: Math.min(board.arena.height - 1, Math.max(0, from.y + ((index * 11) % 25) - 12)),
  };
  return {
    from,
    to,
    heading: HEADINGS[index % 8]!,
    posture: POSTURES[index % 3]!,
    accuracy: (index % 3) as AccuracyTier,
    weapon: DIRECT[(index >> 1) % 3]!,
    mode:
      index % 2 === 0 ? { fireMode: "aim" } : { fireMode: "scan", maxDistance: 1 + (index % 18) },
    scanStrength: scanSightStrength(board.arena, from, to),
  };
});

/** Fires the real engine once with a chosen hit roll and damage roll. */
const fire = (
  shot: Shot,
  hitRoll: number,
  damageRoll: number,
  rules: Ruleset = ORIGINAL_RULES,
): FireResolution =>
  resolveFire({
    shooterTile: shot.from,
    shooterHeading: shot.heading,
    shooterAccuracy: shot.accuracy,
    targetTile: shot.to,
    targetPosture: shot.posture,
    weapon: rules.weapons[shot.weapon],
    rules,
    arenaTileAt: board.tileAt,
    rng: scripted([hitRoll, damageRoll]),
    fireMode: shot.mode.fireMode,
    ...(shot.mode.fireMode === "scan"
      ? {
          scanMaxDistance: shot.mode.maxDistance,
          scanStrength: shot.scanStrength,
        }
      : {}),
  });

const oddsOf = (shot: Shot, on = board) =>
  shotOdds({ ...shot, board: on, weapon: on.rules.weapons[shot.weapon] }, shot.mode);

// An open 6-tile lane somewhere on the map, found rather than assumed.
const lane = Array.from({ length: board.tileCount }, (_, index) =>
  tileFromIndex(board.arena, index),
).find((tile) =>
  Array.from({ length: 7 }, (_, step) => board.tileAt({ x: tile.x + step, y: tile.y })).every(
    (ahead) => ahead?.terrain === "open",
  ),
)!;

describe("shot odds against every roll the engine can make", () => {
  it.each(RULESETS)("matches the engine's hits and damage exactly under %s", (_, rules) => {
    const ruled = createIntelBoard(arena, rules);
    let eligible = 0;
    for (const shot of shots) {
      const odds = oddsOf(shot, ruled);
      if (odds.status !== "eligible") {
        const refused = fire(shot, 0, 0, rules).outcome;
        // Scan & Fire also refuses targets past its own Maximum Distance.
        if (odds.status !== "out-of-range") expect(refused).toBe(odds.status);
        continue;
      }
      eligible += 1;
      const mask = rules.weapons[shot.weapon].damageRoll!.mask;
      const actual = new Map<number, number>();
      const count = (damage: number, weight: number) =>
        actual.set(damage, (actual.get(damage) ?? 0) + weight);
      let hits = 0;
      for (let hitRoll = 0; hitRoll < 256; hitRoll += 1)
        if (fire(shot, hitRoll, 0, rules).outcome === "hit") hits += 1;
      count(0, (256 - hits) * (mask + 1));
      // The damage roll is a separate draw, so any hit shows the whole spread.
      for (let damageRoll = 0; hits > 0 && damageRoll <= mask; damageRoll += 1) {
        const result = fire(shot, 0, damageRoll, rules);
        if (result.outcome !== "hit") throw new Error("The lowest hit roll must hit.");
        count(result.damage, hits);
      }
      const outcomes = 256 * (mask + 1);
      const expected = directShotDamage(odds);
      for (const [damage, weight] of actual)
        expect(expected.get(damage) ?? 0).toBeCloseTo(weight / outcomes, 12);
      for (const [damage, chance] of expected)
        if (chance > 0) expect(actual.get(damage) ?? 0).toBeGreaterThan(0);
    }
    expect(eligible).toBeGreaterThan(30);
  });

  it("names the same reason as the engine when there is no shot", () => {
    const reasons = new Set(shots.map((shot) => oddsOf(shot).status));
    expect([...reasons].sort()).toEqual([
      "angle-blocked",
      "eligible",
      "out-of-range",
      "sight-blocked",
    ]);
  });

  it.each(RULESETS)(
    "takes the better of Aim & Fire and every Scan & Fire setting under %s",
    (_, rules) => {
      const ruled = createIntelBoard(arena, rules);
      for (const shot of shots.slice(0, 200)) {
        const input = { ...shot, board: ruled, weapon: rules.weapons[shot.weapon] };
        const best = bestShotOdds(input);
        const modes: readonly FireMode[] = [
          { fireMode: "aim" },
          // The engine refuses a Maximum Distance beyond the weapon's range.
          ...Array.from({ length: input.weapon.maxRange }, (_, index) => ({
            fireMode: "scan" as const,
            maxDistance: index + 1,
          })),
        ];
        const thresholds = modes.flatMap((mode) => {
          const odds = shotOdds(input, mode);
          return odds.status === "eligible" ? [odds.threshold] : [];
        });
        expect(best.status === "eligible" ? best.threshold : -1).toBe(Math.max(-1, ...thresholds));
      }
    },
  );

  it("treats an unknown facing as turned towards the target", () => {
    for (const heading of HEADINGS) {
      const base = {
        board,
        from: lane,
        to: { x: lane.x + 5, y: lane.y },
        posture: "upright",
        accuracy: 1,
        weapon: ORIGINAL_RULES.weapons.rifle,
      } as const;
      const known = shotOdds({ ...base, heading }, { fireMode: "aim" });
      const unknown = shotOdds({ ...base, heading: null }, { fireMode: "aim" });
      if (unknown.status !== "eligible") throw new Error("The lane must give a clear shot.");
      if (known.status === "eligible")
        expect(unknown.threshold).toBeGreaterThanOrEqual(known.threshold);
      if (heading === "E") expect(known).toEqual(unknown);
    }
  });
});

describe("the value of several shots", () => {
  const shot: Shot = {
    from: { x: 0, y: 0 },
    to: { x: 0, y: 0 },
    heading: "E",
    posture: "upright",
    accuracy: 2,
    weapon: "burst-gun",
    mode: { fireMode: "aim" },
    scanStrength: 0,
  };
  const placed: Shot = { ...shot, from: lane, to: { x: lane.x + 6, y: lane.y } };

  it("counts every combination of two shots", () => {
    const hp = 30;
    // Enumerate shot one × shot two through the engine: 256 hit rolls × 16 damage rolls each.
    const single: number[] = [];
    for (let hitRoll = 0; hitRoll < 256; hitRoll += 1)
      for (let damageRoll = 0; damageRoll < 16; damageRoll += 1) {
        const result = fire(placed, hitRoll, damageRoll);
        single.push(result.outcome === "hit" ? result.damage : 0);
      }
    const counts = new Map<number, number>();
    for (const damage of single) counts.set(damage, (counts.get(damage) ?? 0) + 1);
    let destroyed = 0;
    let damageSum = 0;
    for (const [first, firstCount] of counts)
      for (const [second, secondCount] of counts) {
        const weight = firstCount * secondCount;
        const dealt = Math.min(hp, first + second);
        damageSum += dealt * weight;
        if (dealt === hp) destroyed += weight;
      }
    const total = single.length ** 2;

    const value = shotValue({
      board,
      shooter: { at: placed.from, heading: placed.heading, accuracy: placed.accuracy },
      weapon: placed.weapon,
      target: { at: placed.to, posture: placed.posture, hp },
      shots: 2,
    });
    if (value.status !== "eligible") throw new Error("The lane must give a clear shot.");
    expect(value.outcomes).toHaveLength(2);
    expect(value.outcomes[1]!.destroyChance).toBeCloseTo(destroyed / total, 12);
    expect(value.outcomes[1]!.expectedDamage).toBeCloseTo(damageSum / total, 10);
    expect(floorEuclideanDistance(placed.from, placed.to)).toBe(6);
  });

  it("never loses ground with another shot, and never passes certainty", () => {
    const value = shotValue({
      board,
      shooter: { at: placed.from, heading: placed.heading, accuracy: placed.accuracy },
      weapon: placed.weapon,
      target: { at: placed.to, posture: placed.posture, hp: 120 },
      shots: 40,
    });
    if (value.status !== "eligible") throw new Error("The lane must give a clear shot.");
    value.outcomes.forEach((outcome, index) => {
      const before = value.outcomes[index - 1];
      expect(outcome.destroyChance).toBeGreaterThanOrEqual(before?.destroyChance ?? 0);
      expect(outcome.expectedDamage).toBeGreaterThanOrEqual(before?.expectedDamage ?? 0);
      expect(outcome.destroyChance).toBeLessThanOrEqual(1);
      expect(outcome.expectedDamage).toBeLessThanOrEqual(120);
    });
  });

  it("keeps a destroyed target destroyed", () => {
    const [, second] = damageAfterEachShot([new Map([[50, 1]]), new Map([[0, 1]])], 50);
    expect(second).toEqual({ destroyChance: 1, expectedDamage: 50, anyDamageChance: 1 });
  });
});
