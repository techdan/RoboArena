/** One clock drives the scene and the beats, so slow motion cannot split them. */

import { describe, expect, it } from "vitest";
import { MovieClock } from "./movieClock";

const FRAME = 1 / 60;
const run = (clock: MovieClock, seconds: number) => {
  for (let i = 0; i < Math.round(seconds / FRAME); i += 1) clock.advance(FRAME);
};

/** Plays beats the way the player does: each one starts the next a frame later. */
const play = (clock: MovieClock, beat: number, viewerSeconds: number) => {
  const shown: number[] = [];
  let due = true;
  for (let i = 0; i < Math.round(viewerSeconds / FRAME); i += 1) {
    if (due) {
      due = false;
      clock.startBeat(beat, () => {
        shown.push(clock.now);
        due = true;
      });
    }
    clock.advance(FRAME);
  }
  return shown;
};

describe("beats", () => {
  it("fire once, when their time is up", () => {
    const clock = new MovieClock();
    let fired = 0;
    clock.startBeat(0.25, () => (fired += 1));
    run(clock, 0.2);
    expect(fired).toBe(0);
    run(clock, 1);
    expect(fired).toBe(1);
  });

  it("keep pace over a long movie instead of adding up frame rounding", () => {
    const shown = play(new MovieClock(), 0.09, 90);
    expect(Math.abs(shown.length - 90 / 0.09)).toBeLessThanOrEqual(1);
  });

  it("do not fire after being cancelled by a pause or a seek", () => {
    const clock = new MovieClock();
    let fired = 0;
    const cancel = clock.startBeat(0.1, () => (fired += 1));
    run(clock, 0.05);
    cancel();
    run(clock, 1);
    expect(fired).toBe(0);
  });

  it("run in full after a pause rather than being skipped", () => {
    const clock = new MovieClock();
    clock.startBeat(0.1, () => undefined);
    run(clock, 5);
    const resumed = clock.now;
    let at = 0;
    clock.startBeat(0.3, () => (at = clock.now));
    run(clock, 1);
    expect(at - resumed).toBeGreaterThanOrEqual(0.3 - 1e-9);
  });

  it("ignore a late cancel from the beat before", () => {
    const clock = new MovieClock();
    let second = 0;
    const cancelFirst = clock.startBeat(0.05, () => undefined);
    run(clock, 0.1);
    clock.startBeat(0.05, () => (second += 1));
    cancelFirst();
    run(clock, 0.2);
    expect(second).toBe(1);
  });
});

describe("holds", () => {
  it("delay the next beat by the time the scene lost", () => {
    const plain = new MovieClock();
    const held = new MovieClock();
    held.hold(0.45);
    run(plain, 1);
    run(held, 1);
    const lost = plain.now - held.now;
    expect(lost).toBeGreaterThan(0.2);
    expect(lost).toBeLessThan(0.31);
  });

  it("end on their own, or at once when released by a seek", () => {
    const clock = new MovieClock();
    clock.hold(0.45);
    run(clock, 0.5);
    expect(clock.advance(FRAME)).toBe(FRAME);
    clock.hold(0.45);
    expect(clock.advance(FRAME)).toBeLessThan(FRAME / 2);
    clock.release();
    expect(clock.advance(FRAME)).toBe(FRAME);
  });

  it("do nothing when their length is zero", () => {
    const clock = new MovieClock();
    clock.hold(0);
    expect(clock.advance(FRAME)).toBe(FRAME);
  });

  it("never skip or repeat a beat", () => {
    const clock = new MovieClock();
    const order: number[] = [];
    let index = 0;
    const next = () => {
      clock.startBeat(0.1, () => {
        order.push((index += 1));
        if (index === 3) clock.hold(0.45);
        next();
      });
    };
    next();
    run(clock, 2);
    expect(order).toEqual(order.map((_, i) => i + 1));
    expect(order.length).toBeGreaterThanOrEqual(16);
    expect(order.length).toBeLessThanOrEqual(18);
  });
});
