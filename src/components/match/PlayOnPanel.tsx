"use client";

import { FastForward } from "lucide-react";
import { useState } from "react";
import type { PlayOnStatus } from "../../lib/net/protocol";
import { listNames } from "../../lib/presentation/matchNotices";
import { ConfirmPanel } from "./ConfirmPanel";

interface TeamName {
  readonly id: string;
  readonly name: string;
}

const namesOf = (teams: readonly TeamName[], ids: readonly string[]): string =>
  listNames(teams.filter((team) => ids.includes(team.id)).map((team) => team.name));

/**
 * The vote to play a turn without teams that have not locked, for a player who
 * has. There is no clock: this is an offer, never a deadline. The teams it is about
 * are named only where a player decides, as what the decision costs them.
 */
export function PlayOnPanel({
  playOn,
  teams,
  selfPlayerId,
  turnNumber,
  busy,
  onPropose,
  onAgree,
  onClose,
}: {
  readonly playOn: PlayOnStatus;
  readonly teams: readonly TeamName[];
  readonly selfPlayerId: string;
  readonly turnNumber: number;
  readonly busy: boolean;
  readonly onPropose: (absentPlayerIds: readonly string[]) => void;
  readonly onAgree: (voteId: string) => void;
  readonly onClose: (voteId: string) => void;
}) {
  // Tied to what is being confirmed: if the offer changes, the question closes.
  const subject =
    playOn.status === "open" ? playOn.voteId : `offer:${playOn.absentPlayerIds.join()}`;
  const [confirming, setConfirming] = useState<string | null>(null);
  const absent = namesOf(teams, playOn.absentPlayerIds);
  const several = playOn.absentPlayerIds.length > 1;
  const agreed = playOn.status === "open" ? playOn.agreedPlayerIds : [];
  const others = playOn.voterIds.filter((id) => id !== selfPlayerId && !agreed.includes(id));
  const consequences = [
    others.length === 0
      ? `Every other team that has locked agrees, so Turn ${turnNumber} plays at once. That cannot be undone.`
      : `If ${namesOf(teams, others)} ${others.length > 1 ? "agree" : "agrees"} too, Turn ${turnNumber} plays at once. That cannot be undone.`,
    `${absent} ${several ? "play" : "plays"} without orders this turn: robots on the board hold still, and robots not yet on the board enter in their home corner.`,
    `If ${several ? "any of them locks" : `${absent} locks`} first, this vote ends. They can also come back later and plan the next turn as usual.`,
  ];
  if (confirming === subject) {
    return (
      <ConfirmPanel
        title={
          playOn.status === "open"
            ? `Agree to play Turn ${turnNumber} now?`
            : `Ask to play Turn ${turnNumber} now?`
        }
        points={consequences}
        confirmLabel={playOn.status === "open" ? "Agree to play on" : "Ask the other teams"}
        busy={busy}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          if (playOn.status === "open") onAgree(playOn.voteId);
          else onPropose(playOn.absentPlayerIds);
        }}
      />
    );
  }
  if (playOn.status === "available") {
    return (
      <section className="site-panel room-offer" aria-label="Play on">
        <p>
          <strong>There is no hurry.</strong> If somebody is away for days, the teams that have
          locked can agree to play Turn {turnNumber} with the orders it has.
        </p>
        <button
          type="button"
          className="site-button"
          disabled={busy}
          onClick={() => setConfirming(subject)}
        >
          <FastForward size={15} aria-hidden="true" /> Play on…
        </button>
      </section>
    );
  }
  const mine = playOn.proposedBy === selfPlayerId;
  const agreedCount = `${agreed.length} of ${playOn.voterIds.length} teams agree`;
  return (
    <section className="site-panel room-offer" data-open="true" aria-label="Play on" role="status">
      <p>
        <strong>
          {mine
            ? `You asked to play Turn ${turnNumber} now.`
            : `${namesOf(teams, [playOn.proposedBy])} asks to play Turn ${turnNumber} now.`}
        </strong>{" "}
        {agreedCount}. The turn plays when all of them do, or when everyone has locked. There is no
        hurry.
      </p>
      <div className="site-confirm-actions">
        {agreed.includes(selfPlayerId) ? null : (
          <button
            type="button"
            className="site-button"
            data-variant="go"
            disabled={busy}
            onClick={() => setConfirming(subject)}
          >
            <FastForward size={15} aria-hidden="true" /> Agree…
          </button>
        )}
        <button
          type="button"
          className="site-button"
          data-variant="ghost"
          disabled={busy}
          onClick={() => onClose(playOn.voteId)}
        >
          {mine ? "Take the question back" : "Keep the turn open"}
        </button>
      </div>
    </section>
  );
}

/** For a team the vote names: they can still take part, and lose nothing but this turn. */
export function PlayOnHeadsUp({
  playOn,
  teams,
  turnNumber,
}: {
  readonly playOn: Extract<PlayOnStatus, { readonly status: "open" }>;
  readonly teams: readonly TeamName[];
  readonly turnNumber: number;
}) {
  return (
    <p className="room-heads-up" role="status">
      <strong>
        {namesOf(teams, [playOn.proposedBy])} asks to play Turn {turnNumber} without your orders.
      </strong>{" "}
      Lock your orders to take part. If the others agree first, your robots hold still and you plan
      the next turn.
    </p>
  );
}
