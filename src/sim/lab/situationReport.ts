/** Reports and pass/fail checks for one-off situations and duels (docs/balance-lab.md). */

import type { RobotClass, Posture, WeaponId } from "../../engine/types";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import { formatInterval, type Section } from "./document";
import {
  defaultMeasures,
  measureTrials,
  prepareCase,
  situationCases,
  situationUnit,
  type SituationCase,
  type TrialResult,
} from "./situation";
import { formatRange, judge, type Status } from "./targets";

export interface SituationCheck {
  readonly label: string;
  readonly status: Status;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const situationReport = async (
  cases: readonly SituationCase[],
  results: readonly (readonly TrialResult[])[],
): Promise<{
  readonly sections: readonly Section[];
  readonly checks: readonly SituationCheck[];
}> => {
  const { situation } = cases[0]!;
  const measures = situation.measure ?? defaultMeasures(await prepareCase(situation));
  const known = new Set(results.flatMap((trials) => Object.keys(trials[0] ?? {})));
  for (const metric of [...measures, ...(situation.expect ?? []).map((entry) => entry.metric)]) {
    if (!known.has(metric)) {
      throw new Error(`Unknown metric "${metric}". This situation has: ${[...known].join(", ")}.`);
    }
  }
  const checks = (situation.expect ?? []).flatMap((expected) => {
    const matching = cases.flatMap((entry, index) =>
      Object.entries(expected.when ?? {}).every(([path, value]) => same(entry.values[path], value))
        ? [{ entry, index }]
        : [],
    );
    if (matching.length === 0) {
      throw new Error(`No case matches "when": ${JSON.stringify(expected.when)}.`);
    }
    return matching.map(({ entry, index }) => {
      const value = measureTrials(expected.metric, results[index]!);
      const unit = situationUnit(expected.metric);
      return {
        label: `${entry.label}: ${expected.metric} is ${formatInterval(value, unit)}, expected ${formatRange(expected, unit)}`,
        status: judge(value, expected),
      };
    });
  });
  const sections: Section[] = [
    {
      heading: situation.question ?? "Results",
      blocks: [
        {
          kind: "table",
          columns: ["Case", ...measures],
          rows: cases.map((entry, index) => [
            entry.label,
            ...measures.map((metric) =>
              formatInterval(measureTrials(metric, results[index]!), situationUnit(metric)),
            ),
          ]),
        },
        ...(cases.length < 2
          ? []
          : measures.slice(0, 3).map((metric) => ({
              kind: "intervals" as const,
              title: metric,
              unit: situationUnit(metric),
              tabled: true as const,
              rows: cases.map((entry, index) => ({
                label: entry.label,
                value: measureTrials(metric, results[index]!),
              })),
            }))),
      ],
    },
  ];
  if (checks.length > 0) {
    sections.push({
      heading: "Expectations",
      blocks: [
        {
          kind: "table",
          columns: ["Result", "Check"],
          rows: checks.map(({ label, status }) => [
            status === "pass" ? "pass" : `**${status}**`,
            label,
          ]),
        },
      ],
    });
  }
  return { sections, checks };
};

// ──────────────────────────────────────────────────────────────────────────
// Duels: one robot against another, both in Scan & Fire

export const DUEL_COVERS = ["open", "low-wall", "bush"] as const;
export type DuelCover = (typeof DUEL_COVERS)[number];

export interface DuelOptions {
  readonly classes: readonly RobotClass[];
  readonly distances: readonly number[];
  readonly postures: readonly Posture[];
  readonly covers: readonly DuelCover[];
  /** Extra tiles on Scan & Fire's Maximum Distance beyond the real distance. */
  readonly scanMargin: number;
  readonly trials: number;
  /** Changes to the original rules. */
  readonly rules?: Readonly<Record<string, unknown>>;
}

export interface Duel {
  readonly first: RobotClass;
  readonly second: RobotClass;
  readonly distance: number;
  readonly posture: Posture;
  readonly cover: DuelCover;
  readonly situation: SituationCase;
}

const gunOf = (robotClass: RobotClass): WeaponId =>
  robotClass === "missile" ? "rifle" : ORIGINAL_RULES.robots[robotClass].primaryWeapon;

/** Every pairing, half the trials with each class in the corner that acts first. */
export const planDuels = (options: DuelOptions): readonly Duel[] =>
  options.classes.flatMap((first, i) =>
    options.classes.slice(i).flatMap((second) =>
      options.distances.flatMap((distance) =>
        options.postures.flatMap((posture) =>
          options.covers.flatMap((cover) =>
            [false, true].map((swapped): Duel => {
              const scan = (weapon: WeaponId, seconds: number) => ({
                kind: "scan-and-fire",
                weapon,
                maxDistance: Math.min(18, distance + options.scanMargin),
                seconds,
              });
              const robot = (robotClass: RobotClass, id: string, west: boolean) => ({
                id,
                class: robotClass,
                at: [west ? 4 : 4 + distance, 8],
                heading: west ? "E" : "W",
                posture,
                orders: [
                  [
                    // Missiles until they run out, then the Missile robot's rifle.
                    ...(robotClass === "missile" ? [scan("missile-launcher", 4)] : []),
                    scan(gunOf(robotClass), robotClass === "missile" ? 36 : 40),
                  ],
                ],
              });
              const [situation] = situationCases(
                {
                  name: "duel",
                  base: "original",
                  map: {
                    size: [Math.max(16, distance + 9), 16],
                    // Cover stands on the tile in front of each robot.
                    tiles: cover === "open" ? {} : { "5,8": cover, [`${3 + distance},8`]: cover },
                  },
                  turnLengthSeconds: 40,
                  trials: Math.ceil(options.trials / 2),
                  ...(options.rules === undefined ? {} : { rules: options.rules }),
                  teams: swapped
                    ? [
                        { robots: [robot(second, "b", true)] },
                        { robots: [robot(first, "a", false)] },
                      ]
                    : [
                        { robots: [robot(first, "a", true)] },
                        { robots: [robot(second, "b", false)] },
                      ],
                },
                "duel",
              );
              return { first, second, distance, posture, cover, situation: situation! };
            }),
          ),
        ),
      ),
    ),
  );

export const duelSections = (
  duels: readonly Duel[],
  results: readonly (readonly TrialResult[])[],
): readonly Section[] => {
  const groups = new Map<string, { duel: Duel; trials: TrialResult[] }>();
  duels.forEach((duel, index) => {
    const key = [duel.posture, duel.cover, duel.distance, duel.first, duel.second].join("|");
    const group = groups.get(key) ?? { duel, trials: [] };
    groups.set(key, group);
    // A robot scores 1 for outliving the other, 0.5 when both or neither fall.
    group.trials.push(
      ...results[index]!.map((trial) => ({
        ...trial,
        score: 0.5 + (Number(trial["b.destroyed"] ?? 0) - Number(trial["a.destroyed"] ?? 0)) / 2,
        seconds:
          trial["a.seconds-until-destroyed"] === null
            ? (trial["b.seconds-until-destroyed"] ?? null)
            : (trial["a.seconds-until-destroyed"] ?? null),
      })),
    );
  });
  const headings = new Map<string, { duel: Duel; trials: TrialResult[] }[]>();
  for (const group of groups.values()) {
    const { posture, cover } = group.duel;
    const heading = `Both ${posture}, ${cover === "open" ? "in the open" : `behind a ${cover.replace("-", " ")}`}`;
    headings.set(heading, [...(headings.get(heading) ?? []), group]);
  }
  return [...headings].map(([heading, entries]) => ({
    heading,
    blocks: [
      {
        kind: "table",
        columns: ["Duel", "Distance", "First class wins", "Seconds to the first kill"],
        rows: entries.map(({ duel, trials }) => [
          `${duel.first} vs ${duel.second}`,
          String(duel.distance),
          formatInterval(measureTrials("score", trials), "share"),
          formatInterval(measureTrials("seconds", trials), "count"),
        ]),
      },
    ],
  }));
};
