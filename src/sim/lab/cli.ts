/**
 * Balance lab command line (docs/balance-lab.md). Developer tool: the app and
 * the room service never import it.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createReplayLog, deserializeReplay, serializeReplay } from "../../engine/replay";
import { resolveTurn } from "../../engine/resolver";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import { TUNED_RULES, rulesFor } from "../../engine/tunedRules";
import type { HomeSlot, Posture, RobotClass } from "../../engine/types";
import { ARENA_NAMES, isArenaName, loadArena, type ArenaName } from "../../lib/arenas";
import { formatInterval, toHtml, toMarkdown, type ReportDocument } from "./document";
import {
  DEFAULT_ARENA,
  DEFAULT_TURN_SECONDS,
  MAX_TURNS,
  SUITES,
  SUITE_NAMES,
  suiteCells,
  type Cell,
  type Sample,
  type SuiteName,
} from "./experiments";
import { playMatch } from "./match";
import { METRICS, SHOT_TABLES, hitRate, measure, metricById } from "./metrics";
import { defaultWorkers, runTrials } from "./pool";
import { Recorder } from "./record";
import {
  baselineSections,
  comparisonSections,
  compareSamples,
  metricRows,
  precisionNote,
  singleMapSections,
  sweepSections,
} from "./reports";
import { changeRules, diffRules, listRules, loadRules, readJson } from "./rulesFile";
import {
  countMatches,
  createManifest,
  describeSize,
  playsAllMaps,
  runCells,
  type RunSize,
  type Samples,
} from "./run";
import { loadSituation, prepareCase } from "./situation";
import {
  DUEL_COVERS,
  duelSections,
  planDuels,
  situationReport,
  type DuelCover,
} from "./situationReport";
import { tellTurn } from "./story";
import { COMPETENT_STYLES, STYLES, parseStyle } from "./styles";
import { cellsFor, judgeTargets, loadTargets, matchesCell, targetSection } from "./targets";

const HELP = `RoboArena balance lab

Usage: npm run sim -- <command> [options]

Whole matches between bots
  baseline                     Report on the current rules
  compare <rules> [other]      Two rulesets on the same seeds; one is compared with the shipped game
  sweep --path <rule> --values <a,b,c> [--metric win,turns] [--target 0.5]
  sweep <a.json> <b.json> ...  Several values of one number, or several rulesets, side by side
  check [--targets <file>]     Balance targets; exit code 1 when one fails
One-off tests
  test <situation.json>        Play a set-up position many times
  duel                         Class against class at set distances, cover and posture
Single matches
  match <style> <style>        Play one match, tell its story (--replay saves it)
  analyze <replay.json> ...    The same measurements for recorded matches
Rules
  rules [filter]               List every number that can be changed
  rules <rules.json>           Check a ruleset file and show what it changes

Common options
  --suite <a,b>    ${SUITE_NAMES.join(", ")}
  --cell <pattern> Only these cells, like "rosters/*-vs-standard/*"
  --blocks <n>     Matches per cell / 12 (default 20)      --seed <text>    (default "lab")
  --map-blocks <n> The same on each map, for the suites that play all 24 maps (default 4)
  --rules <rules>  For baseline, check, duel, match       --map <map>      (default ${DEFAULT_ARENA})
  --styles <a,b>   (default ${COMPETENT_STYLES.join(",")})        --workers <n>    (default ${defaultWorkers()} here)
  --out <folder>   (default out/sim/<command>)             --dry-run        Show the plan only
Rules: a ruleset file, "tuned" (the shipped game, the default) or "original" (Classic).
Styles: ${Object.keys(STYLES).join(", ")}. cover-no-posture drops a habit, cover@8 always scans to 8.
Exit codes: 0 fine, 1 a target or expectation failed, 2 wrong input.
Guide: docs/balance-lab.md
`;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    help: { type: "boolean", short: "h" },
    suite: { type: "string" },
    blocks: { type: "string" },
    "map-blocks": { type: "string" },
    seed: { type: "string", default: "lab" },
    rules: { type: "string", default: "tuned" },
    map: { type: "string", default: DEFAULT_ARENA },
    styles: { type: "string" },
    workers: { type: "string" },
    out: { type: "string" },
    "dry-run": { type: "boolean" },
    path: { type: "string" },
    values: { type: "string" },
    cell: { type: "string" },
    metric: { type: "string", default: "win" },
    target: { type: "string" },
    targets: { type: "string", default: "rulesets/targets.json" },
    classes: { type: "string" },
    distances: { type: "string" },
    postures: { type: "string" },
    covers: { type: "string" },
    "scan-margin": { type: "string", default: "3" },
    trials: { type: "string" },
    replay: { type: "string" },
    rosters: { type: "string" },
    corners: { type: "string" },
  },
});

const say = (line = ""): void => void process.stdout.write(`${line}\n`);

const list = (value: string): readonly string[] =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

const wholeNumber = (name: string, value: string, low: number, high: number): number => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < low || number > high) {
    throw new Error(`--${name} expects a whole number from ${low} to ${high}, got "${value}".`);
  }
  return number;
};

const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`Unknown ${name} "${value}". Choose from ${allowed.join(", ")}.`);
  }
  return value as T;
};

const seed = options.seed;
const workers =
  options.workers === undefined ? defaultWorkers() : wholeNumber("workers", options.workers, 1, 64);
const arena: ArenaName = oneOf("map", options.map, ARENA_NAMES);
const styles = options.styles === undefined ? COMPETENT_STYLES : list(options.styles);
for (const style of styles) parseStyle(style);
/**
 * Fewer than 8 separate results give intervals that cannot be trusted. On all
 * maps every style adds its own, so 3 blocks of 3 styles are enough for one map.
 */
