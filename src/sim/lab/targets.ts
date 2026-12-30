/** Balance guardrails: ranges that metrics should stay in (docs/balance-lab.md). */

import { z } from "zod";
import { formatInterval, formatNumber, type Section } from "./document";
import type { Cell } from "./experiments";
import { measure, metricById, type Metric } from "./metrics";
import { allMapsId, poolAllMaps } from "./pooling";
import { readJson } from "./rulesFile";
import type { Samples } from "./run";
import type { Interval } from "./stats";

const targetSchema = z
  .strictObject({
    /** Cell id; `*` stands for any text, so `rosters/*-vs-standard/*` covers many. */
    cells: z.string(),
    metric: z.string(),
    min: z.number().optional(),
    max: z.number().optional(),
    why: z.string().optional(),
  })
  .refine((target) => target.min !== undefined || target.max !== undefined, "needs min or max");

export const targetsFileSchema = z.strictObject({ targets: z.array(targetSchema).min(1) });
export type Target = z.infer<typeof targetSchema>;

export type Status = "pass" | "fail" | "unclear";

/** Fails or passes only when the whole interval is on one side of the limits. */
export const judge = (
  value: Interval,
  target: { min?: number | undefined; max?: number | undefined },
): Status => {
  const min = target.min ?? Number.NEGATIVE_INFINITY;
  const max = target.max ?? Number.POSITIVE_INFINITY;
  const low = value.mean - value.margin;
  const high = value.mean + value.margin;
  if (high < min || low > max) return "fail";
  return low >= min && high <= max ? "pass" : "unclear";
};

export interface Verdict {
  readonly cell: string;
  readonly metric: Metric;
  readonly value: Interval;
  readonly target: Target;
  readonly status: Status;
}

/** `*` in a pattern stands for any text. */
export const matchesCell = (pattern: string, cell: Pick<Cell, "id">): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(cell.id);

/** The cells to play. A target for a class on all maps needs that class on each of them. */
export const cellsFor = (cells: readonly Cell[], targets: readonly Target[]): readonly Cell[] =>
  cells.filter((cell) =>
    [cell.id, allMapsId(cell)].some(
      (id) => id !== null && targets.some((target) => matchesCell(target.cells, { id })),
    ),
  );

export const loadTargets = (file: string): readonly Target[] => {
  const parsed = targetsFileSchema.safeParse(readJson(file));
  if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
  for (const target of parsed.data.targets) metricById(target.metric);
  return parsed.data.targets;
};

export const judgeTargets = (
  targets: readonly Target[],
  cells: readonly Cell[],
  samples: Samples,
): readonly Verdict[] => {
  const pooled = poolAllMaps({ cells, samples });
  const all = [...new Set([...cells, ...pooled.cells])];
  return targets.flatMap((target) => {
    const matching = all.filter((cell) => matchesCell(target.cells, cell));
    if (matching.length === 0) throw new Error(`No cell matches the target "${target.cells}".`);
    const metric = metricById(target.metric);
    return matching.map((cell) => {
      const value = measure(metric, pooled.samples.get(cell.id) ?? []);
      return { cell: cell.id, metric, value, target, status: judge(value, target) };
    });
  });
};

export const formatRange = (
  { min, max }: { min?: number | undefined; max?: number | undefined },
  unit: Metric["unit"],
): string =>
  min === undefined
    ? `at most ${formatNumber(max!, unit)}`
    : max === undefined
      ? `at least ${formatNumber(min, unit)}`
      : `${formatNumber(min, unit)} to ${formatNumber(max, unit)}`;

export const targetSection = (verdicts: readonly Verdict[]): Section => ({
  heading: "Balance targets",
  blocks: [
    {
      kind: "table",
      columns: ["Result", "Cell", "Metric", "Measured", "Target", "Why"],
      rows: verdicts.map(({ cell, metric, value, target, status }) => [
        status === "pass" ? "pass" : `**${status}**`,
        cell,
        metric.label,
        formatInterval(value, metric.unit),
        formatRange(target, metric.unit),
        target.why ?? "",
      ]),
    },
  ],
});
