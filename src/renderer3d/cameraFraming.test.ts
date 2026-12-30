import { describe, expect, it } from "vitest";
import { createHomeAreas } from "../engine/arena";
import { ARENA_CATALOG } from "../lib/arenas/catalog";
import {
  FLOOR_GAP,
  frameBoard,
  nearPlaneAt,
  stillFramed,
  screenPoint,
  tileRegion,
  type BoardFrameInput,
  type GroundRect,
  type PlannerCameraView,
} from "./cameraFraming";

/** Every arena shape the game ships, and the panels measured at each target size. */
const BOARDS = [
  ...new Map(
    ARENA_CATALOG.map(({ width, height }) => [`${width}x${height}`, { width, height }]),
  ).values(),
];
const SCREENS = [
  {
    canvas: { width: 1440, height: 900 },
    insets: { top: 84, right: 288, bottom: 300, left: 264 },
  },
  {
    canvas: { width: 1180, height: 820 },
    insets: { top: 84, right: 272, bottom: 300, left: 224 },
  },
  {
    canvas: { width: 1024, height: 768 },
    insets: { top: 84, right: 272, bottom: 300, left: 224 },
  },
] as const;
const VIEWS: readonly PlannerCameraView[] = ["top", "tilt", "orbit"];
const QUARTERS = [0, 1, 2, 3] as const;

/** Whether every corner of `region` lands inside the area no panel covers. */
const fullyVisible = (input: BoardFrameInput, region: GroundRect): boolean => {
  const frame = frameBoard(input);
  const { canvas, insets } = input;
  return [
    { x: region.minX, z: region.minZ },
    { x: region.maxX, z: region.minZ },
    { x: region.minX, z: region.maxZ },
    { x: region.maxX, z: region.maxZ },
  ].every((corner) => {
    const point = screenPoint(corner, frame, input);
    return (
      point.x >= insets.left - 0.5 &&
      point.x <= canvas.width - insets.right + 0.5 &&
      point.y >= insets.top - 0.5 &&
      point.y <= canvas.height - insets.bottom + 0.5
    );
  });
};

const everyFraming = BOARDS.flatMap((board) =>
  SCREENS.flatMap((screen) =>
    VIEWS.flatMap((view) =>
      QUARTERS.map((quarter) => ({
        name: `${board.width}x${board.height} at ${screen.canvas.width}x${screen.canvas.height}, ${view}, quarter ${quarter}`,
        input: { board, ...screen, view, quarter, closeUp: 1.5 },
      })),
    ),
  ),
);

describe("frameBoard", () => {
  it.each(everyFraming)("Fit shows every row and column: $name", ({ input }) => {
    const whole = { minX: 0, minZ: 0, maxX: input.board.width, maxZ: input.board.height };
    expect(fullyVisible({ ...input, region: null }, whole)).toBe(true);
  });

  it.each(everyFraming)("opens with the whole home corner in view: $name", ({ input }) => {
    for (const home of createHomeAreas(input.board.width, input.board.height)) {
      const region = tileRegion(home.tiles)!;
      expect(fullyVisible({ ...input, region }, region), home.corner).toBe(true);
    }
  });

  it("keeps the 1.5x close-up for the opening view", () => {
    for (const board of BOARDS) {
      const input = { board, ...SCREENS[0], view: "top", quarter: 0, closeUp: 1.5 } as const;
      const rows = (board.height + 1.5) / 1.5;
      const open = input.canvas.height - input.insets.top - input.insets.bottom;
      const region = tileRegion(createHomeAreas(board.width, board.height)[0]!.tiles)!;
      const frame = frameBoard({ ...input, region });
      const tile =
        screenPoint({ x: 0, z: 1 }, frame, input).y - screenPoint({ x: 0, z: 0 }, frame, input).y;
      expect(tile).toBeCloseTo(open / rows, 1);
    }
  });

  it("never opens farther out than Fit", () => {
    for (const { input } of everyFraming) {
      const fit = frameBoard({ ...input, region: null });
      for (const home of createHomeAreas(input.board.width, input.board.height)) {
        const open = frameBoard({ ...input, region: tileRegion(home.tiles) });
        expect(open.distance).toBeLessThanOrEqual(fit.distance + 1e-6);
      }
    }
  });

  it("does not look past the board edge by more than the margin when it opens on a corner", () => {
    const input = {
      board: { width: 48, height: 48 },
      ...SCREENS[0],
      view: "top",
      quarter: 0,
      closeUp: 1.5,
    } as const;
    const region = tileRegion(createHomeAreas(48, 48)[0]!.tiles);
    const frame = frameBoard({ ...input, region });
    const corner = screenPoint({ x: 0, z: 0 }, frame, input);
    const tile = screenPoint({ x: 1, z: 0 }, frame, input).x - corner.x;
    expect((corner.y - input.insets.top) / tile).toBeCloseTo(0.75, 1);
  });
});

describe("tileRegion", () => {
  it("covers whole tiles and is null without any", () => {
    expect(
      tileRegion([
        { x: 2, y: 3 },
        { x: 4, y: 9 },
      ]),
    ).toEqual({ minX: 2, minZ: 3, maxX: 5, maxZ: 10 });
    expect(tileRegion([])).toBeNull();
  });
});

describe("stillFramed", () => {
  const framed = { position: { x: 12, y: 43, z: 12 }, target: { x: 12, y: 0, z: 12 } };

  it("takes a camera that has settled as untouched", () => {
    const settled = { ...framed, position: { x: 12.02, y: 42.97, z: 12 } };
    expect(stillFramed(settled, framed)).toBe(true);
  });

  it("notices a zoom and a pan", () => {
    expect(stillFramed({ ...framed, position: { x: 12, y: 38, z: 12 } }, framed)).toBe(false);
    expect(stillFramed({ ...framed, target: { x: 14, y: 0, z: 12 } }, framed)).toBe(false);
  });
});

describe("nearPlaneAt", () => {
  /** Smallest height difference a 24-bit depth buffer tells apart that far away. */
  const depthStep = (distance: number) => distance ** 2 / (nearPlaneAt(distance) * 2 ** 24);

  it("keeps the floor clear of the ground under it, however far a whole arena needs", () => {
    const distances = everyFraming.map(
      ({ input }) => frameBoard({ ...input, region: null }).distance,
    );
    for (const distance of distances)
      expect(depthStep(distance), `${distance.toFixed(0)} tiles up`).toBeLessThan(FLOOR_GAP / 4);
  });

  it("never cuts into walls at the closest zoom", () => {
    expect(nearPlaneAt(2)).toBeLessThanOrEqual(0.1);
  });
});
