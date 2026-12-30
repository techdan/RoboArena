/** Whether the timeline can open with every robot's lane, or only the selected one's. */

/** Command bar, timeline header, time slider and gaps around the lanes, in CSS pixels. */
const TRACK_CHROME = 199;
const LANE = { mouse: 38.4, touch: 48.8 } as const;
/** The board matters more than the timeline: never start with less than this left for it. */
const LARGEST_SHARE = 0.49;

export const allLanesFit = (input: {
  readonly robots: number;
  readonly windowHeight: number;
  readonly touch: boolean;
}): boolean =>
  TRACK_CHROME + input.robots * (input.touch ? LANE.touch : LANE.mouse) <=
  input.windowHeight * LARGEST_SHARE;
