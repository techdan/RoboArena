/**
 * Runs matches and trials in parallel processes. Results come back in the order
 * the tasks were given and depend only on their seeds, never on the number of
 * workers.
 */

import { fork, type ChildProcess } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import type { Ruleset } from "../../engine/ruleset";
import type { MatchSpec } from "./match";
import type { MatchRecord } from "./record";
import type { Situation, TrialResult } from "./situation";
import {
  doTask,
  type FromWorker,
  type Task,
  type TaskResult,
  type ToWorker,
  type WorkContext,
} from "./worker";

export interface PoolOptions {
  readonly workers?: number;
  readonly onProgress?: (done: number, total: number) => void;
}

/** Half the machine: people keep working while the lab runs. */
export const defaultWorkers = (): number => Math.max(1, availableParallelism() >> 1);

/** Small enough that the last batches finish together. */
const BATCH = 4;

const runTasks = async (
  tasks: readonly Task[],
  context: WorkContext,
  options: PoolOptions,
): Promise<readonly TaskResult[]> => {
  const workers = Math.min(options.workers ?? defaultWorkers(), Math.ceil(tasks.length / BATCH));
  const results: TaskResult[] = [];
  let done = 0;
  const report = (count: number): void => {
    done += count;
    options.onProgress?.(done, tasks.length);
  };
  if (workers <= 1) {
    for (const task of tasks) {
      results.push(await doTask(task, context));
      report(1);
    }
    return results;
  }

  const children: ChildProcess[] = [];
  let next = 0;
  const work = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const child = fork(fileURLToPath(new URL("./worker.ts", import.meta.url)), {
        execArgv: ["--import", "tsx"],
        env: { ...process.env, ROBOARENA_LAB_WORKER: "1" },
      });
      children.push(child);
      const send = (message: ToWorker): void => void child.send(message);
      child.on("error", reject);
      child.on("exit", (code) => reject(new Error(`A lab worker stopped (code ${code}).`)));
      child.on("message", (message: FromWorker) => {
        if (message.kind === "failed") {
          reject(new Error(message.message));
          return;
        }
        if (message.kind === "done") {
          for (const [index, result] of message.results) results[index] = result;
          report(message.results.length);
        }
        const batch = tasks.slice(next, next + BATCH).map((task, i) => [next + i, task] as const);
        next += batch.length;
        if (batch.length === 0) resolve();
        else send({ kind: "tasks", tasks: batch });
      });
      send({ kind: "context", context });
    });
  try {
    await Promise.all(Array.from({ length: workers }, work));
  } finally {
    for (const child of children) child.kill();
  }
  return results;
};

export interface Job {
  /** Index into the rulesets given to `runJobs`. */
  readonly ruleset: number;
  readonly spec: MatchSpec;
}

export const runJobs = async (
  jobs: readonly Job[],
  rulesets: readonly Ruleset[],
  options: PoolOptions = {},
): Promise<readonly MatchRecord[]> =>
  (await runTasks(
    jobs.map((job) => ({ kind: "match", ...job })),
    { rulesets, situations: [] },
    options,
  )) as readonly MatchRecord[];

const TRIALS_PER_TASK = 25;

/** Plays every situation its own number of trials; one list of results each. */
export const runTrials = async (
  situations: readonly Situation[],
  seed: string,
  options: PoolOptions = {},
): Promise<readonly (readonly TrialResult[])[]> => {
  const tasks = situations.flatMap(({ trials }, situation) =>
    Array.from({ length: Math.ceil(trials / TRIALS_PER_TASK) }, (_, index) => ({
      kind: "trials" as const,
      situation,
      // Every case rolls the same dice, so differences between cases are not luck.
      seed,
      first: index * TRIALS_PER_TASK,
      count: Math.min(TRIALS_PER_TASK, trials - index * TRIALS_PER_TASK),
    })),
  );
  const results = await runTasks(tasks, { rulesets: [], situations }, options);
  const grouped: TrialResult[][] = situations.map(() => []);
  tasks.forEach((task, index) =>
    grouped[task.situation]!.push(...(results[index] as readonly TrialResult[])),
  );
  return grouped;
};
