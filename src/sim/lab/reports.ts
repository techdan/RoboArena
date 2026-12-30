/** Turns samples into the baseline, comparison and sweep reports (docs/balance-lab.md). */

import type { Ruleset } from "../../engine/ruleset";
import type { Arena } from "../../engine/types";
import { formatChange, formatInterval, formatNumber, type Block, type Section } from "./document";
import { SUITES, SUITE_NAMES, isCompetent, type Cell, type Sample } from "./experiments";
import {
  CORNERS,
  METRICS,
  SHOT_TABLES,
  hitRate,
  measure,
  measureChange,
  metricById,
  type Metric,
} from "./metrics";
import { MAP_LIMITS, lopsided, mapResults, poolAllMaps, poolCells, type Results } from "./pooling";
import { diffRules } from "./rulesFile";
import type { Samples } from "./run";
import {
  bradleyTerry,
  equilibriumMix,
  holm,
  matchesPerArm,
  mean,
  median,
  pValue,
  type Interval,
} from "./stats";

const cellId = (cell: Cell): string => cell.id;

const samplesOf = (samples: Samples, cell: Cell): readonly Sample[] => samples.get(cell.id) ?? [];

const table = (
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): Extract<Block, { kind: "table" }> => ({ kind: "table", columns, rows });

const text = (value: string): Block => ({ kind: "text", text: value });

const EVEN = { value: 0.5, label: "even" } as const;

/** Rows are metrics, columns are cells. */
const metricTable = (
  ids: readonly string[],
  cells: readonly Cell[],
  samples: Samples,
  name: (cell: Cell) => string,
): Block =>
  table(
    ["", ...cells.map(name)],
    ids.map((id) => {
      const metric = metricById(id);
      return [
        metric.label,
        ...cells.map((cell) =>
          formatInterval(measure(metric, samplesOf(samples, cell)), metric.unit),
        ),
      ];
    }),
  );

const cellName = (cell: Cell): string => cell.id.slice(cell.suite.length + 1);

const damageTable = (samples: readonly Sample[]): Block => {
  const totals = new Map<string, { enemy: number; own: number; kills: number }>();
  for (const { record } of samples)
    for (const team of record.teams) {
      const at = (source: string) => {
        const entry = totals.get(source) ?? { enemy: 0, own: 0, kills: 0 };
        totals.set(source, entry);
        return entry;
      };
      for (const [source, amount] of Object.entries(team.damage)) at(source).enemy += amount;
      for (const [source, amount] of Object.entries(team.friendlyDamage)) at(source).own += amount;
      for (const [source, count] of Object.entries(team.kills)) at(source).kills += count;
    }
  const n = samples.length;
  const allDamage = [...totals.values()].reduce((sum, entry) => sum + entry.enemy, 0);
  return table(
    ["Weapon and mode", "Damage to enemies", "Share", "Damage to own side", "Kills"],
    [...totals]
      .sort((a, b) => b[1].enemy - a[1].enemy)
      .map(([source, entry]) => [
        source.replace("/", ", "),
        (entry.enemy / n).toFixed(0),
        formatNumber(entry.enemy / allDamage, "share"),
        (entry.own / n).toFixed(1),
        (entry.kills / n).toFixed(2),
      ]),
  );
};

const shotTables = (samples: readonly Sample[]): readonly Block[] =>
  SHOT_TABLES.map(({ title, rows }) =>
    table(
      [title, "Shots per match", "Hit rate", "Damage per shot"],
      rows.map(({ label, keep }) => {
        let shots = 0;
        for (const sample of samples) {
          const tally = hitRate("", "", keep).of(sample);
          shots += tally?.[1] ?? 0;
        }
        return [
          label,
          (shots / samples.length).toFixed(1),
          formatInterval(measure(hitRate("", "", keep), samples), "share"),
          formatInterval(measure(hitRate("", "", keep, "damage"), samples), "damage"),
        ];
      }),
    ),
  );

/**
 * Whether every competent style shows the same side ahead. `significant` uses
 * p-values already adjusted for all the comparisons in the table.
 */
