/** Lets a soundtrack follow the movie player's announcements. */

import type { MovieFeed } from "../renderer/movieFeed";
import type { Soundtrack } from "./soundtrack";

/**
 * Plays `track` along with `feed` until the returned function is called.
 *
 * `firstTick` is the movie's first beat. The player shows it before anything
 * moves and plays it once playback starts, so it arrives as a "status" and not
 * as "time". It plays again if the viewer pauses and starts there: the picture
 * drops the robots in again too.
 */
export const followMovie = (feed: MovieFeed, track: Soundtrack, firstTick: number): (() => void) =>
  feed.subscribe((message) => {
    if (message.type !== "state") return;
    const { change, state } = message;
    switch (change) {
      case "seek":
        track.cut();
        break;
      case "pace":
        track.setPace(state.pace);
        break;
      case "status":
        if (state.status !== "playing" || state.tick !== firstTick) break;
        track.cut();
        track.beat(state.tick, state.speed);
        break;
      case "time":
        // "ended" is announced along with the last beat when stepping onto it.
        if (state.status !== "loading" && state.status !== "lead-in")
          track.beat(state.tick, state.speed);
        break;
      case "speed":
        // The beat on screen keeps the speed it began with.
        break;
    }
  });
