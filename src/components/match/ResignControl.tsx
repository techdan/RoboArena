"use client";

import { Flag } from "lucide-react";
import { useState } from "react";
import { ConfirmPanel } from "./ConfirmPanel";

/**
 * Two-step resign affordance. Resigning is irreversible, so the first press only
 * opens a confirmation that says what is given up.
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
      <ConfirmPanel
        title="Resign from this match?"
        points={[
          "Your team is out for good, robots and all. That cannot be undone.",
          "The last team standing wins. You can still watch how the match ends.",
        ]}
        confirmLabel="Resign"
        tone="danger"
        busy={disabled}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onResign();
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className="site-button"
      data-variant="danger"
      disabled={disabled}
      onClick={() => setConfirming(true)}
    >
      <Flag size={14} aria-hidden="true" /> Resign…
    </button>
  );
}
