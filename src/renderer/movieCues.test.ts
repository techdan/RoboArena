/** Every cue is announced when the viewer sees the thing, not when it was sent. */

import { describe, expect, it } from "vitest";
import { shotStory } from "../lib/explain/__fixtures__/shots";
import { watchedTurns } from "../lib/explain/__fixtures__/turns";
import { KILL_HOLD_SECONDS } from "./killHold";
import { MovieClock } from "./movieClock";
import { cuesForBeat, DEATH_DELAY_SECONDS, type TimedCue } from "./movieCues";
import { MovieFeedSource, type MovieFeedMessage } from "./movieFeed";
import { paceOf } from "./moviePace";

const allCues = (story: ReturnType<typeof shotStory>): readonly TimedCue[] =>
  story.timeline.ticks.flatMap((_tick, index) => cuesForBeat(story.timeline, index));

describe("movie cues", () => {
  it("announces a shot, its landing and its damage, in that order", () => {
    const kinds = allCues(shotStory({ damage: 20 })).map(({ cue }) => cue.kind);
    expect(kinds.indexOf("shot")).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf("impact")).toBeGreaterThan(kinds.indexOf("shot"));
    expect(kinds.indexOf("damage")).toBeGreaterThan(kinds.indexOf("shot"));
  });

  it("never lets a robot go down before the hit that did it", async () => {
    let checked = 0;
    for (const { label, story } of await watchedTurns(4, "recap-b", 2))
      story.timeline.ticks.forEach((_tick, index) => {
        const cues = cuesForBeat(story.timeline, index);
        for (const { cue, delay } of cues) {
          expect(delay, label).toBeGreaterThanOrEqual(0);
          if (cue.kind !== "destroyed") continue;
          for (const other of cues)
            if (other.cue.kind === "damage" && other.cue.robotId === cue.robotId) {
              checked += 1;
              expect(delay, label).toBeGreaterThanOrEqual(other.delay + DEATH_DELAY_SECONDS - 1e-9);
            }
        }
      });
    expect(checked).toBeGreaterThan(0);
  }, 60_000);

  it("does not hold back a hit for the next round, fired as it lands", async () => {
    let together = 0;
    for (const { label, story } of await watchedTurns(4, "recap-b", 4))
      story.timeline.ticks.forEach((tick, index) => {
        const events = story.timeline.eventsByTick.get(tick) ?? [];
        const fired = events.flatMap((event) =>
          event.kind === "projectile-launched" ? [event] : [],
        );
        for (const { cue, delay } of cuesForBeat(story.timeline, index)) {
          if (cue.kind !== "damage" || cue.sourceId === undefined) continue;
          const next = fired.filter((launch) => launch.shooterId === cue.sourceId);
          const landsNow = next.some(
            (launch) =>
              (story.timeline.projectileImpactTicks.get(launch.projectileId) ?? tick) <= tick,
          );
          if (next.length === 0 || landsNow) continue;
          together += 1;
          expect(delay, `${label} tick ${tick}`).toBe(0);
        }
      });
    expect(together).toBeGreaterThan(0);
  }, 60_000);

  it("carries one damage cue for each hit the viewer was sent, sized by share", async () => {
    for (const { label, story } of await watchedTurns(2, "recap-a", 3)) {
      const cues = allCues(story).flatMap(({ cue }) => (cue.kind === "damage" ? [cue] : []));
      expect(cues.length, label).toBeLessThanOrEqual(story.damage.length);
      for (const cue of cues) {
        expect(cue.share).toBeGreaterThan(0);
        expect(cue.share).toBeLessThanOrEqual(1);
      }
    }
  }, 60_000);
});

describe("movie feed", () => {
  const start = {
    status: "paused",
    turnNumber: 3,
    tick: 0,
    seconds: 0,
    durationSeconds: 10,
    speed: 1,
    reducedMotion: false,
  } as const;

  it("tells a jump apart from normal progress", () => {
    const feed = new MovieFeedSource(start);
    const changes: string[] = [];
    feed.subscribe((message: MovieFeedMessage) => {
      if (message.type === "state") changes.push(message.change);
    });
    feed.update({ ...start, status: "playing" });
    feed.update({ ...start, status: "playing", tick: 5 });
    feed.update({ ...start, status: "playing", tick: 90 }, true);
    feed.update({ ...start, status: "playing", tick: 90, speed: 2 });
    expect(changes).toEqual(["status", "time", "seek", "speed"]);
    expect(feed.state.speed).toBe(2);
  });

  it("clears the old before announcing the new when a jump also starts the movie", () => {
    const feed = new MovieFeedSource({ ...start, status: "ended", tick: 600 });
    const changes: string[] = [];
    feed.subscribe((message: MovieFeedMessage) => {
      if (message.type === "state") changes.push(message.change);
    });
    feed.update({ ...start, status: "playing", tick: 0 }, true);
    expect(changes).toEqual(["seek", "status"]);
  });

  it("reports slow motion once at each end, and forgets it on a jump", () => {
    const feed = new MovieFeedSource(start);
    const said: (readonly [string, number])[] = [];
    feed.subscribe((message: MovieFeedMessage) => {
      if (message.type === "state") said.push([message.change, message.state.pace]);
    });
    expect(feed.state.pace).toBe(1);
    for (const pace of [1, 0.5, 0.5]) feed.setPace(pace);
    feed.update({ ...start, tick: 5 });
    for (const pace of [1, 1, 0.5]) feed.setPace(pace);
    feed.update({ ...start, tick: 90 }, true);
    expect(said).toEqual([
      ["pace", 0.5],
      ["time", 0.5],
      ["pace", 1],
      ["pace", 0.5],
      ["seek", 1],
    ]);
  });

  it("gives a pace that adds up over a kill's slow motion", () => {
    const clock = new MovieClock();
    const step = 1 / 240;
    let shown = 0;
    let told = 0;
    let furthest = 0;
    clock.advance(step);
    clock.hold(KILL_HOLD_SECONDS);
    const paces: number[] = [];
    for (let at = 0; at < 1; at += step) {
      const passed = clock.advance(step);
      paces.push(paceOf(step, passed));
      shown += passed;
      told += step * paceOf(step, passed);
      furthest = Math.max(furthest, Math.abs(told - shown) / (passed / step));
    }
    expect(Math.abs(told - shown)).toBeLessThan(0.005);
    // A blast must not be heard long before it is seen, also inside a hold.
    expect(furthest).toBeLessThan(0.035);
    // Slow, easing back, then normal time again.
    const changes = paces.filter((pace, index) => index === 0 || pace !== paces[index - 1]);
    expect(changes).toHaveLength(3);
    expect(changes[0]).toBeCloseTo(1 / 3, 6);
    expect(changes[1]).toBeCloseTo(2 / 3, 2);
    expect(changes[2]).toBe(1);
    expect(paceOf(0, 0)).toBe(1);
  });

  it("stops telling a listener that has left, even mid-message", () => {
    const feed = new MovieFeedSource(start);
    let heard = 0;
    const leave = feed.subscribe(() => {
      heard += 1;
      leave();
    });
    feed.cue({ tick: 1, kind: "spotted", robotId: "x", at: { x: 1, y: 1 } });
    feed.cue({ tick: 2, kind: "spotted", robotId: "x", at: { x: 1, y: 1 } });
    expect(heard).toBe(1);
  });
});
