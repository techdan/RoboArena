/** Runner, metrics, ruleset files, reports and targets of the balance lab. */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type { RobotClass } from "../../engine/types";
import { toHtml, toMarkdown, type ReportDocument } from "./document";
import { SUITE_NAMES, planCell, suiteCells, type Cell, type Sample } from "./experiments";
import { measure, measureChange, metricById } from "./metrics";
import type { MatchRecord } from "./record";
import {
  baselineSections,
  compareSamples,
  comparisonSections,
  singleMapSections,
  sweepSections,
} from "./reports";
import { changeRules, diffRules, hashRules, loadRules } from "./rulesFile";
import { createManifest, runCells, type Samples } from "./run";
import { cellsFor, judge, judgeTargets } from "./targets";

const DUO: readonly RobotClass[] = ["rifle", "auto"];
/** Small and quick; Rubble One is the smallest map. */
const smallCell = (id: string, first = "cover", second = "rush"): Cell => ({
  id: `styles/${id}`,
  suite: "styles",
  arena: "rubble-one",
  formation: "standard",
  turnLengthSeconds: 15,
  explosives: true,
  contenders: [
    { name: first, style: first, roster: DUO },
    { name: second, style: second, roster: DUO },
  ],
});

const record = (winner: number | null): MatchRecord => ({
  winner,
  capped: false,
  turns: 3,
  firstContactTurn: 1,
  firstShotTurn: 1,
  firstKillTurn: 2,
  firstLossTeam: winner === 0 ? 1 : 0,
  teams: [0, 1].map(() => ({
    damage: {},
    friendlyDamage: {},
    kills: {},
    teamKills: 0,
    survivors: 1,
    armorLeft: 0.5,
  })),
  shots: {},
  shotsAtNothing: 0,
  deaths: [],
  plannedTurns: 0,
  plannedTurnsWithEnemy: 0,
});

const sample = (block: number, winner: number | null, contenders = [0, 1]): Sample => ({
  block,
  contenders,
  homeSlots: [0, 2],
  record: record(winner),
});

