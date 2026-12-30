import { describe, expect, it } from "vitest";
import type { SoundCue } from "./cues";
import { rateForSpeed, Soundtrack, type PlayRequest, type SoundOutput } from "./soundtrack";

interface Played extends PlayRequest {
  stoppedAt: number | null;
}

/** An engine that only keeps notes, with a clock the test moves by hand. */
const createNotebook = (length = 0.4) => {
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
    at: () => time,
    /** Sounds that were allowed to begin. */
    heard: () =>
      played.filter(
        (item) => item.when <= time && (item.stoppedAt === null || item.stoppedAt > item.when),
      ),
  };
};

const cue = (tick: number, delay = 0, extra: Partial<SoundCue> = {}): SoundCue => ({
  tick,
  delay,
  effect: "rifle-shot",
  gain: 1,
  at: { x: 1, y: 1 },
  ...extra,
});

const cuesAt = (...list: readonly SoundCue[]) => {
  const map = new Map<number, SoundCue[]>();
  for (const item of list) map.set(item.tick, [...(map.get(item.tick) ?? []), item]);
  return map;
};

describe("a soundtrack stays in step with the picture", () => {
  it("plays each beat's cues when the beat is shown, after their delay", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(30, 0.2)));
    track.beat(0, "play", 1);
    book.wait(0.5);
    track.beat(30, "play", 1);
    expect(book.played.map((item) => item.when)).toEqual([100, 100.7]);
  });

  it.each([
    [2, 100.1],
    [4, 100.05],
    [0.5, 100.4],
    [0.25, 100.8],
  ])("moves delays with the speed: %sx", (speed, when) => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.2)));
    track.beat(0, "play", speed);
    expect(book.played[0]?.when).toBeCloseTo(when, 6);
  });

  it("sets waiting sounds again when slow motion begins mid-beat", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.4)));
    track.beat(0, "play", 1);
    book.wait(0.2);
    track.setSpeed(0.25);
    // 0.2 s of movie is left, which now takes 0.8 s.
    expect(book.played).toHaveLength(2);
    expect(book.played[0]?.stoppedAt).toBeCloseTo(100.2, 6);
    expect(book.played[1]?.when).toBeCloseTo(101, 6);
    book.wait(1);
    expect(book.heard()).toHaveLength(1);
  });

  it("lets a shot already ringing finish when the speed changes", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0)));
    track.beat(0, "play", 1);
    book.wait(0.1);
    track.setSpeed(0.25);
    expect(book.played).toHaveLength(1);
    expect(book.played[0]?.stoppedAt).toBeNull();
  });

  it("holds waiting sounds through a pause and plays them once afterwards", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.5)));
    track.beat(0, "play", 1);
    book.wait(0.3);
    track.pause();
    book.wait(60);
    expect(book.heard()).toHaveLength(0);
    track.resume();
    expect(book.played.at(-1)?.when).toBeCloseTo(book.at() + 0.2, 6);
    book.wait(0.3);
    expect(book.heard()).toHaveLength(1);
  });

  it("quiets what is sounding on a pause without repeating it on resume", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0)));
    track.beat(0, "play", 1);
    book.wait(0.1);
    track.pause();
    expect(book.played[0]?.stoppedAt).toBeCloseTo(100.1, 6);
    track.resume();
    expect(book.played).toHaveLength(1);
  });

  it("carries a missile's roar on from where the pause cut it", () => {
    const book = createNotebook();
    const flight = cue(0, 0, { effect: "missile-flight", seconds: 1, to: { x: 5, y: 1 } });
    const track = new Soundtrack(book.output, cuesAt(flight));
    track.beat(0, "play", 1);
    book.wait(0.4);
    track.pause();
    track.resume();
    expect(book.played[1]?.seconds).toBeCloseTo(0.6, 6);
  });
});

describe("a jump never plays old sounds", () => {
  const manyCues = cuesAt(...Array.from({ length: 60 }, (_, index) => cue(index * 15)));

  it("is silent on a seek, whichever way it goes", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, manyCues);
    track.beat(0, "seek", 1);
    track.beat(600, "seek", 1);
    track.beat(300, "seek", 1);
    expect(book.played).toHaveLength(0);
  });

  it("drops waiting sounds and quiets ringing ones when the viewer jumps", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(0, 0.8), cue(300)));
    track.beat(0, "play", 1);
    book.wait(0.1);
    track.beat(300, "seek", 1);
    expect(book.played.map((item) => item.stoppedAt)).toEqual([100.1, 100.1]);
    expect(track.active).toBe(0);
  });

  it("starts from where it landed once playback goes on", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, manyCues);
    track.beat(600, "seek", 1);
    track.beat(615, "play", 1);
    expect(book.played).toHaveLength(1);
  });

  it("treats going backwards as a jump even when told otherwise", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, manyCues);
    track.beat(600, "play", 1);
    track.beat(300, "play", 1);
    expect(book.played).toHaveLength(1);
  });

  it("joins beats one slow frame passed over, and lets older ones go", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, manyCues);
    track.beat(0, "play", 1);
    // Three beats in one frame: the one just passed still counts, 15 does not.
    track.beat(45, "play", 1);
    expect(book.played).toHaveLength(3);
    // A tab left asleep comes back far ahead.
    track.beat(840, "play", 1);
    expect(book.played.length - 3).toBeLessThanOrEqual(2);
  });

  it("sounds a single step forward, and only that beat", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(5), cue(10), cue(15)));
    track.beat(0, "seek", 1);
    track.beat(10, "step", 1);
    expect(book.played).toHaveLength(1);
  });

  it("sounds a beat once when it is reported twice", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0)));
    track.beat(0, "seek", 1);
    track.beat(0, "play", 1);
    track.beat(0, "play", 1);
    expect(book.played).toHaveLength(1);
  });

  it("plays the opening beat again after a restart", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0)));
    track.beat(0, "play", 1);
    track.beat(0, "seek", 1);
    track.beat(0, "play", 1);
    expect(book.played).toHaveLength(2);
  });
});

describe("a soundtrack cleans up", () => {
  it("forgets sounds once they have finished", () => {
    const book = createNotebook(0.4);
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(0, 0.1)));
    track.beat(0, "play", 1);
    expect(track.active).toBe(2);
    book.wait(1);
    expect(track.active).toBe(0);
  });

  it("stops everything when the movie closes", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(0, 0.6)));
    track.beat(0, "play", 1);
    track.dispose();
    expect(book.played.every((item) => item.stoppedAt !== null)).toBe(true);
    book.wait(2);
    track.resume();
    expect(book.played).toHaveLength(2);
  });

  it("copes with an engine that cannot play", () => {
    const track = new Soundtrack({ now: () => 0, play: () => null }, cuesAt(cue(0)));
    track.beat(0, "play", 1);
    track.pause();
    track.resume();
    expect(track.active).toBe(0);
  });
});

describe("pitch at other speeds", () => {
  it("deepens slow motion gently and leaves fast playback alone", () => {
    expect(rateForSpeed(1)).toBe(1);
    expect(rateForSpeed(4)).toBe(1);
    expect(rateForSpeed(0.5)).toBeCloseTo(0.81, 2);
    expect(rateForSpeed(0.25)).toBeCloseTo(0.66, 2);
    expect(rateForSpeed(0.01)).toBe(0.6);
  });
});
