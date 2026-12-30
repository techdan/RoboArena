/** For tests: an engine and a picture that only keep notes, on clocks moved by hand. */

import type { SoundCue } from "../cues";
import type { Picture, PlayRequest, SoundOutput, Soundtrack } from "../soundtrack";

export interface Played extends PlayRequest {
  stoppedAt: number | null;
}

export const createNotebook = (length = 0.4) => {
  let time = 100;
  let shown = 0;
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
  const picture: Picture = {
    clock: () => shown,
    placeOf: (tile) => ({ pan: tile.x / 10, nearness: 0.5 }),
  };
  return {
    output,
    picture,
    played,
    now: () => time,
    /** Moves both clocks on; `pace` is how fast the picture's runs, 0 while it is stuck. */
    wait: (seconds: number, pace = 1) => {
      time += seconds;
      shown += seconds * pace;
    },
    /** The same in small steps, with the soundtrack checking what is due as it does live. */
    run: (track: Soundtrack, seconds: number, pace = 1) => {
      const step = 0.01;
      for (let left = seconds; left > 1e-9; left -= step) {
        time += step;
        shown += step * pace;
        track.advance();
      }
    },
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
