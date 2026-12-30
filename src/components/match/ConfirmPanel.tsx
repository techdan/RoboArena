"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * The second step of anything that cannot be taken back: names what happens,
 * point by point, before the button that does it.
 */
export function ConfirmPanel({
  title,
  points,
  confirmLabel,
  tone = "caution",
  busy = false,
  onConfirm,
  onCancel,
}: {
  readonly title: string;
  readonly points: readonly ReactNode[];
  readonly confirmLabel: string;
  /** `danger` when something is lost, `caution` when something is only decided. */
  readonly tone?: "danger" | "caution";
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  // Focus lands on the harmless choice, so a stray Enter confirms nothing.
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div
      className="site-confirm room-confirm"
      data-tone={tone}
      role="group"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <strong id={titleId}>{title}</strong>
      <ul>
        {points.map((point, index) => (
          <li key={index}>{point}</li>
        ))}
      </ul>
      <div className="site-confirm-actions">
        <button
          type="button"
          className="site-button"
          data-variant={tone === "danger" ? "danger" : "go"}
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button
          ref={cancel}
          type="button"
          className="site-button"
          data-variant="ghost"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
