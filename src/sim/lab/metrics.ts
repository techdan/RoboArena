/**
 * Balance-lab metrics (docs/balance-lab.md).
 *
 * Every metric is a ratio of two sums over matches: wins per match, hits per
 * shot, friendly damage per point of blast damage. One formula then gives the
 * estimate, its interval and the paired difference between two rulesets.
 */

import type { CoverClass, HomeSlot } from "../../engine/types";
import type { Sample } from "./experiments";
import { isBlastSource, parseShotKey, type MatchRecord, type ShotKey } from "./record";
import { tQuantile95, type Interval } from "./stats";

export type Unit = "share" | "turns" | "damage" | "count";

export interface Metric {
  readonly id: string;
  readonly label: string;
  readonly unit: Unit;
  /** Numerator and denominator from one match; null leaves the match out. */
  readonly of: (sample: Sample) => readonly [number, number] | null;
}

const sum = (values: Iterable<number>): number => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};

const damageWhere = (
  record: MatchRecord,
  side: "damage" | "friendlyDamage",
  keep: (source: string) => boolean,
): number =>
  sum(
    record.teams.flatMap((team) =>
      Object.entries(team[side]).flatMap(([source, amount]) => (keep(source) ? [amount] : [])),
    ),
  );

const all = (): boolean => true;

const perMatch = (value: number | null): readonly [number, number] | null =>
  value === null ? null : [value, 1];

/** What a contender scored: 1 for a win, 0.5 for a draw or a stopped match. */
export const contenderScore = (sample: Sample, contender: number): number => {
  const { winner } = sample.record;
  const share = sample.contenders.length === 2 ? 0.5 : 1 / sample.contenders.length;
  if (winner === null) return share;
  return sample.contenders[winner] === contender ? 1 : 0;
};

export const CORNERS = ["NW", "NE", "SE", "SW"] as const;

const cornerScore = (slot: HomeSlot): Metric => ({
  id: `corner:${CORNERS[slot]}`,
  label: `Win rate from ${CORNERS[slot]}`,
  unit: "share",
  of: (sample) => {
    const team = sample.homeSlots.indexOf(slot);
    return team === -1 ? null : perMatch(contenderScore(sample, sample.contenders[team]!));
  },
});

/** Hit rate over direct-fire shots that pass a filter. */
export const hitRate = (
  id: string,
  label: string,
  keep: (key: ShotKey) => boolean,
  value: "hits" | "damage" = "hits",
): Metric => ({
  id,
  label,
  unit: value === "hits" ? "share" : "damage",
  of: ({ record }) => {
    let shots = 0;
    let hits = 0;
    let damage = 0;
    for (const [key, tally] of Object.entries(record.shots)) {
      if (!keep(parseShotKey(key))) continue;
      shots += tally[0];
      hits += tally[1];
      damage += tally[2];
    }
    return shots === 0 ? null : [value === "hits" ? hits : damage, shots];
  },
});

export const METRICS: readonly Metric[] = [
  {
    id: "win",
    label: "Win rate of the first side",
    unit: "share",
    of: (sample) => perMatch(contenderScore(sample, 0)),
  },
  { id: "turns", label: "Turns to finish", unit: "turns", of: ({ record }) => [record.turns, 1] },
  {
    id: "first-contact",
    label: "Turn of first contact",
    unit: "turns",
    of: ({ record }) => perMatch(record.firstContactTurn),
  },
  {
    id: "first-kill",
    label: "Turn of first kill",
    unit: "turns",
    of: ({ record }) => perMatch(record.firstKillTurn),
  },
  {
    id: "undecided",
    label: "Drawn or stopped at the turn limit",
    unit: "share",
    of: ({ record }) => [record.winner === null ? 1 : 0, 1],
  },
  {
    id: "first-blood",
    label: "Side that kills first goes on to win",
    unit: "share",
    of: ({ record }) =>
      record.winner === null || record.firstLossTeam === null || record.teams.length !== 2
        ? null
        : [record.winner === record.firstLossTeam ? 0 : 1, 1],
  },
  {
    id: "survivors",
    label: "Robots the winner has left",
    unit: "count",
    of: ({ record }) =>
      record.winner === null ? null : [record.teams[record.winner]!.survivors, 1],
  },
  {
    id: "enemy-blast",
    label: "Blast damage to enemies per match",
    unit: "damage",
    of: ({ record }) => [damageWhere(record, "damage", isBlastSource), 1],
  },
  {
    id: "friendly-blast",
    label: "Blast damage to own side per match",
    unit: "damage",
    of: ({ record }) => [damageWhere(record, "friendlyDamage", isBlastSource), 1],
  },
  {
    id: "friendly-blast-share",
    label: "Share of blast damage that hits the thrower's side",
    unit: "share",
    of: ({ record }) => {
      const own = damageWhere(record, "friendlyDamage", isBlastSource);
      return [own, own + damageWhere(record, "damage", isBlastSource)];
    },
  },
  {
    id: "blast-share",
    label: "Share of enemy damage done by explosives",
    unit: "share",
    of: ({ record }) => [
      damageWhere(record, "damage", isBlastSource),
      damageWhere(record, "damage", all),
    ],
  },
  {
    id: "aim-share",
    label: "Share of direct-fire damage done by Aim & Fire",
    unit: "share",
    of: ({ record }) => [
      damageWhere(record, "damage", (source) => !isBlastSource(source) && source.endsWith("/aim")),
      damageWhere(record, "damage", (source) => !isBlastSource(source) && source !== "zap"),
    ],
  },
  {
    id: "enemy-in-view",
    label: "Turns planned with an enemy in view",
    unit: "share",
    of: ({ record }) =>
      record.plannedTurns === 0 ? null : [record.plannedTurnsWithEnemy, record.plannedTurns],
  },
  hitRate("hit:all", "Direct-fire hit rate", all),
  hitRate("hit:aim", "Hit rate, Aim & Fire", (key) => key.mode === "aim"),
  hitRate("hit:scan", "Hit rate, Scan & Fire", (key) => key.mode === "scan"),
  ...([0, 1, 2, 3] as const).map(cornerScore),
];

