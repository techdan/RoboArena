"use client";

import { Flag } from "lucide-react";
import { useState } from "react";

/**
 * Two-step resign affordance. Resigning is irreversible — it forfeits the match
 * for good — so the first click only arms an explicit confirm/cancel choice.
 */
export function ResignControl({
  onResign,
  disabled = false,
}: {
  readonly onResign: () => void;
  readonly disabled?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);

  if (confirming) {
    return (
      <span className="resign-confirm-group" role="group" aria-label="Confirm resignation">
        <span className="resign-question">Resign for good? Your team forfeits this match.</span>
        <button
          type="button"
          className="site-button resign-confirm"
          data-variant="danger"
          disabled={disabled}
          onClick={() => {
            setConfirming(false);
            onResign();
          }}
        >
          Confirm resign
        </button>
        <button
          type="button"
          className="site-button resign-cancel"
          data-variant="ghost"
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="site-button resign-control"
      data-variant="danger"
      disabled={disabled}
      onClick={() => setConfirming(true)}
    >
      <Flag size={14} aria-hidden="true" /> Resign
    </button>
  );
}
