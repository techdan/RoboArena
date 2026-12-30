/** The recap adds up, stays short, and links back to the right second. */

import { beforeAll, describe, expect, it } from "vitest";
import { createCannedMovie } from "../replays/cannedMovie";
import { makeMatch, makeRobot } from "../../engine/__fixtures__/match";
import { arenaWith, shotStory } from "./__fixtures__/shots";
import { watchedTurns, type WatchedTurn } from "./__fixtures__/turns";
import { buildRecap, missTitle } from "./recap";
import { buildTurnStory } from "./turnStory";

let turns: readonly WatchedTurn[] = [];
beforeAll(async () => {
  turns = (
    await Promise.all([watchedTurns(2, "recap-a", 5), watchedTurns(4, "recap-b", 4)])
  ).flat();
}, 60_000);

const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

describe("turn recap", () => {
  it("adds up: robot rows match the totals", () => {
    for (const { label, story } of turns) {
      const recap = buildRecap(story);
      expect(total(recap.robots.map((robot) => robot.dealt)), label).toBe(recap.dealt);
      expect(total(recap.robots.map((robot) => robot.taken)), label).toBe(recap.taken);
      expect(recap.robots.filter((robot) => robot.lostThisTurn).length, label).toBe(
        recap.lost.length,
      );
    }
  });

  it("picks at most four moments, in order, each linked to just before it", () => {
    for (const { label, story } of turns) {
      const { moments } = buildRecap(story);
      expect(moments.length, label).toBeLessThanOrEqual(4);
      expect(new Set(moments.map((moment) => moment.key)).size).toBe(moments.length);
      moments.forEach((moment, index) => {
        expect(moment.seekTick).toBeLessThanOrEqual(moment.tick);
        expect(moment.tick).toBeGreaterThanOrEqual(moments[index - 1]?.tick ?? 0);
        expect(moment.title).not.toMatch(/undefined|null/);
      });
    }
  });

  it("never leaves out a robot of the player's own that was lost", () => {
    const lossy = turns.filter(({ story }) => {
      const { lost } = buildRecap(story);
      return lost.length > 0 && lost.length <= 4;
    });
    expect(lossy.length).toBeGreaterThan(0);
    for (const { label, story } of lossy) {
      const recap = buildRecap(story);
      for (const name of recap.lost)
        expect(
          recap.moments.some((moment) => moment.title.includes(name)),
          `${label}: ${name}`,
        ).toBe(true);
    }
  });

  it("never drops a kill of the player's own for a hit that destroyed nobody", () => {
    let kills = 0;
    for (const { label, story } of turns) {
      const { moments } = buildRecap(story);
      const own = (id: string | undefined) => id !== undefined && story.roster.get(id)?.own;
      const mine = story.kills.filter((kill) => own(kill.killerId) && !own(kill.robotId));
      kills += mine.length;
      const told = mine.every((kill) =>
        moments.some((moment) =>
          moment.title.includes(story.roster.get(kill.robotId)?.name ?? "?"),
        ),
      );
      if (told) continue;
      expect(
        moments.filter((moment) => !moment.title.includes("destroyed")).map(({ title }) => title),
        label,
      ).toEqual([]);
    }
    expect(kills).toBeGreaterThan(0);
  });

  it("groups repeated misses at one robot into one line", () => {
    const recap = buildRecap(shotStory({ shots: 4, enemyAt: { x: 18, y: 5 } }));
    expect(recap.misses).toHaveLength(1);
    expect(recap.misses[0]).toMatchObject({
      robotName: "Rifle",
      targetName: "team-2 R2",
      missed: 4,
      fired: 4,
    });
  });

  it("credits a kill and says so first", () => {
    const story = shotStory({ damage: 500 });
    const killed = buildTurnStory(
      story.initialState,
      [
        ...[...story.timeline.eventsByTick.values()].flat(),
        { tick: 66, seq: 900, kind: "destroyed", robotId: "foe-r2" } as never,
      ],
      "team-1",
    );
    const recap = buildRecap(killed);
    expect(recap.headline).toBe("You destroyed 1 robot and lost none.");
    expect(recap.moments[0]).toMatchObject({
      title: "Your Rifle destroyed team-2 R2",
      tone: "good",
    });
  });

  it("tells one blast that caught several robots as one moment", () => {
    for (const { label, story } of turns)
      for (const [index, moment] of buildRecap(story).moments.entries())
        for (const other of buildRecap(story).moments.slice(index + 1))
          expect(
            other.title === moment.title && other.tick === moment.tick,
            `${label}: ${moment.title}`,
          ).toBe(false);
  });

  it("keeps a robot caught in its own blast out of the list of its attackers", () => {
    const { initialState } = shotStory();
    const hit = (seq: number, sourceId: string, damage: number) =>
      ({
        tick: 60 + seq,
        seq,
        kind: "damaged",
        damageKind: "blast",
        sourceId,
        shotIndex: 0,
        targetId: "me-r1",
        damage,
      }) as const;
    const momentOf = (hits: readonly ReturnType<typeof hit>[]) =>
      buildRecap(buildTurnStory(initialState, hits, "team-1")).moments[0];
    expect(momentOf([hit(1, "foe-r2", 80), hit(2, "me-r1", 30)])).toMatchObject({
      title: "Team-2 R2 hit your Rifle",
      detail:
        "2 hits for 110 in 1 s, 30 of it from your Rifle's own blast. Only 30 of 140 health left.",
    });
    expect(momentOf([hit(1, "me-r1", 30), hit(2, "me-r1", 40)])).toMatchObject({
      title: "Your Rifle hurt itself",
      detail: "2 hits for 70 in 1 s. Left with 70 of 140 health.",
    });
    for (const { label, story } of turns)
      for (const { title } of buildRecap(story).moments)
        expect(title, label).not.toMatch(/(your [\w ]+) (?:destroyed|hit) .*\1(?: and|,|$)/i);
  });

  it("says a turn was quiet when nothing happened", () => {
    const { initialState } = shotStory();
    const recap = buildRecap(buildTurnStory(initialState, [], "team-1"));
    expect(recap).toMatchObject({
      anyFighting: false,
      moments: [],
      misses: [],
      headline: "A quiet turn: no fighting that your robots could see.",
    });
  });

  it("speaks to nobody in a movie that has no player, like the demo", async () => {
    const { events, initialState } = await createCannedMovie();
    const demo = buildRecap(buildTurnStory(initialState, events, null));
    expect(demo.headline).toBe("1 robot was destroyed.");
    const calm = shotStory();
    const between = buildTurnStory(
      calm.initialState,
      [...calm.timeline.eventsByTick.values()].flat(),
      null,
    );
    expect(buildRecap(between).headline).toBe("Shots were fired, but every robot is still up.");
    expect(buildRecap(buildTurnStory(calm.initialState, [], null)).headline).toBe(
      "A quiet turn: nobody fired a shot.",
    );
    const seen = turns.find(({ story }) => buildRecap(story).newContacts.count > 0)?.story;
    if (seen === undefined) throw new Error("no turn with a new contact");
    const watchedByNobody = buildRecap(
      buildTurnStory(seen.initialState, [...seen.timeline.eventsByTick.values()].flat(), null),
    );
    expect(watchedByNobody.newContacts.count).toBe(0);
    for (const recap of [demo, buildRecap(between), watchedByNobody])
      expect(JSON.stringify([recap.headline, recap.moments])).not.toMatch(/\byour?s?\b/i);
  });

  it("speaks of what was in view to a player whose team was already out", () => {
    let fights = 0;
    for (const { label, story } of turns) {
      const out = {
        ...story.initialState,
        teams: [
          ...story.initialState.teams,
          { ...story.initialState.teams[0], id: "Out", name: "Out", robots: [] },
        ],
      } as typeof story.initialState;
      const sent = [...story.timeline.eventsByTick.values()].flat();
      const recap = buildRecap(buildTurnStory(out, sent, "Out"));
      expect(JSON.stringify(recap), label).not.toMatch(/\byour?\b/i);
      expect(recap.newContacts.count, label).toBe(0);
      fights += Number(recap.anyFighting);
      expect(recap.headline, label).toMatch(
        recap.anyFighting
          ? /^(\d+ robots? (was|were) destroyed in view|There was fighting, but no robot was destroyed in view)\.$/
          : /^No fighting in view this turn\.$/,
      );
    }
    expect(fights).toBeGreaterThan(0);
  });

  it("lists an ordinary hit for a player whose team was already out, on nobody's side", () => {
    const { initialState, timeline } = shotStory({ damage: 40 });
    const [first] = initialState.teams;
    if (first === undefined) throw new Error("no team");
    const out = {
      ...initialState,
      teams: [...initialState.teams, { ...first, id: "Out", name: "Out", robots: [] }],
    };
    const sent = [...timeline.eventsByTick.values()].flat();
    expect(buildRecap(buildTurnStory(out, sent, "Out")).moments).toMatchObject([
      { title: "Team-1 R1 hit team-2 R2", tone: "neutral" },
    ]);
  });

  it("still credits a time bomb that outlived the player's last robot", () => {
    const foeAt = { x: 12, y: 5 };
    const initialState = makeMatch({
      arena: arenaWith(),
      teamOneRobots: [makeRobot("me-r1", "team-1", "rifle", { x: 2, y: 5 }, { hp: 0 })],
      teamTwoRobots: [makeRobot("foe-r2", "team-2", "auto", foeAt)],
    });
    const blast = [
      { tick: 60, seq: 1, kind: "bomb-exploded", bombId: "b", ownerId: "me-r1", at: foeAt },
      {
        tick: 60,
        seq: 2,
        kind: "damaged",
        damageKind: "blast",
        sourceId: "me-r1",
        shotIndex: 0,
        targetId: "foe-r2",
        damage: 500,
      },
      { tick: 61, seq: 3, kind: "destroyed", robotId: "foe-r2" },
    ] as const;
    const recap = buildRecap(buildTurnStory(initialState, blast, "team-1"));
    expect(recap.headline).toBe("You destroyed 1 robot.");
    expect(recap.moments[0]).toMatchObject({ tone: "good" });
  });

  it("does not call a wreck a contact that is still in sight", () => {
    let wrecks = 0;
    for (const { label, story } of turns) {
      const { newContacts } = buildRecap(story);
      const final = story.timeline.snapshots.at(-1)?.robots ?? {};
      const start = story.timeline.snapshots[0]?.robots ?? {};
      const down = [...story.roster.values()].filter(
        (robot) =>
          !robot.own &&
          start[robot.id] === undefined &&
          final[robot.id]?.destroyed === true &&
          story.contacts.some(
            (contact) => contact.robotId === robot.id && contact.kind === "spotted",
          ),
      );
      wrecks += down.length;
      expect(newContacts.destroyed === "", `${label}: ${newContacts.destroyed}`).toBe(
        down.length === 0,
      );
      const alive = [...story.roster.values()].filter(
        (robot) => final[robot.id]?.destroyed === false && !robot.own,
      );
      if (alive.length === 0) expect(newContacts.inSight, label).toBe("");
    }
    expect(wrecks).toBeGreaterThan(0);
  });

  it("titles a group of misses in plain words", () => {
    const group = {
      robotName: "Burst",
      targetName: "Moss Unit R3",
      missed: 4,
      fired: 5,
      explanation: { chancePercent: 44 },
    } as Parameters<typeof missTitle>[0];
    expect(missTitle(group)).toBe("Burst missed Moss Unit R3 with 4 of 5 shots (44% chance)");
    expect(missTitle({ ...group, missed: 5 })).toBe(
      "Burst missed Moss Unit R3 with all 5 shots (44% chance)",
    );
    expect(missTitle({ ...group, missed: 1, fired: 1 })).toBe(
      "Burst missed Moss Unit R3 (44% chance)",
    );
    expect(missTitle({ ...group, targetName: null, missed: 1 })).toBe("Burst: 1 shot hit nobody");
  });
});
