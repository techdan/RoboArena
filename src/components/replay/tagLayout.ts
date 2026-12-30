/**
 * Places the name tags over the movie so they do not pile up.
 *
 * Every tag wants to sit just above its robot. Where that would cover another
 * tag it tries a few nearby places, keeping the one it used on the last frame
 * when that still works, so tags do not flicker between places as robots walk.
 */

export interface TagRequest {
  readonly id: string;
  /** Where the tag points: just above the robot, in overlay pixels. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Higher goes first and keeps the best place. */
  readonly priority: number;
}

export interface TagPlace {
  readonly id: string;
  /** Top-left corner. */
  readonly left: number;
  readonly top: number;
  readonly slot: number;
  /** Nothing free nearby: draw it small rather than over another. */
  readonly crowded: boolean;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const GAP = 3;

/** Offsets from the resting place, in tag widths and heights, best first. */
const SLOTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, -1],
  [-1.1, -0.4],
  [1.1, -0.4],
  [0, -2],
  [-1.1, 0.7],
  [1.1, 0.7],
  [0, -3],
];

export const overlapArea = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

export const placeTags = (
  requests: readonly TagRequest[],
  bounds: { readonly width: number; readonly height: number },
  lastSlots: ReadonlyMap<string, number> = new Map(),
  /** Places already taken, such as the controls drawn over the picture. */
  taken: readonly Box[] = [],
): readonly TagPlace[] => {
  const placed: Box[] = [...taken];
  const padded = (box: Box): Box => ({
    left: box.left - GAP,
    top: box.top - GAP,
    width: box.width + GAP * 2,
    height: box.height + GAP * 2,
  });
  return [...requests]
    .sort((left, right) => right.priority - left.priority || (left.id < right.id ? -1 : 1))
    .map((tag): TagPlace => {
      const boxFor = (slot: number): Box => {
        const [across, down] = SLOTS[slot] ?? [0, 0];
        const keep = (value: number, size: number, limit: number) =>
          Math.min(Math.max(GAP, value), Math.max(GAP, limit - size - GAP));
        return {
          left: keep(tag.x - tag.width / 2 + across * tag.width, tag.width, bounds.width),
          top: keep(tag.y - tag.height + down * (tag.height + GAP), tag.height, bounds.height),
          width: tag.width,
          height: tag.height,
        };
      };
      const cost = (box: Box) =>
        placed.reduce((sum, other) => sum + overlapArea(padded(box), other), 0);
      const last = lastSlots.get(tag.id);
      // The resting place is taken back only when it is free.
      const order = [0, ...(last === undefined ? [] : [last]), ...SLOTS.keys()];
      let best = { slot: 0, box: boxFor(0), cost: Infinity };
      for (const slot of order) {
        const box = boxFor(slot);
        const overlap = cost(box);
        if (overlap < best.cost) best = { slot, box, cost: overlap };
        if (overlap === 0) break;
      }
      placed.push(best.box);
      return {
        id: tag.id,
        left: best.box.left,
        top: best.box.top,
        slot: best.slot,
        crowded: best.cost > 0,
      };
    });
};