const FEWEST = 8;
const fewestOnMaps = Math.ceil(FEWEST / styles.length);
const size: RunSize = {
  blocks: options.blocks === undefined ? 20 : wholeNumber("blocks", options.blocks, FEWEST, 2000),
  mapBlocks:
    options["map-blocks"] === undefined
      ? Math.max(4, fewestOnMaps)
      : wholeNumber("map-blocks", options["map-blocks"], fewestOnMaps, 2000),
};

const chosenSuites = (fallback: readonly SuiteName[]): readonly SuiteName[] =>
  options.suite === undefined
    ? options.cell === undefined
      ? fallback
      : SUITE_NAMES
    : options.suite === "all"
      ? SUITE_NAMES
      : list(options.suite).map((suite) => oneOf("suite", suite, SUITE_NAMES));

const cellsOf = (suites: readonly SuiteName[], rules = TUNED_RULES): readonly Cell[] => {
  const cells = suites.flatMap((suite) => suiteCells(suite, { arena, styles, rules }));
  if (options.cell === undefined) return cells;
  const chosen = cells.filter((cell) => matchesCell(options.cell!, cell));
  if (chosen.length === 0) throw new Error(`No cell matches "${options.cell}".`);
  return chosen;
};

let lastShown = 0;
const started = Date.now();
const progress = (done: number, total: number): void => {
  const now = Date.now();
  if (now - lastShown < 5000 && done < total) return;
  lastShown = now;
  const seconds = (now - started) / 1000;
  const left = (seconds / done) * (total - done);
  process.stderr.write(
    `  ${done}/${total} (${seconds.toFixed(0)}s${done < total ? `, about ${left.toFixed(0)}s left` : ""})\n`,
  );
};

const save = (
  command: string,
  report: ReportDocument,
  extra: Readonly<Record<string, string>> = {},
): void => {
  const folder = options.out ?? join("out", "sim", command);
  mkdirSync(folder, { recursive: true });
  const files = { "report.md": toMarkdown(report), "report.html": toHtml(report), ...extra };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
  say(`Saved ${Object.keys(files).join(", ")} in ${folder}`);
};

const metricFiles = (cells: readonly Cell[], samples: Samples): Record<string, string> => {
  const rows = metricRows(cells, samples);
  const number = (value: number): string => (Number.isFinite(value) ? String(value) : "");
  return {
    "metrics.json": `${JSON.stringify(rows, null, 2)}\n`,
    "metrics.csv": `cell,metric,value,margin95,matches\n${rows
      .map(({ cell, metric, value }) =>
        [cell, metric, number(value.mean), number(value.margin), value.n].join(","),
      )
      .join("\n")}\n`,
  };
};

const planOnly = (cells: readonly Cell[], rulesets: number): boolean => {
  if (options.blocks !== undefined && cells.every(playsAllMaps)) {
    throw new Error("These suites play all 24 maps: set --map-blocks instead of --blocks.");
  }
  const matches = countMatches(cells, size, rulesets);
  if (options["dry-run"] !== true) {
    process.stderr.write(`${matches} matches on ${workers} processes\n`);
    return false;
  }
  for (const cell of cells) say(cell.id);
  // Measured on a 12-core desktop: 3 to 6 matches a second for each process.
  const [fast, slow] = [6, 3].map((rate) => Math.ceil(matches / (rate * workers) / 60));
  say(
    `${cells.length} cells, ${matches} matches, roughly ${fast} to ${slow} minutes on ${workers} processes.`,
  );
  return true;
};

