/** The one account of a turn that the log, recap, call-outs and camera share. */

import { beforeAll, describe, expect, it } from "vitest";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { deserializeMatchState } from "../net/protocol";
import { projectTurnResult } from "../../../server/view";
import { watchedTurns, type WatchedTurn } from "./__fixtures__/turns";
import { buildLog } from "./events";
import { explainMiss } from "./missReasons";
import { buildRecap } from "./recap";
import { nameOf, UNSEEN_ROBOT } from "./roster";
import { buildTurnStory, robotSeenAt, type TurnStory } from "./turnStory";

let turns: readonly WatchedTurn[] = [];

beforeAll(async () => {
  turns = (
    await Promise.all([
      watchedTurns(2, "story-a"),
      watchedTurns(3, "story-b"),
      watchedTurns(4, "story-c"),
    ])
  ).flat();
}, 60_000);

/** Everything a player reads or follows, without the raw timeline underneath. */
const told = (story: TurnStory) => ({
  shots: story.shots,
  damage: story.damage,
  kills: story.kills,
  contacts: story.contacts,
  log: buildLog(story),
  recap: buildRecap(story),
  misses: story.shots.map((shot) => explainMiss(story, shot)),
});

describe("turn story from real matches", () => {
  it("covers fights, misses and kills, so the checks below mean something", () => {
    const all = turns.map((turn) => turn.story);
    expect(all.flatMap((story) => story.shots).length).toBeGreaterThan(100);
    expect(all.flatMap((story) => story.kills).length).toBeGreaterThan(3);
    expect(
      all.flatMap((story) => story.shots).some((shot) => shot.miss?.reason === "hit-roll"),
    ).toBe(true);
    expect(all.flatMap((story) => story.shots).some((shot) => shot.explosive)).toBe(true);
  });

  it("accounts for every point of damage the player was shown", () => {
    for (const { label, events, story } of turns) {
      const sent = events.reduce(
        (total, event) => total + (event.kind === "damaged" ? event.damage : 0),
        0,
      );
      expect(
        story.damage.reduce((total, hit) => total + hit.amount, 0),
        label,
      ).toBe(sent);
    }
  });

  it("ends every robot on the health the timeline shows", () => {
    for (const { label, story } of turns) {
      const final = story.timeline.snapshots.at(-1)?.robots ?? {};
      for (const [id, robot] of Object.entries(final)) {
        const last = story.damage.filter((hit) => hit.robotId === id).at(-1);
        if (last !== undefined) expect(last.hpAfter, `${label} ${id}`).toBe(robot.hp);
      }
    }
  });

  it("only ever names robots the player was shown", () => {
    for (const { label, story, truth, viewerId } of turns) {
      const known = new Set(
        truth.initialState.teams
          .filter((team) => team.id === viewerId)
          .flatMap((team) => team.robots.map((robot) => robot.id)),
      );
      for (const snapshot of story.timeline.snapshots)
        for (const id of Object.keys(snapshot.robots)) known.add(id);
      for (const id of story.roster.keys()) expect(known.has(id), `${label} ${id}`).toBe(true);
      for (const line of buildLog(story)) {
        expect(line.text, label).not.toMatch(/undefined|NaN|null|-r\d/);
        expect(line.text, label).toMatch(/[.!]$/);
      }
    }
  });
});

describe("hidden robots stay hidden", () => {
  /** The same turn with the truth about shots at unseen robots rewritten. */
  const rewriteUnseenShots = (
    turn: WatchedTurn,
  ): { readonly events: readonly ParticipantResolutionEvent[]; readonly changed: number } => {
    const unseen = new Map(
      turn.story.shots
        .filter((shot) => !shot.explosive && shot.targetId === null && shot.hits.length === 0)
        .map((shot) => [shot.id, shot]),
    );
    let changed = 0;
    let landing: string | null = null;
    const events = turn.events.map((event): ParticipantResolutionEvent => {
      if (event.kind === "projectile-impacted") {
        landing =
          unseen.has(event.projectileId) &&
          robotSeenAt(turn.story.timeline, event.tick, event.target) === null
            ? event.projectileId
            : null;
        if (landing === null) return event;
        changed += 1;
        // Somewhere else on the map, as if the robot had been standing there.
        return { ...event, target: { x: 0, y: 0 }, outcome: "hit" };
      }
      if (event.kind === "shot-missed" && landing !== null)
        return { ...event, reason: "hit-roll", score: 7, target: { x: 0, y: 0 } };
      return event;
    });
    return { events, changed };
  };

  it("says the same thing wherever an unseen target really was", () => {
    let changed = 0;
    for (const turn of turns) {
      const rewritten = rewriteUnseenShots(turn);
      if (rewritten.changed === 0) continue;
      changed += rewritten.changed;
      const other = buildTurnStory(
        turn.story.initialState,
        rewritten.events,
        turn.story.viewerTeamId,
      );
      expect(told(other), turn.label).toEqual(told(turn.story));
    }
    expect(changed).toBeGreaterThan(5);
  });

  it("does not change when a robot nobody saw all turn stands somewhere else", () => {
    let checked = 0;
    for (const turn of turns) {
      const shown = new Set(turn.story.roster.keys());
      const hidden = turn.truth.initialState.teams
        .filter((team) => team.id !== turn.viewerId)
        .flatMap((team) => team.robots)
        .filter((robot) => !shown.has(robot.id) && robot.position !== "dock");
      if (hidden.length === 0) continue;
      checked += 1;
      const ids = new Set(hidden.map((robot) => robot.id));
      const moved = {
        ...turn.truth,
        initialState: {
          ...turn.truth.initialState,
          teams: turn.truth.initialState.teams.map((team) => ({
            ...team,
            robots: team.robots.map((robot) =>
              ids.has(robot.id) ? { ...robot, position: { x: 0, y: 0 } } : robot,
            ),
          })),
        },
      };
      const seen = projectTurnResult(moved, turn.viewerId);
      const other = buildTurnStory(
        deserializeMatchState(seen.initialState),
        seen.events,
        turn.viewerId,
      );
      expect(told(other), turn.label).toEqual(told(turn.story));
    }
    expect(checked).toBeGreaterThan(3);
  });

  it("calls an attacker nobody saw an unseen robot", () => {
    const anonymous = turns.flatMap(({ story }) =>
      story.damage.filter((hit) => hit.sourceId === undefined).map((hit) => ({ hit, story })),
    );
    expect(anonymous.length).toBeGreaterThan(0);
    for (const { hit, story } of anonymous) {
      expect(nameOf(story.roster, hit.sourceId)).toBe(UNSEEN_ROBOT);
      expect(
        buildLog(story).some(
          (line) => line.tick === hit.tick && line.text.startsWith(UNSEEN_ROBOT),
        ),
      ).toBe(true);
    }
  });
});
