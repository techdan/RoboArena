/** Every miss is explained by the rule that caused it. */

import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import { previewAim } from "../../planner/firingHelpers";
import { makeRobot } from "../../engine/__fixtures__/match";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { arenaWith, SHOOTER_AT, shotStory, type ShotSetup } from "./__fixtures__/shots";
import { watchedTurns } from "./__fixtures__/turns";
import { explainMiss } from "./missReasons";

const why = (setup: ShotSetup) => {
  const story = shotStory(setup);
  const shot = story.shots[0];
  if (shot === undefined) throw new Error("no shot");
  return explainMiss(story, shot);
};

describe("why a shot missed", () => {
  it("names cover and posture", () => {
    const setup: ShotSetup = {
      arena: arenaWith([{ at: { x: 8, y: 5 }, terrain: "low-wall" }]),
      enemyAt: { x: 9, y: 5 },
      enemyPosture: "crouching",
    };
    expect(why(setup)).toMatchObject({
      kind: "odds",
      text: expect.stringContaining("crouching behind a low wall"),
    });
  });

  it("gives the chance the planner showed for the same shot", () => {
    const enemyAt = { x: 17, y: 5 };
    const planned = previewAim(
      {
        arena: arenaWith(),
        shooter: makeRobot("me-r1", "team-1", "rifle", SHOOTER_AT),
        target: enemyAt,
        weapon: "rifle",
        authorizedContacts: [{ id: "foe-r2", label: "", tile: enemyAt, posture: "ducking" }],
      },
      ORIGINAL_RULES,
    ).estimates[0];
    expect(why({ enemyAt, enemyPosture: "ducking" })?.chancePercent).toBe(planned?.chancePercent);
  });

  it("names a scan distance set far wider than the target needed", () => {
    const wide = why({
      weapon: "rifle",
      fireMode: "scan",
      maxDistance: 18,
      enemyAt: { x: 10, y: 5 },
      enemyPosture: "crouching",
    });
    expect(wide?.kind).toBe("odds");
    expect(wide?.text).toMatch(/scan distance/);
    const tight = why({
      weapon: "rifle",
      fireMode: "scan",
      maxDistance: 8,
      enemyAt: { x: 10, y: 5 },
      enemyPosture: "crouching",
    });
    expect(tight?.text ?? "").not.toMatch(/scan distance/);
    expect(tight?.chancePercent ?? 0).toBeGreaterThan(wide?.chancePercent ?? 100);
  });

  it("puts a good shot that missed down to luck", () => {
    expect(why({ enemyAt: { x: 5, y: 5 } })).toMatchObject({ kind: "unlucky" });
  });

  it.each([
    ["sight-blocked", "wall", "A wall stood in the way."],
    ["angle-blocked", "behind", "It was behind the robot."],
  ] as const)("explains %s", (reason, kind, text) => {
    expect(why({ reason })).toEqual({ kind, text });
  });

  it("explains a target beyond reach", () => {
    expect(why({ reason: "out-of-range", enemyAt: { x: 22, y: 5 } })).toEqual({
      kind: "range",
      text: "It was 20 tiles away; weapons reach 18.",
    });
  });

  it("says when the target had walked off the tile in plain sight", () => {
    const step: ParticipantResolutionEvent = {
      tick: 30,
      seq: 1,
      kind: "move-step",
      robotId: "foe-r2",
      to: { x: 12, y: 6 },
    };
    expect(why({ aimedAt: { x: 12, y: 5 }, reason: "no-target", before: [step] })).toEqual({
      kind: "moved",
      text: "team-2 R2 had moved off that tile.",
    });
  });

  it("does not claim a robot lost from sight had moved", () => {
    const lost: ParticipantResolutionEvent = {
      tick: 30,
      seq: 1,
      kind: "enemy-lost",
      teamId: "team-1",
      enemyId: "foe-r2",
      lastSeenAt: { x: 12, y: 5 },
    };
    for (const reason of ["no-target", "hit-roll"] as const)
      expect(why({ reason, before: [lost] })).toEqual({
        kind: "empty",
        text: "team-2 R2 was out of sight by then.",
      });
  });

  it("says a tile had nobody on it", () => {
    expect(why({ aimedAt: { x: 9, y: 8 }, reason: "no-target" })).toEqual({
      kind: "empty",
      text: "No robot could be seen on that tile.",
    });
  });

  it("tells a grenade that drifted from one a wall stopped", () => {
    expect(
      why({
        weapon: "grenade-launcher",
        aimedAt: { x: 10, y: 5 },
        landedAt: { x: 10, y: 7 },
        enemyAt: { x: 20, y: 5 },
      }),
    ).toEqual({ kind: "drifted", text: "It came down 2 tiles from where it was aimed." });
    expect(
      why({
        arena: arenaWith([{ at: { x: 8, y: 5 }, terrain: "wall" }]),
        weapon: "missile-launcher",
        aimedAt: { x: 12, y: 5 },
        landedAt: { x: 7, y: 5 },
        enemyAt: { x: 20, y: 5 },
      }),
    ).toEqual({ kind: "stopped", text: "A wall stopped it 5 tiles short." });
  });

  it("has nothing to explain about a hit", () => {
    expect(why({ damage: 30 })).toBeNull();
  });

  it("has a reason for every own shot that hurt nobody in real matches", async () => {
    const turns = [...(await watchedTurns(2, "miss-a")), ...(await watchedTurns(4, "miss-b", 3))];
    const kinds = new Map<string, number>();
    for (const { label, story } of turns)
      for (const shot of story.shots) {
        if (story.roster.get(shot.shooterId)?.own !== true || shot.hits.length > 0) continue;
        const reason = explainMiss(story, shot);
        expect(reason, `${label} ${shot.id}`).not.toBeNull();
        expect(reason?.text).toMatch(/^[A-Z].*\.$/);
        kinds.set(reason?.kind ?? "", (kinds.get(reason?.kind ?? "") ?? 0) + 1);
      }
    expect(kinds.size).toBeGreaterThanOrEqual(3);
  }, 60_000);
});
