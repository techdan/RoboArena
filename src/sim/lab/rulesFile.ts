/**
 * Ruleset variants as small JSON files (docs/balance-lab.md).
 *
 * A file names the numbers it changes by path and nothing else:
 *   { "name": "slower-auto", "why": "...", "changes": { "weapons.auto-rifle.damageRoll.base": 5 } }
 * Everything is checked against the shipped rules, because the engine trusts a
 * ruleset: a misspelt path or a 12-tick interval would otherwise be ignored or
 * rounded without a word.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { SIMULATION_STEP_TICKS } from "../../engine/constants";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import { TUNED_RULES } from "../../engine/tunedRules";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type MutableTree = Record<string, unknown>;

export interface RuleChange {
  readonly path: string;
  readonly from: Json;
  readonly to: Json;
}

const isTree = (value: unknown): value is MutableTree =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every number of a ruleset by path; a list of plain values counts as one entry. */
export const listRules = (value: unknown, path = ""): readonly (readonly [string, Json])[] => {
  if (Array.isArray(value) && value.every((entry) => typeof entry !== "object")) {
    return [[path, value as Json]];
  }
  if (typeof value !== "object" || value === null) return [[path, value as Json]];
  return Object.entries(value).flatMap(([key, child]) =>
    listRules(child, path === "" ? key : `${path}.${key}`),
  );
};

export const diffRules = (before: Ruleset, after: Ruleset): readonly RuleChange[] => {
  const old = new Map(listRules(before));
  const now = new Map(listRules(after));
  return [...new Set([...old.keys(), ...now.keys()])]
    .filter((path) => path !== "name")
    .filter((path) => JSON.stringify(old.get(path)) !== JSON.stringify(now.get(path)))
    .map((path) => ({ path, from: old.get(path) ?? null, to: now.get(path) ?? null }));
};

/** Short fingerprint of the numbers, ignoring the name. */
export const hashRules = (rules: Ruleset): string =>
  createHash("sha256")
    .update(JSON.stringify(listRules(rules).filter(([path]) => path !== "name")))
    .digest("hex")
    .slice(0, 12);

const isInteger = (value: unknown, low: number, high: number): boolean =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;

/** Why a value cannot be used at `path`, or null when it can. */
const problemWith = (path: string, original: Json, value: Json): string | null => {
  if (Array.isArray(original)) {
    if (!Array.isArray(value)) return "expects a list";
    const free = path.includes(".rosters.") || path.endsWith("secondaryWeapons");
    if (!free && value.length !== original.length) {
      return `expects ${original.length} entries, got ${value.length}`;
    }
    if (path.includes(".rosters.") && (value.length < 1 || value.length > 8)) {
      return "expects 1 to 8 robots";
    }
    const allowed = path.includes(".rosters.") ? Object.keys(ORIGINAL_RULES.robots) : null;
    for (const entry of value as readonly Json[]) {
      if (allowed !== null && !allowed.includes(String(entry)))
        return `unknown class "${String(entry)}"`;
      const problem = allowed === null ? problemWith(`${path}[]`, original[0] ?? 0, entry) : null;
      if (problem !== null) return problem;
    }
    return null;
  }
  if (path.endsWith(".startingAmmo")) {
    return value === "unlimited" || isInteger(value, 0, 99) ? null : 'expects 0-99 or "unlimited"';
  }
  if (typeof value !== typeof original) return `expects a ${typeof original}`;
  if (typeof original === "string") {
    if (path.endsWith(".round")) {
      return value === "up" || value === "down" ? null : 'expects "up" or "down"';
    }
    if (path.endsWith("Weapon")) {
      return Object.hasOwn(ORIGINAL_RULES.weapons, String(value)) ? null : "is not a weapon";
    }
    return "is a label, not a rule";
  }
  if (typeof original === "boolean") return null;
  if (!isInteger(value, -999, 9999)) return "expects a whole number";
  const number = value as number;
  if (/mask$/i.test(path) && (number < 0 || (number & (number + 1)) !== 0)) {
    return "expects one less than a power of two (0, 1, 3, 7, 15, 31...)";
  }
  if (/ticks/i.test(path) && (number < 0 || number % SIMULATION_STEP_TICKS !== 0)) {
    return `expects a multiple of ${SIMULATION_STEP_TICKS} ticks (60 ticks are one second)`;
  }
  if (/hitThresholds|spotting\.thresholds|lowWallPass/.test(path)) {
    return isInteger(number, 0, 256) ? null : "expects 0 to 256";
  }
  if (/^cover\./.test(path))
    return isInteger(number, 1, 4) ? null : "expects a cover class, 1 to 4";
  if (/accuracy$/.test(path)) return isInteger(number, 0, 2) ? null : "expects 0, 1 or 2";
  if (/armor$|Divisor$|\.of$|PerStep$/.test(path)) {
    return number >= 1 ? null : "expects at least 1";
  }
  if (/maxRange$|Distance$|radius$|\.keep$|base$|grenades$|missiles$/.test(path)) {
    return number >= 0 ? null : "expects 0 or more";
  }
  return null;
};

