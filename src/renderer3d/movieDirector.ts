/**
 * Plans the movie camera for a whole turn before it plays.
 *
 * The turn is already resolved, so the camera can be in place before a shot
 * rather than chase it. Each second of the movie has a few things worth
 * showing; the plan picks the sequence of framings that shows the most while
 * paying a price for every change, which is what keeps it calm.
 *
 * Hidden robots: a framing is only ever built from what the viewer may know at
 * that moment. Robots are placed by the snapshot on screen then, so an enemy
 * not yet spotted has no place to frame. Fixed tiles carry the moment they
 * became known. The plan may look ahead to decide which of the player's own
 * robots to show, never to point at something unseen.
 */

import type { TileCoord } from "../engine/types";
import type { TurnStory } from "../lib/explain/turnStory";
import { presentationDelayMs, type MovieSnapshot } from "../renderer/animations";

/** A box on the ground, in tiles. */
export interface GroundFrame {
  readonly x: number;
  readonly z: number;
  readonly halfX: number;
  readonly halfZ: number;
}

export type ShotKind = "action" | "squad";

export interface CameraShot {
  /** Movie seconds at 1x (see `movieSeconds`). */
  readonly start: number;
  readonly end: number;
  readonly frame: GroundFrame;
  readonly kind: ShotKind;
  /** What is being shown; a new framing of the same subject only follows it. */
  readonly subject: string;
}

export interface CameraPlan {
  /** When each snapshot comes on screen, in movie seconds at 1x. */
  readonly times: readonly number[];
  readonly shots: readonly CameraShot[];
}

export interface CameraPlanOptions {
  readonly fps: number;
  readonly speed: number;
  readonly compressIdle: boolean;
}

/** Seconds the viewer gets to settle on a place before something happens there. */
const LEAD_SECONDS = 1;
/** Seconds to stay after it, to read the result. */
const TAIL_SECONDS = 1.2;
const KILL_TAIL_SECONDS = 2;
const STEP_SECONDS = 0.25;
/** Things this close in time and space are one fight. */
const SAME_FIGHT_SECONDS = 1.5;
const SAME_FIGHT_TILES = 6;
/** Room around the subjects, so tags and call-outs fit. */
const MARGIN_TILES = 1.6;
/** Closest framing: near enough to read a robot, wide enough to place it. */
const MIN_HALF_X = 4;
const MIN_HALF_Z = 2.8;
/** Widest framing that still reads; wider ones count for less. */
const READABLE_HALF_X = 8;
const READABLE_HALF_Z = 6;
/** What a change of framing must gain, in weight-seconds. */
const CHANGE_COST = 0.8;
const CHANGE_COST_PER_TILE = 0.03;
const SQUAD_VALUE = 0.12;
const MIN_REFRAME_SECONDS = 1.5;
/** How far ahead the player's own walking robots are given room. */
const OWN_LOOKAHEAD_SECONDS = 2;

const WEIGHT = {
  shot: 1,
  hit: 0.8,
  kill: 3,
  spotted: 1.6,
  explosion: 1.6,
  deploy: 0.7,
  move: 0.15,
  /** Applied to fights the player has no part in. */
  others: 0.4,
} as const;

type Subject =
  { readonly robotId: string } | { readonly tile: TileCoord; readonly knownFrom: number };

interface Interest {
  readonly from: number;
  readonly until: number;
  readonly weight: number;
  readonly subjects: readonly Subject[];
}

interface Fight {
  readonly id: number;
  readonly interests: Interest[];
  readonly robotIds: Set<string>;
  until: number;
}

/** When each snapshot comes on screen, in seconds at 1x. */
export const movieTimes = (
  ticks: readonly number[],
  options: Pick<CameraPlanOptions, "fps" | "compressIdle">,
): readonly number[] => {
  let seconds = 0;
  return ticks.map((tick, index) => {
    const before = ticks[index - 1];
    if (before !== undefined)
      seconds +=
        presentationDelayMs({ fromTick: before, toTick: tick, speed: 1, ...options }) / 1000;
    return seconds;
  });
};

const indexAtSeconds = (times: readonly number[], seconds: number): number => {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((times[middle] ?? Infinity) <= seconds) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
};

const boxOf = (tiles: readonly TileCoord[]): GroundFrame | null => {
  if (tiles.length === 0) return null;
  const xs = tiles.map((tile) => tile.x + 0.5);
  const zs = tiles.map((tile) => tile.y + 0.5);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minZ, maxZ] = [Math.min(...zs), Math.max(...zs)];
  return {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    halfX: Math.max(MIN_HALF_X, (maxX - minX) / 2 + MARGIN_TILES),
    halfZ: Math.max(MIN_HALF_Z, (maxZ - minZ) / 2 + MARGIN_TILES),
  };
};

