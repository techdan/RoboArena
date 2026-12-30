/**
 * Planner camera framing: where to stand and what to aim at so that a region
 * of the board lands in the part of the screen no panel covers.
 *
 * Pure maths, no Three.js. The camera looks down at `polar` radians from
 * straight overhead, and its lens centre is shifted to the middle of the open
 * area (`BattleScene3D.setViewInsets`), so the aim point always appears there.
 * Ground offsets are measured from the board centre along the screen: `u` to
 * the right, `v` toward the viewer.
 */

export interface GroundPoint {
  readonly x: number;
  readonly z: number;
}

/** A rectangle of ground in tile units; whole tiles run from `min` to `max`. */
export interface GroundRect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export type PlannerCameraView = "top" | "tilt" | "orbit";

/** Lens and lean of each planner view. "top" is straight down, so the grid stays square. */
export const PLANNER_LENS: Readonly<
  Record<PlannerCameraView, { readonly fov: number; readonly polar: number }>
> = {
  top: { fov: 30, polar: 0 },
  tilt: { fov: 34, polar: (35 * Math.PI) / 180 },
  orbit: { fov: 38, polar: Math.atan2(1, 0.95) },
};

export interface BoardFrameInput {
  readonly board: { readonly width: number; readonly height: number };
  readonly canvas: { readonly width: number; readonly height: number };
  /** Canvas pixels covered by panels on each side. */
  readonly insets: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly view: PlannerCameraView;
  /** Board rotation in 90-degree steps; 0 keeps North at the top. */
  readonly quarter: number;
  /** What the view must show; null frames the whole board. */
  readonly region: GroundRect | null;
  /** How much larger than "every row fits" tiles are drawn when showing a region. */
  readonly closeUp: number;
}

export interface BoardFrame {
  readonly distance: number;
  readonly target: GroundPoint;
}

/** Ground shown past the board edge, so edge tiles never touch a panel. */
const BOARD_MARGIN = 0.75;
/** Ground shown around a region, for the same reason. */
const REGION_MARGIN = 0.5;

/** The tiles' bounding rectangle, or null without tiles. */
export const tileRegion = (
  tiles: readonly { readonly x: number; readonly y: number }[],
): GroundRect | null => {
  if (tiles.length === 0) return null;
  let [minX, minZ, maxX, maxZ] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const tile of tiles) {
    minX = Math.min(minX, tile.x);
    minZ = Math.min(minZ, tile.y);
    maxX = Math.max(maxX, tile.x + 1);
    maxZ = Math.max(maxZ, tile.y + 1);
  }
  return { minX, minZ, maxX, maxZ };
};

/** Screen right and screen down as whole-number board directions. */
const screenAxes = (quarter: number) =>
  (
    [
      { right: { x: 1, z: 0 }, down: { x: 0, z: 1 } },
      { right: { x: 0, z: -1 }, down: { x: 1, z: 0 } },
      { right: { x: -1, z: 0 }, down: { x: 0, z: -1 } },
      { right: { x: 0, z: 1 }, down: { x: -1, z: 0 } },
    ] as const
  )[((quarter % 4) + 4) % 4]!;

const openArea = ({ canvas, insets }: Pick<BoardFrameInput, "canvas" | "insets">) => ({
  width: Math.max(1, canvas.width - insets.left - insets.right),
  height: Math.max(1, canvas.height - insets.top - insets.bottom),
});

/**
 * Keeps an aim coordinate where the view, reaching `back` one way and `ahead`
 * the other, stays on a board of half-size `half`. A view longer than the board
 * shows all of it, as centred as it can be.
 */
const clampAim = (aim: number, half: number, back: number, ahead: number): number => {
  const [a, b] = [back - half, half - ahead];
  return a <= b
    ? Math.min(b, Math.max(a, aim)) // inside the board
    : Math.min(a, Math.max(b, 0)); // the board is inside the view
};

