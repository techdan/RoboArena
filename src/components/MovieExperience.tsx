"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import type { MatchState } from "../engine/types";
import { buildTurnStory, type TurnStory } from "../lib/explain/turnStory";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import type { MoviePlayerProps } from "../renderer/MoviePlayer";
import { MovieFeedSource } from "../renderer/movieFeed";
import { useMovieSound } from "./sound/useSound";

const MoviePlayer = dynamic(
  () => import("../renderer/MoviePlayer").then((module) => module.MoviePlayer),
  {
    ssr: false,
    loading: () => (
      <div className="movie-loading">
        <p className="movie-status">Getting your turn movie ready…</p>
      </div>
    ),
  },
);

export interface MovieExperienceProps extends Omit<
  MoviePlayerProps,
  "story" | "sent" | "feed" | "movieKey"
> {
  readonly initialState: MatchState;
  readonly events: readonly ParticipantResolutionEvent[];
  /**
   * Whose screen this is. Null hides nothing, so only demos may pass it: in a
   * match it would give away robots the player cannot see.
   */
  readonly viewerTeamId: string | null;
}

/**
 * One turn's movie with everything around it: names, hits, recap and log.
 * `feed` is where anything that follows the movie (sound) subscribes.
 */
export function MovieExperience({
  initialState,
  events,
  viewerTeamId,
  ...player
}: MovieExperienceProps) {
  const { story, movieKey, sent } = useTurn(initialState, events, viewerTeamId);
  const [feed] = useState(
    () =>
      new MovieFeedSource({
        status: "loading",
        turnNumber: story.turnNumber,
        tick: 0,
        seconds: 0,
        durationSeconds: (story.timeline.ticks.at(-1) ?? 0) / 60,
        speed: 1,
        reducedMotion: false,
      }),
  );
  useMovieSound(feed, story.timeline, story.initialState.arena);
  return (
    <MoviePlayer
      key={movieKey}
      story={story}
      sent={sent}
      feed={feed}
      movieKey={movieKey}
      {...player}
    />
  );
}

interface Turn {
  readonly story: TurnStory;
  readonly movieKey: string;
  readonly sent: readonly ParticipantResolutionEvent[];
}

/**
 * The page hands over a fresh copy of the same turn on every room update. The
 * story is kept while the turn is the same, so the scene is built only once.
 */
const useTurn = (
  initialState: MatchState,
  events: readonly ParticipantResolutionEvent[],
  viewerTeamId: string | null,
): Turn => {
  const kept = useRef<Turn | null>(null);
  const last = events.at(-1);
  const movieKey = [
    initialState.teams.map((team) => team.id).join(","),
    initialState.turnNumber,
    viewerTeamId ?? "all",
    events.length,
    last === undefined ? "-" : `${last.tick}.${last.seq}`,
  ].join("|");
  if (kept.current?.movieKey !== movieKey)
    kept.current = {
      movieKey,
      sent: events,
      story: buildTurnStory(initialState, events, viewerTeamId),
    };
  return kept.current;
};