export const metricById = (id: string): Metric => {
  const metric = METRICS.find((candidate) => candidate.id === id);
  if (metric === undefined) {
    throw new Error(`Unknown metric "${id}". Metrics: ${METRICS.map((m) => m.id).join(", ")}.`);
  }
  return metric;
};

/** Per-cover, per-posture, per-distance and per-setting hit tables for reports. */
export const SHOT_TABLES: readonly {
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly keep: (key: ShotKey) => boolean }[];
}[] = [
  {
    title: "Cover of the target",
    rows: ([4, 3, 2, 1] as const satisfies readonly CoverClass[]).map((cover) => ({
      label: `Class ${cover}${cover === 4 ? " (exposed)" : cover === 1 ? " (best)" : ""}`,
      keep: (key) => key.cover === cover,
    })),
  },
  {
    title: "Posture of the target",
    rows: (["upright", "ducking", "crouching"] as const).map((posture) => ({
      label: posture,
      keep: (key) => key.posture === posture,
    })),
  },
  {
    title: "Distance to the target",
    rows: (["1-4", "5-8", "9-12", "13+"] as const).map((band) => ({
      label: `${band} tiles`,
      keep: (key) => key.distance === band,
    })),
  },
  {
    title: "Scan & Fire Maximum Distance setting",
    rows: (["1-4", "5-8", "9-12", "13+"] as const).map((band) => ({
      label: `set to ${band}`,
      keep: (key) => key.setting === band,
    })),
  },
];

interface Totals {
  readonly value: number;
  readonly n: number;
  readonly denominator: number;
  /** Per block: numerator minus value times denominator, over the total denominator. */
  readonly residuals: ReadonlyMap<number, number>;
}

const totals = (metric: Metric, samples: readonly Sample[]): Totals => {
  const blocks = new Map<number, [number, number]>();
  let n = 0;
  for (const sample of samples) {
    const pair = metric.of(sample);
    if (pair === null) continue;
    n += 1;
    const block = blocks.get(sample.block) ?? [0, 0];
    blocks.set(sample.block, [block[0] + pair[0], block[1] + pair[1]]);
  }
  const denominator = sum([...blocks.values()].map((block) => block[1]));
  const value = sum([...blocks.values()].map((block) => block[0])) / denominator;
  return {
    value,
    n,
    denominator,
    residuals: new Map(
      [...blocks].map(([block, [top, bottom]]) => [block, (top - value * bottom) / denominator]),
    ),
  };
};

const intervalFrom = (value: number, n: number, residuals: readonly number[]): Interval => {
  const k = residuals.length;
  if (k < 2 || !Number.isFinite(value)) {
    return { mean: value, margin: Number.POSITIVE_INFINITY, n };
  }
  const error = Math.sqrt((k / (k - 1)) * sum(residuals.map((residual) => residual ** 2)));
  return { mean: value, margin: tQuantile95(k - 1) * error, n };
};

export const measure = (metric: Metric, samples: readonly Sample[]): Interval => {
  const { value, n, residuals } = totals(metric, samples);
  return intervalFrom(value, n, [...residuals.values()]);
};

/** `after` minus `before`, pairing blocks that were played with the same seeds. */
export const measureChange = (
  metric: Metric,
  before: readonly Sample[],
  after: readonly Sample[],
): Interval => {
  const a = totals(metric, before);
  const b = totals(metric, after);
  const blocks = new Set([...a.residuals.keys(), ...b.residuals.keys()]);
  return intervalFrom(
    b.value - a.value,
    Math.min(a.n, b.n),
    [...blocks].map((block) => (b.residuals.get(block) ?? 0) - (a.residuals.get(block) ?? 0)),
  );
};
