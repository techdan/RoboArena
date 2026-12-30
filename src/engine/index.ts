/**
 * RoboArena engine — public exports.
 *
 * The engine is pure TypeScript: no React, no DOM, no I/O. It consumes a
 * `MatchState` + `TurnOrders` and produces a `ResolvedTimeline` of
 * `ResolutionEvent`s. Every probabilistic decision goes through a seedable
 * `Rng` so replays are deterministic.
 *
 * Boundary rule (also enforced by the directory layout): the engine never
 * imports from `app/`, `components/`, or `renderer/`.
 */

export * from "./types.js";
export * from "./constants.js";
export * from "./arena.js";
export * from "./survival.js";
export * from "./rng.js";
export * from "./geometry.js";
export * from "./cover.js";
export * from "./visibility.js";
export * from "./scanAndFire.js";
export * from "./catalog.js";
export * from "./catalogData.js";
export * from "./ruleset.js";
export * from "./movement.js";
export * from "./firing.js";
export * from "./blast.js";
export * from "./commandInterpreter.js";
export * from "./resolver.js";
export * from "./replay.js";
