/**
 * Where the names over the robots go, in picture pixels.
 *
 * The one rule: a tag stands over its own robot's head, or as near to it as there
 * is room, and always nearer to it than to any robot standing elsewhere. Robots
 * may share a tile, and then their tags stack over it. Where there is no such
 * place for all, neighbours first step to another of their own places; if that is
 * not enough, words give way (the full name, then the short one, then only the
 * health), those of less important robots first.
 */

export interface TagSize {
  readonly width: number;
  readonly height: number;
}

export interface TagRequest {
  readonly id: string;
  /** Where the tag points: just above the robot's head, in overlay pixels. */
  readonly x: number;
  readonly y: number;
  /** The tag with all its words first, then with ever fewer. None for a wreck: it
   *  gets no tag, but no other tag may seem to be its. */
  readonly sizes: readonly TagSize[];
  /** Higher keeps its words longer. */
  readonly priority: number;
  /** The robot is out of the picture: its tag waits at the edge, near nobody. */
  readonly away?: boolean;
}

export interface TagPlace extends TagSize {
  readonly id: string;
  /** Top-left corner. */
  readonly left: number;
  readonly top: number;
  /** Which of the sizes it has. */
  readonly level: number;
  /** How far beside and above its resting place it was put. */
  readonly aside: number;
  readonly up: number;
}

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const GAP = 3;
/** A tag stays where it is until it all but touches another, so it does not flicker. */
const HOLD_GAP = 1;
/** Words that gave way come back only with this much room. */
const RETURN_GAP = 9;
/** Another robot's head must be this many times as far from the tag as its own. */
const CLEARLY_NEARER = 1.15;
/** Robots this close together cannot be told apart by where their tags stand. */
const SAME_SPOT_PX = 10;
/** How far a tag may come down over its own robot, and how little that is wanted. */
const DOWN_PX = 12;
const DOWN_COST = 4;
/** A tag goes back towards its robot only for a gain worth seeing. */
const WORTH_PX = 7;
/** For how many of its places a tag asks its neighbours to step aside. */
const TRIES = 60;
const STEPS_ASIDE = [0, -1, 1, -2, 2, -3, 3, -4, 4] as const;

export const overlapArea = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

const between = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

const clash = (a: Box, b: Box, gap: number): boolean =>
  a.left < b.left + b.width + gap &&
  b.left < a.left + a.width + gap &&
  a.top < b.top + b.height + gap &&
  b.top < a.top + a.height + gap;

const sameSpot = (a: TagRequest, b: TagRequest): boolean =>
  Math.hypot(a.x - b.x, a.y - b.y) < SAME_SPOT_PX;

interface Spot extends TagPlace {
  /** From the robot's head to the middle of the tag's lower edge. */
  readonly far: number;
}

