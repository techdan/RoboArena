/** How much of the timeline is open: every robot's lane, or only the selected robot's. */

export type Lanes = "all" | "selected";

const LANES_KEY = "roboarena.plannerLanes";

/** One lane, which leaves the whole arena in view, until the player chooses otherwise. */
export const loadLanes = (storage: Pick<Storage, "getItem"> | null): Lanes => {
  try {
    return storage?.getItem(LANES_KEY) === "all" ? "all" : "selected";
  } catch {
    return "selected";
  }
};

export const saveLanes = (storage: Pick<Storage, "setItem"> | null, lanes: Lanes): void => {
  try {
    storage?.setItem(LANES_KEY, lanes);
  } catch {
    // Storage blocked: the choice lasts until the page closes.
  }
};

/** Command bar, timeline header, time slider and gaps around the lanes, in CSS pixels. */
const TRACK_CHROME = 199;
const LANE = { mouse: 38.4, touch: 48.8 } as const;
/** Top bar, then the camera and view buttons above the order card. */
const ABOVE_CARD = { mouse: 201, touch: 256 } as const;
/** The tallest order card: the Missile robot's scan. */
const ORDER_CARD = 330;

/**
 * The lanes to show while an order is set up. The player's choice stands where
 * the order card still has room above it, so the order bar does not move.
 */
export const lanesBesideCard = (
  chosen: Lanes,
  window: { readonly robots: number; readonly windowHeight: number; readonly touch: boolean },
): Lanes => {
  const pointer = window.touch ? "touch" : "mouse";
  const track = TRACK_CHROME + window.robots * LANE[pointer];
  return window.windowHeight - track - ABOVE_CARD[pointer] >= ORDER_CARD ? chosen : "selected";
};
