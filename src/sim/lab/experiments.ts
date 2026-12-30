/**
 * What the balance lab plays: cells of repeated matches, grouped in suites
 * (docs/balance-lab.md).
 *
 * A cell pits fixed contenders against each other in blocks. One block of a
 * two-Team cell seats them in all 12 ordered pairs of corners, and the order in
 * which the Teams enter the match state alternates as well, because the engine
 * settles ties by corner and by that order. Averages over whole blocks are
 * therefore free of both.
 */

import type { SupportedFormation } from "../../engine/formations";
import type { Ruleset } from "../../engine/ruleset";
import { TUNED_RULES } from "../../engine/tunedRules";
import type { HomeSlot, RobotClass } from "../../engine/types";
import { ARENA_NAMES, type ArenaName } from "../../lib/arenas/catalog";
import type { MatchSpec } from "./match";
import type { MatchRecord } from "./record";
import { COMPETENT_STYLES, SWITCHABLE_TRAITS, parseStyle, type StyleName } from "./styles";

export interface Contender {
  readonly name: string;
  readonly style: string;
  readonly roster: readonly RobotClass[];
}

export interface Cell {
  /** Stable name; it seeds the matches, so renaming a cell changes its dice. */
  readonly id: string;
  readonly suite: string;
  readonly arena: ArenaName;
  readonly formation: SupportedFormation;
  readonly turnLengthSeconds: number;
  readonly explosives: boolean;
  readonly contenders: readonly Contender[];
}

/** One planned match, with the contender behind each Team of the match state. */
export interface PlannedMatch {
  readonly cell: Cell;
  readonly block: number;
  readonly contenders: readonly number[];
  readonly spec: MatchSpec;
}

export interface Sample {
  readonly block: number;
  readonly contenders: readonly number[];
  readonly homeSlots: readonly HomeSlot[];
  readonly record: MatchRecord;
}

/** The app's own default room: Standard, Rubble Two, 15-second turns. */
export const DEFAULT_ARENA: ArenaName = "rubble-two";
export const DEFAULT_TURN_SECONDS = 15;
/** Twice the longest match seen between competent styles. */
export const MAX_TURNS = 30;

const SLOTS: readonly HomeSlot[] = [0, 1, 2, 3];
const PAIRS: readonly (readonly HomeSlot[])[] = SLOTS.flatMap((first) =>
  SLOTS.filter((second) => second !== first).map((second) => [first, second]),
);

/** Corner per contender for every match of one block. */
const seatings = (contenders: number, block: number): readonly (readonly HomeSlot[])[] => {
  if (contenders === 1) return SLOTS.map((slot) => [slot]);
  if (contenders === 2) return PAIRS;
  // Rotate everyone through the corners; odd blocks go round the other way.
  const direction = block % 2 === 0 ? 1 : 3;
  return SLOTS.map((offset) =>
    Array.from(
      { length: contenders },
      (_, index) => ((offset + direction * index) % 4) as HomeSlot,
    ),
  );
};

export const matchesPerBlock = (cell: Cell): number => seatings(cell.contenders.length, 0).length;

export const planCell = (cell: Cell, blocks: number, seed: string): readonly PlannedMatch[] =>
  Array.from({ length: blocks }, (_, block) =>
    seatings(cell.contenders.length, block).map((slots, index): PlannedMatch => {
      const contenders = cell.contenders.map((_, contender) => contender);
      if ((block + index) % 2 === 1) contenders.reverse();
      return {
        cell,
        block,
        contenders,
        spec: {
          seed: `${seed}/${cell.id}/${block}/${index}`,
          arena: cell.arena,
          formation: cell.formation,
          turnLengthSeconds: cell.turnLengthSeconds,
          maxTurns: MAX_TURNS,
          explosives: cell.explosives,
          teams: contenders.map((contender) => ({
            style: cell.contenders[contender]!.style,
            roster: cell.contenders[contender]!.roster,
            homeSlot: slots[contender]!,
          })),
        },
      };
    }),
  ).flat();

/** Candidate defaults for Scan & Fire's Maximum Distance. */
const SCAN_DISTANCES = [4, 6, 8, 10, 12, 14] as const;

const MONO_CLASSES = ["rifle", "burst", "auto", "missile"] as const satisfies readonly RobotClass[];

