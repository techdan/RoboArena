import { describe, expect, it } from "vitest";
import { openingFor, setsOff, type Playhead } from "./movieOpening";

const fresh = { reducedMotion: false, pausedEarlier: false, index: 0, lastIndex: 40 };

describe("how a movie opens", () => {
  it("plays by itself, also when picking up where the viewer left", () => {
    expect(openingFor(fresh)).toBe("play");
    expect(openingFor({ ...fresh, index: 12 })).toBe("play");
  });

  it("waits for a press under reduced motion or after an earlier pause", () => {
    expect(openingFor({ ...fresh, reducedMotion: true })).toBe("wait");
    expect(openingFor({ ...fresh, pausedEarlier: true, index: 12 })).toBe("wait");
  });

  it("goes to the recap when the movie was already watched", () => {
    expect(openingFor({ ...fresh, index: 40 })).toBe("recap");
    expect(openingFor({ ...fresh, index: 40, reducedMotion: true })).toBe("recap");
  });

  it("still announces a turn in which nothing at all happened", () => {
    expect(openingFor({ ...fresh, index: 0, lastIndex: 0 })).toBe("play");
  });
});

describe("when the opening drop plays", () => {
  const at = (index: number, playing: boolean, showing = 0): Playhead => ({
    index,
    playing,
    showing,
  });

  it("plays when playback starts on the first moment", () => {
    expect(setsOff(at(0, false), at(0, true))).toBe(true);
    expect(setsOff(at(40, false), at(0, true, 1))).toBe(true);
  });

  it("plays when the movie is sent back to the start while it is playing", () => {
    expect(setsOff(at(12, true), at(0, true, 1))).toBe(true);
    // The arrow keys on the time line and links in the log jump without pausing.
    expect(setsOff(at(12, true), at(0, true))).toBe(true);
  });

  it("plays again when the viewer starts over during the drop itself", () => {
    expect(setsOff(at(0, true), at(0, true, 1))).toBe(true);
  });

  it("does not play at any other time", () => {
    expect(setsOff(at(0, true), at(0, true))).toBe(false);
    expect(setsOff(at(0, true), at(1, true))).toBe(false);
    expect(setsOff(at(12, false), at(12, true))).toBe(false);
    expect(setsOff(at(12, false), at(0, false))).toBe(false);
    expect(setsOff(at(0, true), at(0, false))).toBe(false);
  });
});
