/**
 * A shot's result must not tell a player about a robot they cannot see: the
 * server sends the truth, so this is where it is taken out.
 */

import { describe, expect, it } from "vitest";
import { makeMatch, makeRobot } from "../../engine/__fixtures__/match";
import { buildMovieTimeline } from "../../renderer/animations";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { concealUnseen } from "./concealUnseen";
import { buildLog } from "./events";
import { buildRecap } from "./recap";
import { buildTurnStory } from "./turnStory";
import { cuesForBeat } from "../../renderer/movieCues";
import { planCamera } from "../../renderer3d/movieDirector";
import { watchedTurns } from "./__fixtures__/turns";

const state = makeMatch({
  teamOneRobots: [makeRobot("me-r1", "team-1", "rifle", { x: 1, y: 1 })],
  teamTwoRobots: [],
});
const aimed = { x: 8, y: 1 };
const shot = (
  outcome: "hit" | "blocked" | "miss",
  landed: { x: number; y: number },
  missed: Record<string, unknown> | null,
): readonly ParticipantResolutionEvent[] =>
  [
    {
      tick: 10,
      seq: 0,
      kind: "projectile-launched",
      projectileId: "p1",
      shooterId: "me-r1",
      weapon: "rifle",
      from: { x: 1, y: 1 },
      target: aimed,
      shotIndex: 0,
      impactTick: 20,
    },
    {
      tick: 20,
      seq: 1,
      kind: "projectile-impacted",
      projectileId: "p1",
      weapon: "rifle",
      target: landed,
      outcome,
    },
    ...(missed === null
      ? []
      : [
          {
            tick: 20,
            seq: 2,
            kind: "shot-missed",
            shooterId: "me-r1",
            shotIndex: 0,
            target: aimed,
            ...missed,
          },
        ]),
  ] as unknown as readonly ParticipantResolutionEvent[];

describe("shots at robots the player cannot see", () => {
  it("look the same whether the shot met someone hidden or nobody at all", () => {
    const nobody = concealUnseen(state, shot("miss", aimed, { reason: "no-target" }), "team-1");
    // The engine gives every one of these only when a robot stands on the tile.
    for (const missed of [
      { reason: "hit-roll", score: 31 },
      { reason: "sight-blocked" },
      { reason: "out-of-range" },
      { reason: "angle-blocked" },
    ])
      expect(concealUnseen(state, shot("miss", aimed, missed), "team-1"), missed.reason).toEqual(
        nobody,
      );
  });

  it("read, look and sound the same after a hit on someone hidden", () => {
    const told = (events: readonly ParticipantResolutionEvent[]) => {
      const story = buildTurnStory(state, events, "team-1");
      return {
        log: buildLog(story),
        recap: buildRecap(story),
        cues: story.timeline.ticks.map((_tick, index) => cuesForBeat(story.timeline, index)),
        camera: planCamera(story, { fps: 12, speed: 1, compressIdle: true }),
      };
    };
    const nobody = told(shot("miss", aimed, { reason: "no-target" }));
    expect(told(shot("hit", aimed, null))).toEqual(nobody);
    expect(told(shot("hit", { x: 5, y: 1 }, null))).toEqual(nobody);
    expect(told(shot("miss", aimed, { reason: "sight-blocked" }))).toEqual(nobody);
  });

  it("do not show where a hidden robot stopped the shot", () => {
    const events = concealUnseen(state, shot("hit", { x: 5, y: 1 }, null), "team-1");
    expect(JSON.stringify(events)).not.toContain('"x":5');
    expect(events.find((event) => event.kind === "projectile-impacted")).toMatchObject({
      target: aimed,
      outcome: "miss",
    });
  });

  it("never show an id the server made up as a robot's name", () => {
    const story = buildTurnStory(
      state,
      [
        {
          tick: 30,
          seq: 1,
          kind: "bomb-exploded",
          bombId: "seen-3",
          ownerId: "unseen-robot",
          at: aimed,
        },
        { tick: 40, seq: 2, kind: "self-destructed", robotId: "unseen-robot", at: aimed },
        { tick: 40, seq: 3, kind: "damaged", damageKind: "blast", targetId: "me-r1", damage: 20 },
      ] as unknown as readonly ParticipantResolutionEvent[],
      "team-1",
    );
    const said = [
      ...buildLog(story).map((line) => line.text),
      ...buildRecap(story).moments.flatMap((moment) => [moment.title, moment.detail]),
    ].join(" | ");
    expect(said).toContain("A time bomb went off.");
    expect(said).toMatch(/an unseen robot/i);
    expect(said).not.toMatch(/unseen-robot|seen-3/);
  });

  it("leave a canonical replay alone: with no viewer there are no secrets", () => {
    const events = shot("hit", { x: 5, y: 1 }, null);
    expect(concealUnseen(state, events, null)).toEqual(events);
  });

  it("only ever say a shot hit where a robot could be seen, in real matches", async () => {
    let concealed = 0;
    for (const { label, viewerId, events, story } of await watchedTurns(4, "recap-b", 3)) {
      const told = concealUnseen(story.initialState, events, viewerId);
      const { ticks, snapshots } = buildMovieTimeline(story.initialState, told);
      told.forEach((event, position) => {
        const sent = events[position];
        if (JSON.stringify(event) !== JSON.stringify(sent)) concealed += 1;
        if (event.kind !== "projectile-impacted" || event.outcome === "miss") return;
        if (event.weapon === "missile-launcher" || event.weapon === "grenade-launcher") return;
        const index = ticks.indexOf(event.tick);
        const seen = [snapshots[index], snapshots[index - 1]].some((snapshot) =>
          Object.values(snapshot?.robots ?? {}).some(
            (robot) =>
              robot.position !== "dock" &&
              robot.position.x === event.target.x &&
              robot.position.y === event.target.y,
          ),
        );
        expect(seen, `${label} at ${event.tick}`).toBe(true);
      });
    }
    expect(concealed).toBeGreaterThan(0);
  }, 60_000);
});