/** Rules that involve more than one number. */
const crossProblems = (rules: Ruleset): readonly string[] => {
  const problems: string[] = [];
  const { movement, explosives, weapons, timeBomb } = rules;
  if (movement.singleSwitchTicks > movement.singleTicks) {
    problems.push("movement.singleSwitchTicks is longer than the whole one-tile move");
  }
  if (
    movement.doubleMidpointTicks > movement.doubleSwitchTicks ||
    movement.doubleSwitchTicks > movement.doubleTicks
  ) {
    problems.push("movement: a two-tile move must reach the midpoint, then the end, in time");
  }
  for (const [name, value] of Object.entries(movement)) {
    if (value <= 0) problems.push(`movement.${name} must take some time`);
  }
  for (const [id, weapon] of Object.entries(weapons)) {
    if (weapon.firingIntervalTicks <= 0 || weapon.scanFiringIntervalTicks <= 0) {
      problems.push(`weapons.${id}: firing must take some time`);
    }
    if (weapon.blast && weapon.blast.damageAtRadius.length !== weapon.blast.radius + 1) {
      problems.push(
        `weapons.${id}.blast needs one damage roll per radius, 0 to ${weapon.blast.radius}`,
      );
    }
  }
  if (timeBomb.blast.damageAtRadius.length !== timeBomb.blast.radius + 1) {
    problems.push("timeBomb.blast needs one damage roll per radius");
  }
  for (const [cover, cut] of Object.entries(explosives.coverCut)) {
    if (cut.keep > cut.of) problems.push(`explosives.coverCut.${cover} keeps more than the whole`);
  }
  return problems;
};

/** Applies changes by path. Throws one error that lists every problem. */
export const changeRules = (
  base: Ruleset,
  name: string,
  changes: Readonly<Record<string, unknown>>,
): Ruleset => {
  const copy = JSON.parse(JSON.stringify(base)) as MutableTree;
  copy["name"] = name;
  const known = new Map(listRules(base));
  const problems: string[] = [];
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split(".");
    const last = keys.pop()!;
    let parent: unknown = copy;
    for (const key of keys) {
      parent =
        (isTree(parent) || Array.isArray(parent)) && Object.hasOwn(parent, key)
          ? (parent as MutableTree)[key]
          : undefined;
    }
    const inList = Array.isArray(parent);
    const listPath = keys.join(".");
    const original =
      inList && known.has(listPath) ? (parent as Json[])[Number(last)] : known.get(path);
    if (original === undefined || path === "name") {
      const near = [...known.keys()].filter((candidate) => candidate.endsWith(`.${last}`));
      problems.push(
        `${path}: no such rule` +
          (near.length > 0 ? `; did you mean ${near.slice(0, 3).join(", ")}?` : ""),
      );
      continue;
    }
    const problem = problemWith(path, original, value as Json);
    if (problem !== null) problems.push(`${path}: ${problem}`);
    else (parent as MutableTree)[last] = value;
  }
  const rules = copy as unknown as Ruleset;
  if (problems.length === 0) problems.push(...crossProblems(rules));
  if (problems.length > 0) {
    throw new Error(`Ruleset "${name}" is not valid:\n  - ${problems.join("\n  - ")}`);
  }
  return rules;
};

/** What players can choose between: the game's own balance, and "Classic". */
export const SHIPPED_RULES = { tuned: TUNED_RULES, original: ORIGINAL_RULES } as const;

/** The shipped rules that a list of changes starts from. */
export const baseSchema = z.enum(["tuned", "original"]).default("tuned");

export const rulesFileSchema = z.strictObject({
  name: z.string().min(1),
  base: baseSchema,
  /** What the change is meant to achieve; copied into reports. */
  why: z.string().optional(),
  changes: z.record(z.string(), z.unknown()),
});

export interface LoadedRules {
  readonly rules: Ruleset;
  readonly why: string | undefined;
}

export const readJson = (file: string): unknown => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`Cannot read ${file}.`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
};

/** Loads a ruleset file, or one of the shipped rulesets by name. */
export const loadRules = (file: string): LoadedRules => {
  if (file === "tuned" || file === "original") {
    return { rules: SHIPPED_RULES[file], why: undefined };
  }
  const parsed = rulesFileSchema.safeParse(readJson(file));
  if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
  const { name, base, why, changes } = parsed.data;
  return { rules: changeRules(SHIPPED_RULES[base], name, changes), why };
};
