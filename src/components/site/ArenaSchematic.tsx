"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { Arena, Terrain } from "../../engine/types";
import {
  blockComponents,
  blockGroup,
  cornerAtTile,
  homeRects,
  isStreet,
  outsideCorners,
  runDirection,
  showsSouthFace,
  terrainAt,
  terrainLinks,
  tileNoise,
  type BlockGroup,
  type Corner,
} from "../../lib/presentation/arenaSchematic";
import type { PlayerColor } from "../../lib/setup/validate";
import { ARENA_THEMES, type ArenaThemeId } from "../../renderer3d/themes";

export interface SchematicHome {
  /** Team colour of the seat holding this corner; omit for an open corner. */
  readonly color?: PlayerColor;
  readonly label?: string;
  readonly self?: boolean;
}

const TEAM_HEX: Readonly<Record<PlayerColor, string>> = {
  red: "#ef5350",
  blue: "#4c8dff",
  green: "#42c77a",
  yellow: "#f2c94c",
};

type Town = Arena["type"];

interface BlockStyle {
  readonly cap: string;
  readonly capEdge: string;
  readonly face: string;
  /** Mortar or siding lines on visible faces; null for a plain face. */
  readonly lines: string | null;
  readonly height: number;
}

/**
 * Each original town has its own look. Rubble: concrete caps over brick and
 * sandbag. Suburbs: lawns, streets, roofed houses and picket fences.
 * Computer: a circuit board with chips for walls and copper traces for rough.
 */
const TOWNS: Readonly<
  Record<
    Town,
    {
      readonly blocks: Readonly<Record<BlockGroup, BlockStyle>>;
      readonly outerCap: string;
      readonly lightPools: number;
    }
  >
> = {
  rubble: {
    blocks: {
      wall: { cap: "#77716b", capEdge: "#958e86", face: "#8a3d31", lines: "#5e281f", height: 0.34 },
      "low-wall": {
        cap: "#a08a6d",
        capEdge: "#bba586",
        face: "#6e5a45",
        lines: "#55442f",
        height: 0.18,
      },
    },
    outerCap: "#5d5953",
    lightPools: 1,
  },
  suburbs: {
    blocks: {
      wall: { cap: "#8d5a44", capEdge: "#a8705a", face: "#d8ccb2", lines: "#b9ad93", height: 0.3 },
      "low-wall": {
        cap: "#ece6d8",
        capEdge: "#ffffff",
        face: "#bdb5a3",
        lines: null,
        height: 0.1,
      },
    },
    outerCap: "#3f5a3a",
    lightPools: 0.8,
  },
  computer: {
    blocks: {
      wall: { cap: "#24282e", capEdge: "#363c44", face: "#111316", lines: null, height: 0.22 },
      "low-wall": {
        cap: "#c9b089",
        capEdge: "#ddc7a2",
        face: "#8a7556",
        lines: null,
        height: 0.14,
      },
    },
    outerCap: "#1b1f24",
    lightPools: 0.45,
  },
};

/** Suburb roofs: one colour per house. */
const ROOF_COLOURS = ["#9a5540", "#5b6472", "#7b5c46", "#6a5a63", "#8a6a3c"] as const;

const ORDER: readonly Corner[] = ["NW", "NE", "SE", "SW"];

const STEPS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

interface Layout {
  readonly cell: number;
  readonly ox: number;
  readonly oy: number;
}

const roundedTile = (
  path: Path2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  corners: readonly [boolean, boolean, boolean, boolean],
) => {
  path.roundRect(
    x,
    y,
    w,
    h,
    corners.map((round) => (round ? r : 0)),
  );
};

const eachTile = (arena: Arena, terrain: Terrain, draw: (x: number, y: number) => void) => {
  for (let y = 0; y < arena.height; y += 1)
    for (let x = 0; x < arena.width; x += 1) if (terrainAt(arena, x, y) === terrain) draw(x, y);
};

/**
 * A tile shape that reaches toward linked neighbours: a rounded core plus an
 * arm to each edge it shares with the same terrain, so hedges, pools and
 * traces read as continuous runs.
 */
