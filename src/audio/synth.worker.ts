/** Generates effects off the main thread. See `bank.ts`. */

import type { TakeRequest, TakeResult } from "./bank";
import { renderEffect } from "./synth";

/** The part of a worker's scope used here; the page's own type is a Window. */
interface WorkerScope {
  onmessage: ((event: MessageEvent<readonly TakeRequest[]>) => void) | null;
  postMessage(message: TakeResult, transfer: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.onmessage = (event) => {
  for (const { id, take } of event.data) {
    const samples = renderEffect(id, take);
    scope.postMessage({ id, take, samples }, [samples.buffer]);
  }
};
