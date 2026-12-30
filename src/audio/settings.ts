/**
 * How loud the player wants the game, remembered on this device only. Follows
 * the same pattern as the graphics quality choice in `renderer3d/quality.ts`.
 */

export interface SoundSettings {
  readonly muted: boolean;
  /** Battle sounds, 0 to 1. */
  readonly effects: number;
  /** Buttons and notices, 0 to 1. */
  readonly interface: number;
}

export const SOUND_SETTINGS_KEY = "roboarena.sound";
export const SOUND_SETTINGS_EVENT = "roboarena:sound";

export const DEFAULT_SOUND_SETTINGS: SoundSettings = {
  muted: false,
  effects: 0.7,
  interface: 0.6,
};

const level = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

/** Reads stored settings, ignoring anything missing or malformed. */
export const parseSoundSettings = (stored: string | null): SoundSettings => {
  if (stored === null) return DEFAULT_SOUND_SETTINGS;
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== "object" || value === null) return DEFAULT_SOUND_SETTINGS;
    const record = value as Record<string, unknown>;
    return {
      muted: record["muted"] === true,
      effects: level(record["effects"], DEFAULT_SOUND_SETTINGS.effects),
      interface: level(record["interface"], DEFAULT_SOUND_SETTINGS.interface),
    };
  } catch {
    return DEFAULT_SOUND_SETTINGS;
  }
};

/** Loudness is felt as a ratio, so the middle of the slider should sound half as loud. */
export const gainForLevel = (value: number): number => {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped * clamped;
};

// The last known value is kept so repeated reads return the same object, which
// React needs, and so a choice still holds for this page when storage is blocked.
let current: SoundSettings | null = null;

export const soundSettings = (): SoundSettings => {
  if (current !== null) return current;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(SOUND_SETTINGS_KEY);
  } catch {
    // Storage may be blocked; the defaults still apply.
  }
  current = parseSoundSettings(stored);
  return current;
};

export const changeSoundSettings = (change: Partial<SoundSettings>): SoundSettings => {
  const next = { ...soundSettings(), ...change };
  current = {
    muted: next.muted,
    effects: level(next.effects, DEFAULT_SOUND_SETTINGS.effects),
    interface: level(next.interface, DEFAULT_SOUND_SETTINGS.interface),
  };
  try {
    window.localStorage.setItem(SOUND_SETTINGS_KEY, JSON.stringify(current));
  } catch {
    // The event still applies the choice for this page.
  }
  window.dispatchEvent(new Event(SOUND_SETTINGS_EVENT));
  return current;
};

/** Calls back when settings change here or in another tab. Returns the way to stop. */
export const onSoundSettingsChange = (listener: () => void): (() => void) => {
  const fromStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SOUND_SETTINGS_KEY) return;
    current = null;
    listener();
  };
  window.addEventListener(SOUND_SETTINGS_EVENT, listener);
  window.addEventListener("storage", fromStorage);
  return () => {
    window.removeEventListener(SOUND_SETTINGS_EVENT, listener);
    window.removeEventListener("storage", fromStorage);
  };
};

/** Forgets the remembered value so the next read comes from storage (tests). */
export const forgetSoundSettings = (): void => {
  current = null;
};
