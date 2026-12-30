"use client";

import { Anchor, Clock3, Crosshair, EyeOff, TriangleAlert, type LucideIcon } from "lucide-react";
import type { TurnNote, TurnNoteKind } from "../../../planner/intel/turnCheck";

const ICONS: Readonly<Record<TurnNoteKind, LucideIcon>> = {
  "own-blast": TriangleAlert,
  exposed: Crosshair,
  "facing-away": EyeOff,
  "unused-time": Clock3,
  docked: Anchor,
};

/** Facts about how one robot's turn ends, for its row in the squad rail or timeline. */
export function RobotNotes({
  notes,
  compact = false,
}: {
  readonly notes: readonly TurnNote[];
  /** Icons only, with the words as tooltips and for screen readers. */
  readonly compact?: boolean;
}) {
  if (notes.length === 0) return null;
  return (
    <ul className="robot-notes" data-compact={compact}>
      {notes.map((note, index) => {
        const Icon = ICONS[note.kind];
        return (
          <li key={`${note.kind}:${index}`} data-kind={note.kind} title={note.text}>
            <Icon size={13} aria-hidden="true" />
            <span className={compact ? "sr-only" : undefined}>{note.text}</span>
          </li>
        );
      })}
    </ul>
  );
}