/** Places every tag it can, near where it was. One without room even for its bar is left out. */
export const placeTags = (
  robots: readonly TagRequest[],
  bounds: TagSize,
  last: ReadonlyMap<string, Pick<TagPlace, "level" | "aside" | "up">> = new Map(),
  /** Places already taken, such as the controls drawn over the picture. */
  taken: readonly Box[] = [],
): readonly TagPlace[] => {
  const byId = new Map(robots.map((robot) => [robot.id, robot]));
  const queue = robots
    .filter(({ sizes }) => sizes.length > 0)
    .sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
  const elsewhere = new Map(
    robots.map((robot) => [
      robot.id,
      robots.filter((other) => other !== robot && other.away !== true && !sameSpot(robot, other)),
    ]),
  );
  const placed = new Map<string, Spot>();

  /** The tag so far from its resting place, if that is a place it may have. */
  const spotAt = (
    robot: TagRequest,
    level: number,
    aside: number,
    up: number,
    held = false,
  ): Spot | null => {
    const { width, height } = robot.sizes[level]!;
    const left = between(robot.x + aside - width / 2, GAP, bounds.width - width - GAP);
    const top = between(robot.y - up - height, GAP, bounds.height - height - GAP);
    const box = { left, top, width, height };
    if (taken.some((other) => clash(box, other, held ? HOLD_GAP : GAP))) return null;
    const from = (other: TagRequest) =>
      Math.hypot(left + width / 2 - other.x, top + height - other.y);
    const far = from(robot);
    const reach = far * (held ? 1 : CLEARLY_NEARER);
    if (robot.away !== true && elsewhere.get(robot.id)!.some((other) => from(other) < reach))
      return null;
    return { ...box, id: robot.id, level, aside, up, far: far + (up < 0 ? DOWN_COST : 0) };
  };

  const known = new Map<string, readonly Spot[]>();
  /** All the places a tag may have, nearest first. */
  const spotsOf = (robot: TagRequest, level: number): readonly Spot[] => {
    const key = `${level} ${robot.id}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    const { width } = robot.sizes[level]!;
    const step = robot.sizes[0]!.height + GAP;
    // One tag's height up, or as many as there are robots to stack over one spot.
    const sharing = queue.filter((other) => sameSpot(robot, other)).length;
    const storeys = robot.away === true ? queue.length : Math.max(1, sharing);
    const ups = [-DOWN_PX, -DOWN_PX * (2 / 3), -DOWN_PX / 3];
    for (let quarter = 0; quarter <= storeys * 4; quarter += 1) ups.push((quarter * step) / 4);
    if (robot.away === true) ups.push(...ups.map((up) => -up));
    const spots = ups
      .flatMap((up) =>
        STEPS_ASIDE.map((eighths) => spotAt(robot, level, (eighths * width) / 8, up)),
      )
      .filter((spot) => spot !== null)
      .sort((a, b) => a.far - b.far);
    known.set(key, spots);
    return spots;
  };

  const inTheWay = (spot: Spot, gap: number): readonly Spot[] => {
    const others: Spot[] = [];
    for (const other of placed.values())
      if (other.id !== spot.id && clash(spot, other, gap)) others.push(other);
    return others;
  };

  /** The importance of the most important robot among them. */
  const weight = (others: readonly Spot[]): number =>
    Math.max(...others.map(({ id }) => byId.get(id)!.priority));
  /** The spot with the least in its way: unimportant tags, then few of them. */
  const cheapest = (
    robot: TagRequest,
    level: number,
    gap: number,
    mayGo: (other: Spot) => boolean,
  ): { readonly spot: Spot; readonly others: readonly Spot[] } | undefined =>
    spotsOf(robot, level)
      .map((spot) => ({ spot, others: inTheWay(spot, gap) }))
      .filter(({ others }) => others.every(mayGo))
      .sort((a, b) => weight(a.others) - weight(b.others) || a.others.length - b.others.length)[0];

  /** Takes the nearest free place, or one that its neighbours can free by stepping aside. */
  const settle = (robot: TagRequest, level: number, gap: number): boolean => {
    const crowded: { readonly spot: Spot; readonly others: readonly Spot[] }[] = [];
    for (const spot of spotsOf(robot, level)) {
      const others = inTheWay(spot, gap);
      if (others.length === 0) {
        placed.set(robot.id, spot);
        return true;
      }
      if (others.length < 3) crowded.push({ spot, others });
    }
    crowded.sort((a, b) => a.others.length - b.others.length);
    for (const { spot, others } of crowded.slice(0, TRIES)) {
      for (const { id } of others) placed.delete(id);
      placed.set(robot.id, spot);
      const stepped = others.every((other) => {
        const free = spotsOf(byId.get(other.id)!, other.level).find(
          (place) => inTheWay(place, GAP).length === 0,
        );
        if (free !== undefined) placed.set(other.id, free);
        return free !== undefined;
      });
      if (stepped) return true;
      placed.delete(robot.id);
      for (const other of others) placed.set(other.id, other);
    }
    return false;
  };

  // 1. Whoever can stay does.
  for (const robot of queue) {
    const was = last.get(robot.id);
    if (was === undefined || was.level >= robot.sizes.length) continue;
    const spot = spotAt(robot, was.level, was.aside, was.up, true);
    if (spot !== null && inTheWay(spot, HOLD_GAP).length === 0) placed.set(robot.id, spot);
  }

  // 2. The rest find a place, and whoever lost words tries to get them back. Each
  //    robot sent back into the line is less important, or has fewer words to ask for.
  const fewest = new Map<string, number>();
  const line = [...queue];
  for (let robot = line.shift(); robot !== undefined; robot = line.shift()) {
    const { id, sizes, priority } = robot;
    const now = placed.get(id);
    const sendBack = (others: readonly Spot[]) => {
      for (const other of others) {
        placed.delete(other.id);
        if (!line.some((waiting) => waiting.id === other.id)) line.push(byId.get(other.id)!);
      }
    };
    let found = false;
    placed.delete(id);
    for (let level = fewest.get(id) ?? 0; level < (now?.level ?? sizes.length); level += 1) {
      const gap = level < (last.get(id)?.level ?? 0) ? RETURN_GAP : GAP;
      found = settle(robot, level, gap);
      if (found) break;
      const weaker = cheapest(
        robot,
        level,
        gap,
        (other) => byId.get(other.id)!.priority < priority,
      );
      if (weaker === undefined) continue;
      sendBack(weaker.others);
      placed.set(id, weaker.spot);
      found = true;
      break;
    }
    if (found) continue;
    if (now !== undefined) {
      placed.set(id, now);
      continue;
    }
    // Not even the bar fits, so names around it give way.
    const wordy = cheapest(
      robot,
      sizes.length - 1,
      GAP,
      (other) => other.level < byId.get(other.id)!.sizes.length - 1,
    );
    if (wordy === undefined) continue;
    sendBack(wordy.others);
    for (const other of wordy.others) fewest.set(other.id, other.level + 1);
    placed.set(id, wordy.spot);
  }

  // 3. Back towards the robot where the way has become free.
  for (const robot of queue) {
    const now = placed.get(robot.id);
    if (now === undefined || now.far <= WORTH_PX) continue;
    const nearer = spotsOf(robot, now.level).find(
      (spot) => spot.far > now.far - WORTH_PX || inTheWay(spot, GAP).length === 0,
    );
    if (nearer !== undefined && nearer.far <= now.far - WORTH_PX) placed.set(robot.id, nearer);
  }
  return [...placed.values()];
};

export interface Post {
  /** The middle of a tag, and its upper and lower edge. */
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}

/** Straight over the tag, or this far to either side, in widths of the words. */
const ASIDE = [0, -0.25, 0.25, -0.5, 0.5] as const;
const WORDS_GAP = 5;
const STACK_GAP = 2;
const STEADY_PX = 12;
/** Below the tag they cover the robot, so above is better by this much. */
const BELOW_PX = 14;

/**
 * Finds a place for a hit's words at the tag of the robot that was hit: stacked
 * above it, or else below it, on the robot itself. Never on another robot's tag,
 * which would then seem to be the one that was hit. Null when no place is clearly
 * their own.
 */
export const placeWords = (
  words: TagSize,
  /** The own tag; the tile itself when no robot is meant. */
  own: Post,
  others: readonly Post[],
  /** Everything drawn already, tags included. */
  used: readonly Box[],
  bounds: { readonly width: number; readonly height: number },
  /** Which place they had last: they stay there unless another is much nearer. */
  last = 0,
): { readonly box: Box; readonly place: number } | null => {
  let best: { readonly box: Box; readonly place: number } | null = null;
  let least = Infinity;
  for (const above of [true, false])
    for (const [index, by] of ASIDE.entries()) {
      const place = above ? index : ASIDE.length + index;
      const left = own.x + (by - 0.5) * words.width;
      let box: Box = {
        ...words,
        // Whole words, also at the picture's edge.
        left: between(left, WORDS_GAP, bounds.width - words.width - WORDS_GAP),
        top: above ? own.top - WORDS_GAP - words.height : own.bottom + WORDS_GAP,
      };
      const inside = () => box.top >= 0 && box.top + box.height <= bounds.height;
      while (inside()) {
        const hit = used.find((other) => overlapArea(box, other) > 0);
        if (hit === undefined) break;
        box = {
          ...box,
          top: above ? hit.top - STACK_GAP - box.height : hit.top + hit.height + STACK_GAP,
        };
      }
      const aside = box.left + box.width / 2;
      const bottom = box.top + box.height;
      const far = above
        ? Math.hypot(aside - own.x, bottom - own.top)
        : Math.hypot(aside - own.x, box.top - own.bottom);
      const cost = far + (above ? 0 : BELOW_PX) - (place === last ? STEADY_PX : 0);
      if (!inside() || cost >= least) continue;
      // Words read as belonging to the nearest tag, whether they are over or under it.
      const doubtful = others.some(
        (other) =>
          Math.min(
            Math.hypot(aside - other.x, bottom - other.top),
            Math.hypot(aside - other.x, box.top - other.bottom),
          ) <=
          far * CLEARLY_NEARER,
      );
      if (doubtful) continue;
      least = cost;
      best = { box, place };
    }
  return best;
};
