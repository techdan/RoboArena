/** Which tactical views this player keeps switched on, remembered on the device. */

export interface IntelPreferences {
  readonly inspector: boolean;
  readonly warnings: boolean;
  readonly notes: boolean;
  readonly danger: boolean;
  readonly coverage: boolean;
  /** Shades what a robot on the inspected tile could see. */
  readonly sight: boolean;
}

export type IntelView = keyof IntelPreferences;

export const DEFAULT_INTEL_PREFERENCES: IntelPreferences = {
  inspector: true,
  warnings: true,
  notes: true,
  danger: false,
  coverage: false,
  sight: false,
};

export const INTEL_PREFERENCES_KEY = "roboarena:tactical-views:v1";

/** Shaded views share the floor, so turning one on turns the others off. */
const SHADED_VIEWS: readonly IntelView[] = ["danger", "coverage", "sight"];

export const toggleIntelView = (
  preferences: IntelPreferences,
  view: IntelView,
): IntelPreferences => {
  const on = !preferences[view];
  const next = { ...preferences, [view]: on };
  if (on && SHADED_VIEWS.includes(view))
    for (const other of SHADED_VIEWS) if (other !== view) next[other] = false;
  return next;
};

export const loadIntelPreferences = (
  storage: Pick<Storage, "getItem"> | null,
): IntelPreferences => {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(INTEL_PREFERENCES_KEY) ?? "null");
    if (typeof saved !== "object" || saved === null) return DEFAULT_INTEL_PREFERENCES;
    const next: Record<IntelView, boolean> = { ...DEFAULT_INTEL_PREFERENCES };
    for (const view of Object.keys(DEFAULT_INTEL_PREFERENCES) as IntelView[]) {
      const value = (saved as Partial<Record<IntelView, unknown>>)[view];
      if (typeof value === "boolean") next[view] = value;
    }
    return next;
  } catch {
    return DEFAULT_INTEL_PREFERENCES;
  }
};

export const saveIntelPreferences = (
  storage: Pick<Storage, "setItem"> | null,
  preferences: IntelPreferences,
): void => {
  try {
    storage?.setItem(INTEL_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Without storage the views simply start from their defaults next time.
  }
};
