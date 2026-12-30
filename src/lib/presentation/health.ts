/** How a robot's health is coloured, in steps the movie's name tags use too. */
export type HealthBand = "good" | "worn" | "low";

/** `share` is what is left of the robot's armor, from 0 to 1. */
export const healthBand = (share: number): HealthBand =>
  share > 0.6 ? "good" : share > 0.3 ? "worn" : "low";