const baseline = async (): Promise<number> => {
  const { rules, why } = loadRules(options.rules);
  // These two on every map are more work than all the other suites together.
  const usual = SUITE_NAMES.filter((suite) => suite !== "roster-maps" && suite !== "team-maps");
  const cells = cellsOf(chosenSuites(usual), rules);
  if (planOnly(cells, 1)) return 0;
  const [samples] = await runCells({
    cells: [cells],
    rulesets: [rules],
    size,
    seed,
    workers,
    onProgress: progress,
  });
  const report: ReportDocument = {
    title: `Balance report: ${rules.name} rules`,
    intro: [...(why === undefined ? [] : [why]), precisionNote(cells, samples!)],
    manifest: createManifest({
      seed,
      size: describeSize(cells, size),
      rulesets: [rules],
    }),
    sections: baselineSections(cells, samples!, await loadArena(arena)),
  };
  say(toMarkdown(report));
  save("baseline", report, metricFiles(cells, samples!));
  return 0;
};

const compare = async (): Promise<number> => {
  const [first, second] = positionals.slice(1);
  if (first === undefined) throw new Error("compare needs a ruleset file.");
  const before = second === undefined ? loadRules("tuned") : loadRules(first);
  const after = loadRules(second ?? first);
  const suites = chosenSuites(["mirror", "styles", "rosters", "traits"]);
  const cells = cellsOf(suites, before.rules);
  if (planOnly(cells, 2)) return 0;
  const [a, b] = await runCells({
    cells: [cells, cellsOf(suites, after.rules)],
    rulesets: [before.rules, after.rules],
    size,
    seed,
    workers,
    onProgress: progress,
  });
  const report: ReportDocument = {
    title: `${after.rules.name} against ${before.rules.name}`,
    intro: [precisionNote(cells, a!)],
    manifest: createManifest({
      seed,
      size: describeSize(cells, size, 2),
      rulesets: [before.rules, after.rules],
    }),
    sections: [
      ...comparisonSections([before.rules, after.rules], after.why, compareSamples(cells, a!, b!)),
      ...singleMapSections(cells, [
        { value: before.rules.name, samples: a! },
        { value: after.rules.name, samples: b! },
      ]),
    ],
  };
  say(toMarkdown(report));
  save("compare", report);
  return 0;
};

const sweep = async (): Promise<number> => {
  const { path } = options;
  const base = loadRules(options.rules).rules;
  const metrics = list(options.metric).map(metricById);
  const variants = positionals.slice(1).map((file) => loadRules(file).rules);
  if (variants.length === 0 && (path === undefined || options.values === undefined)) {
    throw new Error("sweep needs ruleset files, or --path and --values.");
  }
  // Values are JSON, so lists work too: --values '[1,2],[3,4]'.
  const values =
    variants.length > 0 ? [] : (JSON.parse(`[${options.values}]`) as readonly unknown[]);
  const rulesets = [
    ...variants,
    ...values.map((value) => changeRules(base, JSON.stringify(value), { [path!]: value })),
  ];
  const suites = chosenSuites(["rosters"]);
  const cellsFrom = (rules: typeof base): readonly Cell[] => cellsOf(suites, rules);
  const cells = cellsFrom(base);
  if (planOnly(cells, rulesets.length)) return 0;
  const results = await runCells({
    cells: rulesets.map(cellsFrom),
    rulesets,
    size,
    seed,
    workers,
    onProgress: progress,
  });
  const report: ReportDocument = {
    title:
      variants.length > 0
        ? `${variants.map(({ name }) => name).join(", ")} side by side`
        : `Values of ${path}`,
    intro: [precisionNote(cells, results[0]!)],
    manifest: createManifest({
      seed,
      size: describeSize(cells, size, rulesets.length),
      rulesets,
    }),
    sections: sweepSections({
      metrics,
      cells,
      points: results.map((samples, index) => ({ value: rulesets[index]!.name, samples })),
      target: options.target === undefined ? null : Number(options.target),
    }),
  };
  say(toMarkdown(report));
  save("sweep", report);
  return 0;
};

