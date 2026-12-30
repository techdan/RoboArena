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

export * from "./types";
export * from "./constants";
export * from "./arena";
export * from "./survival";
export * from "./rng";
export * from "./geometry";
export * from "./cover";
export * from "./visibility";
export * from "./scanAndFire";
export * from "./catalog";
export * from "./catalogData";
export * from "./ruleset";
export * from "./movement";
export * from "./firing";
export * from "./blast";
export * from "./commandInterpreter";
export * from "./resolver";
export * from "./replay";