const verdict = (
  results: readonly { readonly value: Interval; readonly adjusted: number }[],
): string => {
  const above = results.filter(({ value }) => value.mean > 0.5);
  const oneSided = above.length === results.length || above.length === 0;
  if (!oneSided) return "styles disagree";
  if (results.every(({ adjusted }) => adjusted < 0.05)) {
    return above.length > 0 ? "**stronger in every style**" : "**weaker in every style**";
  }
  return "leaning, not proven";
};

const cornerTable = (
  cells: readonly Cell[],
  samples: Samples,
  even: number,
  name: (cell: Cell) => string,
): Block => {
  const rates = cells.map((cell) =>
    CORNERS.map((corner) => measure(metricById(`corner:${corner}`), samplesOf(samples, cell))),
  );
  const adjusted = holm(rates.flat().map((rate) => pValue(rate, even)));
  return table(
    ["", ...CORNERS],
    cells.map((cell, row) => [
      name(cell),
      ...rates[row]!.map(
        (rate, column) =>
          formatInterval(rate, "share") + (adjusted[row * 4 + column]! < 0.05 ? " †" : ""),
      ),
    ]),
  );
};

const DAGGER =
  "† marks a rate that differs from even after correcting for every rate in the table.";

const LENGTH_METRICS = [
  "turns",
  "first-contact",
  "first-kill",
  "undecided",
  "first-blood",
  "survivors",
];
const FIRE_METRICS = [
  "enemy-in-view",
  "hit:all",
  "hit:aim",
  "hit:scan",
  "aim-share",
  "blast-share",
  "enemy-blast",
  "friendly-blast",
  "friendly-blast-share",
];

const mirrorSection = (cells: readonly Cell[], samples: Samples, arena: Arena | null): Section => {
  const all = cells.flatMap((cell) => samplesOf(samples, cell));
  const medians = cells
    .map(
      (cell) => `${cellName(cell)} ${median(samplesOf(samples, cell).map((s) => s.record.turns))}`,
    )
    .join(", ");
  return {
    heading: SUITES.mirror,
    blocks: [
      metricTable([...LENGTH_METRICS, ...FIRE_METRICS], cells, samples, cellName),
      text(`Median turns to finish: ${medians}.`),
      text("Damage and kills per match, all styles together:"),
      damageTable(all),
      text("Direct-fire shots at an enemy robot, all styles together:"),
      ...shotTables(all),
      text("Win rate by home corner:"),
      cornerTable(cells, samples, 0.5, cellName),
      text(DAGGER),
      ...(arena === null
        ? []
        : [
            {
              kind: "heatmap" as const,
              title: "Where robots are destroyed",
              arena,
              points: all.flatMap((sample) => sample.record.deaths),
            },
          ]),
    ],
  };
};

const stylesSection = (cells: readonly Cell[], samples: Samples): Section => {
  const names = [...new Set(cells.flatMap((cell) => cell.contenders.map((c) => c.name)))];
  const n = names.length;
  const points = Array.from({ length: n }, () => Array<number>(n).fill(0));
  const rates = Array.from({ length: n }, () => Array<number>(n).fill(0.5));
  const labels = Array.from({ length: n }, () => Array<string>(n).fill("–"));
  for (const cell of cells) {
    const [i, j] = cell.contenders.map((contender) => names.indexOf(contender.name)) as [
      number,
      number,
    ];
    const list = samplesOf(samples, cell);
    const value = measure(metricById("win"), list);
    points[i]![j] = value.mean * list.length;
    points[j]![i] = (1 - value.mean) * list.length;
    rates[i]![j] = value.mean;
    rates[j]![i] = 1 - value.mean;
    labels[i]![j] = formatInterval(value, "share");
    labels[j]![i] = formatInterval({ ...value, mean: 1 - value.mean }, "share");
  }
  const elo = bradleyTerry(points);
  const mix = equilibriumMix(rates);
  const order = names.map((_, index) => index).sort((a, b) => elo[b]! - elo[a]!);
  return {
    heading: SUITES.styles,
    blocks: [
      table(
        ["Win rate of row against column", ...order.map((i) => names[i]!), "Elo", "Ideal mix"],
        order.map((i) => [
          names[i]!,
          ...order.map((j) => labels[i]![j]!),
          elo[i]!.toFixed(0),
          formatNumber(mix[i]!, "share"),
        ]),
      ),
      text(
        "Elo is relative to the average style. The ideal mix is how often an unbeatable player would pick each style; one style near 100% means there is a single best way to play.",
      ),
    ],
  };
};