const check = async (): Promise<number> => {
  const { rules } = loadRules(options.rules);
  const targets = loadTargets(options.targets);
  const cells = cellsFor(cellsOf(SUITE_NAMES, rules), targets);
  if (planOnly(cells, 1)) return 0;
  const [samples] = await runCells({
    cells: [cells],
    rulesets: [rules],
    size,
    seed,
    workers,
    onProgress: progress,
  });
  const verdicts = judgeTargets(targets, cells, samples!);
  const count = (status: string): number =>
    verdicts.filter((verdict) => verdict.status === status).length;
  const report: ReportDocument = {
    title: `Balance targets: ${rules.name} rules`,
    intro: [
      `${count("pass")} pass, ${count("fail")} fail, ${count("unclear")} unclear (the interval straddles a limit; more blocks may settle it).`,
    ],
    manifest: createManifest({
      seed,
      size: describeSize(cells, size),
      rulesets: [rules],
    }),
    sections: [targetSection(verdicts)],
  };
  say(toMarkdown(report));
  save("check", report);
  return count("fail") > 0 ? 1 : 0;
};

const test = async (): Promise<number> => {
  const file = positionals[1];
  if (file === undefined) throw new Error("test needs a situation file.");
  const loaded = loadSituation(file);
  const cases =
    options.trials === undefined
      ? loaded
      : loaded.map((entry) => ({
          ...entry,
          situation: {
            ...entry.situation,
            trials: wholeNumber("trials", options.trials!, 1, 100_000),
          },
        }));
  const trials = cases.reduce((sum, entry) => sum + entry.situation.trials, 0);
  if (options["dry-run"] === true) {
    for (const entry of cases) say(entry.label);
    say(`${cases.length} cases, ${trials} trials.`);
    return 0;
  }
  const results = await runTrials(
    cases.map((entry) => entry.situation),
    seed,
    { workers, onProgress: progress },
  );
  const { sections, checks } = await situationReport(cases, results);
  const prepared = await prepareCase(cases[0]!.situation);
  const report: ReportDocument = {
    title: cases[0]!.situation.name,
    intro: [`${cases[0]!.situation.trials} trials for each of ${cases.length} cases.`],
    manifest: createManifest({
      seed,
      size: `${trials.toLocaleString("en-US")} trials`,
      rulesets: [prepared.rules],
    }),
    sections,
  };
  say(toMarkdown(report));
  save("test", report);
  return checks.some(({ status }) => status === "fail") ? 1 : 0;
};

const duel = async (): Promise<number> => {
  const { rules } = loadRules(options.rules);
  const duels = planDuels({
    classes: list(options.classes ?? "rifle,burst,auto,missile").map((name) =>
      oneOf<RobotClass>("class", name, ["rifle", "burst", "auto", "missile"]),
    ),
    distances: list(options.distances ?? "4,8,12").map((value) =>
      wholeNumber("distances", value, 1, 18),
    ),
    postures: list(options.postures ?? "upright").map((name) =>
      oneOf<Posture>("posture", name, ["upright", "ducking", "crouching"]),
    ),
    covers: list(options.covers ?? "open").map((name) =>
      oneOf<DuelCover>("cover", name, DUEL_COVERS),
    ),
    scanMargin: wholeNumber("scan-margin", options["scan-margin"], 0, 18),
    trials: wholeNumber("trials", options.trials ?? "400", 2, 100_000),
    rules: Object.fromEntries(diffRules(ORIGINAL_RULES, rules).map(({ path, to }) => [path, to])),
  });
  const situations = duels.map((entry) => entry.situation.situation);
  const trials = situations.reduce((sum, situation) => sum + situation.trials, 0);
  if (options["dry-run"] === true) {
    say(`${duels.length / 2} duels, ${trials} trials.`);
    return 0;
  }
  const results = await runTrials(situations, seed, { workers, onProgress: progress });
  const report: ReportDocument = {
    title: `Duels: ${rules.name} rules`,
    intro: [
      `One robot against one, both in Scan & Fire with the Maximum Distance set ${options["scan-margin"]} tiles beyond the real distance. Both or neither destroyed counts as half a win.`,
    ],
    manifest: createManifest({
      seed,
      size: `${trials.toLocaleString("en-US")} trials`,
      rulesets: [rules],
    }),
    sections: duelSections(duels, results),
  };
  say(toMarkdown(report));
  save("duel", report);
  return 0;
};

const CORNER_NAMES = ["NW", "NE", "SE", "SW"] as const;

