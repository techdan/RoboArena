/** Kills get one short slow motion each, never stacked into a stutter. */

import { describe, expect, it } from "vitest";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import showcase from "../lib/replays/showcase.json";
import {
  KILL_HOLD_RATE,
  KILL_HOLD_SECONDS,
  killHoldRate,
  killHoldSeconds,
  mayHold,
} from "./killHold";

/** The ticks that get a hold when every kill is in view. */
const heldTicks = (kills: readonly number[]) => {
  const held: number[] = [];
  for (const tick of kills) if (mayHold(tick, held.at(-1) ?? null)) held.push(tick);
  return held;
};

describe("held kills", () => {
  it("skip kills within a second of the last held one, then start again", () => {
    expect(heldTicks([10, 40, 69, 70])).toEqual([10, 70]);
  });

  it("give several deaths on one tick a single hold", () => {
    expect(heldTicks([10, 10, 10])).toEqual([10]);
  });

  it("stay few in a bloody turn", () => {
    const events = showcase.events as unknown as ParticipantResolutionEvent[];
    const kills = events.filter((event) => event.kind === "destroyed").map((event) => event.tick);
    expect(kills).toHaveLength(11);
    expect(heldTicks(kills)).toHaveLength(4);
  });
});

describe("hold length", () => {
  it("halves at 2x and disappears at 4x", () => {
    expect([0.5, 1, 2, 4].map(killHoldSeconds)).toEqual([
      KILL_HOLD_SECONDS,
      KILL_HOLD_SECONDS,
      KILL_HOLD_SECONDS / 2,
      0,
    ]);
  });
});

describe("hold rate", () => {
  it("starts slow, never stops the movie, and eases back to full speed", () => {
    const rates = Array.from({ length: 46 }, (_, i) => killHoldRate(i / 100, 0.45));
    expect(rates[0]).toBeCloseTo(KILL_HOLD_RATE);
    expect(rates.at(-1)).toBe(1);
    rates.slice(1).forEach((rate, i) => {
      expect(rate).toBeGreaterThanOrEqual(rates[i]!);
      expect(rate - rates[i]!).toBeLessThan(0.08);
    });
  });
});
