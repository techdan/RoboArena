import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createReplayLog, serializeReplay } from "../../engine/replay";
import { loadArena } from "../../lib/arenas";
import { playMatch } from "./match";
import { runTrials } from "./pool";
import { measureTrials, prepareCase, situationCases } from "./situation";
import { duelSections, planDuels, situationReport } from "./situationReport";

const rifleRange = {
  name: "Rifle range",
  base: "original",
  map: { size: [20, 16], tiles: { "10,8": "low-wall" } },
  turnLengthSeconds: 4,
  trials: 300,
  teams: [
    {
      robots: [
        {
          id: "shooter",
          class: "rifle",
          at: [5, 8],
          heading: "E",
          orders: [[{ kind: "scan-and-fire", weapon: "rifle", maxDistance: 6, seconds: 4 }]],
        },
      ],
    },
    { robots: [{ id: "target", class: "rifle", at: [11, 8], heading: "W", hp: 1000 }] },
  ],
  vary: { "target.posture": ["upright", "ducking"] },
  expect: [
    // 208/256 and 144/256 in the hit table; stagger never applies, nobody shoots back.
    { metric: "shooter.hit-rate", min: 0.77, max: 0.86, when: { "target.posture": "upright" } },
    { metric: "shooter.hit-rate", min: 0.9, when: { "target.posture": "ducking" } },
  ],
};

describe("one-off situations", () => {
  it("measures a set-up shot and judges the expectations", { timeout: 30_000 }, async () => {
    const cases = situationCases(rifleRange, "range");
    expect(cases.map((entry) => entry.label)).toEqual([
      "target.posture upright",
      "target.posture ducking",
    ]);
    const results = await runTrials(
      cases.map((entry) => entry.situation),
      "s",
      { workers: 1 },
    );
    expect(measureTrials("shooter.hit-rate", results[1]!).mean).toBeCloseTo(144 / 256, 1);
    const { checks } = await situationReport(cases, results);
    expect(checks.map((check) => check.status)).toEqual(["pass", "fail"]);
  });

  it("gives a test dummy all the health it asks for", async () => {
    const [entry] = situationCases(rifleRange, "range");
    const { state } = await prepareCase(entry!.situation);
    const dummy = state.teams[1]!.robots[0]!;
    // The engine never lets hp exceed armor.
    expect([dummy.hp, dummy.definition.armor]).toEqual([1000, 1000]);
  });

  it("applies rule changes to one case only", { timeout: 30_000 }, async () => {
    const cases = situationCases(
      { ...rifleRange, vary: { "rules.weapons.rifle.damageRoll.base": [10, 100] }, expect: [] },
      "range",
    );
    const [weak, strong] = await runTrials(
      cases.map((entry) => ({ ...entry.situation, trials: 50 })),
      "s",
      { workers: 1 },
    );
    const damage = (trials: typeof weak): number =>
      measureTrials("target.damage-taken", trials!).mean;
    expect(damage(strong)).toBeGreaterThan(5 * damage(weak));
  });

  it("continues a recorded match from a chosen turn", { timeout: 30_000 }, async () => {
    const played = playMatch(
      {
        seed: "recorded",
        arena: "rubble-one",
        formation: "standard",
        turnLengthSeconds: 15,
        maxTurns: 2,
        explosives: true,
        teams: [
          { style: "hold", roster: ["rifle", "auto"], homeSlot: 0 },
          { style: "hold", roster: ["rifle", "auto"], homeSlot: 2 },
        ],
      },
      await loadArena("rubble-one"),
    );
    const replay = join(mkdtempSync(join(tmpdir(), "lab-")), "replay.json");
    writeFileSync(
      replay,
      serializeReplay(
        createReplayLog({
          initialState: played.initialState,
          turns: played.turns.map(({ seed, orders }) => ({ seed, orders })),
        }),
      ),
    );
    const [entry] = situationCases(
      {
        name: "what if",
        from: { replay, turn: 2 },
        teams: [{ style: "rush", robots: [{ id: "t1-r1", hp: 1 }] }, { style: "hold" }],
      },
      "from",
    );
    const { state } = await prepareCase(entry!.situation);
    expect(state.turnNumber).toBe(2);
    expect(state.teams[0]!.robots[0]!.hp).toBe(1);
    expect(state.teams[1]).toEqual(played.turns[0]!.after.teams[1]);
  });

  it("explains mistakes in the file", () => {
    const broken = (change: object) => () => situationCases({ ...rifleRange, ...change }, "file");
    expect(broken({ trails: 5 })).toThrow("trails");
    expect(broken({ map: undefined })).toThrow('either "map" or "from"');
    expect(broken({ vary: { "nobody.hp.x": [1] } })).toThrow('cannot find "nobody.hp.x"');
    expect(broken({ rules: { "weapons.rifle.speed": 1 } })).toThrow("no such rule");
    expect(broken({ teams: [{ robots: [{ id: "a" }] }] })).toThrow('needs "class" and "at"');
  });
});

describe("duels", () => {
  it("are even between equal robots", { timeout: 60_000 }, async () => {
    const duels = planDuels({
      classes: ["auto"],
      distances: [6],
      postures: ["upright"],
      covers: ["open"],
      scanMargin: 3,
      trials: 400,
    });
    const results = await runTrials(
      duels.map((duel) => duel.situation.situation),
      "s",
      { workers: 1 },
    );
    // Sides are swapped, so the corner that acts first cannot tilt the result.
    const [section] = duelSections(duels, results);
    const row = (section!.blocks[0] as { rows: readonly (readonly string[])[] }).rows[0]!;
    const [mean, margin] = row[2]!.split("% ±").map(Number) as [number, number];
    expect(Math.abs(mean - 50)).toBeLessThan(margin * 1.5);
  });
});
