"use client";

import { LockKeyhole } from "lucide-react";
import type { IdleRobotsMessage } from "../../planner/lockCheck";
import { usePlannerDialogFocus } from "./usePlannerDialogFocus";

/** Asks once before locking orders that leave robots with nothing to do. */
export function LockCheckDialog({
  message,
  onKeepPlanning,
  onLock,
}: {
  readonly message: IdleRobotsMessage;
  readonly onKeepPlanning: () => void;
  readonly onLock: () => void;
}) {
  const dialogRef = usePlannerDialogFocus<HTMLElement>(onKeepPlanning);
  return (
    <div className="lock-check-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="lock-check"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="lock-check-title"
        aria-describedby="lock-check-body"
        tabIndex={-1}
      >
        <h2 id="lock-check-title">{message.title}</h2>
        <div id="lock-check-body">
          {message.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>Locked orders can&apos;t be changed this turn.</p>
        </div>
        <footer>
          <button
            type="button"
            className="lock-check-stay cursor-pointer"
            data-dialog-initial-focus
            onClick={onKeepPlanning}
          >
            Keep planning
          </button>
          <button type="button" className="lock-check-go cursor-pointer" onClick={onLock}>
            <LockKeyhole size={14} aria-hidden="true" /> Lock anyway
          </button>
        </footer>
      </section>
    </div>
  );
}