const linkedShape = (
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  x: number,
  y: number,
  cell: number,
  thickness: number,
) => {
  const cx = (x + 0.5) * cell;
  const cy = (y + 0.5) * cell;
  const half = (cell * thickness) / 2;
  const [north, east, south, west] = terrainLinks(arena, x, y);
  ctx.beginPath();
  ctx.roundRect(cx - half, cy - half, half * 2, half * 2, half * 0.9);
  if (north) ctx.rect(cx - half, y * cell, half * 2, cell / 2);
  if (south) ctx.rect(cx - half, cy, half * 2, cell / 2);
  if (west) ctx.rect(x * cell, cy - half, cell / 2, half * 2);
  if (east) ctx.rect(cx, cy - half, cell / 2, half * 2);
  ctx.fill();
};

function paintFloor(
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  themeId: ArenaThemeId,
  cell: number,
) {
  const W = arena.width * cell;
  const H = arena.height * cell;
  const town = arena.type;
  const floor = ARENA_THEMES[themeId].floor;
  ctx.fillStyle = town === "suburbs" ? "#4d7a3c" : town === "computer" ? "#0f3d2e" : floor.base;
  ctx.fillRect(0, 0, W, H);
  for (let y = 0; y < arena.height; y += 1) {
    for (let x = 0; x < arena.width; x += 1) {
      const n = tileNoise(x, y);
      if (town === "suburbs" && isStreet(arena, x, y)) {
        ctx.fillStyle = "#3a3e44";
        ctx.fillRect(x * cell, y * cell, cell, cell);
        continue;
      }
      // Lawns get mowing stripes; the board and the concrete get mottling.
      ctx.fillStyle =
        town === "suburbs" && x % 2 === 0
          ? "rgba(255,255,255,0.045)"
          : n > 0.5
            ? `rgba(255,255,255,${(n - 0.5) * (town === "computer" ? 0.03 : 0.07)})`
            : `rgba(0,0,0,${n * 0.14})`;
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  if (town === "computer") {
    // Solder-mask dot grid.
    ctx.fillStyle = "rgba(160,230,190,0.10)";
    const dot = Math.max(1, cell * 0.06);
    for (let y = 0; y < arena.height; y += 1)
      for (let x = 0; x < arena.width; x += 1)
        ctx.fillRect((x + 0.5) * cell - dot / 2, (y + 0.5) * cell - dot / 2, dot, dot);
  } else if (town === "rubble" && cell >= 7) {
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 1; x < arena.width; x += 1) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, H);
    }
    for (let y = 1; y < arena.height; y += 1) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(W, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }
}

