"use client";

import { Crown, Pencil, UserMinus } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PublicPlayer } from "../../lib/net/protocol";
import { HOME_CORNER_LABELS } from "../../lib/setup/validate";
import { ConfirmPanel } from "../match/ConfirmPanel";

/** One claimed seat in the lobby lineup, lit in the team's colour. */
export function TeamRow({
  player,
  isSelf,
  editing = false,
  onEdit,
  onRemove,
  children,
}: {
  readonly player: PublicPlayer;
  readonly isSelf: boolean;
  readonly editing?: boolean;
  /** Offered on the player's own seat; disabled while they are marked ready. */
  readonly onEdit?: () => void;
  /** Offered to the host on every other seat. */
  readonly onRemove?: () => void;
  /** The inline team editor, shown instead of the seat details while editing. */
  readonly children?: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const corner =
    player.homeSlot === undefined
      ? "No corner yet"
      : `${HOME_CORNER_LABELS[player.homeSlot]} corner`;
  return (
    <li className="site-seat" data-team={player.color} data-self={isSelf ? "true" : "false"}>
      <div className="site-seat-name">
        <span className="site-seat-title">{player.name}</span>
        {player.isHost ? <Crown className="site-seat-host" size={15} aria-label="Host" /> : null}
        {isSelf ? <span className="site-seat-you">You</span> : null}
      </div>
      {editing ? (
        children
      ) : confirming && onRemove !== undefined ? (
        <ConfirmPanel
          title={`Remove ${player.name}?`}
          points={[
            "Their team name, colour and corner are given up, and the seat opens.",
            "They can join again with the room link.",
          ]}
          confirmLabel="Remove team"
          tone="danger"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onRemove();
          }}
        />
      ) : (
        <>
          <div className="site-seat-row">
            <span>{corner}</span>
            {isSelf && onEdit !== undefined ? (
              <button
                type="button"
                className="site-button"
                data-variant="ghost"
                onClick={onEdit}
                disabled={player.ready}
                title={player.ready ? "Press Ready below to make changes" : undefined}
              >
                <Pencil size={14} aria-hidden="true" /> Edit
              </button>
            ) : onRemove !== undefined ? (
              <button
                type="button"
                className="site-button"
                data-variant="ghost"
                onClick={() => setConfirming(true)}
              >
                <UserMinus size={14} aria-hidden="true" /> Remove…
              </button>
            ) : null}
          </div>
          <div className="site-seat-row">
            <span>{player.connected ? "Connected" : "Away · seat kept"}</span>
            {player.ready ? (
              <span className="site-pill" data-tone="go">
                Ready
              </span>
            ) : (
              <span className="site-pill" data-tone="muted">
                Setting up
              </span>
            )}
          </div>
        </>
      )}
    </li>
  );
}

/** An unclaimed seat: an invitation, not an empty slot. */
export function OpenSeat({ code, first }: { readonly code: string; readonly first: boolean }) {
  return (
    <li className="site-seat" data-open="true">
      <strong>Open seat</strong>
      <span>{first ? `Share code ${code}` : "Anyone can still join"}</span>
    </li>
  );
}
