import { describe, expect, it } from "vitest";
import { createNotebook, cue, cuesAt } from "./__fixtures__/notebook";
import { rateForSpeed, Soundtrack } from "./soundtrack";

describe("a soundtrack stays in step with the picture", () => {
  it("plays each beat's cues when the beat is shown, after their delay", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(30, 0.2)));
    track.beat(0, 1);
    book.wait(0.5);
    track.beat(30, 1);
    expect(book.played.map((item) => item.when)).toEqual([100, 100.7]);
  });

  it.each([
    [2, 100.1],
    [4, 100.05],
    [0.5, 100.4],
  ])("moves delays with the speed: %sx", (speed, when) => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.2)));
    track.beat(0, speed);
    expect(book.played[0]?.when).toBeCloseTo(when, 6);
  });

  it("keeps a beat at the speed it began with, as the picture does", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.7), cue(15, 0.2)));
    track.beat(0, 1);
    book.wait(0.2);
    track.beat(15, 4);
    expect(book.played.map((item) => item.when)).toEqual([100.7, 100.25]);
    expect(book.played[0]?.stoppedAt).toBeNull();
  });

  it("sets waiting sounds again when slow motion begins and ends", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0, 0.6)));
    track.beat(0, 1);
    book.wait(0.2);
    track.setPace(0.5);
    // 0.4 s of the scene is left, which now takes 0.8 s.
    expect(book.played[0]?.stoppedAt).toBeCloseTo(100.2, 6);
    expect(book.played[1]?.when).toBeCloseTo(101, 6);
    book.wait(0.4);
    track.setPace(1);
    expect(book.played[2]?.when).toBeCloseTo(100.8, 6);
    book.wait(1);
    expect(book.heard()).toHaveLength(1);
  });

  it("lets a shot already ringing finish through slow motion", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0)));
    track.beat(0, 1);
    book.wait(0.1);
    track.setPace(0.5);
    expect(book.played).toHaveLength(1);
    expect(book.played[0]?.stoppedAt).toBeNull();
  });

  it("stretches what is left of a missile's roar through slow motion", () => {
    const book = createNotebook();
    const flight = cue(0, 0, { effect: "missile-flight", seconds: 1, to: { x: 5, y: 1 } });
    const track = new Soundtrack(book.output, cuesAt(flight));
    track.beat(0, 1);
    book.wait(0.4);
    track.setPace(0.5);
    expect(book.played[1]?.seconds).toBeCloseTo(1.2, 6);
    book.wait(0.6);
    track.setPace(1);
    expect(book.played[2]?.seconds).toBeCloseTo(0.3, 6);
  });

  it("asks where a sound is on screen when it starts, and where it ends up", () => {
    const book = createNotebook();
    const flight = cue(0, 0, { effect: "missile-flight", seconds: 1, to: { x: 5, y: 1 } });
    const track = new Soundtrack(book.output, cuesAt(flight), (tile) => ({
      pan: tile.x / 10,
      nearness: 0.5,
    }));
    track.beat(0, 1);
    expect(book.played[0]).toMatchObject({ place: { pan: 0.1 }, toPlace: { pan: 0.5 } });
  });
});

describe("a soundtrack cleans up", () => {
  it("drops waiting sounds, quiets ringing ones and ends slow motion on a cut", () => {
    const book = createNotebook();
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(0, 0.8), cue(300, 0.4)));
    track.beat(0, 1);
    track.setPace(0.5);
    book.wait(0.1);
    track.cut();
    expect(book.played.every((item) => item.stoppedAt !== null)).toBe(true);
    expect(track.active).toBe(0);
    track.beat(300, 1);
    expect(book.played.at(-1)?.when).toBeCloseTo(book.now() + 0.4, 6);
  });

  it("forgets sounds once they have finished", () => {
    const book = createNotebook(0.4);
    const track = new Soundtrack(book.output, cuesAt(cue(0), cue(0, 0.1)));
    track.beat(0, 1);
    expect(track.active).toBe(2);
    book.wait(1);
    expect(track.active).toBe(0);
  });

  it("copes with an engine that cannot play", () => {
    const track = new Soundtrack({ now: () => 0, play: () => null }, cuesAt(cue(0)));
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
