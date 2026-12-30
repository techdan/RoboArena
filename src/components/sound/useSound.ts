"use client";

/** React's way into the sound engine: settings, state, and the movie's soundtrack. */

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { buildSoundCues } from "../../audio/cues";
import { soundEngine, type SoundState } from "../../audio/engine";
import type { ScreenPoint } from "../../audio/placement";
import {
  DEFAULT_SOUND_SETTINGS,
  onSoundSettingsChange,
  soundSettings,
  type SoundSettings,
} from "../../audio/settings";
import { Soundtrack, type BeatArrival } from "../../audio/soundtrack";
import type { Arena, TileCoord } from "../../engine/types";
import type { MovieTimeline } from "../../renderer/animations";

/** The player's sound settings, kept current across this page and other tabs. */
export const useSoundSettings = (): SoundSettings =>
  useSyncExternalStore(onSoundSettingsChange, soundSettings, () => DEFAULT_SOUND_SETTINGS);

const onEngineChange = (listener: () => void) => soundEngine().onChange(listener);
const engineState = () => soundEngine().state;

export const useSoundState = (): SoundState =>
  useSyncExternalStore(onEngineChange, engineState, () => "waiting");

/**
 * Lets the player's first touch on this screen start audio, and lets audio rest
 * once no screen that uses it is left.
 */
export const useSoundReady = (): void => {
  useEffect(() => soundEngine().arm(), []);
};

const INTERFACE_SOUNDS = {
  "order-added": "ui-order-added",
  undo: "ui-undo",
  "locked-in": "ui-locked-in",
  "turn-ready": "ui-turn-ready",
  victory: "ui-victory",
  "not-allowed": "ui-not-allowed",
} as const;

export type InterfaceSound = keyof typeof INTERFACE_SOUNDS;

/**
 * Plays a button or notice sound. Safe to call at any time: it does nothing when
 * sound is off, not started yet, or not available. The screen must have
 * `useSoundReady` or a `SoundControl` on it.
 */
export const playInterfaceSound = (sound: InterfaceSound): void =>
  soundEngine().playInterface(INTERFACE_SOUNDS[sound]);

/** What the movie player tells the sound as it plays. */
export interface MovieSound {
  /** The movie now shows the beat at `tick`; `speed` includes any slow motion. */
  beat(tick: number, arrival: BeatArrival, speed: number): void;
  pause(): void;
  resume(): void;
  setSpeed(speed: number): void;
}

/**
 * Sound for one movie. The object returned never changes, so playback code can
 * call it from timers and callbacks. `screenOf` gives a tile's place on screen
 * from -1 to 1, or undefined while there is no scene to ask.
 */
export const useMovieSound = (
  timeline: MovieTimeline,
  arena: Arena,
  screenOf: (tile: TileCoord) => ScreenPoint | undefined,
): MovieSound => {
  useSoundReady();
  const cues = useMemo(() => buildSoundCues(timeline, arena), [timeline, arena]);
  const track = useRef<Soundtrack | null>(null);
  const locate = useRef(screenOf);
  useEffect(() => {
    locate.current = screenOf;
  }, [screenOf]);
  useEffect(() => {
    const next = new Soundtrack(soundEngine(), cues, (tile) => locate.current(tile));
    track.current = next;
    return () => {
      next.dispose();
      track.current = null;
    };
  }, [cues]);
  return useMemo(
    () => ({
      beat: (tick, arrival, speed) => track.current?.beat(tick, arrival, speed),
      pause: () => track.current?.pause(),
      resume: () => track.current?.resume(),
      setSpeed: (speed) => track.current?.setSpeed(speed),
    }),
    [],
  );
};
