import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeSoundSettings,
  DEFAULT_SOUND_SETTINGS,
  forgetSoundSettings,
  gainForLevel,
  onSoundSettingsChange,
  parseSoundSettings,
  SOUND_SETTINGS_KEY,
  soundSettings,
} from "./settings";

const createWindow = (blocked = false) => {
  const store = new Map<string, string>();
  const target = new EventTarget();
  return Object.assign(target, {
    localStorage: {
      getItem: (key: string) => {
        if (blocked) throw new Error("blocked");
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error("blocked");
        store.set(key, value);
      },
    },
  });
};

beforeEach(() => {
  forgetSoundSettings();
  vi.stubGlobal("window", createWindow());
});
afterEach(() => vi.unstubAllGlobals());

const storageEvent = (key: string | null) => Object.assign(new Event("storage"), { key });

describe("sound settings", () => {
  it("starts audible, with both groups below full", () => {
    expect(soundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(DEFAULT_SOUND_SETTINGS.muted).toBe(false);
  });

  it("remembers each choice on the device", () => {
    changeSoundSettings({ effects: 0.2 });
    changeSoundSettings({ muted: true });
    forgetSoundSettings();
    expect(soundSettings()).toEqual({ ...DEFAULT_SOUND_SETTINGS, effects: 0.2, muted: true });
  });

  it("keeps levels when muting, so unmuting brings them back", () => {
    changeSoundSettings({ effects: 0.3, interface: 0.9 });
    changeSoundSettings({ muted: true });
    expect(changeSoundSettings({ muted: false })).toEqual({
      muted: false,
      effects: 0.3,
      interface: 0.9,
    });
  });

  it.each([null, "", "{", "null", "7", '"loud"', '{"effects":"high","interface":null}'])(
    "falls back to the defaults for %j",
    (stored) => {
      expect(parseSoundSettings(stored)).toEqual(DEFAULT_SOUND_SETTINGS);
    },
  );

  it("keeps levels between nothing and full", () => {
    expect(parseSoundSettings('{"muted":false,"effects":9,"interface":-1}')).toEqual({
      muted: false,
      effects: 1,
      interface: 0,
    });
    expect(changeSoundSettings({ effects: Number.NaN }).effects).toBe(
      DEFAULT_SOUND_SETTINGS.effects,
    );
  });

  it("still applies a choice when the browser blocks storage", () => {
    vi.stubGlobal("window", createWindow(true));
    expect(soundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
    changeSoundSettings({ muted: true });
    expect(soundSettings().muted).toBe(true);
  });

  it("tells listeners about changes here and in other tabs, until they stop", () => {
    const listener = vi.fn();
    const stop = onSoundSettingsChange(listener);
    changeSoundSettings({ muted: true });
    expect(listener).toHaveBeenCalledTimes(1);
    window.localStorage.setItem(SOUND_SETTINGS_KEY, '{"muted":false,"effects":0.1,"interface":0}');
    window.dispatchEvent(storageEvent(SOUND_SETTINGS_KEY));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(soundSettings().effects).toBe(0.1);
    window.dispatchEvent(storageEvent("something.else"));
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    changeSoundSettings({ muted: true });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("returns the same object until something changes, as React requires", () => {
    expect(soundSettings()).toBe(soundSettings());
  });

  it("makes the slider follow the ear rather than the voltage", () => {
    expect(gainForLevel(0)).toBe(0);
    expect(gainForLevel(1)).toBe(1);
    expect(gainForLevel(0.5)).toBeCloseTo(0.25, 6);
    expect(gainForLevel(4)).toBe(1);
  });
});
