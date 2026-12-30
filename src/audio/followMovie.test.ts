import { describe, expect, it } from "vitest";
import { createShowcaseMovie } from "../lib/replays/showcaseMovie";
import { buildMovieTimeline, presentationDelayMs } from "../renderer/animations";
import { killHoldSeconds } from "../renderer/killHold";
import { MovieClock } from "../renderer/movieClock";
import { cuesForBeat } from "../renderer/movieCues";
import {
  MovieFeedSource,
  type MovieCue,
  type MovieStatus,
  type PlayerState,
} from "../renderer/movieFeed";
import { paceOf } from "../renderer/moviePace";
import { createNotebook, cue, cuesAt } from "./__fixtures__/notebook";
import { buildSoundCues, type SoundCues } from "./cues";
import { followMovie } from "./followMovie";
import { Soundtrack } from "./soundtrack";

const FRAME = 1 / 60;

const showing = (tick: number, status: MovieStatus, speed = 1): PlayerState => ({
  status,
  turnNumber: 1,
  tick,
  seconds: tick / 60,
  durationSeconds: 60,
  speed,
  reducedMotion: false,
});

const setUp = (cues: SoundCues, length?: number) => {
  const book = createNotebook(length);
  const feed = new MovieFeedSource(showing(0, "lead-in"));
  const track = new Soundtrack(book.output, cues);
  const leave = followMovie(feed, track, 0);
  return { book, feed, track, leave };
};

describe("sound follows the movie player", () => {
  const cues = cuesAt(cue(0), cue(15), cue(30), cue(45));

  it("is silent under the title, then plays the opening as playback starts", () => {
    const { book, feed } = setUp(cues);
    expect(book.played).toHaveLength(0);
    feed.update(showing(0, "playing"));
    expect(book.played).toHaveLength(1);
    feed.update(showing(15, "playing"));
    expect(book.played).toHaveLength(2);
  });

  it("lets the beat on screen finish on a pause, and repeats nothing on resume", () => {
    const { book, feed } = setUp(cuesAt(cue(15, 0.5), cue(30)));
    feed.update(showing(0, "playing"));
    feed.update(showing(15, "playing"));
    feed.update(showing(15, "paused"));
    book.wait(5);
    expect(book.heard()).toHaveLength(1);
    feed.update(showing(15, "playing"));
    expect(book.played).toHaveLength(1);
    feed.update(showing(30, "playing"));
    expect(book.played).toHaveLength(2);
  });

  it("plays the opening again when it was paused there, as the picture does", () => {
    const { book, feed } = setUp(cuesAt(cue(0, 0.7)));
    feed.update(showing(0, "playing"));
    feed.update(showing(0, "paused"));
    book.wait(0.2);
    feed.update(showing(0, "playing"));
    book.wait(2);
    // The first landing was still to come, so it must not be heard as well.
    expect(book.heard()).toHaveLength(1);
  });

  it("sounds one step forward while paused, and only that beat", () => {
    const { book, feed } = setUp(cues);
    feed.update(showing(15, "paused"), true);
    feed.update(showing(30, "paused"));
    expect(book.played).toHaveLength(1);
  });

  it("sounds the last beat, whether it was played or stepped onto", () => {
    const played = setUp(cues);
    played.feed.update(showing(30, "playing"), true);
    played.feed.update(showing(45, "playing"));
    played.feed.update(showing(45, "ended"));
    expect(played.book.played.map((item) => item.stoppedAt)).toEqual([null]);

    const stepped = setUp(cues);
    stepped.feed.update(showing(30, "paused"), true);
    stepped.feed.update(showing(45, "ended"));
    expect(stepped.book.played).toHaveLength(1);
  });

  it("plays nothing old after a jump, however far or fast the viewer drags", () => {
    const many = cuesAt(...Array.from({ length: 200 }, (_, index) => cue(index * 15)));
    const { book, feed, track } = setUp(many, 2);
    feed.update(showing(0, "playing"));
    feed.update(showing(15, "playing"));
    const before = book.played.length;
    for (const tick of [600, 1200, 300, 2985]) feed.update(showing(tick, "paused"), true);
    expect(book.played).toHaveLength(before);
    expect(track.active).toBe(0);
    feed.update(showing(1200, "playing"), true);
    expect(book.played).toHaveLength(before);
    feed.update(showing(1215, "playing"));
    expect(book.played).toHaveLength(before + 1);
  });

  it("plays the opening on a second viewing: the jump comes before the start", () => {
    const { book, feed } = setUp(cues);
    feed.update(showing(45, "ended"), true);
    feed.update(showing(0, "playing"), true);
    expect(book.played).toHaveLength(1);
    expect(book.played[0]?.stoppedAt).toBeNull();
  });

  it("goes quiet and stops listening when the movie closes", () => {
    const { book, feed, track, leave } = setUp(cuesAt(cue(0, 1), cue(15)));
    feed.update(showing(0, "playing"));
    leave();
    track.cut();
    feed.update(showing(15, "playing"));
    book.wait(5);
    expect(book.heard()).toHaveLength(0);
  });
});

