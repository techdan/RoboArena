/** A robot the viewer saw take its last hit goes down in their movie. */

import { describe, expect, it } from "vitest";
import { makeMatch, makeRobot } from "../../engine/__fixtures__/match";
import { buildMovieTimeline } from "../../renderer/animations";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { watchedTurns } from "./__fixtures__/turns";
import { completeKills } from "./completeKills";
import { buildRecap } from "./recap";

const state = makeMatch({
  teamOneRobots: [makeRobot("me-r1", "team-1", "rifle", { x: 1, y: 1 })],
  teamTwoRobots: [makeRobot("foe-r1", "team-2", "rifle", { x: 5, y: 1 }, { hp: 30 })],
});
const hit = (tick: number, damage: number): ParticipantResolutionEvent => ({
  tick,
  seq: tick,
  kind: "damaged",
  damageKind: "direct",
  sourceId: "me-r1",
  targetId: "foe-r1",
  damage,
});
const lost = (tick: number): ParticipantResolutionEvent => ({
  tick,
  seq: tick + 1,
  kind: "enemy-lost",
  teamId: "team-1",
  enemyId: "foe-r1",
  lastSeenAt: { x: 5, y: 1 },
});

describe("kills the server cuts short", () => {
  it("shows an enemy destroyed when the hit that took it to zero was seen", () => {
    const events = completeKills(state, [hit(40, 30), lost(40)]);
    expect(events.map((event) => event.kind)).toEqual(["damaged", "destroyed"]);
    const final = buildMovieTimeline(state, events).snapshots.at(-1);
    expect(final?.robots["foe-r1"]).toMatchObject({ destroyed: true, position: { x: 5, y: 1 } });
  });

  it("leaves a robot that got away hurt alone", () => {
    const events = [hit(40, 29), lost(40)];
    expect(completeKills(state, events)).toEqual(events);
  });

  it("does not tell the same death twice when the server sends it", () => {
    const destroyed: ParticipantResolutionEvent = {
      tick: 45,
      seq: 60,
      kind: "destroyed",
      robotId: "foe-r1",
    };
    expect(completeKills(state, [hit(40, 30), lost(40), destroyed])).toEqual([
      hit(40, 30),
      destroyed,
    ]);
  });

  it("ends every robot seen at zero health as a wreck, in real matches", async () => {
    let kills = 0;
    for (const { label, story } of await watchedTurns(4, "recap-b", 3)) {
      for (const damage of story.damage) {
        if (damage.hpAfter > 0) continue;
        kills += 1;
        expect(
          story.kills.some((kill) => kill.robotId === damage.robotId),
          `${label} ${damage.robotId}`,
        ).toBe(true);
      }
      for (const moment of buildRecap(story).moments)
        expect(moment.detail, label).not.toMatch(/ 0 of \d+ health/);
    }
    expect(kills).toBeGreaterThan(10);
  }, 60_000);
});