const rostersSection = (cells: readonly Cell[], samples: Samples): Section => {
  const pairs = new Map<string, Cell[]>();
  for (const cell of cells) {
    const key = cellName(cell).split("/")[0]!;
    pairs.set(key, [...(pairs.get(key) ?? []), cell]);
  }
  const win = metricById("win");
  const values = new Map(cells.map((cell) => [cell.id, measure(win, samplesOf(samples, cell))]));
  const adjusted = holm(cells.map((cell) => pValue(values.get(cell.id)!, 0.5)));
  const result = (cell: Cell) => ({
    value: values.get(cell.id)!,
    adjusted: adjusted[cells.indexOf(cell)]!,
  });
  const styles = [...new Set(cells.map((cell) => cell.contenders[0]!.style))];
  return {
    heading: SUITES.rosters,
    blocks: [
      table(
        ["First roster's win rate", ...styles, "All styles"],
        [...pairs].map(([key, group]) => [
          key.replace("-vs-", " vs "),
          ...styles.map((style) => {
            const cell = group.find((candidate) => candidate.contenders[0]!.style === style);
            return cell ? formatInterval(values.get(cell.id)!, "share") : "–";
          }),
          verdict(group.filter((cell) => isCompetent(cell.contenders[0]!.style)).map(result)),
        ]),
      ),
      {
        kind: "intervals",
        title: "First roster's win rate, by style",
        unit: "share",
        reference: EVEN,
        tabled: true,
        rows: cells.map((cell) => ({
          label: cellName(cell).replace("-vs-", " vs ").replace("/", ", "),
          value: values.get(cell.id)!,
        })),
      },
    ],
  };
};

/** Cells whose first side has something the second side lacks. */
const advantageSection = (
  heading: string,
  column: string,
  label: (cell: Cell) => string,
  cells: readonly Cell[],
  samples: Samples,
): Section => {
  const win = metricById("win");
  const values = cells.map((cell) => measure(win, samplesOf(samples, cell)));
  const adjusted = holm(values.map((value) => pValue(value, 0.5)));
  return {
    heading,
    blocks: [
      table(
        [column, "Win rate", "Reading"],
        cells.map((cell, index) => [
          label(cell),
          formatInterval(values[index]!, "share"),
          adjusted[index]! >= 0.05
            ? "no clear effect"
            : values[index]!.mean > 0.5
              ? "**helps**"
              : "**hurts**",
        ]),
      ),
      {
        kind: "intervals",
        title: `${heading}: win rate`,
        unit: "share",
        reference: EVEN,
        tabled: true,
        rows: cells.map((cell, index) => ({
          label: label(cell),
          value: values[index]!,
        })),
      },
    ],
  };
};

/** Win rate of each class, one row per group of cells. */
const classTable = (
  cells: readonly Cell[],
  samples: Samples,
  rowOf: (cell: Cell) => string,
  blockOf: (cellIndex: number, block: number) => number,
): Block => {
  const classOf = (cell: Cell): string => cell.contenders[0]!.name;
  const classes = [...new Set(cells.map(classOf))];
  const rows = [...new Set(cells.map(rowOf))];
  const pooled = poolCells(
    { cells, samples },
    (cell) => `${rowOf(cell)}/${classOf(cell)}`,
    blockOf,
  );
  const rates = rows.map((row) =>
    classes.map((name) => measure(metricById("win"), pooled.samples.get(`${row}/${name}`) ?? [])),
  );
  const adjusted = holm(rates.flat().map((rate) => pValue(rate, 0.5)));
  return table(
    ["", ...classes],
    rows.map((row, index) => [
      row,
      ...rates[index]!.map(
        (rate, column) =>
          formatInterval(rate, "share") +
          (adjusted[index * classes.length + column]! < 0.05 ? " †" : ""),
      ),
    ]),
  );
};

