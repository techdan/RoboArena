/** For tests: an engine that only keeps notes, with a clock moved by hand. */

import type { SoundCue } from "../cues";
import type { PlayRequest, SoundOutput } from "../soundtrack";

export interface Played extends PlayRequest {
  stoppedAt: number | null;
}

export const createNotebook = (length = 0.4) => {
  let time = 100;
  const played: Played[] = [];
  const output: SoundOutput = {
    now: () => time,
    play: (request) => {
      const entry: Played = { ...request, stoppedAt: null };
      played.push(entry);
      return {
        startsAt: request.when,
        endsAt: request.when + (request.seconds ?? length),
        stop: () => {
          entry.stoppedAt = time;
        },
      };
    },
  };
  return {
    output,
    played,
    wait: (seconds: number) => {
      time += seconds;
    },
    now: () => time,
    /** Sounds that were allowed to begin. */
    heard: () =>
      played.filter(
        (item) => item.when <= time && (item.stoppedAt === null || item.stoppedAt > item.when),
      ),
  };
};

export const cue = (tick: number, delay = 0, extra: Partial<SoundCue> = {}): SoundCue => ({
  tick,
  delay,
  effect: "rifle-shot",
  gain: 1,
  at: { x: 1, y: 1 },
  ...extra,
});

export const cuesAt = (...list: readonly SoundCue[]): ReadonlyMap<number, readonly SoundCue[]> => {
  const map = new Map<number, SoundCue[]>();
  for (const item of list) map.set(item.tick, [...(map.get(item.tick) ?? []), item]);
  return map;
};