describe("experiment plan", () => {
  it("seats two sides in every pair of corners and alternates the Team order", () => {
    const plan = planCell(smallCell("plan"), 2, "s");
    expect(plan).toHaveLength(24);
    const seat = (contender: number, slot: number): number =>
      plan.filter(
        (match) => match.spec.teams[match.contenders.indexOf(contender)]!.homeSlot === slot,
      ).length;
    for (const contender of [0, 1])
      for (const slot of [0, 1, 2, 3]) expect(seat(contender, slot)).toBe(6);
    expect(plan.filter((match) => match.contenders[0] === 0)).toHaveLength(12);
    expect(new Set(plan.map((match) => match.spec.seed)).size).toBe(24);
  });

  it("gives four Teams each corner equally often", () => {
    const [cell] = suiteCells("four-player");
    const plan = planCell(cell!, 2, "s");
    for (const match of plan)
      expect(new Set(match.spec.teams.map((team) => team.homeSlot)).size).toBe(4);
  });

  it("names every cell once", () => {
    const ids = SUITE_NAMES.flatMap((suite) => suiteCells(suite)).map((cell) => cell.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("runner", () => {
  it("gives the same results on one process and on several", { timeout: 60_000 }, async () => {
    // A worker gets a copy of the rules, so nothing may depend on which object
    // they are. The marker rule is one that depended on it.
    const roster: readonly RobotClass[] = ["rifle", "burst", "auto"];
    const small = smallCell("parallel", "hold", "hold");
    const cell = { ...small, contenders: small.contenders.map((side) => ({ ...side, roster })) };
    const markers = changeRules(ORIGINAL_RULES, "markers", { "lastKnown.deathsNeedWitness": true });
    const run = async (workers: number): Promise<readonly string[]> => {
      const results = await runCells({
        cells: [[cell], [cell]],
        rulesets: [ORIGINAL_RULES, markers],
        size: { blocks: 3, mapBlocks: 3 },
        seed: "s",
        workers,
      });
      return results.map((samples) => JSON.stringify([...samples]));
    };
    const [original, changed] = await run(1);
    expect(original).not.toBe(changed);
    expect(await run(3)).toEqual([original, changed]);
  });

  it(
    "finds no difference between identical rules and a clear one when a gun is broken",
    {
      timeout: 60_000,
    },
    async () => {
      const cell: Cell = {
        ...smallCell("broken-gun", "cover", "cover"),
        contenders: [
          { name: "autos", style: "cover", roster: ["auto", "auto"] },
          { name: "rifles", style: "cover", roster: ["rifle", "rifle"] },
        ],
      };
      const broken = changeRules(ORIGINAL_RULES, "broken", {
        "weapons.auto-rifle.damageRoll.base": 0,
        "weapons.auto-rifle.damageRoll.mask": 1,
      });
      const [a, same, b] = await runCells({
        cells: [[cell], [cell], [cell]],
        rulesets: [ORIGINAL_RULES, { ...ORIGINAL_RULES, name: "copy" }, broken],
        size: { blocks: 4, mapBlocks: 4 },
        seed: "s",
        workers: 1,
      });
      const nothing = compareSamples([cell], a!, same!);
      expect(nothing.every(({ change }) => change.mean === 0)).toBe(true);
      const win = compareSamples([cell], a!, b!).find(({ metric }) => metric.id === "win")!;
      expect(win.change.mean).toBeLessThan(-0.2);
      expect(win.adjusted).toBeLessThan(0.05);
    },
  );
});

describe("metrics", () => {
  it("credits the right contender when the Teams enter in reverse order", () => {
    const win = metricById("win");
    expect(measure(win, [sample(0, 0), sample(1, 0)]).mean).toBe(1);
    expect(measure(win, [sample(0, 0, [1, 0]), sample(1, 0, [1, 0])]).mean).toBe(0);
    expect(measure(win, [sample(0, null), sample(1, null)]).mean).toBe(0.5);
  });

  it("covers the true rate about 95% of the time when blocks share a bias", () => {
    let state = 1;
    const next = (): number => {
      state = (state * 48271) % 2147483647;
      return state / 2147483647;
    };
    let covered = 0;
    for (let run = 0; run < 600; run += 1) {
      const samples = Array.from({ length: 20 }, (_, block) => {
        const rate = 0.5 + (next() - 0.5) * 0.4;
        return Array.from({ length: 12 }, () => sample(block, next() < rate ? 0 : 1));
      }).flat();
      const value = measure(metricById("win"), samples);
      if (Math.abs(value.mean - 0.5) <= value.margin) covered += 1;
    }
    expect(covered / 600).toBeGreaterThan(0.92);
    expect(covered / 600).toBeLessThan(0.98);
  });

  it("removes shared luck from a paired comparison", () => {
    const before = Array.from({ length: 40 }, (_, block) => sample(block, block % 2));
    const after = before.map((entry, index) => (index === 1 ? sample(1, 0) : entry));
    const change = measureChange(metricById("win"), before, after);
    expect(change.mean).toBeCloseTo(1 / 40);
    expect(change.margin).toBeLessThan(measure(metricById("win"), before).margin / 2);
  });
});

describe("ruleset files", () => {
  const change = (changes: Record<string, unknown>) => () =>
    changeRules(ORIGINAL_RULES, "x", changes);

  it("changes only what is named and leaves the original alone", () => {
    const before = hashRules(ORIGINAL_RULES);
    const rules = changeRules(ORIGINAL_RULES, "x", {
      "weapons.rifle.damageRoll.base": 12,
      "directFire.hitThresholds.0": 8,
    });
    expect(diffRules(ORIGINAL_RULES, rules).map(({ path }) => path)).toEqual([
      "weapons.rifle.damageRoll.base",
      "directFire.hitThresholds",
    ]);
    expect(hashRules(ORIGINAL_RULES)).toBe(before);
    expect(hashRules(rules)).not.toBe(before);
    expect(hashRules({ ...rules, name: "other name" })).toBe(hashRules(rules));
  });

  it("refuses numbers the engine would misread", () => {
    expect(change({ "weapons.rifle.damage": 12 })).toThrow("no such rule");
    expect(change({ "weapon.rifle.damageRoll.base": 12 })).toThrow(
      "did you mean weapons.rifle.damageRoll.base",
    );
    expect(change({ "weapons.rifle.firingIntervalTicks": 12 })).toThrow("multiple of 5");
    expect(change({ "weapons.rifle.damageRoll.mask": 8 })).toThrow("power of two");
    expect(change({ "weapons.rifle.damageRoll.base": 1.5 })).toThrow("whole number");
    expect(change({ "cover.open.upright": 5 })).toThrow("cover class");
    expect(change({ "directFire.hitThresholds": [1, 2] })).toThrow("expects 20 entries");
    expect(change({ "weapons.missile-launcher.blast.radius": 1 })).toThrow("one damage roll per");
    expect(change({ "movement.singleTicks": 10 })).toThrow("singleSwitchTicks");
    expect(change({ "formations.standard.rosters.melee": ["tank"] })).toThrow("unknown class");
  });

  it("reports every problem at once and rejects unknown keys", () => {
    expect(change({ a: 1, b: 2 })).toThrow(/a: no such rule[\s\S]*b: no such rule/);
    const file = join(mkdtempSync(join(tmpdir(), "lab-")), "rules.json");
    writeFileSync(file, JSON.stringify({ name: "x", change: {} }));
    expect(() => loadRules(file)).toThrow("change");
  });
});

describe("reports and targets", () => {
  const cells = suiteCells("styles");
  const samples: Samples = new Map(
    cells.map((cell) => [
      cell.id,
      Array.from({ length: 24 }, (_, index) => sample(index >> 1, index % 3 === 0 ? 1 : 0)),
    ]),
  );
  const report = (sections: ReportDocument["sections"]): ReportDocument => ({
    title: "A <b>title</b>",
    intro: [],
    manifest: createManifest({ seed: "s", size: "1 match", rulesets: [ORIGINAL_RULES] }),
    sections,
  });

  it("renders Markdown and HTML with the same numbers and escaped text", () => {
    const document = report(baselineSections(cells, samples, null));
    const markdown = toMarkdown(document);
    const html = toHtml(document);
    for (const output of [markdown, html]) expect(output).toContain("66.7%");
    expect(html).toContain("A &lt;b&gt;title&lt;/b&gt;");
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("says so when a ruleset changes nothing", () => {
    const text = toMarkdown(
      report(
        comparisonSections(
          [ORIGINAL_RULES, ORIGINAL_RULES],
          undefined,
          compareSamples(cells, samples, samples),
        ),
      ),
    );
    expect(text).toContain("both rulesets hold the same numbers");
    expect(text).toContain("None.");
  });

  it("puts tried rules side by side and names the one nearest the target", () => {
    const always = (winner: number): Samples =>
      new Map(
        cells.map((cell) => [
          cell.id,
          Array.from({ length: 24 }, (_, i) => sample(i >> 1, winner)),
        ]),
      );
    const text = toMarkdown(
      report(
        sweepSections({
          metrics: [metricById("win"), metricById("turns")],
          cells,
          points: [
            { value: "a", samples: always(1) },
            { value: "b", samples },
          ],
          target: null,
        }).concat(
          sweepSections({
            metrics: [metricById("win")],
            cells,
            points: [
              { value: "a", samples: always(1) },
              { value: "b", samples },
            ],
            target: 0.5,
          }),
        ),
      ),
    );
    expect(text).toContain("| Cell | a | b |");
    expect(text).toMatch(/hold-vs-cover \| 0\.0% ±\S+ \| 66\.7%/);
    expect(text).toContain("over all cells: **b**, 16.7% away");
  });

  it("pools maps by style so that one map cannot pass for a rule", () => {
    const mapCells = suiteCells("maps");
    const mapSamples: Samples = new Map(
      // The NW Team wins on Rubble One only; every other map is even.
      mapCells.map((cell) => [
        cell.id,
        Array.from({ length: 24 }, (_, index) =>
          sample(index >> 1, cell.arena === "rubble-one" || index % 2 === 0 ? 0 : 1),
        ),
      ]),
    );
    const text = toMarkdown(report(baselineSections(mapCells, mapSamples, null)));
    expect(text).toMatch(/rubble-one \| 100\.0% \S+ †/);
    expect(text).toMatch(/\| rush \| 52\.1% ±\S+ \|/);
  });

  it("shows a class that is too strong on one map only", () => {
    const own = suiteCells("roster-maps");
    expect(own).toHaveLength(24 * 4 * 3);
    const won: Samples = new Map(
      own.map((cell) => [
        cell.id,
        Array.from({ length: 24 }, (_, index) =>
          sample(
            index >> 1,
            index % 2 === 0 || (cell.arena === "suburb-four" && cell.id.includes("/missile/"))
              ? 0
              : 1,
          ),
        ),
      ]),
    );
    const text = toMarkdown(report(baselineSections(own, won, null)));
    expect(text).toContain("|  | rifle | burst | auto | missile |");
    expect(text).toMatch(/\| hold \| 50\.0% \S+ \| 50\.0% \S+ \| 50\.0% \S+ \| 52\.1% \S+ \|/);
    expect(text).toMatch(/\| suburb-four \| 50\.0% .* \| 100\.0% \S+ † \|/);
    expect(text).toContain("| Class and map | 1 of 96 |");
    expect(text).toContain("| Class and map in one style | 3 of 288 |");
    expect(text).toMatch(/class and map: suburb-four\/missile 100\.0% \S+\./);

    const target = { cells: "all-maps/missile/*", metric: "win", min: 0.45, max: 0.55 };
    expect(cellsFor(own, [target])).toHaveLength(24 * 3);
    const verdicts = judgeTargets([target], own, won);
    expect(verdicts.map(({ cell }) => cell)).toEqual([
      "all-maps/missile/rush",
      "all-maps/missile/hold",
      "all-maps/missile/cover",
    ]);
    // Whole maps are the evidence: 23 even ones and one lost to a single class.
    expect(verdicts[0]!.value).toMatchObject({ mean: expect.closeTo(12.5 / 24), n: 24 * 24 });
    expect(verdicts[0]!.value.margin).toBeCloseTo((2.069 * 0.5) / 24, 3);
    const single = report(singleMapSections(own, [{ value: "x", samples: won }]));
    expect(toMarkdown(single)).toMatch(/\*\*x\*\*, class and map: suburb-four\/missile 100/);
    expect(singleMapSections(suiteCells("rosters"), [])).toEqual([]);
    const changes = compareSamples(own, won, won, ["win"]);
    expect(changes.map(({ cell }) => cell.id)).toHaveLength(4 * 3);
  });

  it("pools match length with three and four teams over all maps", () => {
    const own = suiteCells("team-maps");
    expect(own).toHaveLength(24 * 2 * 3);
    // One map of 24 always ends without a winner.
    const played: Samples = new Map(
      own.map((cell) => [
        cell.id,
        Array.from({ length: 8 }, (_, index) =>
          sample(index >> 2, cell.arena === "suburb-one" ? null : 0),
        ),
      ]),
    );
    const undecided = compareSamples(own, played, played, ["undecided"]);
    expect(undecided.map(({ cell }) => cell.id)).toEqual(
      ["3-teams", "4-teams"].flatMap((teams) =>
        ["rush", "hold", "cover"].map((style) => `all-maps/${teams}/${style}`),
      ),
    );
    for (const { before } of undecided) expect(before.mean).toBeCloseTo(1 / 24);
    expect(toMarkdown(report(baselineSections(own, played, null)))).toContain(
      "|  | 3-teams/rush | 3-teams/hold | 3-teams/cover | 4-teams/rush |",
    );
  });

  it("passes or fails a target only when the whole interval agrees", () => {
    const value = (mean: number, margin: number) => ({ mean, margin, n: 100 });
    expect(judge(value(0.5, 0.02), { min: 0.45, max: 0.55 })).toBe("pass");
    expect(judge(value(0.54, 0.02), { min: 0.45, max: 0.55 })).toBe("unclear");
    expect(judge(value(0.6, 0.02), { min: 0.45, max: 0.55 })).toBe("fail");
    const verdicts = judgeTargets(
      [{ cells: "styles/*-vs-novice", metric: "win", min: 0.9 }],
      cells,
      samples,
    );
    expect(verdicts.map(({ status }) => status)).toEqual(["fail", "fail", "fail"]);
    expect(() => judgeTargets([{ cells: "nope", metric: "win", min: 0 }], cells, samples)).toThrow(
      "No cell matches",
    );
  });
});