/** What an average over all maps hides, one column per ruleset. */
const lopsidedBlocks = (
  points: readonly { readonly value: string; readonly results: Results }[],
): readonly Block[] => {
  const limits = `${formatNumber(MAP_LIMITS.min, "share")} to ${formatNumber(MAP_LIMITS.max, "share")}`;
  const columns = points.map(({ results }) => {
    const both = [false, true].map((byStyle) => mapResults(results, byStyle));
    const [together, single] = both.map((all) => {
      const outside = lopsided(all);
      return { count: `${outside.length} of ${all.length}`, outside };
    });
    const names = ({ outside }: NonNullable<typeof together>): string =>
      outside.length === 0
        ? "none"
        : outside.map(({ name, rate }) => `${name} ${formatInterval(rate, "share")}`).join(", ");
    return { together: together!, single: single!, names };
  });
  return [
    text(`Classes that win less or more than ${limits} on one map:`),
    table(
      ["", ...points.map(({ value }) => value)],
      [
        ["Class and map", ...columns.map(({ together }) => together.count)],
        ["Class and map in one style", ...columns.map(({ single }) => single.count)],
      ],
    ),
    ...points.flatMap(({ value }, index): readonly Block[] => {
      const { together, single, names } = columns[index]!;
      return [
        text(`**${value}**, class and map: ${names(together)}.`),
        text(`**${value}**, in one style: ${names(single)}.`),
      ];
    }),
  ];
};

/** Empty unless the classes were played on all maps. */
export const singleMapSections = (
  cells: readonly Cell[],
  points: readonly SweepPoint[],
): readonly Section[] =>
  cells.some((cell) => cell.suite === "roster-maps")
    ? [
        {
          heading: "Single maps",
          blocks: lopsidedBlocks(
            points.map(({ value, samples }) => ({ value, results: { cells, samples } })),
          ),
        },
      ]
    : [];

const rosterMapsSection = (cells: readonly Cell[], samples: Samples): Section => ({
  heading: SUITES["roster-maps"],
  blocks: [
    text("Win rate of four of one class, all maps together. Whole maps are the evidence here:"),
    classTable(
      cells,
      samples,
      (cell) => cell.contenders[0]!.style,
      (map) => map,
    ),
    text("Map by map, all styles together:"),
    classTable(
      cells,
      samples,
      (cell) => cell.arena,
      (style, block) => block * 100 + style,
    ),
    text(DAGGER),
    ...lopsidedBlocks([{ value: "These rules", results: { cells, samples } }]),
  ],
});

const mapsSection = (cells: readonly Cell[], samples: Samples): Section => {
  const byMap = poolCells(
    { cells, samples },
    (cell) => cell.arena,
    (style, block) => block * 100 + style,
  );
  // Whole maps are the evidence here: does a corner win on maps in general?
  const byStyle = poolCells(
    { cells, samples },
    (cell) => cell.contenders[0]!.style,
    (map) => map,
  );
  return {
    heading: SUITES.maps,
    blocks: [
      table(
        ["Map", "Turns to finish", "First contact", "Drawn or stopped"],
        byMap.cells.map((map) => [
          map.id,
          ...["turns", "first-contact", "undecided"].map((id) => {
            const metric = metricById(id);
            return formatInterval(measure(metric, samplesOf(byMap.samples, map)), metric.unit);
          }),
        ]),
      ),
      text("Win rate by home corner:"),
      cornerTable(byMap.cells, byMap.samples, 0.5, cellId),
      text(DAGGER),
      text(
        "All maps together. A corner that wins here points at the rules rather than at one map:",
      ),
      cornerTable(byStyle.cells, byStyle.samples, 0.5, cellId),
    ],
  };
};

