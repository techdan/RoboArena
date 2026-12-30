import { describe, expect, it } from "vitest";
import type { MovieCue } from "../../renderer/movieFeed";
import { CalloutPool } from "./callouts";

const pool = () => new CalloutPool((id) => id.startsWith("me"));
const hit = (robotId: string, amount: number): MovieCue => ({
  tick: 1,
  kind: "damage",
  robotId,
  at: { x: 3, y: 3 },
  amount,
  share: amount / 100,
  damageKind: "direct",
});
const landed = (x: number, result: "miss" | "blocked" | "hit"): MovieCue => ({
  tick: 1,
  kind: "impact",
  weapon: "rifle",
  at: { x, y: 1 },
  result,
});

describe("call-outs", () => {
  it("adds a burst on one robot into one number that grows", () => {
    const calls = pool();
    calls.add(hit("foe", 12));
    calls.advance(0.2);
    calls.add(hit("foe", 14));
    calls.add(hit("me", 9));
    expect(calls.showing.map(({ text, own }) => [text, own])).toEqual([
      ["−26", false],
      ["−9", true],
    ]);
    expect(calls.showing[0]?.weight).toBeCloseTo(0.26);
  });

  it("starts a new number once the burst is over", () => {
    const calls = pool();
    calls.add(hit("foe", 12));
    calls.advance(0.7);
    calls.add(hit("foe", 14));
    expect(calls.showing.map(({ text }) => text)).toEqual(["−12", "−14"]);
  });

  it("counts misses on one tile, and says nothing about a shot that hit", () => {
    const calls = pool();
    calls.add(landed(5, "miss"));
    calls.add(landed(5, "miss"));
    calls.add(landed(6, "blocked"));
    calls.add(landed(7, "hit"));
    expect(calls.showing.map(({ text }) => text)).toEqual(["Miss ×2", "Blocked"]);
  });

  it("keeps the words while paused and drops them when their time is up", () => {
    const calls = pool();
    calls.add(hit("foe", 12));
    calls.advance(0);
    expect(calls.showing).toHaveLength(1);
    calls.advance(5);
    expect(calls.showing).toHaveLength(0);
  });

  it("drops misses before damage when too much happens at once", () => {
    const calls = pool();
    calls.add(landed(0, "miss"));
    for (let robot = 0; robot < 14; robot += 1) calls.add(hit(`foe-${robot}`, 10));
    expect(calls.showing).toHaveLength(14);
    expect(calls.showing.every(({ kind }) => kind === "damage")).toBe(true);
  });

  it("says once where an enemy was first spotted, and counts those met together", () => {
    const calls = pool();
    const seen = (robotId: string, x: number): MovieCue => ({
      tick: 1,
      kind: "spotted",
      robotId,
      at: { x, y: 2 },
    });
    calls.add(seen("foe-1", 4));
    calls.add(seen("foe-2", 4));
    calls.add(seen("foe-3", 9));
    calls.add(seen("foe-1", 5));
    expect(calls.showing.map(({ text, robotId }) => [text, robotId])).toEqual([
      ["Spotted ×2", null],
      ["Spotted", null],
    ]);
    calls.clear();
    calls.add(seen("foe-1", 5));
    expect(calls.showing).toHaveLength(1);
  });

  it("puts a robot's loss on the same line as the damage that did it", () => {
    const calls = pool();
    const down = (robotId: string): MovieCue => ({
      tick: 2,
      kind: "destroyed",
      robotId,
      at: { x: 3, y: 3 },
    });
    calls.add(hit("me", 80));
    calls.advance(0.3);
    calls.add(down("me"));
    calls.add(hit("me", 20));
    calls.add(down("foe"));
    expect(calls.showing.map(({ text, weight }) => [text, weight])).toEqual([
      ["−100 Lost", 1],
      ["Destroyed", 1],
    ]);
  });
});