/** Camera distance and aim point that show the region, or the whole board. */
export const frameBoard = (input: BoardFrameInput): BoardFrame => {
  const { board, canvas, view, quarter, region, closeUp } = input;
  const { fov, polar } = PLANNER_LENS[view];
  const open = openArea(input);
  const perPixel = (2 * Math.tan((fov * Math.PI) / 360)) / Math.max(1, canvas.height);
  const halfOpenHeight = (perPixel * open.height) / 2;
  const cos = Math.cos(polar);
  const sin = Math.sin(polar);
  // Ground reached per unit of distance: toward the viewer, away from the
  // viewer, and sideways along the nearest (narrowest) visible row.
  const near = halfOpenHeight / (cos + halfOpenHeight * sin);
  const far = halfOpenHeight / (cos - halfOpenHeight * sin);
  const side = ((perPixel * open.width) / 2) * (1 - near * sin);

  const { right, down } = screenAxes(quarter);
  const turned = right.x === 0;
  const halfU = (turned ? board.height : board.width) / 2 + BOARD_MARGIN;
  const halfV = (turned ? board.width : board.height) / 2 + BOARD_MARGIN;
  const rowsDistance = (2 * halfV) / (near + far);
  const fitDistance = Math.max(rowsDistance, halfU / side);

  let distance = fitDistance;
  let aim = { u: 0, v: 0 };
  if (region !== null) {
    const corner = (x: number, z: number) => {
      const [dx, dz] = [x - board.width / 2, z - board.height / 2];
      return { u: dx * right.x + dz * right.z, v: dx * down.x + dz * down.z };
    };
    const a = corner(region.minX, region.minZ);
    const b = corner(region.maxX, region.maxZ);
    const spanU = Math.abs(a.u - b.u) + 2 * REGION_MARGIN;
    const spanV = Math.abs(a.v - b.v) + 2 * REGION_MARGIN;
    // The close-up, backed off only as far as the region needs.
    distance = Math.min(
      fitDistance,
      Math.max(rowsDistance / closeUp, spanV / (near + far), spanU / 2 / side),
    );
    // Leaning views reach farther away from the viewer than toward them, so
    // the middle of what is visible lies a little beyond the aim point.
    aim = { u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 + ((far - near) * distance) / 2 };
  }
  const u = clampAim(aim.u, halfU, side * distance, side * distance);
  const v = clampAim(aim.v, halfV, far * distance, near * distance);
  return {
    distance,
    target: {
      x: board.width / 2 + u * right.x + v * down.x,
      z: board.height / 2 + u * right.z + v * down.z,
    },
  };
};

/** Canvas pixel where a ground point appears under a frame. */
export const screenPoint = (
  point: GroundPoint,
  frame: BoardFrame,
  input: Pick<BoardFrameInput, "canvas" | "insets" | "view" | "quarter">,
): { readonly x: number; readonly y: number } => {
  const { fov, polar } = PLANNER_LENS[input.view];
  const { right, down } = screenAxes(input.quarter);
  const [dx, dz] = [point.x - frame.target.x, point.z - frame.target.z];
  const u = dx * right.x + dz * right.z;
  const v = dx * down.x + dz * down.z;
  const depth = frame.distance - v * Math.sin(polar);
  const scale = input.canvas.height / (2 * Math.tan((fov * Math.PI) / 360) * depth);
  const open = openArea(input);
  return {
    x: input.insets.left + open.width / 2 + u * scale,
    y: input.insets.top + open.height / 2 + v * Math.cos(polar) * scale,
  };
};

export interface CameraPose {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly target: { readonly x: number; readonly y: number; readonly z: number };
}

/** True while the camera still stands where a framing put it, so the player has not moved it. */
export const stillFramed = (now: CameraPose, framed: CameraPose, slack = 0.1): boolean =>
  (["position", "target"] as const).every((part) =>
    (["x", "y", "z"] as const).every(
      (axis) => Math.abs(now[part][axis] - framed[part][axis]) <= slack,
    ),
  );

/** The arena floor lies this far above the ground around it. */
export const FLOOR_GAP = 0.01;

/**
 * The camera's near plane at a distance from the board. A fixed one close enough
 * for the nearest zoom leaves too little depth precision when a whole arena is
 * in view, and the ground shows through the floor in dark bands.
 */
export const nearPlaneAt = (distance: number): number => Math.max(0.1, distance * 0.05);
