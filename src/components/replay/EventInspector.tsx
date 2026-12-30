"use client";

import { useMemo } from "react";
import type { ParticipantResolutionEvent } from "../../lib/net/protocol";
import { technicalLine } from "../../lib/explain/events";

/** The server's own events for this turn, for bug reports and the curious. */
export function EventInspector({
  events,
}: {
  readonly events: readonly ParticipantResolutionEvent[];
}) {
  const lines = useMemo(() => events.map(technicalLine), [events]);
  return (
    <details className="turn-technical">
      <summary>Technical detail</summary>
      <p>Every event your player was sent, by tick (60 ticks a second).</p>
      <pre tabIndex={0}>{lines.join("\n")}</pre>
    </details>
  );
}
