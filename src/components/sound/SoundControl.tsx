"use client";

import { SlidersHorizontal, Volume2, VolumeX } from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { soundEngine } from "../../audio/engine";
import { changeSoundSettings, type SoundSettings } from "../../audio/settings";
import type { SoundGroup } from "../../audio/catalog";
import { useDisclosure } from "../planner/useDisclosure";
import { useSoundReady, useSoundSettings, useSoundState } from "./useSound";
import "./sound.css";

/** Played after a slider moves, so the new level can be judged by ear. */
const SAMPLES = { effects: "rifle-shot", interface: "ui-order-added" } as const;
const SAMPLE_DELAY_MS = 160;

interface SoundControlProps {
  /** Which way the panel opens, so it stays on screen. */
  readonly opens?: "down" | "up";
  /** Which edge of the buttons the panel lines up with. */
  readonly align?: "start" | "end";
  /**
   * One button instead of two, for the movie's crowded control row: it opens the
   * panel, which then holds the mute button as well.
   */
  readonly compact?: boolean;
}

/**
 * One tap silences the game; the second button opens separate levels for battle
 * and interface sounds. Choices are remembered on this device.
 */
export function SoundControl({
  opens = "down",
  align = "end",
  compact = false,
}: SoundControlProps) {
  useSoundReady();
  const settings = useSoundSettings();
  const state = useSoundState();
  const { open, setOpen, rootRef } = useDisclosure();
  const opener = useRef<HTMLButtonElement>(null);
  const sample = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const panelId = useId();
  useEffect(() => () => clearTimeout(sample.current), []);

  const unavailable = state === "unavailable";
  const silent = settings.muted || unavailable;

  const change = (group: SoundGroup, level: number) => {
    // Reaching for a volume slider means wanting to hear something.
    const next: Partial<SoundSettings> = { [group]: level, muted: false };
    changeSoundSettings(next);
    clearTimeout(sample.current);
    sample.current = setTimeout(() => {
      const engine = soundEngine();
      engine.play({ effect: SAMPLES[group], gain: 1, when: engine.now() });
    }, SAMPLE_DELAY_MS);
  };

  // Keys pressed in here belong to the sliders. The planner and movie listen on
  // the window, so Escape or an arrow key would otherwise act on them as well.
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    event.stopPropagation();
    if (event.key !== "Escape") return;
    setOpen(false);
    opener.current?.focus();
  };

  const toggleMuted = () => changeSoundSettings({ muted: !settings.muted });
  const Speaker = silent ? VolumeX : Volume2;
  const missing = unavailable ? "Sound is not available in this browser" : undefined;

  return (
    <div className="sound-control" ref={rootRef} onKeyDown={onKeyDown}>
      {compact ? null : (
        <button
          type="button"
          className="sound-button"
          aria-label={missing ?? "Mute sound"}
          aria-pressed={silent}
          title={missing ?? (silent ? "Turn sound on" : "Mute")}
          disabled={unavailable}
          onClick={toggleMuted}
        >
          <Speaker size={18} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        ref={opener}
        className={compact ? "transport-button sound-opener" : "sound-button"}
        data-silent={compact && silent ? "true" : undefined}
        aria-label={compact ? (missing ?? (silent ? "Sound, now off" : "Sound")) : "Volume"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={compact ? (missing ?? (silent ? "Sound is off" : "Sound")) : "Volume"}
        disabled={unavailable}
        onClick={() => setOpen((current) => !current)}
      >
        {compact ? (
          <Speaker aria-hidden="true" className="size-4" />
        ) : (
          <SlidersHorizontal size={16} aria-hidden="true" />
        )}
      </button>
      {open ? (
        <div
          id={panelId}
          className="sound-panel"
          data-opens={opens}
          data-align={align}
          role="group"
          aria-label={compact ? "Sound" : "Volume"}
          // Takes focus from a press on its background, so Escape still works.
          tabIndex={-1}
        >
          {compact ? (
            <button
              type="button"
              className="sound-mute"
              data-silent={silent ? "true" : undefined}
              onClick={toggleMuted}
            >
              <Speaker size={18} aria-hidden="true" />
              {silent ? "Turn sound on" : "Mute sound"}
            </button>
          ) : null}
          <Level
            label="Battle"
            value={settings.effects}
            silent={silent}
            onChange={(level) => change("effects", level)}
          />
          <Level
            label="Buttons and notices"
            value={settings.interface}
            silent={silent}
            onChange={(level) => change("interface", level)}
          />
          {silent && !compact ? (
            <p className="sound-note">Sound is off. Move a slider to turn it on.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Level({
  label,
  value,
  silent,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly silent: boolean;
  readonly onChange: (level: number) => void;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className="sound-level" data-silent={silent ? "true" : undefined}>
      <span className="sound-level-name">{label}</span>
      <output className="sound-level-value">{percent}%</output>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={percent}
        aria-label={`${label} volume`}
        aria-valuetext={`${percent}%`}
        onChange={(event) => onChange(Number(event.currentTarget.value) / 100)}
      />
    </label>
  );
}
