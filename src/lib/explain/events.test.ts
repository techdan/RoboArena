/** The turn log reads as plain sentences in seconds, never as raw events. */

import { describe, expect, it } from "vitest";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { shotStory } from "./__fixtures__/shots";
import { buildLog, formatClock, formatSeconds, technicalLine } from "./events";
import { buildTurnStory } from "./turnStory";

const { initialState } = shotStory();
const textsOf = (events: readonly ParticipantResolutionEvent[]) =>
  buildLog(buildTurnStory(initialState, events, "team-1")).map((line) => line.text);

describe("turn log", () => {
  it("tells a hit and a miss under the planner's names", () => {
    expect(buildLog(shotStory({ damage: 34 })).map((line) => line.text)).toEqual([
      "Your Rifle hit team-2 R2 for 34.",
    ]);
    expect(buildLog(shotStory({ reason: "sight-blocked" })).map((line) => line.text)).toEqual([
      "Your Rifle missed team-2 R2. A wall stood in the way.",
    ]);
  });

  it("links a line to just before its moment", () => {
    const [line] = buildLog(shotStory({ damage: 34 }));
    expect(line).toMatchObject({ tick: 65, seekTick: 20, category: "combat" });
  });

  it("labels damage from an unseen source without inventing one", () => {
    const [text] = textsOf([
      { tick: 40, seq: 2, kind: "damaged", damageKind: "direct", targetId: "me-r1", damage: 9 },
    ]);
    expect(text).toBe("An unseen robot hit your Rifle for 9.");
  });

  it("does not say whose time bomb an enemy's was", () => {
    const bomb = (ownerId: string): ParticipantResolutionEvent => ({
      tick: 480,
      seq: 3,
      kind: "bomb-exploded",
      bombId: "b1",
      ownerId,
      at: { x: 2, y: 3 },
    });
    expect(textsOf([bomb("me-r1")])).toEqual(["Your Rifle’s time bomb went off."]);
    expect(textsOf([bomb("foe-r2")])).toEqual(["A time bomb went off."]);
    expect(textsOf([bomb("somebody-hidden")])).toEqual(["A time bomb went off."]);
  });

  it("tells Zap once, with its damage", () => {
    expect(
      textsOf([
        { tick: 60, seq: 0, kind: "zapped", shooterId: "me-r1", at: { x: 3, y: 5 } },
        {
          tick: 60,
          seq: 1,
          kind: "damaged",
          damageKind: "zap",
          sourceId: "me-r1",
          targetId: "foe-r2",
          damage: 75,
        },
      ]),
    ).toContain("Your Rifle zapped team-2 R2 for 75.");
  });

  it("folds a walk into one line and starts another after a pause", () => {
    const step = (tick: number, x: number): ParticipantResolutionEvent => ({
      tick,
      seq: tick,
      kind: "move-step",
      robotId: "me-r1",
      to: { x, y: 5 },
    });
    expect(textsOf([step(20, 3), step(40, 4), step(60, 5), step(400, 6)])).toEqual([
      "Your Rifle moved 3 tiles.",
      "Your Rifle moved 1 tile.",
    ]);
  });

  it("gives times in seconds", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(7 * 60 + 59)).toBe("0:07");
    expect(formatClock(75 * 60)).toBe("1:15");
    expect(formatSeconds(444)).toBe("7.4 s");
  });

  it("keeps the raw event for the technical list", () => {
    expect(technicalLine({ tick: 60, seq: 4, kind: "destroyed", robotId: "foe-r2" } as never)).toBe(
      "60.4 destroyed robotId=foe-r2",
    );
  });
});