/** True when `inner`'s subjects (its box less the margin) sit inside `outer`. */
const holds = (outer: GroundFrame, inner: GroundFrame): boolean =>
  Math.abs(inner.x - outer.x) + inner.halfX - MARGIN_TILES <= outer.halfX - 0.4 &&
  Math.abs(inner.z - outer.z) + inner.halfZ - MARGIN_TILES <= outer.halfZ - 0.4;

const readable = (frame: GroundFrame): boolean =>
  frame.halfX <= READABLE_HALF_X && frame.halfZ <= READABLE_HALF_Z;

const fitsReadably = (tiles: readonly TileCoord[]): boolean => {
  const frame = boxOf(tiles);
  return frame !== null && readable(frame);
};

/** Falls off quickly past the readable size: a wide shot has to earn it. */
const readability = (frame: GroundFrame): number =>
  Math.min(1, READABLE_HALF_X / frame.halfX, READABLE_HALF_Z / frame.halfZ) ** 2;

/** The same framing moved so it shows as little as possible beyond the arena's edge. */
export const keepOnBoard = (
  frame: GroundFrame,
  arena: { readonly width: number; readonly height: number },
): GroundFrame => {
  const inside = (centre: number, half: number, size: number): number =>
    half * 2 >= size ? size / 2 : Math.min(Math.max(centre, half - 1), size + 1 - half);
  return {
    ...frame,
    x: inside(frame.x, frame.halfX, arena.width),
    z: inside(frame.z, frame.halfZ, arena.height),
  };
};