function paintGround(
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  themeId: ArenaThemeId,
  cell: number,
) {
  const town = arena.type;
  const floor = ARENA_THEMES[themeId].floor;

  // Rough ground: rubble piles, suburb pavements, or circuit traces.
  if (town === "suburbs") {
    eachTile(arena, "rough", (x, y) => {
      ctx.fillStyle = "#b3ad9f";
      ctx.fillRect(x * cell, y * cell, cell, cell);
      if (cell >= 8) {
        ctx.strokeStyle = "rgba(0,0,0,0.16)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x * cell + 0.5, y * cell + 0.5, cell - 1, cell - 1);
      }
    });
  } else if (town === "computer") {
    ctx.fillStyle = "#c58d3f";
    eachTile(arena, "rough", (x, y) => linkedShape(ctx, arena, x, y, cell, 0.2));
    // Vias: a ringed pad wherever a trace ends or branches, and now and then along it.
    eachTile(arena, "rough", (x, y) => {
      const links = terrainLinks(arena, x, y).filter(Boolean).length;
      if (links === 2 && tileNoise(x, y, 5) > 0.2) return;
      const cx = (x + 0.5) * cell;
      const cy = (y + 0.5) * cell;
      ctx.fillStyle = "#d9a454";
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#0f3d2e";
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.08, 0, Math.PI * 2);
      ctx.fill();
    });
  } else {
    eachTile(arena, "rough", (x, y) => {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = floor.rough;
      ctx.beginPath();
      ctx.roundRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4, cell * 0.45);
      ctx.fill();
      ctx.restore();
      const pebbles = 3 + Math.floor(tileNoise(x, y, 7) * 3);
      for (let i = 0; i < pebbles; i += 1) {
        const px = (x + 0.2 + tileNoise(x, y, 11 + i) * 0.6) * cell;
        const py = (y + 0.2 + tileNoise(x, y, 23 + i) * 0.6) * cell;
        const r = cell * (0.06 + tileNoise(x, y, 37 + i) * 0.07);
        ctx.fillStyle = i % 2 === 0 ? "#7a736a" : "#5b554e";
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  // Crevices: rubble trenches, suburb swimming pools, or routed board slots.
  eachTile(arena, "crevice", (x, y) => {
    if (town === "suburbs") {
      ctx.fillStyle = "#e6dfcf";
      linkedShape(ctx, arena, x, y, cell, 1);
      ctx.fillStyle = "#3d9fd0";
      linkedShape(ctx, arena, x, y, cell, 0.74);
      return;
    }
    ctx.fillStyle = town === "computer" ? "#05080a" : "#0b0907";
    ctx.beginPath();
    ctx.roundRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2, cell * 0.25);
    ctx.fill();
    ctx.strokeStyle = town === "computer" ? "#c58d3f" : floor.creviceGlow;
    ctx.lineWidth = Math.max(1, cell * 0.08);
    ctx.stroke();
  });

  // Bushes: scrub, suburb hedges and trees, or board components.
  eachTile(arena, "bush", (x, y) => {
    const cx = (x + 0.5) * cell;
    const cy = (y + 0.5) * cell;
    if (town === "suburbs") {
      const hedge = terrainLinks(arena, x, y).some(Boolean);
      ctx.fillStyle = "rgba(0,0,0,0.3)";
      ctx.beginPath();
      ctx.ellipse(cx + cell * 0.1, cy + cell * 0.16, cell * 0.44, cell * 0.36, 0, 0, Math.PI * 2);
      ctx.fill();
      if (hedge) {
        ctx.fillStyle = "#2f5f2c";
        linkedShape(ctx, arena, x, y, cell, 0.82);
        ctx.fillStyle = "#467c3c";
        linkedShape(ctx, arena, x, y, cell, 0.5);
      } else {
        ctx.fillStyle = "#2c5e30";
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.46, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#4f8f46";
        ctx.beginPath();
        ctx.arc(cx - cell * 0.12, cy - cell * 0.12, cell * 0.24, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    if (town === "computer") {
      // Surface-mount part: body, tinned end caps, turned by tile.
      const across = tileNoise(x, y, 41) > 0.5;
      const long = cell * 0.62;
      const short = cell * 0.34;
      const w = across ? long : short;
      const h = across ? short : long;
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(cx - w / 2 + cell * 0.06, cy - h / 2 + cell * 0.08, w, h);
      ctx.fillStyle = tileNoise(x, y, 43) > 0.6 ? "#c9b089" : "#2a2c30";
      ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
      ctx.fillStyle = "#c9ccd1";
      const cap = cell * 0.13;
      if (across) {
        ctx.fillRect(cx - w / 2, cy - h / 2, cap, h);
        ctx.fillRect(cx + w / 2 - cap, cy - h / 2, cap, h);
      } else {
        ctx.fillRect(cx - w / 2, cy - h / 2, w, cap);
        ctx.fillRect(cx - w / 2, cy + h / 2 - cap, w, cap);
      }
      return;
    }
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(cx + cell * 0.08, cy + cell * 0.18, cell * 0.42, cell * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 3; i += 1) {
      const angle = tileNoise(x, y, 51) * Math.PI * 2 + (i * Math.PI * 2) / 3;
      const bx = cx + Math.cos(angle) * cell * 0.16;
      const by = cy + Math.sin(angle) * cell * 0.14 - cell * 0.04;
      const r = cell * (0.22 + tileNoise(x, y, 61 + i) * 0.06);
      ctx.fillStyle = "#3d8a4c";
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#66b96f";
      ctx.beginPath();
      ctx.arc(bx - r * 0.25, by - r * 0.3, r * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // Rubble: broken concrete chips spill onto the floor beside walls.
  if (town === "rubble") {
    eachTile(arena, "open", (x, y) => {
      const nearWall = STEPS.some(
        ([dx, dy]) => blockGroup(terrainAt(arena, x + dx, y + dy)) === "wall",
      );
      if (!nearWall || tileNoise(x, y, 71) < 0.55) return;
      for (let i = 0; i < 3; i += 1) {
        const px = (x + 0.15 + tileNoise(x, y, 73 + i) * 0.7) * cell;
        const py = (y + 0.15 + tileNoise(x, y, 79 + i) * 0.7) * cell;
        const r = cell * (0.04 + tileNoise(x, y, 83 + i) * 0.05);
        ctx.fillStyle = i === 0 ? "#8d8579" : "#6b645b";
        ctx.fillRect(px - r, py - r, r * 2, r * 1.6);
      }
    });
  }
}

/** Suburb picket fences replace low walls: a rail along the run with a post per tile. */
function paintFences(ctx: CanvasRenderingContext2D, arena: Arena, cell: number) {
  eachTile(arena, "low-wall", (x, y) => {
    const [north, east, south, west] = terrainLinks(arena, x, y);
    const cx = (x + 0.5) * cell;
    const cy = (y + 0.5) * cell;
    const across = runDirection(arena, x, y) !== "vertical";
    const rails = (offset: number) => {
      ctx.beginPath();
      if (across || west || east) {
        ctx.moveTo((west ? x * cell : cx - cell * 0.35) + offset, cy + offset);
        ctx.lineTo((east ? (x + 1) * cell : cx + cell * 0.35) + offset, cy + offset);
      }
      if (!across || north || south) {
        ctx.moveTo(cx + offset, (north ? y * cell : cy - cell * 0.35) + offset);
        ctx.lineTo(cx + offset, (south ? (y + 1) * cell : cy + cell * 0.35) + offset);
      }
      ctx.stroke();
    };
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = Math.max(1.5, cell * 0.16);
    rails(cell * 0.08);
    ctx.strokeStyle = "#f1ece0";
    ctx.lineWidth = Math.max(1, cell * 0.1);
    rails(0);
    ctx.lineCap = "butt";
    ctx.fillStyle = "#ffffff";
    const post = Math.max(1.5, cell * 0.16);
    ctx.fillRect(cx - post / 2, cy - post / 2, post, post);
  });
}

/** Hip roofs on rectangular suburb houses; other shapes keep their flat cap. */
function paintRoofs(ctx: CanvasRenderingContext2D, arena: Arena, cell: number, face: number) {
  const { ids, count } = blockComponents(arena, "wall");
  const bounds = Array.from({ length: count }, () => ({
    x0: Infinity,
    y0: Infinity,
    x1: -Infinity,
    y1: -Infinity,
    tiles: 0,
    outer: false,
  }));
  for (let y = 0; y < arena.height; y += 1) {
    for (let x = 0; x < arena.width; x += 1) {
      const id = ids[y]![x]!;
      if (id < 0) continue;
      const b = bounds[id]!;
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
      b.tiles += 1;
      if (terrainAt(arena, x, y) === "outer-wall") b.outer = true;
    }
  }
  const light = "rgba(255,255,255,0.16)";
  const mid = "rgba(0,0,0,0.08)";
  const dark = "rgba(0,0,0,0.26)";
  for (const b of bounds) {
    const w = b.x1 - b.x0 + 1;
    const h = b.y1 - b.y0 + 1;
    if (b.outer || b.tiles !== w * h || w * h < 2) continue;
    const X = b.x0 * cell;
    const Y = b.y0 * cell;
    const RW = w * cell;
    const RH = h * cell - face;
    const base = ROOF_COLOURS[Math.floor(tileNoise(b.x0, b.y0, 89) * ROOF_COLOURS.length)]!;
    const facet = (points: readonly (readonly [number, number])[], shade: string) => {
      ctx.beginPath();
      points.forEach(([px, py], index) => (index === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.closePath();
      ctx.fillStyle = base;
      ctx.fill();
      ctx.fillStyle = shade;
      ctx.fill();
    };
    if (RW >= RH) {
      const left: [number, number] = [X + RH / 2, Y + RH / 2];
      const right: [number, number] = [X + RW - RH / 2, Y + RH / 2];
      facet([[X, Y], [X + RW, Y], right, left], light);
      facet([[X, Y + RH], [X + RW, Y + RH], right, left], dark);
      facet([[X, Y], [X, Y + RH], left], mid);
      facet([[X + RW, Y], [X + RW, Y + RH], right], dark);
    } else {
      const top: [number, number] = [X + RW / 2, Y + RW / 2];
      const bottom: [number, number] = [X + RW / 2, Y + RH - RW / 2];
      facet([[X, Y], [X + RW, Y], top], light);
      facet([[X, Y + RH], [X + RW, Y + RH], bottom], dark);
      facet([[X, Y], [X, Y + RH], bottom, top], mid);
      facet([[X + RW, Y], [X + RW, Y + RH], bottom, top], dark);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = Math.max(1, cell * 0.05);
    ctx.strokeRect(X + 0.5, Y + 0.5, RW - 1, RH - 1);
  }
}

/** Chip pins along every exposed edge of Computer Town walls, plus a pin-1 dot per chip. */
function paintChipPins(ctx: CanvasRenderingContext2D, arena: Arena, cell: number) {
  const pin = Math.max(1, cell * 0.08);
  const reach = cell * 0.12;
  const { ids } = blockComponents(arena, "wall");
  const marked = new Set<number>();
  eachTile(arena, "wall", (x, y) => {
    const [north, east, south, west] = STEPS.map(
      ([dx, dy]) => blockGroup(terrainAt(arena, x + dx, y + dy)) === "wall",
    );
    ctx.fillStyle = "#b9bdc4";
    for (let i = 1; i <= 3; i += 1) {
      const along = i / 4;
      if (!north) ctx.fillRect((x + along) * cell - pin / 2, y * cell - reach, pin, reach);
      if (!south) ctx.fillRect((x + along) * cell - pin / 2, (y + 1) * cell, pin, reach);
      if (!west) ctx.fillRect(x * cell - reach, (y + along) * cell - pin / 2, reach, pin);
      if (!east) ctx.fillRect((x + 1) * cell, (y + along) * cell - pin / 2, reach, pin);
    }
    const id = ids[y]![x]!;
    if (id < 0 || marked.has(id)) return;
    marked.add(id);
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.beginPath();
    ctx.arc((x + 0.28) * cell, (y + 0.28) * cell, cell * 0.08, 0, Math.PI * 2);
    ctx.fill();
  });
}

/** Rubble caps crack: a jagged line across about half of the wall tiles. */
function paintCracks(ctx: CanvasRenderingContext2D, arena: Arena, cell: number, face: number) {
  ctx.strokeStyle = "rgba(20,16,12,0.45)";
  ctx.lineWidth = Math.max(1, cell * 0.05);
  ctx.beginPath();
  eachTile(arena, "wall", (x, y) => {
    if (tileNoise(x, y, 101) < 0.5) return;
    const top = y * cell;
    const bottom = (y + 1) * cell - (showsSouthFace(arena, x, y) ? face : 0);
    const x0 = (x + 0.15 + tileNoise(x, y, 103) * 0.3) * cell;
    ctx.moveTo(x0, top + (bottom - top) * 0.1);
    for (let step = 1; step <= 3; step += 1) {
      const t = step / 3;
      const jitter = (tileNoise(x, y, 107 + step) - 0.5) * cell * 0.35;
      ctx.lineTo(x0 + t * cell * 0.45 + jitter, top + (bottom - top) * (0.1 + t * 0.8));
    }
  });
  ctx.stroke();
}

/** Resistor colour bands across Computer Town low walls. */
function paintResistorBands(
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  cell: number,
  face: number,
) {
  const bands = ["#7a3b20", "#1f1f1f", "#c23b2b"] as const;
  eachTile(arena, "low-wall", (x, y) => {
    const across = runDirection(arena, x, y) !== "vertical";
    bands.forEach((band, index) => {
      ctx.fillStyle = band;
      const at = (0.3 + index * 0.18) * cell;
      if (across) ctx.fillRect(x * cell + at, y * cell, cell * 0.08, cell - face);
      else ctx.fillRect(x * cell, y * cell + at, cell, cell * 0.08);
    });
  });
}

/** The text, cut short with an ellipsis if it is wider than `limit`. */
const fitText = (ctx: CanvasRenderingContext2D, text: string, limit: number): string => {
  if (ctx.measureText(text).width <= limit) return text;
  let kept = text;
  while (kept.length > 1 && ctx.measureText(`${kept}…`).width > limit) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
};

function paint(
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  themeId: ArenaThemeId,
  homes: Partial<Record<Corner, SchematicHome>> | undefined,
  hovered: Corner | null,
  layout: Layout,
  size: { readonly width: number; readonly height: number },
  /** Device pixels per CSS pixel. */
  ratio: number,
  monoFont: string,
) {
  const { cell, ox, oy } = layout;
  const town = TOWNS[arena.type];
  const W = arena.width * cell;
  const H = arena.height * cell;
  ctx.clearRect(0, 0, size.width, size.height);
  ctx.save();
  ctx.translate(ox, oy);
  ctx.beginPath();
  ctx.roundRect(0, 0, W, H, Math.max(4, cell * 0.4));
  ctx.clip();

  paintFloor(ctx, arena, themeId, cell);

  // Home corners sit under the terrain, like painted floor zones.
  const rects = homeRects(arena.width, arena.height);
  if (homes !== undefined) {
    for (const corner of ORDER) {
      const rect = rects[corner];
      const home = homes[corner];
      const hex = home?.color === undefined ? null : TEAM_HEX[home.color];
      ctx.fillStyle =
        hex === null
          ? hovered === corner
            ? "rgba(255,255,255,0.10)"
            : "rgba(255,255,255,0.035)"
          : `${hex}${hovered === corner ? "3a" : "26"}`;
      ctx.fillRect(rect.x * cell, rect.y * cell, rect.width * cell, rect.height * cell);
    }
  }

  paintGround(ctx, arena, themeId, cell);
  if (arena.type === "suburbs") paintFences(ctx, arena, cell);

  // Raised blocks: one merged shadow, then faces, then caps.
  for (const group of ["low-wall", "wall"] as const) {
    if (group === "low-wall" && arena.type === "suburbs") continue;
    const style = town.blocks[group];
    const face = cell * style.height;
    const radius = cell * (arena.type === "computer" ? 0.1 : 0.22);
    const shadow = new Path2D();
    const faces = new Path2D();
    const caps = new Path2D();
    const outerCaps = new Path2D();
    for (let y = 0; y < arena.height; y += 1) {
      for (let x = 0; x < arena.width; x += 1) {
        const terrain = terrainAt(arena, x, y);
        if (blockGroup(terrain) !== group) continue;
        const corners = outsideCorners(arena, x, y);
        const px = x * cell;
        const py = y * cell;
        roundedTile(shadow, px, py, cell, cell, radius, corners);
        if (showsSouthFace(arena, x, y)) {
          roundedTile(faces, px, py + cell - face - 1, cell, face + 1, radius, [
            false,
            false,
            corners[2],
            corners[3],
          ]);
          roundedTile(
            terrain === "outer-wall" ? outerCaps : caps,
            px,
            py,
            cell,
            cell - face,
            radius,
            [corners[0], corners[1], false, false],
          );
        } else {
          roundedTile(
            terrain === "outer-wall" ? outerCaps : caps,
            px,
            py,
            cell,
            cell,
            radius,
            corners,
          );
        }
      }
    }
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = cell * (group === "wall" ? 0.7 : 0.4);
    ctx.shadowOffsetX = cell * 0.12;
    ctx.shadowOffsetY = cell * (group === "wall" ? 0.32 : 0.18);
    ctx.fillStyle = style.face;
    ctx.fill(shadow);
    ctx.restore();
    if (group === "wall" && arena.type === "computer") paintChipPins(ctx, arena, cell);
    ctx.fillStyle = style.face;
    ctx.fill(faces);
    if (cell >= 10 && style.lines !== null) {
      // Brick coursing (rubble) or siding (suburbs) on visible faces.
      ctx.save();
      ctx.clip(faces);
      ctx.strokeStyle = style.lines;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = 0; y < arena.height; y += 1) {
        const lineY = Math.round((y + 1) * cell - face / 2) + 0.5;
        ctx.moveTo(0, lineY);
        ctx.lineTo(W, lineY);
      }
      ctx.stroke();
      ctx.restore();
    }
    const capGradient = ctx.createLinearGradient(0, 0, 0, H);
    capGradient.addColorStop(0, style.capEdge);
    capGradient.addColorStop(1, style.cap);
    ctx.fillStyle = capGradient;
    ctx.fill(caps);
    ctx.fillStyle = town.outerCap;
    ctx.fill(outerCaps);
    if (group === "wall" && arena.type === "suburbs") paintRoofs(ctx, arena, cell, face);
    if (group === "wall" && arena.type === "rubble") paintCracks(ctx, arena, cell, face);
    if (group === "low-wall" && arena.type === "computer" && cell >= 8)
      paintResistorBands(ctx, arena, cell, face);
    // Catch the light only on exposed north edges, so a multi-tile building
    // reads as one roof instead of a grid of squares.
    ctx.strokeStyle = "rgba(255,255,255,0.2)";
    ctx.lineWidth = Math.max(1, cell * 0.06);
    ctx.beginPath();
    for (let y = 0; y < arena.height; y += 1) {
      for (let x = 0; x < arena.width; x += 1) {
        if (blockGroup(terrainAt(arena, x, y)) !== group) continue;
        if (blockGroup(terrainAt(arena, x, y - 1)) === group) continue;
        const [roundLeft, roundRight] = outsideCorners(arena, x, y);
        const inset = cell * 0.22;
        ctx.moveTo(x * cell + (roundLeft ? inset : 0), y * cell + ctx.lineWidth / 2);
        ctx.lineTo((x + 1) * cell - (roundRight ? inset : 0), y * cell + ctx.lineWidth / 2);
      }
    }
    ctx.stroke();
  }

  // Floodlight pools and a vignette tie the board to the Coliseum lighting.
  const pool = (x: number, y: number, r: number, alpha: number) => {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, `rgba(255,236,205,${alpha * town.lightPools})`);
    gradient.addColorStop(1, "rgba(255,236,205,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);
  };
  pool(W * 0.3, H * 0.28, Math.max(W, H) * 0.55, 0.09);
  pool(W * 0.78, H * 0.7, Math.max(W, H) * 0.45, 0.06);
  const vignette = ctx.createRadialGradient(
    W / 2,
    H / 2,
    Math.min(W, H) * 0.35,
    W / 2,
    H / 2,
    Math.max(W, H) * 0.75,
  );
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,0,0.45)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);

  // Home outlines and labels sit on top so they stay readable over walls.
  if (homes !== undefined) {
    // The canvas is painted in device pixels; what a reader sees is `ratio` times smaller.
    const px = (size: number) => size * ratio;
    const setFont = (size: number) => (ctx.font = `700 ${size}px ${monoFont}`);
    ctx.textBaseline = "middle";
    for (const corner of ORDER) {
      const rect = rects[corner];
      const home = homes[corner];
      const hex = home?.color === undefined ? null : TEAM_HEX[home.color];
      const x = rect.x * cell;
      const y = rect.y * cell;
      const w = rect.width * cell;
      const h = rect.height * cell;
      ctx.save();
      if (hex === null) {
        ctx.strokeStyle = hovered === corner ? "rgba(255,255,255,0.7)" : "rgba(255,255,255,0.32)";
        ctx.setLineDash([px(6), px(5)]);
        ctx.lineWidth = px(1.5);
      } else {
        ctx.strokeStyle = hex;
        ctx.lineWidth = px(home?.self === true ? 3 : 2);
        ctx.shadowColor = hex;
        ctx.shadowBlur = px(home?.self === true ? 14 : 8);
      }
      ctx.beginPath();
      ctx.roundRect(x + px(2), y + px(2), w - px(4), h - px(4), Math.max(px(3), cell * 0.3));
      ctx.stroke();
      ctx.restore();

      // Shrink to fit the corner, down to a readable size. A name that is still too long
      // may leave its corner but never reach its neighbour's.
      const full = home?.label === undefined ? corner : `${corner} · ${home.label}`;
      const largest = Math.min(px(15), cell * 0.85);
      setFont(largest);
      const wanted = ctx.measureText(full).width + largest;
      const fontSize = Math.max(px(12), Math.min(largest, (largest * (w - px(12))) / wanted));
      setFont(fontSize);
      const padding = fontSize * 0.5;
      const text = fitText(ctx, full, W / 2 - px(12) - padding * 2);
      const textWidth = ctx.measureText(text).width;
      const chipW = textWidth + padding * 2;
      const chipH = fontSize * 1.7;
      const west = corner.endsWith("W");
      const north = corner.startsWith("N");
      const chipX = west ? x + px(6) : x + w - px(6) - chipW;
      const chipY = north ? y + px(6) : y + h - px(6) - chipH;
      ctx.fillStyle = "rgba(5,7,13,0.82)";
      ctx.beginPath();
      ctx.roundRect(chipX, chipY, chipW, chipH, chipH / 2);
      ctx.fill();
      ctx.fillStyle = hex ?? "rgba(238,242,248,0.75)";
      ctx.fillText(text, chipX + padding, chipY + chipH / 2);
    }
  }
  ctx.restore();
}

/**
 * Illustrated top-down map drawn from the original tile data in the look of
 * its town (Rubble, Suburbs or Computer), with home corners. Painted
 * once per change on a 2D canvas (no animation loop, no WebGL), so it is safe
 * on integrated graphics. Corner clicks are an enhancement; pages must also
 * offer corner buttons for keyboard users.
 */
export function ArenaSchematic({
  arena,
  theme = "coliseum",
  homes,
  onCornerSelect,
  label,
  className,
}: {
  readonly arena: Arena;
  readonly theme?: ArenaThemeId;
  readonly homes?: Partial<Record<Corner, SchematicHome>>;
  readonly onCornerSelect?: (corner: Corner) => void;
  readonly label: string;
  readonly className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layoutRef = useRef<Layout | null>(null);
  const [hovered, setHovered] = useState<Corner | null>(null);
  const [box, setBox] = useState<{ readonly width: number; readonly height: number } | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (wrap === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setBox((current) =>
        current !== null && current.width === width && current.height === height
          ? current
          : { width, height },
      );
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || box === null || box.width === 0 || box.height === 0) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(box.width * ratio);
    const height = Math.round(box.height * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    const cell = Math.min(width / arena.width, height / arena.height);
    const layout = {
      cell,
      ox: (width - cell * arena.width) / 2,
      oy: (height - cell * arena.height) / 2,
    };
    layoutRef.current = { cell: cell / ratio, ox: layout.ox / ratio, oy: layout.oy / ratio };
    const mono =
      getComputedStyle(document.documentElement).getPropertyValue("--font-site-mono").trim() ||
      "ui-monospace, monospace";
    paint(ctx, arena, theme, homes, hovered, layout, { width, height }, ratio, mono);
  }, [arena, theme, homes, hovered, box]);

  const cornerFromPointer = useCallback(
    (event: MouseEvent<HTMLCanvasElement>): Corner | null => {
      const layout = layoutRef.current;
      if (layout === null) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = Math.floor((event.clientX - rect.left - layout.ox) / layout.cell);
      const y = Math.floor((event.clientY - rect.top - layout.oy) / layout.cell);
      if (x < 0 || y < 0 || x >= arena.width || y >= arena.height) return null;
      return cornerAtTile(arena.width, arena.height, x, y);
    },
    [arena.width, arena.height],
  );

  const interactive = onCornerSelect !== undefined;
  return (
    <div
      ref={wrapRef}
      className={["site-schematic", className].filter(Boolean).join(" ")}
      style={{ aspectRatio: `${arena.width} / ${arena.height}` }}
    >
      <canvas
        ref={canvasRef}
        {...(label === "" ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
        style={{ cursor: interactive && hovered !== null ? "pointer" : "default" }}
        onPointerMove={interactive ? (event) => setHovered(cornerFromPointer(event)) : undefined}
        onPointerLeave={interactive ? () => setHovered(null) : undefined}
        onClick={
          interactive
            ? (event) => {
                const corner = cornerFromPointer(event);
                if (corner !== null) onCornerSelect(corner);
              }
            : undefined
        }
      />
    </div>
  );
}
