/**
 * Holds the finished takes of every effect. They are generated once, in a
 * background worker so the 3D movie never waits on them, with the main thread as
 * a fallback where workers are not available.
 */

import { EFFECT_IDS, effectDefinition, type EffectId } from "./catalog";
import type { Signal } from "./synth/dsp";

export interface TakeRequest {
  readonly id: EffectId;
  readonly take: number;
}

export interface TakeResult extends TakeRequest {
  readonly samples: Signal;
}

/** Makes takes somewhere, in order, and reports each as it is ready. */
export interface TakeMaker {
  make(requests: readonly TakeRequest[], done: (result: TakeResult) => void): void;
  dispose(): void;
}

/** Most needed first: controls, then one take of everything, then the variety. */
export const bankOrder = (): readonly TakeRequest[] => {
  const all = EFFECT_IDS.flatMap((id) =>
    Array.from({ length: effectDefinition(id).variants }, (_, take) => ({ id, take })),
  );
  const rank = ({ id, take }: TakeRequest): number =>
    effectDefinition(id).group === "interface" ? 0 : take === 0 ? 1 : 1 + take;
  return all
    .map((request, index) => ({ request, index }))
    .sort((left, right) => rank(left.request) - rank(right.request) || left.index - right.index)
    .map(({ request }) => request);
};

const createWorkerMaker = (): TakeMaker => {
  const worker = new Worker(new URL("./synth.worker.ts", import.meta.url), { type: "module" });
  let fallback: TakeMaker | null = null;
  return {
    make: (requests, done) => {
      const left = new Map(requests.map((request) => [`${request.id}#${request.take}`, request]));
      worker.onmessage = (event: MessageEvent<TakeResult>) => {
        left.delete(`${event.data.id}#${event.data.take}`);
        done(event.data);
      };
      // Some setups refuse workers only once they run; finish the job here.
      worker.onerror = () => {
        worker.terminate();
        fallback ??= createIdleMaker();
        fallback.make([...left.values()], done);
      };
      worker.postMessage(requests);
    },
    dispose: () => {
      worker.terminate();
      fallback?.dispose();
    },
  };
};

/** One take per idle moment on the main thread. */
export const createIdleMaker = (): TakeMaker => {
  let stopped = false;
  const later = (run: () => void): void => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 500 });
    else setTimeout(run, 30);
  };
  return {
    make: (requests, done) => {
      const queue = [...requests];
      void import("./synth").then(({ renderEffect }) => {
        const next = (): void => {
          const request = queue.shift();
          if (stopped || request === undefined) return;
          done({ ...request, samples: renderEffect(request.id, request.take) });
          later(next);
        };
        later(next);
      });
    },
    dispose: () => {
      stopped = true;
    },
  };
};

export const createTakeMaker = (): TakeMaker => {
  try {
    return createWorkerMaker();
  } catch {
    return createIdleMaker();
  }
};
