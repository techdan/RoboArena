"use client";

import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, WheelEvent } from "react";
import type { Heading, Posture } from "../../../engine/types";
import { floorSwatch, type FloorStyleId } from "../../../planner/intel/floorStyles";

export const POSTURE_WORDS: Readonly<Record<Posture, string>> = {
  upright: "standing",
  ducking: "ducking",
  crouching: "crouching",
};

export const HEADING_WORDS: Readonly<Record<Heading, string>> = {
  N: "north",
  NE: "north-east",
  E: "east",
  SE: "south-east",
  S: "south",
  SW: "south-west",
  W: "west",
  NW: "north-west",
};

const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

/** Keeps a tap or scroll on a panel from also reaching the board under it. */
export const keepFromBoard = {
  onPointerDown: stop as (event: PointerEvent) => void,
  onPointerMove: stop as (event: PointerEvent) => void,
  onPointerUp: stop as (event: PointerEvent) => void,
  onPointerCancel: stop as (event: PointerEvent) => void,
  onClick: stop as (event: MouseEvent) => void,
  onWheel: stop as (event: WheelEvent) => void,
  onKeyDown: stop as (event: KeyboardEvent) => void,
};

export function TeamLamp({ color }: { readonly color: string }) {
  return <i className="intel-lamp" data-team={color} aria-hidden="true" />;
}

const SWATCH_PIXELS = 20;

/** One tile's marks as the board draws them. */
export function FloorSwatch({ style }: { readonly style: FloorStyleId }) {
  return (
    <i
      className="intel-swatch"
      style={floorSwatch(style, SWATCH_PIXELS) as CSSProperties}
      aria-hidden="true"
    />
  );
}