export const planCamera = (story: TurnStory, options: CameraPlanOptions): CameraPlan => {
  const { timeline, roster, viewerTeamId } = story;
  const times = movieTimes(timeline.ticks, options);
  const duration = times.at(-1) ?? 0;
  // Leads and holds are for the viewer, so they take more movie at 2x.
  const pace = Math.max(0.5, options.speed);
  const lead = LEAD_SECONDS * pace;
  const tail = TAIL_SECONDS * pace;
  const own = (id: string | undefined): boolean =>
    id !== undefined && (viewerTeamId === null || roster.get(id)?.own === true);
  const secondsAt = (tick: number): number => {
    const index = timeline.ticks.indexOf(tick);
    return times[index] ?? times[indexAtSeconds(timeline.ticks, tick)] ?? 0;
  };
  const snapshotAt = (seconds: number): MovieSnapshot | undefined =>
    timeline.snapshots[indexAtSeconds(times, seconds)];

  /** Where a subject may be shown at this moment; null while the viewer cannot know. */
  const placeOf = (subject: Subject, seconds: number): TileCoord | null => {
    if ("tile" in subject) return seconds >= subject.knownFrom ? subject.tile : null;
    const position = snapshotAt(seconds)?.robots[subject.robotId]?.position;
    return position === undefined || position === "dock" ? null : position;
  };

  // ── What happens, and when ───────────────────────────────────────────────
  const interests: Interest[] = [];
  const kills = new Map(story.kills.map((kill) => [kill.robotId, kill]));
  const add = (
    from: number,
    until: number,
    weight: number,
    subjects: readonly Subject[],
    involved: readonly (string | undefined)[] | "viewer",
  ) =>
    interests.push({
      from: Math.max(0, from),
      until,
      weight: involved === "viewer" || involved.some(own) ? weight : weight * WEIGHT.others,
      subjects,
    });

  for (const shot of story.shots) {
    const fired = secondsAt(shot.firedAt);
    const lands = secondsAt(shot.landsAt);
    const mine = own(shot.shooterId);
    const lethal = shot.hits.some((hit) => kills.get(hit.robotId) !== undefined);
    add(
      fired - lead,
      lands + (lethal ? KILL_TAIL_SECONDS * pace : tail),
      WEIGHT.shot + (shot.hits.length > 0 ? WEIGHT.hit : 0),
      [
        { robotId: shot.shooterId },
        ...(shot.targetId === null ? [] : [{ robotId: shot.targetId }]),
        // The player's own aim is theirs from the start; anyone else's once fired.
        { tile: shot.aimedAt, knownFrom: mine ? 0 : fired },
        { tile: shot.landedAt, knownFrom: fired },
        ...shot.hits.map((hit) => ({ robotId: hit.robotId })),
      ],
      [shot.shooterId, shot.targetId ?? undefined, ...shot.hits.map((hit) => hit.robotId)],
    );
  }
  for (const hit of story.damage) {
    if (hit.sourceId !== undefined && hit.damageKind !== "zap") continue;
    const at = secondsAt(hit.tick);
    add(
      at - lead,
      at + tail,
      WEIGHT.shot + WEIGHT.hit,
      [
        { robotId: hit.robotId },
        ...(hit.sourceId === undefined ? [] : [{ robotId: hit.sourceId }]),
      ],
      [hit.robotId, hit.sourceId],
    );
  }
  for (const kill of story.kills) {
    const at = secondsAt(kill.tick);
    add(
      at - lead,
      at + KILL_TAIL_SECONDS * pace,
      WEIGHT.kill,
      [{ robotId: kill.robotId }],
      [kill.robotId, kill.killerId],
    );
  }
  const met = new Set(Object.keys(timeline.snapshots[0]?.robots ?? {}));
  for (const contact of story.contacts) {
    if (contact.kind !== "spotted" || met.has(contact.robotId)) continue;
    met.add(contact.robotId);
    const at = secondsAt(contact.tick);
    // Shown with the player's nearest robot, so the find has a place on the map,
    // unless that would make both too small to read.
    const nearest = Object.values(snapshotAt(at)?.robots ?? {})
      .flatMap((robot) =>
        own(robot.id) && !robot.destroyed && robot.position !== "dock"
          ? [
              {
                id: robot.id,
                at: robot.position,
                away: Math.hypot(robot.position.x - contact.at.x, robot.position.y - contact.at.y),
              },
            ]
          : [],
      )
      .sort((left, right) => left.away - right.away)[0];
    add(
      at,
      at + KILL_TAIL_SECONDS * pace,
      WEIGHT.spotted,
      [
        { robotId: contact.robotId },
        // Where it was seen stays in the picture if it is gone in a blink.
        { tile: contact.at, knownFrom: at },
        ...(nearest !== undefined && fitsReadably([contact.at, nearest.at])
          ? [{ robotId: nearest.id }]
          : []),
      ],
      "viewer",
    );
  }
  const walked = new Map<string, Interest & { until: number }>();
  for (const [tick, events] of timeline.eventsByTick) {
    const at = secondsAt(tick);
    for (const event of events) {
      if (event.kind === "bomb-exploded" || event.kind === "self-destructed") {
        const robotId = event.kind === "self-destructed" ? event.robotId : event.ownerId;
        add(
          at - lead,
          at + KILL_TAIL_SECONDS * pace,
          WEIGHT.explosion,
          [
            {
              tile: event.at,
              knownFrom:
                event.kind === "bomb-exploded" ? bombKnownFrom(story, times, event.bombId, at) : at,
            },
          ],
          [robotId],
        );
      } else if (event.kind === "deployed") {
        add(at, at + tail, WEIGHT.deploy, [{ robotId: event.robotId }], [event.robotId]);
      } else if (event.kind === "move-step") {
        const walk = walked.get(event.robotId);
        if (walk !== undefined && at - walk.until <= 0.5) {
          walk.until = at + 0.3;
          continue;
        }
        const next = {
          from: Math.max(0, at - 0.5),
          until: at + 0.3,
          weight: own(event.robotId) ? WEIGHT.move : WEIGHT.move * WEIGHT.others,
          subjects: [{ robotId: event.robotId }],
        };
        walked.set(event.robotId, next);
        interests.push(next);
      }
    }
  }

  // ── Which of those belong together ───────────────────────────────────────
  const fights: Fight[] = [];
  for (const interest of [...interests].sort((left, right) => left.from - right.from)) {
    const robots = interest.subjects.flatMap((subject) =>
      "robotId" in subject ? [subject.robotId] : [],
    );
    const places = interest.subjects.flatMap((subject) => {
      const place = placeOf(subject, interest.from);
      return place === null ? [] : [place];
    });
    const joined = fights.find(
      (fight) =>
        interest.from - fight.until <= SAME_FIGHT_SECONDS * pace &&
        (robots.some((id) => fight.robotIds.has(id)) ||
          fight.interests
            .filter((other) => other.until + SAME_FIGHT_SECONDS * pace >= interest.from)
            .some((other) =>
              other.subjects.some((subject) => {
                const there = placeOf(subject, interest.from);
                return (
                  there !== null &&
                  places.some(
                    (place) => Math.hypot(place.x - there.x, place.y - there.y) <= SAME_FIGHT_TILES,
                  )
                );
              }),
            )),
    );
    if (joined === undefined) {
      fights.push({
        id: fights.length,
        interests: [interest],
        robotIds: new Set(robots),
        until: interest.until,
      });
      continue;
    }
    joined.interests.push(interest);
    for (const id of robots) joined.robotIds.add(id);
    joined.until = Math.max(joined.until, interest.until);
  }

  // ── What could be on screen at each step ─────────────────────────────────
  const ownIds = [...roster.values()].filter((robot) => own(robot.id)).map((robot) => robot.id);
  const squadFrame = (seconds: number): GroundFrame | null => {
    const now = snapshotAt(seconds);
    const placed = ownIds.flatMap((id) => {
      const robot = now?.robots[id];
      return robot === undefined || robot.position === "dock" || robot.destroyed
        ? []
        : [robot.position];
    });
    // The player's own robots may be led: where they are going is no secret.
    const soon = snapshotAt(seconds + OWN_LOOKAHEAD_SECONDS * pace);
    const ahead = ownIds.flatMap((id) => {
      const position = soon?.robots[id]?.position;
      return position === undefined || position === "dock" || soon?.robots[id]?.destroyed === true
        ? []
        : [position];
    });
    return boxOf([...placed, ...ahead]);
  };
  const activeFrame = (active: readonly Interest[], seconds: number): GroundFrame | null =>
    boxOf(
      active.flatMap((interest) =>
        interest.subjects.flatMap((subject) => {
          const here = placeOf(subject, seconds);
          if (here === null) return [];
          const ahead =
            "robotId" in subject && own(subject.robotId)
              ? placeOf(subject, Math.min(interest.until, seconds + OWN_LOOKAHEAD_SECONDS * pace))
              : null;
          return ahead === null ? [here] : [here, ahead];
        }),
      ),
    );

  interface Option {
    readonly key: string;
    readonly kind: ShotKind;
    readonly frame: GroundFrame;
    readonly value: number;
  }
  const optionsAt = (seconds: number): readonly Option[] => {
    const active = fights.flatMap((fight) => {
      const now = fight.interests.filter(
        (interest) => interest.from <= seconds && seconds <= interest.until,
      );
      return now.length === 0 ? [] : [{ id: fight.id, now }];
    });
    const found: Option[] = [];
    const offer = (parts: readonly (typeof active)[number][]) => {
      const now = parts.flatMap((part) => part.now);
      const frame = activeFrame(now, seconds);
      if (frame === null) return;
      if (
        parts.length > 1 &&
        (frame.halfX > READABLE_HALF_X * 1.25 || frame.halfZ > READABLE_HALF_Z * 1.25)
      )
        return;
      found.push({
        key: parts.map((part) => part.id).join("+"),
        kind: "action",
        frame,
        value: now.reduce((sum, interest) => sum + interest.weight, 0) * readability(frame),
      });
    };
    /** A fight too wide to read is also offered close up, around each robot in it. */
    const offerClose = (fight: (typeof active)[number]) => {
      const whole = activeFrame(fight.now, seconds);
      if (whole === null || readable(whole)) return;
      const anchors = new Set(
        fight.now.flatMap((interest) =>
          interest.subjects.flatMap((subject) =>
            "robotId" in subject && placeOf(subject, seconds) !== null ? [subject.robotId] : [],
          ),
        ),
      );
      for (const anchor of anchors) {
        const around = (interest: Interest) =>
          interest.subjects.some((subject) => "robotId" in subject && subject.robotId === anchor);
        const kept: Interest[] = [];
        const others = fight.now.filter((interest) => !around(interest));
        for (const interest of [...fight.now.filter(around), ...others]) {
          const frame = activeFrame([...kept, interest], seconds);
          if (frame !== null && readable(frame)) kept.push(interest);
        }
        const frame = activeFrame(kept, seconds);
        if (frame !== null)
          found.push({
            key: `${fight.id}@${anchor}`,
            kind: "action",
            frame,
            value: kept.reduce((sum, interest) => sum + interest.weight, 0),
          });
      }
    };
    active.forEach((first, index) => {
      offer([first]);
      offerClose(first);
      for (const second of active.slice(index + 1)) offer([first, second]);
    });
    if (active.length > 2) offer(active);
    const squad = squadFrame(seconds);
    if (squad !== null)
      found.push({ key: "squad", kind: "squad", frame: squad, value: SQUAD_VALUE });
    if (found.length === 0) {
      const { width, height } = story.initialState.arena;
      found.push({
        key: "arena",
        kind: "squad",
        frame: { x: width / 2, z: height / 2, halfX: width / 2, halfZ: height / 2 },
        value: 0,
      });
    }
    return found;
  };

  // ── The best way through them ────────────────────────────────────────────
  const step = STEP_SECONDS * pace;
  const count = Math.max(1, Math.ceil(duration / step) + 1);
  const layers = Array.from({ length: count }, (_, index) => optionsAt(index * step));
  const cameFrom: number[][] = [];
  let best: number[] = [];
  layers.forEach((layer, index) => {
    const before = layers[index - 1];
    const from: number[] = [];
    const score = layer.map((option, choice) => {
      // Value is per viewer second, so speed does not make the camera jumpier.
      const value = option.value * STEP_SECONDS;
      if (before === undefined) return value;
      let top = -Infinity;
      before.forEach((previous, previousChoice) => {
        const change =
          previous.key === option.key
            ? 0
            : CHANGE_COST +
              CHANGE_COST_PER_TILE *
                Math.hypot(previous.frame.x - option.frame.x, previous.frame.z - option.frame.z);
        const total = (best[previousChoice] ?? -Infinity) - change;
        if (total > top) {
          top = total;
          from[choice] = previousChoice;
        }
      });
      return top + value;
    });
    cameFrom.push(from);
    best = score;
  });
  const path: Option[] = [];
  let choice = best.indexOf(Math.max(...best));
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const option = layers[index]?.[choice];
    if (option !== undefined) path.unshift(option);
    choice = cameFrom[index]?.[choice] ?? 0;
  }

  // ── Held framings: move only when the subjects outgrow the picture ───────
  const shots: { start: number; end: number; frame: GroundFrame; kind: ShotKind; key: string }[] =
    [];
  path.forEach((option, index) => {
    const start = index * step;
    const held = shots.at(-1);
    if (held !== undefined) held.end = start;
    if (held !== undefined && held.key === option.key) {
      const roomy =
        held.frame.halfX > option.frame.halfX * 1.7 || held.frame.halfZ > option.frame.halfZ * 1.7;
      const settled = start - held.start >= MIN_REFRAME_SECONDS * pace;
      if (holds(held.frame, option.frame) && !(roomy && settled)) return;
    }
    // A new subject that is already well inside the picture needs no move.
    if (
      held !== undefined &&
      held.key !== option.key &&
      holds(held.frame, option.frame) &&
      held.frame.halfX <= option.frame.halfX * 1.5 &&
      held.frame.halfZ <= option.frame.halfZ * 1.5
    ) {
      held.key = option.key;
      return;
    }
    shots.push({ start, end: start, frame: option.frame, kind: option.kind, key: option.key });
  });
  const last = shots.at(-1);
  if (last !== undefined) last.end = Infinity;
  return {
    times,
    shots: shots.map(({ key, ...shot }) => ({ ...shot, subject: key })),
  };
};