export const SUITES = {
  mirror: "Equal teams, one style at a time: match length, damage, cover and corners",
  "no-explosives": "The same without missiles and grenades",
  styles: "Every style against every other: does better play win?",
  rosters: "Four of one class against the standard roster and each other",
  "roster-maps": "Four of one class against the standard roster on all 24 maps",
  traits: "A style against itself with one habit switched off",
  "scan-distance": "One fixed Scan & Fire distance against always using 18",
  maps: "Equal teams on all 24 maps: corners and match length",
  "four-player": "Four equal teams: corners and match length",
  "team-maps": "Three and four equal teams on all 24 maps: match length",
} as const;
export type SuiteName = keyof typeof SUITES;
export const SUITE_NAMES = Object.keys(SUITES) as SuiteName[];

export interface SuiteOptions {
  readonly arena?: ArenaName;
  readonly styles?: readonly string[];
  readonly rules?: Ruleset;
}

/** Cells of one suite. Rosters come from the ruleset, so a roster change is measured too. */
export const suiteCells = (suite: SuiteName, options: SuiteOptions = {}): readonly Cell[] => {
  const rules = options.rules ?? TUNED_RULES;
  const arena = options.arena ?? DEFAULT_ARENA;
  const styles = options.styles ?? COMPETENT_STYLES;
  const standard = rules.formations.standard.rosters.melee;
  const cell = (id: string, contenders: readonly Contender[], extra: Partial<Cell> = {}): Cell => ({
    id: `${suite}/${id}`,
    suite,
    arena,
    formation: "standard",
    turnLengthSeconds: DEFAULT_TURN_SECONDS,
    explosives: true,
    contenders,
    ...extra,
  });
  const side = (style: string, roster = standard, name = style): Contender => ({
    name,
    style,
    roster,
  });
  switch (suite) {
    case "mirror":
      return styles.map((style) => cell(style, [side(style), side(style)]));
    case "no-explosives":
      return styles.map((style) => cell(style, [side(style), side(style)], { explosives: false }));
    case "styles": {
      const all: readonly string[] = [...styles, "novice"];
      return all.flatMap((first, i) =>
        all
          .slice(i + 1)
          .map((second) => cell(`${first}-vs-${second}`, [side(first), side(second)])),
      );
    }
    case "rosters": {
      const rosters: readonly { name: string; roster: readonly RobotClass[] }[] = [
        { name: "standard", roster: standard },
        ...MONO_CLASSES.map((robotClass) => ({
          name: robotClass,
          roster: Array<RobotClass>(4).fill(robotClass),
        })),
      ];
      return rosters.flatMap((first, i) =>
        rosters
          .slice(i + 1)
          .flatMap((second) =>
            styles.map((style) =>
              cell(`${second.name}-vs-${first.name}/${style}`, [
                side(style, second.roster, second.name),
                side(style, first.roster, first.name),
              ]),
            ),
          ),
      );
    }
    case "roster-maps":
      return ARENA_NAMES.flatMap((name) =>
        MONO_CLASSES.flatMap((robotClass) =>
          styles.map((style) =>
            cell(
              `${name}/${robotClass}/${style}`,
              [side(style, Array<RobotClass>(4).fill(robotClass), robotClass), side(style)],
              { arena: name },
            ),
          ),
        ),
      );
    case "traits":
      return styles.flatMap((style) => {
        const traits = parseStyle(style);
        return SWITCHABLE_TRAITS.filter((trait) => traits[trait]).map((trait) =>
          cell(`${style}-no-${trait}`, [side(style), side(`${style}-no-${trait}`)]),
        );
      });
    case "scan-distance":
      return [...styles, "novice"].flatMap((style) =>
        SCAN_DISTANCES.map((distance) =>
          cell(`${style}-${distance}`, [side(`${style}@${distance}`), side(`${style}@18`)]),
        ),
      );
    case "maps":
      return ARENA_NAMES.flatMap((name) =>
        styles.map((style) =>
          cell(`${name}/${style}`, [side(style), side(style)], { arena: name }),
        ),
      );
    case "team-maps":
      return ARENA_NAMES.flatMap((name) =>
        [3, 4].flatMap((teams) =>
          styles.map((style) =>
            cell(
              `${name}/${teams}-teams/${style}`,
              Array.from({ length: teams }, () => side(style)),
              { arena: name },
            ),
          ),
        ),
      );
    case "four-player":
      return styles.map((style) =>
        cell(
          style,
          Array.from({ length: 4 }, () => side(style)),
        ),
      );
  }
};

/** The styles a report may call a finding solid under. */
export const isCompetent = (style: string): style is StyleName =>
  (COMPETENT_STYLES as readonly string[]).includes(style);
