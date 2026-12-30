import { describe, expect, it } from "vitest";
import { createNotebook, cue, cuesAt } from "./__fixtures__/notebook";
import type { SoundCue } from "./cues";
import { rateForSpeed, Soundtrack } from "./soundtrack";

const setUp = (cues: readonly SoundCue[], length?: number) => {
  const book = createNotebook(length);
  return { book, track: new Soundtrack(book.output, cuesAt(...cues), book.picture) };
};

const roar = cue(0, 0, { effect: "missile-flight", seconds: 1, to: { x: 5, y: 1 } });

describe("a soundtrack stays in step with the picture", () => {
  it("plays each beat's cues when the beat is shown, after their delay", () => {
    const { book, track } = setUp([cue(0), cue(30, 0.2)]);
    track.beat(0, 1);
    book.run(track, 0.5);
    track.beat(30, 1);
    book.run(track, 0.5);
    expect(book.played.map((item) => item.when)).toEqual([100, expect.closeTo(100.7, 6)]);
  });

  it.each([
    [2, 100.1],
    [4, 100.05],
    [0.5, 100.4],
  ])("moves delays with the speed: %sx", (speed, when) => {
    const { book, track } = setUp([cue(0, 0.2)]);
    track.beat(0, speed);
    book.run(track, 1);
    // Never early, and at most one check late.
    expect(book.played[0]?.when).toBeGreaterThan(when - 1e-6);
    expect(book.played[0]?.when).toBeLessThan(when + 0.0101);
  });

  it("keeps a beat at the speed it began with, as the picture does", () => {
    const { book, track } = setUp([cue(0, 0.7), cue(15, 0.2)]);
    track.beat(0, 1);
    book.run(track, 0.2);
    track.beat(15, 4);
    book.run(track, 1);
    expect(book.played.map((item) => item.when)).toEqual([
      expect.closeTo(100.25, 6),
      expect.closeTo(100.7, 6),
    ]);
  });

  it("slows what is still to come while the picture runs in slow motion", () => {
    const { book, track } = setUp([cue(0, 0.6)]);
    track.beat(0, 1);
    book.run(track, 0.2);
    track.setPace(0.5);
    // 0.4 s of the picture is left, which now takes 0.8 s.
    book.run(track, 1, 0.5);
    expect(book.played).toHaveLength(1);
    expect(book.played[0]?.when).toBeCloseTo(101, 6);
  });

  it("waits for a picture that got stuck, and does not repeat or lose anything", () => {
    const { book, track } = setUp([cue(0), cue(0, 0.3), cue(0, 0.31)]);
    track.beat(0, 1);
    book.run(track, 0.2);
    // The graphics chip is busy for a second; the page itself keeps running.
    book.run(track, 1, 0);
    expect(book.played).toHaveLength(1);
    book.run(track, 0.5);
    expect(book.played.map((item) => item.when)).toEqual([
      100,
      expect.closeTo(101.3, 6),
      expect.closeTo(101.31, 6),
    ]);
  });

  it("does not start a blast whose own frame is the one that gets stuck", () => {
    const { book, track } = setUp([cue(0, 0.3)]);
    track.beat(0, 1);
    book.run(track, 0.29);
    book.run(track, 0.5, 0);
    expect(book.played).toHaveLength(0);
    book.run(track, 0.02);
    expect(book.played).toHaveLength(1);
  });

  it("lets a shot already ringing finish through slow motion", () => {
    const { book, track } = setUp([cue(0)]);
    track.beat(0, 1);
    book.run(track, 0.1);
    track.setPace(0.5);
    expect(book.played).toHaveLength(1);
    expect(book.played[0]?.stoppedAt).toBeNull();
  });

  it("stretches what is left of a missile's roar through slow motion", () => {
    const { book, track } = setUp([roar]);
    track.beat(0, 1);
    book.run(track, 0.4);
    track.setPace(0.5);
    expect(book.played[1]?.seconds).toBeCloseTo(1.2, 6);
    book.run(track, 0.6, 0.5);
    track.setPace(1);
    expect(book.played[2]?.seconds).toBeCloseTo(0.3, 6);
  });

  it("asks where a sound is on screen as it starts, and where it ends up", () => {
    const { book, track } = setUp([roar]);
    track.beat(0, 1);
    expect(book.played[0]).toMatchObject({ place: { pan: 0.1 }, toPlace: { pan: 0.5 } });
  });
});

describe("a soundtrack cleans up", () => {
  it("drops waiting sounds, quiets ringing ones and ends slow motion on a cut", () => {
    const { book, track } = setUp([cue(0), cue(0, 0.8), cue(300, 0.4)]);
    track.beat(0, 1);
    track.setPace(0.5);
    book.run(track, 0.1, 0.5);
    track.cut();
    expect(track.active).toBe(0);
    expect(book.played.map((item) => item.stoppedAt)).toEqual([expect.closeTo(100.1, 6)]);
    track.beat(300, 1);
    book.run(track, 2);
    expect(book.played).toHaveLength(2);
    expect(book.played[1]).toMatchObject({ when: expect.closeTo(100.5, 6), rate: 1 });
  });

  it("forgets sounds once they have finished", () => {
    const { book, track } = setUp([cue(0), cue(0, 0.1)], 0.4);
    track.beat(0, 1);
    expect(track.active).toBe(2);
    book.run(track, 1);
    expect(track.active).toBe(0);
  });

  it("copes with an engine that cannot play", () => {
    const { picture } = createNotebook();
    const track = new Soundtrack({ now: () => 0, play: () => null }, cuesAt(cue(0)), picture);
    track.beat(0, 1);
    track.setPace(0.5);
    track.cut();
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
