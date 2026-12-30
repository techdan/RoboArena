"use client";

import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { buildLog, formatClock, type EventCategory } from "../../lib/explain/events";
import type { TurnStory } from "../../lib/explain/turnStory";
import type { ParticipantResolutionEvent } from "../../lib/net/protocol";
import { EventInspector } from "./EventInspector";

const FILTERS: readonly { readonly id: EventCategory | "all"; readonly label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "combat", label: "Fighting" },
  { id: "contacts", label: "Contacts" },
  { id: "movement", label: "Movement" },
];

/**
 * Everything the player saw this turn, one line each. Closed until asked for:
 * it gives the turn away, and the recap already says what mattered.
 */
export function TurnLog({
  story,
  sent,
  tick,
  onJump,
}: {
  readonly story: TurnStory;
  /** The server's own events, for the technical view. */
  readonly sent: readonly ParticipantResolutionEvent[];
  /** Where the movie is, to mark the line on screen. */
  readonly tick: number;
  readonly onJump: (tick: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<EventCategory | "all">("all");
  const lines = useMemo(() => (open ? buildLog(story) : []), [open, story]);
  const shown = filter === "all" ? lines : lines.filter((line) => line.category === filter);
  const current = shown.reduce((found, line, index) => (line.tick <= tick ? index : found), -1);

  return (
    <details className="turn-log" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden="true" />
        Full log of turn {story.turnNumber}
      </summary>
      <div className="turn-log-filters" role="group" aria-label="Show">
        {FILTERS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="turn-log-empty">Nothing of this kind happened where your robots could see.</p>
      ) : (
        <ol className="turn-log-lines">
          {shown.map((line, index) => (
            <li key={line.key} data-major={line.major ? "true" : undefined}>
              <button
                type="button"
                aria-current={index === current ? "true" : undefined}
                onClick={() => onJump(line.seekTick)}
              >
                <span className="turn-log-time">{formatClock(line.tick)}</span>
                <span>{line.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <EventInspector events={sent} />
    </details>
  );
}