export const baselineSections = (
  cells: readonly Cell[],
  samples: Samples,
  arena: Arena | null,
): readonly Section[] =>
  SUITE_NAMES.flatMap((suite): readonly Section[] => {
    const own = cells.filter((cell) => cell.suite === suite);
    if (own.length === 0) return [];
    switch (suite) {
      case "mirror":
        return [mirrorSection(own, samples, arena)];
      case "no-explosives":
        return [
          {
            heading: "Equal teams without missiles and grenades",
            blocks: [metricTable([...LENGTH_METRICS, "hit:all"], own, samples, cellName)],
          },
        ];
      case "styles":
        return [stylesSection(own, samples)];
      case "rosters":
        return [rostersSection(own, samples)];
      case "roster-maps":
        return [rosterMapsSection(own, samples)];
      case "traits":
        return [
          advantageSection(
            "A style against itself without one habit",
            "Style and habit",
            (cell) => cellName(cell).replace("-no-", ": "),
            own,
            samples,
          ),
        ];
      case "scan-distance":
        return [
          advantageSection(
            "Always scanning to one distance, against always scanning to 18",
            "Style and distance",
            (cell) => `${cellName(cell).replace("-", ", ")} tiles`,
            own,
            samples,
          ),
        ];
      case "maps":
        return [mapsSection(own, samples)];
      case "team-maps": {
        const pooled = poolAllMaps({ cells: own, samples });
        return [
          {
            heading: SUITES["team-maps"],
            blocks: [
              text("All maps together, with whole maps as the evidence:"),
              metricTable(
                ["turns", "first-contact", "first-kill", "undecided"],
                pooled.cells,
                pooled.samples,
                (cell) => cell.id.replace("all-maps/", ""),
              ),
            ],
          },
        ];
      }
      case "four-player":
        return [
          {
            heading: SUITES["four-player"],
            blocks: [
              metricTable(
                ["turns", "first-contact", "first-kill", "undecided"],
                own,
                samples,
                cellName,
              ),
              text("Win rate by home corner; even is 25%:"),
              cornerTable(own, samples, 0.25, cellName),
              text(DAGGER),
            ],
          },
        ];
    }
  });

/** Every metric of every cell, for spreadsheets and for later comparisons. */
export const metricRows = (
  cells: readonly Cell[],
  samples: Samples,
): readonly { readonly cell: string; readonly metric: string; readonly value: Interval }[] =>
  cells.flatMap((cell) =>
    METRICS.map((metric) => ({
      cell: cell.id,
      metric: metric.id,
      value: measure(metric, samplesOf(samples, cell)),
    })).filter(({ value }) => Number.isFinite(value.mean)),
  );

const COMPARED = [
  "win",
  "turns",
  "first-kill",
  "undecided",
  "first-blood",
  "hit:all",
  "blast-share",
  "friendly-blast",
] as const;

export interface Change {
  readonly cell: Cell;
  readonly metric: Metric;
  readonly before: Interval;
  readonly after: Interval;
  readonly change: Interval;
  /** Adjusted for every change in the report. */
  readonly adjusted: number;
}

export const compareSamples = (
  cells: readonly Cell[],
  before: Samples,
  after: Samples,
  metrics: readonly string[] = COMPARED,
): readonly Change[] => {
  const first = poolAllMaps({ cells, samples: before });
  const second = poolAllMaps({ cells, samples: after });
  const changes = first.cells.flatMap((cell) =>
    metrics.flatMap((id) => {
      const metric = metricById(id);
      const a = samplesOf(first.samples, cell);
      const b = samplesOf(second.samples, cell);
      // Equal sides always split the wins, so their win rate says nothing.
      if (id === "win" && new Set(cell.contenders.map((c) => `${c.style}/${c.name}`)).size < 2) {
        return [];
      }
      const change = measureChange(metric, a, b);
      if (!Number.isFinite(change.mean)) return [];
      return [{ cell, metric, before: measure(metric, a), after: measure(metric, b), change }];
    }),
  );
  const adjusted = holm(changes.map(({ change }) => pValue(change, 0)));
  return changes.map((change, index) => ({ ...change, adjusted: adjusted[index]! }));
};

