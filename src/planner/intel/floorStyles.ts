/**
 * How each tactical view marks a tile, shared by the board and the legends so
 * the two can never drift apart.
 *
 * Strength is carried by how dense the marks are, never by colour alone, and
 * every tint is faint and light enough to leave the ground readable.
 */

export type FloorMark = "lines" | "cross" | "dots";

export interface FloorStyle {
  /** The marks. Pale ones stand out on every team's home colour. */
  readonly color: string;
  /** The flat wash over the whole tile, and how strong it is, 0–1. */
  readonly wash: string;
  readonly tint: number;
  readonly mark: FloorMark;
  /** Lines or dots across one tile; whole numbers join up from tile to tile. */
  readonly perTile: number;
  /** How solid the marks are, 0–1. */
  readonly strength: number;
}

const style = (
  color: string,
  tint: number,
  mark: FloorMark,
  perTile: number,
  strength: number,
  /** A deeper wash of its own sets the marks off where the ground has their colour. */
  wash = color,
): FloorStyle => ({ color, wash, tint, mark, perTile, strength });

export const FLOOR_STYLES = {
  /** Fire from enemies in sight, by best chance to hit. */
  "danger-low": style("#ffcf8a", 0.07, "lines", 1, 0.6),
  "danger-medium": style("#ffc48c", 0.12, "lines", 2, 0.78),
  "danger-high": style("#ffc09a", 0.18, "lines", 3, 0.88, "#d9622a"),
  "danger-severe": style("#ffb8aa", 0.2, "cross", 3, 0.78, "#d9402f"),
  /** Fire from where an enemy was last seen: round marks, no wash of danger colour. */
  "remembered-low": style("#dfe4f2", 0.05, "dots", 2, 0.55),
  "remembered-high": style("#dfe4f2", 0.09, "dots", 3, 0.7),
  /** What the squad watches. */
  "watched-one": style("#8fdcec", 0.09, "lines", 1, 0.55),
  "watched-more": style("#c0f0fa", 0.2, "lines", 3, 0.84, "#4aa7bd"),
  "watched-firing": style("#d4fad8", 0.2, "cross", 2, 0.94, "#4fae69"),
  /** What a robot on the inspected tile could see. */
  sight: style("#cfe2ff", 0.16, "lines", 2, 0.76, "#5b90dd"),
} as const satisfies Readonly<Record<string, FloorStyle>>;

export type FloorStyleId = keyof typeof FLOOR_STYLES;

export const FLOOR_STYLE_IDS = Object.keys(FLOOR_STYLES) as readonly FloorStyleId[];

/** Outlines drawn over the ground. */
export const REACH_COLOR = "#dfe4f2";
export const BLAST_COLOR = "#ffc46b";

const LINE_SHARE = 0.26;
const DOT_RADIUS = 0.24;
/** Share of a tile's width that one line or dot takes up; the board's shader uses the same. */
export const MARK_SIZE = { line: LINE_SHARE, dot: DOT_RADIUS } as const;

const alpha = (color: string, value: number): string =>
  `color-mix(in srgb, ${color} ${Math.round(value * 100)}%, transparent)`;

/** The same marks as CSS, drawn as if the swatch were one tile. */
export const floorSwatch = (
  id: FloorStyleId,
  tilePixels: number,
): {
  readonly backgroundColor: string;
  readonly backgroundImage: string;
  readonly backgroundSize?: string;
} => {
  const { color, wash, tint, mark, perTile, strength } = FLOOR_STYLES[id];
  // Small swatches need the marks a little stronger than the board does.
  const ink = alpha(color, Math.min(1, strength + 0.15));
  const backgroundColor = alpha(wash, tint * 1.6);
  if (mark === "dots") {
    const cell = tilePixels / perTile;
    const radius = cell * DOT_RADIUS;
    return {
      backgroundColor,
      backgroundImage: `radial-gradient(circle, ${ink} ${radius}px, transparent ${radius + 0.5}px)`,
      backgroundSize: `${cell}px ${cell}px`,
    };
  }
  const period = tilePixels / perTile / Math.SQRT2;
  const width = period * LINE_SHARE;
  const lines = (angle: number) =>
    `repeating-linear-gradient(${angle}deg, ${ink} 0 ${width}px, transparent ${width}px ${period}px)`;
  return {
    backgroundColor,
    backgroundImage: mark === "cross" ? `${lines(135)}, ${lines(45)}` : lines(135),
  };
};
