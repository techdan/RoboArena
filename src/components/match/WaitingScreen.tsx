"use client";

import { Home } from "lucide-react";
import Link from "next/link";
import type { MatchState } from "../../engine/types";
import type { MatchSnapshotMessage } from "../../lib/net/protocol";
import { matchFlowCopy } from "../../lib/presentation/matchFlow";
import { PlayOnPanel } from "./PlayOnPanel";
import { ReadyPanel } from "./ReadyPanel";
import { ResignControl } from "./ResignControl";
import { TeamDataPanel } from "./TeamDataPanel";
import type { MatchRoomActions } from "./useMatchRoom";

/** Between locking and the movie, for players and for teams that are out and follow along. */
export function WaitingScreen({
  snapshot,
  match,
  busy,
  actions,
}: {
  readonly snapshot: MatchSnapshotMessage;
  readonly match: MatchState;
  readonly busy: boolean;
  readonly actions: MatchRoomActions;
}) {
  const spectating = snapshot.spectating === true;
  const required = snapshot.requiredPlayerIds ?? match.teams.map((team) => team.id);
  const lockedCount = required.filter((id) => snapshot.lockedPlayerIds.includes(id)).length;
  const resigned = snapshot.resignedPlayerIds ?? [];
  const copy = matchFlowCopy("waiting", match.turnNumber);
  return (
    <>
      <section className="site-wait" aria-labelledby="wait-title">
        <span className="site-pill" data-tone={spectating ? "muted" : "go"}>
          <span className="site-lamp" aria-hidden="true" />
          {spectating
            ? resigned.includes(snapshot.selfPlayerId)
              ? "You resigned · watching"
              : "Your team is out · watching"
            : "Your orders are locked"}
        </span>
        <h1 id="wait-title" className="site-display site-wait-title">
          {spectating ? "Following the match" : copy.heading}
        </h1>
        <p className="site-wait-lede">
          {spectating
            ? `The Turn ${match.turnNumber} movie appears here once the remaining teams have locked. There is nothing you need to do, and you can close this page and come back.`
            : copy.detail}
        </p>
        <p className="site-label" role="status">
          {lockedCount} of {required.length} teams locked for Turn {match.turnNumber}
        </p>
        <ReadyPanel
          match={match}
          lockedPlayerIds={snapshot.lockedPlayerIds}
          requiredPlayerIds={required}
          resignedPlayerIds={resigned}
          selfPlayerId={snapshot.selfPlayerId}
        />
        {snapshot.playOn === undefined || spectating ? null : (
          <PlayOnPanel
            playOn={snapshot.playOn}
            teams={match.teams}
            selfPlayerId={snapshot.selfPlayerId}
            turnNumber={match.turnNumber}
            busy={busy}
            onPropose={(absent) => void actions.proposePlayOn(match.turnNumber, absent)}
            onAgree={(voteId) => void actions.agreePlayOn(voteId)}
            onClose={(voteId) => void actions.closePlayOn(voteId)}
          />
        )}
      </section>
      <footer className="site-match-foot">
        {spectating ? null : <TeamDataPanel match={match} selfPlayerId={snapshot.selfPlayerId} />}
        <p className="site-fine">
          {spectating
            ? "Movies show you only what every team still playing could see that turn, so nobody can learn a hidden position from you."
            : "Other teams see that you have locked, never your orders."}
        </p>
        <div className="site-match-actions">
          <Link className="site-button" href="/">
            <Home size={15} aria-hidden="true" /> Return home
          </Link>
          {spectating ? null : (
            <ResignControl onResign={() => void actions.resign()} disabled={busy} />
          )}
        </div>
      </footer>
    </>
  );
}
