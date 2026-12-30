/** Joins results of several cells, such as one match-up on all 24 maps (docs/balance-lab.md). */

import type { Cell, Sample } from "./experiments";
import { measure, metricById } from "./metrics";
import type { Samples } from "./run";
import type { Interval } from "./stats";

export interface Results {
  readonly cells: readonly Cell[];
  readonly samples: Samples;
}

/** Joins the samples of cells that share a name, one cell per name. */
export const poolCells = (
  { cells, samples }: Results,
  nameOf: (cell: Cell) => string,
  /** Keeps apart what should count as separate evidence. */
  blockOf: (cellIndex: number, block: number) => number,
): Results => {
  const groups = new Map<string, Cell[]>();
  for (const cell of cells) groups.set(nameOf(cell), [...(groups.get(nameOf(cell)) ?? []), cell]);
  return {
    cells: [...groups].map(([id, group]) => ({ ...group[0]!, id })),
    samples: new Map(
      [...groups].map(([id, group]) => [
        id,
        group.flatMap((cell, index) =>
          (samples.get(cell.id) ?? []).map((sample): Sample => ({
            ...sample,
            block: blockOf(index, sample.block),
          })),
        ),
      ]),
    ),
  };
};

const isClassCell = (cell: Cell): boolean => cell.suite === "roster-maps";
const className = (cell: Cell): string => cell.contenders[0]!.name;

/** The name under which reports and targets find a match-up on all maps together. */
export const allMapsId = (cell: Cell): string | null => {
  const { style } = cell.contenders[0]!;
  if (isClassCell(cell)) return `all-maps/${className(cell)}/${style}`;
  return cell.suite === "team-maps" ? `all-maps/${cell.contenders.length}-teams/${style}` : null;
};

/**
 * Puts one cell for each match-up in place of its 24 maps. Whole maps are
 * then the evidence: an interval says what to expect of maps like these, however
 * many matches each of them saw.
 */
export const poolAllMaps = ({ cells, samples }: Results): Results => {
  const others = cells.filter((cell) => allMapsId(cell) === null);
  const pooled = poolCells(
    { cells: cells.filter((cell) => allMapsId(cell) !== null), samples },
    (cell) => allMapsId(cell)!,
    (map) => map,
  );
  return {
    cells: [...pooled.cells, ...others],
    samples: new Map([...samples, ...pooled.samples]),
  };
};

/** One class on one map should win between these shares. */
export const MAP_LIMITS = { min: 0.35, max: 0.65 } as const;

export interface MapResult {
  /** `suburb-four/missile`, or with its style `suburb-four/missile/rush`. */
  readonly name: string;
  readonly rate: Interval;
}

/** Win rates of every class on every map, all styles together or each on its own. */
export const mapResults = ({ cells, samples }: Results, byStyle: boolean): readonly MapResult[] => {
  const own = poolCells(
    { cells: cells.filter(isClassCell), samples },
    (cell) =>
      [cell.arena, className(cell), ...(byStyle ? [cell.contenders[0]!.style] : [])].join("/"),
    (style, block) => block * 100 + style,
  );
  return own.cells.map(({ id }) => ({
    name: id,
    rate: measure(metricById("win"), own.samples.get(id) ?? []),
  }));
};

/** Those outside the limits, most lopsided first. */
export const lopsided = (results: readonly MapResult[]): readonly MapResult[] =>
  results
    .filter(({ rate }) => rate.mean < MAP_LIMITS.min || rate.mean > MAP_LIMITS.max)
    .sort((a, b) => Math.abs(b.rate.mean - 0.5) - Math.abs(a.rate.mean - 0.5));
