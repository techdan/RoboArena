/** Runs experiment cells under one or more rulesets on the same seeds. */

import { execFileSync } from "node:child_process";
import type { Ruleset } from "../../engine/ruleset";
import {
  matchesPerBlock,
  planCell,
  type Cell,
  type PlannedMatch,
  type Sample,
} from "./experiments";
import { runJobs } from "./pool";
import { hashRules } from "./rulesFile";

/** Samples by cell id. */
export type Samples = ReadonlyMap<string, readonly Sample[]>;

/** Enough to repeat a run exactly. */
export interface Manifest {
  readonly commit: string;
  readonly uncommittedChanges: boolean;
  readonly seed: string;
  /** How much was played, in words. */
  readonly size: string;
  readonly rulesets: readonly { readonly name: string; readonly hash: string }[];
}

const git = (...args: readonly string[]): string => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

// Read when the run starts: the checkout may change before a long one ends.
const CHECKOUT = {
  commit: git("rev-parse", "--short", "HEAD").trim() || "unknown",
  uncommittedChanges: git("status", "--porcelain", "--", "src", "server").trim() !== "",
};

export const createManifest = (input: {
  readonly seed: string;
  readonly size: string;
  readonly rulesets: readonly Ruleset[];
}): Manifest => ({
  ...CHECKOUT,
  seed: input.seed,
  size: input.size,
  rulesets: input.rulesets.map((rules) => ({ name: rules.name, hash: hashRules(rules) })),
});

/** How many blocks a cell plays. Suites on all maps need fewer: they have 24 maps to learn from. */
export interface RunSize {
  readonly blocks: number;
  readonly mapBlocks: number;
}

export const playsAllMaps = (cell: Cell): boolean =>
  ["maps", "roster-maps", "team-maps"].includes(cell.suite);

const blocksOf = (cell: Cell, size: RunSize): number =>
  playsAllMaps(cell) ? size.mapBlocks : size.blocks;

export const describeSize = (cells: readonly Cell[], size: RunSize, rulesets = 1): string => {
  const parts = [
    ...(cells.every(playsAllMaps) ? [] : [`${size.blocks} blocks per cell`]),
    ...(cells.some(playsAllMaps) ? [`${size.mapBlocks} blocks per cell on each map`] : []),
  ];
  return `${countMatches(cells, size, rulesets).toLocaleString("en-US")} matches in ${parts.join(" and ")}`;
};

export const countMatches = (cells: readonly Cell[], size: RunSize, rulesets = 1): number =>
  rulesets * cells.reduce((sum, cell) => sum + matchesPerBlock(cell) * blocksOf(cell, size), 0);

/**
 * Plays every cell under every ruleset. `cells` holds one list per ruleset, so
 * that a variant with another standard roster plays its own; matches with the
 * same cell id share their seeds, which is what pairs the comparison.
 */
export const runCells = async (input: {
  readonly cells: readonly (readonly Cell[])[];
  readonly rulesets: readonly Ruleset[];
  readonly size: RunSize;
  readonly seed: string;
  readonly workers?: number;
  readonly onProgress?: (done: number, total: number) => void;
}): Promise<readonly Samples[]> => {
  const plan = input.cells.flatMap((cells, ruleset) =>
    cells.flatMap((cell) =>
      planCell(cell, blocksOf(cell, input.size), input.seed).map((match) => ({ ruleset, match })),
    ),
  );
  const records = await runJobs(
    plan.map(({ ruleset, match }) => ({ ruleset, spec: match.spec })),
    input.rulesets,
    {
      ...(input.workers === undefined ? {} : { workers: input.workers }),
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
    },
  );
  const results = input.rulesets.map(() => new Map<string, Sample[]>());
  plan.forEach(({ ruleset, match }, index) => {
    const samples = results[ruleset]!;
    const list = samples.get(match.cell.id) ?? [];
    samples.set(match.cell.id, list);
    list.push(toSample(match, records[index]!));
  });
  return results;
};

const toSample = (match: PlannedMatch, record: Sample["record"]): Sample => ({
  block: match.block,
  contenders: match.contenders,
  homeSlots: match.spec.teams.map((team) => team.homeSlot),
  record,
});