/**
 * Plays a whole turn the way `MoviePlayer` and the 3D scene do, frame by frame on
 * the movie's own clock and feed, noting when each thing is seen.
 */
const watch = (speed: number) => {
  const { initialState, events } = createShowcaseMovie();
  const timeline = buildMovieTimeline(initialState, events);
  const cues = buildSoundCues(timeline, initialState.arena);
  const { book, feed } = setUp(cues);
  const clock = new MovieClock();
  const seen: { readonly cue: MovieCue; readonly at: number }[] = [];
  let waiting: { readonly at: number; readonly run: () => void }[] = [];
  let lowestPace = 1;
  const after = (seconds: number, run: () => void) =>
    waiting.push({ at: clock.now + seconds / speed, run });

  const show = (index: number): void => {
    const tick = timeline.ticks[index] ?? 0;
    feed.update(showing(tick, "playing", speed));
    for (const { cue: shown, delay } of cuesForBeat(timeline, index)) {
      after(delay, () => seen.push({ cue: shown, at: book.now() }));
      if (shown.kind === "destroyed") after(delay + 0.22, () => clock.hold(killHoldSeconds(speed)));
    }
    const next = timeline.ticks[index + 1];
    if (next === undefined) return;
    const wait = presentationDelayMs({
      fromTick: tick,
      toTick: next,
      fps: 12,
      speed,
      compressIdle: true,
    });
    clock.startBeat(wait / 1000 + 0.02, () => show(index + 1));
  };
  show(0);
  for (let frame = 0; frame < 60 * 240; frame += 1) {
    book.wait(FRAME);
    const pace = paceOf(FRAME, clock.advance(FRAME));
    feed.setPace(pace);
    lowestPace = Math.min(lowestPace, feed.state.pace);
    const due = waiting.filter((item) => item.at <= clock.now);
    waiting = waiting.filter((item) => item.at > clock.now);
    for (const item of due) item.run();
  }
  return { seen, heard: book.heard(), lowestPace };
};

describe("sound and picture meet", () => {
  // What is seen, and what must be heard with it.
  const PAIRS = [
    ["destroyed", ["robot-destroyed"]],
    ["land", ["deploy-landing"]],
    ["explosion", ["bomb-blast", "self-destruct"]],
  ] as const;

  it.each([0.5, 1, 2, 4])("through a whole turn with slow-motion kills at %sx", (speed) => {
    const { seen, heard, lowestPace } = watch(speed);
    let compared = 0;
    let furthest = 0;
    for (const [kind, effects] of PAIRS) {
      const moments = seen.filter((item) => item.cue.kind === kind).map((item) => item.at);
      const sounds = heard.filter((item) => (effects as readonly string[]).includes(item.effect));
      for (const at of moments) {
        const nearest = Math.min(...sounds.map((item) => Math.abs(item.when - at)));
        furthest = Math.max(furthest, nearest);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(3);
    // Kills slow the movie down, except at 4x.
    expect(lowestPace < 1).toBe(speed < 4);
    // Three frames. People start to notice sound ahead of a picture at about this.
    expect(furthest).toBeLessThan(0.05);
  });
});
