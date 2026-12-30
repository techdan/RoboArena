"use client";

import { FastForward, Play } from "lucide-react";

/** Says which turn this is while the camera finds its first shot. */
export function LeadInCard({
  turnNumber,
  quiet,
  resuming,
  onSkip,
}: {
  readonly turnNumber: number;
  /** Nothing the player could see was fired or hit. */
  readonly quiet: boolean;
  readonly resuming: boolean;
  readonly onSkip: () => void;
}) {
  return (
    <div className="movie-card" role="status">
      <strong>Turn {turnNumber}</strong>
      <p>
        {quiet
          ? "A quiet one: your robots saw no fighting."
          : resuming
            ? "Picking up where you left off."
            : "Here is how your orders played out."}
      </p>
      <button type="button" className="site-button" onClick={onSkip}>
        <FastForward size={15} aria-hidden="true" /> Skip to the recap
      </button>
    </div>
  );
}

/** The first picture with one big button, when the movie should not start itself. */
export function PlayCard({
  turnNumber,
  resuming,
  onPlay,
}: {
  readonly turnNumber: number;
  readonly resuming: boolean;
  readonly onPlay: () => void;
}) {
  return (
    <button type="button" className="movie-play-card" onClick={onPlay}>
      <span>
        <Play size={26} fill="currentColor" aria-hidden="true" />
      </span>
      {resuming ? `Carry on with turn ${turnNumber}` : `Play turn ${turnNumber}`}
    </button>
  );
}
