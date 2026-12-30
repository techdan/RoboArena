import { describe, expect, it } from "vitest";
import { openingFor } from "./movieOpening";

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
