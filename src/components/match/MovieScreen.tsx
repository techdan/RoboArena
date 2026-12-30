"use client";

import { ArrowRight, Home } from "lucide-react";
import Link from "next/link";
import { useMemo } from "react";
import type { MatchState } from "../../engine/types";
import {
  deserializeMatchState,
  type MatchSnapshotMessage,
  type ParticipantTurnResult,
} from "../../lib/net/protocol";
import { movieHandoffCopy, spectatedMovieCopy } from "../../lib/presentation/matchFlow";
import { MovieExperience } from "../MovieExperience";
import { ObservedTurnExport } from "../replay/ObservedTurnExport";
import { AwaySummary } from "./AwaySummary";
import { MatchSectionBoundary } from "./MatchSectionBoundary";
import { MovieCrash } from "./SectionCrash";
import { ResignControl } from "./ResignControl";
import { TeamDataPanel } from "./TeamDataPanel";
import type { MatchRoomActions } from "./useMatchRoom";

type ArenaTheme = MatchSnapshotMessage["arenaTheme"];

/** One turn's movie, unpacked once however often the page around it updates. */
export function TurnMovie({
  turn,
  viewerTeamId,
  arenaTheme,
  onTickChange,
}: {
  readonly turn: ParticipantTurnResult;
  /** Whose screen this is: names their robots and hides what they may not know. */
  readonly viewerTeamId: string;
  readonly arenaTheme: ArenaTheme;
  /** Given for the unwatched turn, which resumes where the player left it. */
  readonly onTickChange?: (tick: number) => void;
}) {
  const initialState = useMemo(() => deserializeMatchState(turn.initialState), [turn]);
  return (
    <MovieExperience
      initialState={initialState}
      events={turn.events}
      viewerTeamId={viewerTeamId}
      arenaTheme={arenaTheme}
      {...(onTickChange === undefined ? {} : { initialTick: turn.playbackTick, onTickChange })}
    />
  );
}

/** The next unwatched turn, or an earlier one picked from the reel. */
export function MovieScreen({
  snapshot,
  match,
  turn,
  rewatch,
  busy,
  actions,
}: {
  readonly snapshot: MatchSnapshotMessage;
  readonly match: MatchState;
  readonly turn: ParticipantTurnResult;
  readonly rewatch: ParticipantTurnResult | null;
  readonly busy: boolean;
  readonly actions: MatchRoomActions;
}) {
  // Whether the team was out before this turn. Its own last turn must not say so early.
  const spectated = turn.spectated === true;
  const handoff = movieHandoffCopy(turn.turnNumber, spectated);
  // `match` is how things stand now. Before a later movie is watched, that gives it away.
  const newest = (snapshot.unseenTurnNumbers ?? []).every((later) => later <= turn.turnNumber);
  const missed = snapshot.playedWithoutYou ?? [];
  const showsRewatch = rewatch !== null && rewatch.turnNumber !== turn.turnNumber;
  const shown = showsRewatch ? rewatch : turn;
  const watching = shown.spectated === true ? spectatedMovieCopy(shown) : null;
  return (
    <>
      <h1 className="sr-only">Turn {turn.turnNumber} movie</h1>
      {missed.length === 0 ? null : (
        <AwaySummary
          turns={missed}
          unseenTurnNumbers={snapshot.unseenTurnNumbers ?? []}
          busy={busy}
          onSkip={(throughTurn) => void actions.finishMovie(throughTurn)}
        />
      )}
      {watching === null ? null : (
        <section className="site-panel room-away room-following" aria-label="Following the match">
          <div>
            <h2>{watching.title}</h2>
            <p>{watching.detail}</p>
          </div>
        </section>
      )}
      <div className="site-movie-stage">
        <MatchSectionBoundary
          section="movie"
          resetKey={`${snapshot.revision}:${turn.turnNumber}:${rewatch?.turnNumber ?? "latest"}`}
          fallback={<MovieCrash />}
        >
          {showsRewatch ? (
            <TurnMovie
              key={`rewatch-${rewatch.turnNumber}`}
              turn={rewatch}
              viewerTeamId={snapshot.selfPlayerId}
              arenaTheme={snapshot.arenaTheme}
            />
          ) : (
            <TurnMovie
              key={turn.turnNumber}
              turn={turn}
              viewerTeamId={snapshot.selfPlayerId}
              arenaTheme={snapshot.arenaTheme}
              onTickChange={(tick) => actions.savePlaybackPosition(turn.turnNumber, tick)}
            />
          )}
        </MatchSectionBoundary>
      </div>
      <section className="site-after" aria-labelledby="after-turn-title">
        <h2 id="after-turn-title" className="site-label">
          After the turn
        </h2>
        <div className="site-after-grid">
          <div className="site-after-side">
            {spectated || !newest ? null : (
              <TeamDataPanel match={match} selfPlayerId={snapshot.selfPlayerId} />
            )}
            <div className="site-match-actions">
              <ObservedTurnExport turn={turn} />
              <Link className="site-button" href="/">
                <Home size={15} aria-hidden="true" /> Return home
              </Link>
              {spectated || snapshot.spectating === true ? null : (
                <ResignControl onResign={() => void actions.resign()} disabled={busy} />
              )}
            </div>
          </div>
        </div>
      </section>
      <div className="site-handoff">
        <div>
          <strong>{handoff.question}</strong>
          <p>{handoff.detail}</p>
        </div>
        <a className="site-button" data-variant="ghost" href="#after-turn-title">
          After the turn ↓
        </a>
        <button
          type="button"
          className="site-button"
          data-variant="go"
          data-size="lg"
          disabled={busy}
          onClick={() => void actions.finishMovie(turn.turnNumber)}
        >
          {busy ? "Saving…" : handoff.action}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
