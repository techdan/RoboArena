/** Worker process of the balance lab: does the tasks it is sent (see pool.ts). */

import type { Ruleset } from "../../engine/ruleset";
import type { Arena } from "../../engine/types";
import { loadArena, type ArenaName } from "../../lib/arenas";
import { playMatch, type MatchSpec } from "./match";
import type { MatchRecord } from "./record";
import {
  playTrial,
  prepareCase,
  trialResult,
  type PreparedCase,
  type Situation,
  type TrialResult,
} from "./situation";

export interface WorkContext {
  readonly rulesets: readonly Ruleset[];
  readonly situations: readonly Situation[];
}

export type Task =
  | { readonly kind: "match"; readonly ruleset: number; readonly spec: MatchSpec }
  | {
      readonly kind: "trials";
      readonly situation: number;
      readonly seed: string;
      readonly first: number;
      readonly count: number;
    };

export type TaskResult = MatchRecord | readonly TrialResult[];

export type ToWorker =
  | { readonly kind: "context"; readonly context: WorkContext }
  | { readonly kind: "tasks"; readonly tasks: readonly (readonly [number, Task])[] };

export type FromWorker =
  | { readonly kind: "ready" }
  | { readonly kind: "done"; readonly results: readonly (readonly [number, TaskResult])[] }
  | { readonly kind: "failed"; readonly message: string };

/** Each map is parsed once, so the bots' per-map route caches are shared by its matches. */
const arenas = new Map<ArenaName, Arena>();
const prepared = new Map<Situation, PreparedCase>();

export const doTask = async (task: Task, context: WorkContext): Promise<TaskResult> => {
  if (task.kind === "trials") {
    const situation = context.situations[task.situation]!;
    let ready = prepared.get(situation);
    if (ready === undefined) {
      ready = await prepareCase(situation);
      prepared.set(situation, ready);
    }
    const results: TrialResult[] = [];
    for (let trial = task.first; trial < task.first + task.count; trial += 1) {
      const { recorder } = playTrial(ready, `${task.seed}/${trial}`);
      results.push(trialResult(ready, recorder));
    }
    return results;
  }
  const { spec } = task;
  let arena = arenas.get(spec.arena);
  if (arena === undefined) {
    arena = await loadArena(spec.arena);
    arenas.set(spec.arena, arena);
  }
  const { record, droppedSegments } = playMatch(spec, arena, context.rulesets[task.ruleset]);
  if (droppedSegments > 0) {
    throw new Error(`Seed "${spec.seed}": a bot planned ${droppedSegments} illegal commands.`);
  }
  return record;
};

if (process.send !== undefined && process.env["ROBOARENA_LAB_WORKER"] === "1") {
  const send = (message: FromWorker): void => void process.send!(message);
  let context: WorkContext = { rulesets: [], situations: [] };
  process.on("message", (message: ToWorker) => {
    if (message.kind === "context") {
      ({ context } = message);
      send({ kind: "ready" });
      return;
    }
    void (async () => {
      const results: [number, TaskResult][] = [];
      for (const [index, task] of message.tasks) results.push([index, await doTask(task, context)]);
      send({ kind: "done", results });
    })().catch((error: unknown) =>
      send({ kind: "failed", message: error instanceof Error ? error.message : String(error) }),
    );
  });
}