/** The viewer knows a bomb from the first snapshot that shows it. */
const bombKnownFrom = (
  story: TurnStory,
  times: readonly number[],
  bombId: string,
  explodesAt: number,
): number => {
  const index = story.timeline.snapshots.findIndex((snapshot) =>
    snapshot.bombs.some((bomb) => bomb.id === bombId),
  );
  return index < 0 ? explodesAt : Math.min(explodesAt, times[index] ?? explodesAt);
};

export const shotAt = (plan: CameraPlan, seconds: number): CameraShot | undefined => {
  let found = plan.shots[0];
  for (const shot of plan.shots) {
    if (shot.start > seconds) break;
    found = shot;
  }
  return found;
};

export interface Lens {
  /** Vertical field of view, in radians. */
  readonly fov: number;
  readonly aspect: number;
  /** Angle of the camera above the ground, in radians. */
  readonly elevation: number;
}

/**
 * How far back the camera must stand, looking at the frame's centre from the
 * south, for all four corners of the frame to be in the picture.
 */
export const distanceForFrame = (frame: GroundFrame, lens: Lens): number => {
  const vertical = Math.tan(lens.fov / 2);
  const horizontal = vertical * lens.aspect;
  const [sin, cos] = [Math.sin(lens.elevation), Math.cos(lens.elevation)];
  // The near edge is closest to the lens, so it always needs the most room.
  return frame.halfZ * cos + Math.max(frame.halfX / horizontal, (frame.halfZ * sin) / vertical);
};