const match = async (): Promise<number> => {
  const teamStyles = positionals.slice(1);
  if (teamStyles.length < 2 || teamStyles.length > 4) throw new Error("match needs 2 to 4 styles.");
  const { rules } = loadRules(options.rules);
  // Rosters are given per Team, separated by "/": --rosters rifle,rifle/auto,auto
  const rosters = options.rosters
    ?.split("/")
    .map((roster) =>
      list(roster).map((name) =>
        oneOf<RobotClass>("class", name, ["rifle", "burst", "auto", "missile"]),
      ),
    );
  const corners = list(options.corners ?? "NW,SE,NE,SW").map(
    (name) => CORNER_NAMES.indexOf(oneOf("corner", name, CORNER_NAMES)) as HomeSlot,
  );
  const played = playMatch(
    {
      seed,
      arena,
      formation: "standard",
      turnLengthSeconds: DEFAULT_TURN_SECONDS,
      maxTurns: MAX_TURNS,
      explosives: true,
      teams: teamStyles.map((style, index) => ({
        style,
        roster: rosters?.[index] ?? rules.formations.standard.rosters.melee,
        homeSlot: corners[index]!,
      })),
    },
    await loadArena(arena),
    rules,
  );
  let before = played.initialState;
  for (const turn of played.turns) {
    say(`Turn ${turn.orders.turnNumber}`);
    for (const line of tellTurn(before, turn.events)) say(`  ${line}`);
    before = turn.after;
  }
  const { winner, turns } = played.record;
  say(
    winner === null
      ? `No winner after ${turns} turns.`
      : `t${winner + 1} (${teamStyles[winner]}) wins in ${turns} turns with ${played.record.teams[winner]!.survivors} robots left.`,
  );
  if (options.replay !== undefined) {
    if (rules !== rulesFor(played.initialState.config)) {
      throw new Error("A replay file cannot hold changed rules; use --rules tuned or original.");
    }
    const log = createReplayLog({
      initialState: played.initialState,
      turns: played.turns.map(({ seed: turnSeed, orders }) => ({ seed: turnSeed, orders })),
    });
    writeFileSync(options.replay, `${serializeReplay(log)}\n`);
    say(`Replay saved to ${options.replay}`);
  }
  return 0;
};

const analyze = (): number => {
  const files = positionals.slice(1);
  if (files.length === 0) throw new Error("analyze needs at least one replay file.");
  const samples = files.map((file, block): Sample => {
    const log = deserializeReplay(readFileSync(file, "utf8"));
    const recorder = new Recorder(log.initialState);
    let state = log.initialState;
    for (const turn of log.turns) {
      const result = resolveTurn({ state, orders: turn.orders, seed: turn.seed });
      if (result.outcome !== "resolved") throw new Error(`${file}: ${result.message}`);
      recorder.turn(turn.orders, result.events, result.nextState);
      state = result.nextState;
    }
    return {
      block,
      contenders: log.initialState.teams.map((_, index) => index),
      homeSlots: log.initialState.teams.map((team) => team.homeSlot),
      record: recorder.finish(),
    };
  });
  for (const metric of METRICS) {
    const value = measure(metric, samples);
    if (Number.isFinite(value.mean)) {
      say(`${metric.label.padEnd(52)} ${formatInterval(value, metric.unit)}`);
    }
  }
  for (const { title, rows } of SHOT_TABLES) {
    say(`\n${title}`);
    for (const { label, keep } of rows) {
      const value = measure(hitRate("", "", keep), samples);
      if (Number.isFinite(value.mean)) {
        say(`  ${label.padEnd(24)} hit rate ${formatInterval(value, "share")}`);
      }
    }
  }
  return 0;
};

const rulesCommand = (): number => {
  const [, argument] = positionals;
  if (argument?.endsWith(".json") === true) {
    readJson(argument);
    const { rules, why } = loadRules(argument);
    say(`${rules.name} is valid.${why === undefined ? "" : ` ${why}`}`);
    for (const { path, from, to } of diffRules(TUNED_RULES, rules)) {
      say(`  ${path}: ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
    }
    return 0;
  }
  const { rules } = loadRules(options.rules);
  for (const [path, value] of listRules(rules)) {
    if (argument === undefined || path.toLowerCase().includes(argument.toLowerCase())) {
      say(`${path} = ${JSON.stringify(value)}`);
    }
  }
  return 0;
};

const COMMANDS: Readonly<Record<string, () => number | Promise<number>>> = {
  baseline,
  compare,
  sweep,
  check,
  test,
  duel,
  match,
  analyze,
  rules: rulesCommand,
};

try {
  const command = COMMANDS[positionals[0] ?? ""];
  if (options.help === true || command === undefined) {
    say(HELP);
    if (options.help !== true && positionals.length > 0) {
      throw new Error(`Unknown command "${positionals[0]}".`);
    }
    for (const [name, about] of Object.entries(SUITES)) say(`  ${name.padEnd(15)} ${about}`);
  } else {
    if (!isArenaName(arena)) throw new Error(`Unknown map "${arena}".`);
    process.exitCode = await command();
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
