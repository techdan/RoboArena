"use client";

/** React's way into the sound engine: settings, state, and the movie's soundtrack. */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { buildSoundCues } from "../../audio/cues";
import { soundEngine, type SoundState } from "../../audio/engine";
import { followMovie } from "../../audio/followMovie";
import {
  DEFAULT_SOUND_SETTINGS,
  onSoundSettingsChange,
  soundSettings,
  type SoundSettings,
} from "../../audio/settings";
import { Soundtrack } from "../../audio/soundtrack";
import type { Arena } from "../../engine/types";
import type { MovieTimeline } from "../../renderer/animations";
import type { MovieFeed } from "../../renderer/movieFeed";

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

/**
 * Sound for one movie: everything it needs comes from the movie's own feed.
 * `timeline` must be the one the picture is drawn from (`TurnStory.timeline`),
 * so that nothing can be heard that is not shown.
 */
export const useMovieSound = (feed: MovieFeed, timeline: MovieTimeline, arena: Arena): void => {
  useSoundReady();
  const cues = useMemo(() => buildSoundCues(timeline, arena), [timeline, arena]);
  useEffect(() => {
    const track = new Soundtrack(soundEngine(), cues, (tile) => feed.placeOf(tile));
    const stopFollowing = followMovie(feed, track, timeline.ticks[0] ?? 0);
    return () => {
      stopFollowing();
      track.cut();
    };
  }, [cues, feed, timeline]);
};
