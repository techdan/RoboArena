"use client";

import { ListChecks, Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { formatClock } from "../lib/explain/events";
import { CameraControls } from "./CameraControls";
import { SoundControl } from "./sound/SoundControl";

export type MovieSpeed = 0.5 | 1 | 2 | 4;

interface MovieZoom {
  readonly scale: number;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onZoomReset: () => void;
}

interface MovieControlsProps {
  readonly disabled: boolean;
  readonly playing: boolean;
  readonly currentIndex: number;
  readonly maxIndex: number;
  readonly tick: number;
  readonly lastTick: number;
  /** Where the turn's main moments are along the time line, 0..1. */
  readonly marks: readonly number[];
  readonly speed: MovieSpeed;
  readonly compressIdle: boolean;
  /** The flat board's zoom; the 3D camera has its own buttons on the picture. */
  readonly zoom: MovieZoom | null;
  readonly onTogglePlaying: () => void;
  readonly onStepBack: () => void;
  readonly onStepForward: () => void;
  readonly onRestart: () => void;
  readonly onScrub: (index: number) => void;
  readonly onScrubStart: () => void;
  readonly onScrubEnd: () => void;
  readonly onSpeedChange: (speed: MovieSpeed) => void;
  readonly onCompressIdleChange: (enabled: boolean) => void;
  /** Ends the movie and shows the recap; null while it is showing. */
  readonly onRecap: (() => void) | null;
}

export const SPEEDS: readonly MovieSpeed[] = [0.5, 1, 2, 4];

export function MovieControls(props: MovieControlsProps) {
  return (
    <div className="movie-controls" role="group" aria-label="Movie controls">
      <div className="movie-buttons">
        <button
          className="transport-button"
          type="button"
          onClick={props.onRestart}
          aria-label="Watch from the start"
          title="Watch from the start"
          disabled={props.disabled}
        >
          <RotateCcw aria-hidden="true" className="size-4" />
        </button>
        <button
          className="transport-button"
          type="button"
          onClick={props.onStepBack}
          aria-label="One step back"
          title="One step back"
          disabled={props.disabled}
        >
          <SkipBack aria-hidden="true" className="size-4" />
        </button>
        <button
          className="transport-button transport-button-primary"
          type="button"
          onClick={props.onTogglePlaying}
          aria-label={props.playing ? "Pause movie" : "Play movie"}
          disabled={props.disabled}
        >
          {props.playing ? (
            <Pause aria-hidden="true" className="size-5" />
          ) : (
            <Play aria-hidden="true" className="size-5 fill-current" />
          )}
        </button>
        <button
          className="transport-button"
          type="button"
          onClick={props.onStepForward}
          aria-label="One step forward"
          title="One step forward"
          disabled={props.disabled}
        >
          <SkipForward aria-hidden="true" className="size-4" />
        </button>
        <SoundControl compact opens="up" align="start" />
      </div>

      <div className="movie-track">
        <span className="movie-marks" aria-hidden="true">
          {props.marks.map((at, index) => (
            <span key={index} style={{ left: `${(at * 100).toFixed(2)}%` }} />
          ))}
        </span>
        <input
          className="movie-scrubber"
          type="range"
          aria-label="Movie position"
          aria-valuetext={`${formatClock(props.tick)} of ${formatClock(props.lastTick)}`}
          min={0}
          max={props.maxIndex}
          value={props.currentIndex}
          onPointerDown={props.onScrubStart}
          onPointerUp={props.onScrubEnd}
          onPointerCancel={props.onScrubEnd}
          onChange={(event) => props.onScrub(Number(event.currentTarget.value))}
          disabled={props.disabled}
        />
      </div>

      <span className="movie-clock" data-movie-tick={props.tick}>
        {formatClock(props.tick)} <small>/ {formatClock(props.lastTick)}</small>
      </span>

      <div className="movie-speeds" role="group" aria-label="Playback speed">
        {SPEEDS.map((speed) => (
          <button
            key={speed}
            type="button"
            className="speed-button"
            data-active={props.speed === speed ? "true" : "false"}
            onClick={() => props.onSpeedChange(speed)}
            aria-pressed={props.speed === speed}
            disabled={props.disabled}
          >
            {speed}x
          </button>
        ))}
      </div>

      {props.zoom === null ? null : (
        <CameraControls
          label="Movie zoom"
          zoom={props.zoom.scale}
          canZoomIn={props.zoom.canZoomIn}
          canZoomOut={props.zoom.canZoomOut}
          disabled={props.disabled}
          dataAttribute="movie"
          onZoomIn={props.zoom.onZoomIn}
          onZoomOut={props.zoom.onZoomOut}
          onZoomReset={props.zoom.onZoomReset}
        />
      )}

      <label
        className={`movie-skip ${props.disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
      >
        <input
          type="checkbox"
          className="movie-skip-check"
          checked={props.compressIdle}
          onChange={(event) => props.onCompressIdleChange(event.currentTarget.checked)}
          disabled={props.disabled}
        />
        Skip quiet parts
      </label>

      {props.onRecap === null ? null : (
        <button
          type="button"
          className="site-button movie-to-recap"
          onClick={props.onRecap}
          disabled={props.disabled}
        >
          <ListChecks size={15} aria-hidden="true" /> Recap
        </button>
      )}
    </div>
  );
}
