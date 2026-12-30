"use client";

import { Home, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  deserializeMatchState,
  type MatchSnapshotMessage,
  type ParticipantTurnResult,
} from "../../lib/net/protocol";
import { matchTabTitle, watchedTurns } from "../../lib/presentation/matchFlow";
import {
  endedWhilePlanning,
  seatProblemCopy,
  type SeatProblem,
} from "../../lib/presentation/matchNotices";
import { matchRulesChoice } from "../../lib/setup/rulesChoice";
import { useHelpRules } from "../help/HelpProvider";
import { FinalCeremony } from "../match/FinalCeremony";
import { MatchFlowHeader } from "../match/MatchFlowHeader";
import { MatchNoticeToast } from "../match/MatchNoticeToast";
import { MatchSectionBoundary } from "../match/MatchSectionBoundary";
import { MovieScreen, TurnMovie } from "../match/MovieScreen";
import { PlayOnHeadsUp } from "../match/PlayOnPanel";
import { RematchPanel } from "../match/RematchPanel";
import { SeatDevices } from "../match/SeatDevices";
import { MovieCrash, PlannerCrash } from "../match/SectionCrash";
import { TurnReel } from "../match/TurnReel";
import { useMatchRoom, type MatchRoomActions } from "../match/useMatchRoom";
import { WaitingScreen } from "../match/WaitingScreen";
import { PlannerExperience } from "../planner/PlannerExperience";
import { MessagePage } from "../site/MessagePage";
import { ResetLocalData } from "../site/ResetLocalData";
import { useSoundReady } from "../sound/useSound";

/** One match for this device's seat: the planner, the wait, the movies and the results. */
export function MatchGate({ matchId }: { readonly matchId: string }) {
  // For the whole match, so that a change of screen never cuts a sound off.
  useSoundReady();
  const { state, roomCode, busy, notice, usedCode, saveAcknowledgement, actions } =
    useMatchRoom(matchId);
  const tabStatus = state.kind === "open" ? state.snapshot.status : state.kind;
  const tabTurn =
    state.kind !== "open"
      ? 0
      : state.snapshot.status === "turn-ready"
        ? (state.snapshot.unseenTurnNumbers?.[0] ?? 0)
        : state.snapshot.match.turnNumber;
  const spectating = state.kind === "open" && state.snapshot.spectating === true;
  useEffect(() => {
    document.title = `${matchTabTitle(tabStatus, tabTurn, spectating)} · RoboArena`;
  }, [tabStatus, tabTurn, spectating]);

  if (state.kind === "denied")
    return <SeatProblemPage problem={state.problem} roomCode={roomCode} />;
  return (
    <>
      {notice === null ? null : (
        <MatchNoticeToast
          notice={notice}
          planning={tabStatus === "planning"}
          busy={busy}
          onRetry={actions.retry}
          onDismiss={actions.dismissNotice}
        />
      )}
      {state.kind === "checking" || roomCode === null ? (
        <main className="site-page site-center-page">
          <div className="site-center">
            <div className="site-loader" role="status">
              <p className="site-label">Opening your match</p>
              <span className="site-scan" aria-hidden="true" />
              <p className="site-fine">Asking the game server for the latest turn…</p>
            </div>
          </div>
        </main>
      ) : (
        <OpenMatch
          matchId={matchId}
          roomCode={roomCode}
          snapshot={state.snapshot}
          movie={state.movie}
          endedTurn={state.endedWhilePlanning}
          busy={busy}
          usedCode={usedCode}
          saveAcknowledgement={saveAcknowledgement}
          actions={actions}
        />
      )}
    </>
  );
}