export const comparisonSections = (
  rulesets: readonly [Ruleset, Ruleset],
  why: string | undefined,
  changes: readonly Change[],
): readonly Section[] => {
  const row = ({ cell, metric, before, after, change, adjusted }: Change): readonly string[] => [
    cell.id,
    metric.label,
    formatInterval(before, metric.unit),
    formatInterval(after, metric.unit),
    formatChange(change, metric.unit) + (adjusted < 0.05 ? " †" : ""),
  ];
  const columns = ["Cell", "Metric", rulesets[0].name, rulesets[1].name, "Change"];
  const proven = changes.filter(({ adjusted }) => adjusted < 0.05);
  const rules = diffRules(...rulesets);
  return [
    {
      heading: "What was changed",
      blocks: [
        ...(why === undefined ? [] : [text(why)]),
        rules.length === 0
          ? text("Nothing: both rulesets hold the same numbers.")
          : table(
              ["Rule", rulesets[0].name, rulesets[1].name],
              rules.map(({ path, from, to }) => [
                `\`${path}\``,
                JSON.stringify(from),
                JSON.stringify(to),
              ]),
            ),
      ],
    },
    {
      heading: "Proven effects",
      blocks:
        proven.length === 0
          ? [text("None. Either the change does little, or it needs more blocks to show.")]
          : [
              text(
                `${proven.length} of ${changes.length} measured changes hold after correcting for the number of comparisons (†).`,
              ),
              table(columns, proven.map(row)),
            ],
    },
    { heading: "Everything measured", blocks: [table(columns, changes.map(row))] },
  ];
};

export interface SweepPoint {
  readonly value: string;
  readonly samples: Samples;
}

/** One table and one chart per metric, with the tried rules side by side. */
export const sweepSections = (input: {
  readonly metrics: readonly Metric[];
  readonly cells: readonly Cell[];
  readonly points: readonly SweepPoint[];
  readonly target: number | null;
}): readonly Section[] => {
  const { target } = input;
  const results = input.points.map(({ samples }) => poolAllMaps({ cells: input.cells, samples }));
  const cells = results[0]!.cells;
  const points = input.points.map(({ value }, index) => ({
    value,
    samples: results[index]!.samples,
  }));
  const sections = input.metrics.map((metric): Section => {
    const values = cells.map((cell) =>
      points.map(({ samples }) => measure(metric, samplesOf(samples, cell))),
    );
    // The mean distance to the target over all cells ranks the tried rules.
    const misses =
      target === null
        ? []
        : points.map((_, point) => mean(values.map((row) => Math.abs(row[point]!.mean - target))));
    const best = misses.indexOf(Math.min(...misses));
    return {
      heading: metric.label,
      blocks: [
        table(
          ["Cell", ...points.map(({ value }) => value)],
          cells.map((cell, row) => [
            cell.id,
            ...values[row]!.map((value) => formatInterval(value, metric.unit)),
          ]),
        ),
        ...(target === null
          ? []
          : [
              text(
                `Nearest to ${formatNumber(target, metric.unit)} over all cells: **${points[best]!.value}**, ${formatNumber(misses[best]!, metric.unit)} away on average.`,
              ),
            ]),
        ...cells.map((cell, row) => ({
          kind: "intervals" as const,
          title: `${metric.label}: ${cell.id}`,
          unit: metric.unit,
          tabled: true as const,
          ...(target === null
            ? {}
            : {
                reference: { value: target, label: `target ${formatNumber(target, metric.unit)}` },
              }),
          rows: points.map(({ value }, point) => ({ label: value, value: values[row]![point]! })),
        })),
      ],
    };
  });
  return [...sections, ...singleMapSections(input.cells, input.points)];
};

/** A sentence on what a run of this size can and cannot show. */
export const precisionNote = (cells: readonly Cell[], samples: Samples): string => {
  const n = mean(cells.map((cell) => samplesOf(samples, cell).length));
  let points = 1;
  while (points < 50 && matchesPerArm(points / 100) > n) points += 1;
  return `With about ${n.toFixed(0)} matches per cell, a comparison of two win rates reliably shows differences of ${points} points or more. Smaller ones may be missed.`;
};