function OpenMatch({
  matchId,
  roomCode,
  snapshot,
  movie,
  endedTurn,
  busy,
  usedCode,
  saveAcknowledgement,
  actions,
}: {
  readonly matchId: string;
  readonly roomCode: string;
  readonly snapshot: MatchSnapshotMessage;
  readonly movie: ParticipantTurnResult | null;
  readonly endedTurn: number | undefined;
  readonly busy: boolean;
  readonly usedCode: string | undefined;
  readonly saveAcknowledgement: ReturnType<typeof useMatchRoom>["saveAcknowledgement"];
  readonly actions: MatchRoomActions;
}) {
  const match = useMemo(() => deserializeMatchState(snapshot.match), [snapshot.match]);
  useHelpRules(matchRulesChoice(match.config));
  // An earlier turn chosen from the reel; null plays the default (latest) movie.
  const [rewatch, setRewatch] = useState<ParticipantTurnResult | null>(null);
  const [loadingTurn, setLoadingTurn] = useState<number | null>(null);
  const [dismissedVote, setDismissedVote] = useState<string>();
  useEffect(() => setRewatch(null), [snapshot.status, movie?.turnNumber]);

  const selectRewatch = useCallback(
    (turnNumber: number | null) => {
      if (turnNumber === null) {
        setRewatch(null);
        return;
      }
      setLoadingTurn(turnNumber);
      void actions
        .loadTurn(turnNumber)
        .then((turn) => {
          if (turn !== null) setRewatch(turn);
        })
        .finally(() => setLoadingTurn(null));
    },
    [actions],
  );
  const selfTeam = match.teams.find((team) => team.id === snapshot.selfPlayerId);
  if (selfTeam === undefined) throw new Error("Participant Team is missing from match state.");
  const seatDevices = (buttonClass?: string) => (
    <SeatDevices
      roomCode={roomCode}
      usedCode={usedCode}
      onCreateCode={actions.createSeatCode}
      onSignOutOthers={actions.signOutOtherDevices}
      {...(buttonClass === undefined ? {} : { buttonClass })}
    />
  );

  if (snapshot.status === "planning") {
    const vote = snapshot.playOn?.status === "open" ? snapshot.playOn : undefined;
    // Spread, so this compiles with planners that do not take menu items yet.
    const plannerMenu: { readonly menuExtras: ReactNode } = {
      menuExtras: seatDevices("planner-menu-item cursor-pointer"),
    };
    return (
      <>
        {vote !== undefined &&
        vote.voteId !== dismissedVote &&
        vote.absentPlayerIds.includes(snapshot.selfPlayerId) ? (
          <div className="room-planner-note">
            <PlayOnHeadsUp playOn={vote} teams={match.teams} turnNumber={match.turnNumber} />
            <button
              type="button"
              className="site-button"
              data-variant="ghost"
              data-size="icon"
              aria-label="Close this message"
              onClick={() => setDismissedVote(vote.voteId)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        {snapshot.needsOrderReview ? (
          <p role="status" className="match-privacy-note">
            The server could not play this turn, so it is open again. Your orders are kept: check
            them, then lock again.
          </p>
        ) : null}
        <MatchSectionBoundary
          section="planner"
          resetKey={snapshot.revision}
          fallback={
            <PlannerCrash
              matchId={matchId}
              teamId={snapshot.selfPlayerId}
              turnNumber={match.turnNumber}
              savedToServer={snapshot.ownOrders.timelines.length > 0}
            />
          }
        >
          <PlannerExperience
            matchId={matchId}
            roomCode={roomCode}
            selfPlayerId={snapshot.selfPlayerId}
            match={match}
            arenaTheme={snapshot.arenaTheme}
            serverOrders={snapshot.ownOrders}
            serverRevision={snapshot.revision}
            saveAcknowledgement={saveAcknowledgement}
            syncing={busy}
            onSaveOrders={(orders) => void actions.saveOrders(orders)}
            onLockOrders={(orders) => void actions.lockOrders(orders)}
            onResign={() => void actions.resign()}
            {...plannerMenu}
          />
        </MatchSectionBoundary>
      </>
    );
  }

  const nextMovie = snapshot.unseenTurnNumbers?.[0];
  const reel = (
    <TurnReel
      turns={watchedTurns(snapshot)}
      currentTurn={snapshot.status === "turn-ready" ? (nextMovie ?? null) : null}
      selectedTurn={rewatch?.turnNumber ?? null}
      loadingTurn={loadingTurn}
      onSelect={selectRewatch}
    />
  );
  const header = (
    <MatchFlowHeader
      roomCode={roomCode}
      matchId={matchId}
      team={selfTeam}
      turnNumber={
        snapshot.status === "turn-ready" ? (nextMovie ?? match.turnNumber) : match.turnNumber
      }
      status={snapshot.status}
      devices={seatDevices()}
    >
      {snapshot.status === "turn-ready" ? reel : null}
    </MatchFlowHeader>
  );

  if (snapshot.status === "waiting") {
    return (
      <main className="site-page site-match">
        {header}
        <WaitingScreen snapshot={snapshot} match={match} busy={busy} actions={actions} />
      </main>
    );
  }
  if (snapshot.status === "turn-ready") {
    return (
      <main className="site-page site-match site-movie-page">
        {header}
        {movie === null ? (
          <div className="site-center">
            <div className="site-loader" role="status">
              <p className="site-label">Fetching your turn movie</p>
              <span className="site-scan" aria-hidden="true" />
            </div>
          </div>
        ) : (
          <MovieScreen
            snapshot={snapshot}
            match={match}
            turn={movie}
            rewatch={rewatch}
            busy={busy}
            actions={actions}
          />
        )}
      </main>
    );
  }

  const resigned = snapshot.resignedPlayerIds ?? [];
  const ended =
    endedTurn === undefined
      ? undefined
      : endedWhilePlanning(
          endedTurn,
          match.teams.filter((team) => resigned.includes(team.id)).map((team) => team.name),
        );
  return (
    <main className="site-page site-match site-results">
      {header}
      {ended === undefined ? null : (
        <section className="site-panel room-away" role="status">
          <div>
            <h2>{ended.title}</h2>
            <p>{ended.detail}</p>
          </div>
        </section>
      )}
      <FinalCeremony
        teams={match.teams}
        scores={snapshot.ceremonyScores ?? []}
        selfTeamId={snapshot.selfPlayerId}
        resignedTeamIds={resigned}
        rematch={
          <RematchPanel
            rematch={snapshot.rematch}
            teams={match.teams}
            selfPlayerId={snapshot.selfPlayerId}
            onOpen={actions.openRematch}
          />
        }
        {...(snapshot.outcome === undefined ? {} : { outcome: snapshot.outcome })}
        {...(snapshot.winningSide === undefined ? {} : { winningSide: snapshot.winningSide })}
      >
        {reel}
      </FinalCeremony>
      {rewatch !== null ? (
        <div className="site-movie-stage" id="rewatch">
          <MatchSectionBoundary
            section="movie"
            resetKey={`final:${rewatch.turnNumber}`}
            fallback={<MovieCrash />}
          >
            <TurnMovie
              key={`rewatch-${rewatch.turnNumber}`}
              turn={rewatch}
              arenaTheme={snapshot.arenaTheme}
              viewerTeamId={snapshot.selfPlayerId}
            />
          </MatchSectionBoundary>
        </div>
      ) : null}
    </main>
  );
}

/** Why this device cannot show the match, and the way back in. */
function SeatProblemPage({
  problem,
  roomCode,
}: {
  readonly problem: SeatProblem;
  readonly roomCode: string | null;
}) {
  const { title, detail } = seatProblemCopy(problem);
  const roomLink = roomCode !== null && problem !== "room-missing";
  return (
    <MessagePage
      eyebrow={
        <p className="site-label" data-tone="rail">
          {roomCode === null ? "Match" : `Room ${roomCode}`}
        </p>
      }
      title={title}
      text={detail}
      actions={
        <>
          {roomLink ? (
            <Link
              href={`/room/${roomCode}`}
              className="site-button"
              data-variant="go"
              data-size="lg"
            >
              Open room {roomCode}
            </Link>
          ) : null}
          <Link
            href="/"
            className="site-button"
            data-size="lg"
            {...(roomLink ? {} : { "data-variant": "go" })}
          >
            <Home size={16} aria-hidden="true" /> Return home
          </Link>
        </>
      }
    >
      {/* Nothing saved here is at fault when a link belongs to someone else's match. */}
      {problem === "no-seat" ? null : <ResetLocalData />}
    </MessagePage>
  );
}
