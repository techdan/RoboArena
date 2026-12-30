/** The camera plan: ahead of the action, calm, and silent about hidden robots. */

import { beforeAll, describe, expect, it } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../engine/__fixtures__/match";
import type { TileCoord } from "../engine/types";
import { watchedTurns, type WatchedTurn } from "../lib/explain/__fixtures__/turns";
import { buildTurnStory, type TurnStory } from "../lib/explain/turnStory";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import {
  distanceForFrame,
  keepOnBoard,
  movieTimes,
  planCamera,
  shotAt,
  type CameraPlanOptions,
  type GroundFrame,
} from "./movieDirector";

const AT_1X: CameraPlanOptions = { fps: 12, speed: 1, compressIdle: true };

let turns: readonly WatchedTurn[] = [];
beforeAll(async () => {
  turns = (
    await Promise.all([
      watchedTurns(2, "camera-a"),
      watchedTurns(3, "camera-b", 3),
      watchedTurns(4, "camera-c", 3),
    ])
  ).flat();
}, 60_000);

const inside = (frame: GroundFrame, tile: TileCoord): boolean =>
  Math.abs(tile.x + 0.5 - frame.x) <= frame.halfX &&
  Math.abs(tile.y + 0.5 - frame.z) <= frame.halfZ;

const snapshotIndexAt = (times: readonly number[], seconds: number): number => {
  let index = 0;
  while (index + 1 < times.length && (times[index + 1] ?? Infinity) <= seconds) index += 1;
  return index;
};

/** Two duels far apart, or one, on a wide open field. */
const duel = (options: { readonly enemyX?: number; readonly second?: TileCoord } = {}) => {
  const enemyAt = { x: options.enemyX ?? 14, y: 10 };
  const second = options.second;
  const state = makeMatch({
    arena: makeOpenArena(48, 40),
    teamOneRobots: [
      makeRobot("me-r1", "team-1", "rifle", { x: 8, y: 10 }),
      ...(second === undefined ? [] : [makeRobot("me-r2", "team-1", "burst", second)]),
    ],
    teamTwoRobots: [
      makeRobot("foe-r1", "team-2", "rifle", enemyAt),
      ...(second === undefined
        ? []
        : [makeRobot("foe-r2", "team-2", "burst", { x: second.x + 5, y: second.y })]),
    ],
  });
  let seq = 0;
  const events: ParticipantResolutionEvent[] = [{ tick: 0, seq, kind: "turn-start" } as never];
  // Idle ticks, so time passes before and after the shots.
  for (let tick = 20; tick <= 1200; tick += 20)
    events.push({
      tick,
      seq: (seq += 1),
      kind: "command-start",
      robotId: "me-r1",
      commandIndex: 0,
    } as never);
  const fire = (tick: number, shooterId: string, from: TileCoord, target: TileCoord) => {
    const projectileId = `${shooterId}-${tick}`;
    events.push(
      {
        tick,
        seq: (seq += 1),
        kind: "fired",
        shooterId,
        commandIndex: 0,
        weapon: "rifle",
        target,
        fireMode: "aim",
      },
      {
        tick,
        seq: (seq += 1),
        kind: "projectile-launched",
        projectileId,
        shooterId,
        shotIndex: 0,
        weapon: "rifle",
        from,
        target,
      },
      {
        tick: tick + 20,
        seq: (seq += 1),
        kind: "projectile-impacted",
        projectileId,
        weapon: "rifle",
        target,
        outcome: "miss",
      },
    );
  };
  return {
    state,
    events,
    fire,
    enemyAt,
    story: () =>
      buildTurnStory(
        state,
        [...events].sort((left, right) => left.tick - right.tick || left.seq - right.seq),
        "team-1",
      ),
  };
};

const timeOfTick = (story: TurnStory, tick: number): number =>
  movieTimes(story.timeline.ticks, AT_1X)[story.timeline.ticks.indexOf(tick)] ?? NaN;

describe("camera plan", () => {
  it("has a shot's robots in the picture before it is fired", () => {
    const { fire, story, enemyAt } = duel();
    fire(600, "me-r1", { x: 8, y: 10 }, enemyAt);
    const turn = story();
    const fired = timeOfTick(turn, 600);
    const plan = planCamera(turn, AT_1X);
    const shot = shotAt(plan, fired - 0.7);
    expect(shot?.kind).toBe("action");
    expect(inside(shot!.frame, { x: 8, y: 10 })).toBe(true);
    expect(inside(shot!.frame, enemyAt)).toBe(true);
    expect(shotAt(plan, fired)).toEqual(shot);
  });

  it("shows two fights together when both fit, and never pulls out until neither reads", () => {
    const near = duel({ second: { x: 9, y: 17 } });
    near.fire(600, "me-r1", { x: 8, y: 10 }, near.enemyAt);
    near.fire(600, "me-r2", { x: 9, y: 17 }, { x: 14, y: 17 });
    const nearTurn = near.story();
    const both = shotAt(planCamera(nearTurn, AT_1X), timeOfTick(nearTurn, 600))!.frame;
    for (const tile of [near.enemyAt, { x: 8, y: 10 }, { x: 9, y: 17 }, { x: 14, y: 17 }])
      expect(inside(both, tile)).toBe(true);

    const far = duel({ second: { x: 38, y: 34 } });
    for (const tick of [600, 660, 720]) {
      far.fire(tick, "me-r1", { x: 8, y: 10 }, far.enemyAt);
      far.fire(tick, "me-r2", { x: 38, y: 34 }, { x: 43, y: 34 });
    }
    const farTurn = far.story();
    const one = shotAt(planCamera(farTurn, AT_1X), timeOfTick(farTurn, 660))!.frame;
    expect(inside(one, { x: 8, y: 10 })).not.toBe(inside(one, { x: 38, y: 34 }));
    expect(one.halfX).toBeLessThan(10);
  });

  const subjectChanges = (story: TurnStory, options: CameraPlanOptions): number =>
    planCamera(story, options).shots.filter(
      (shot, index, shots) => index > 0 && shot.subject !== shots[index - 1]?.subject,
    ).length;

  it("stays calm: it stays with one thing for seconds at a time", () => {
    for (const { label, story } of turns) {
      const seconds = movieTimes(story.timeline.ticks, AT_1X).at(-1) ?? 0;
      expect(subjectChanges(story, AT_1X), label).toBeLessThanOrEqual(1 + seconds / 2);
    }
  });

  it("changes subject less often at 2x, so each lasts as long for the viewer", () => {
    const total = (speed: number) =>
      turns.reduce((sum, { story }) => sum + subjectChanges(story, { ...AT_1X, speed }), 0);
    expect(total(2)).toBeLessThan(total(1));
  });

  it("shows nearly every hit and kill the player took part in", () => {
    let shown = 0;
    let all = 0;
    for (const { story } of turns) {
      const plan = planCamera(story, AT_1X);
      for (const hit of story.damage) {
        const mine =
          story.roster.get(hit.robotId)?.own === true ||
          (hit.sourceId !== undefined && story.roster.get(hit.sourceId)?.own === true);
        const index = story.timeline.ticks.indexOf(hit.tick);
        const position = story.timeline.snapshots[index]?.robots[hit.robotId]?.position;
        if (!mine || position === undefined || position === "dock") continue;
        all += 1;
        if (inside(shotAt(plan, plan.times[index] ?? 0)!.frame, position)) shown += 1;
      }
    }
    expect(all).toBeGreaterThan(50);
    expect(shown / all).toBeGreaterThan(0.8);
  });

  it("gives a plan for a turn with no events at all", () => {
    const state = makeMatch();
    const plan = planCamera(buildTurnStory(state, [], "team-1"), AT_1X);
    expect(plan.shots.length).toBe(1);
    expect(inside(plan.shots[0]!.frame, { x: 1, y: 1 })).toBe(true);
  });
});

describe("the camera keeps hidden robots hidden", () => {
  it("builds every framing from places the player knows at that moment", () => {
    for (const { label, story } of turns) {
      const plan = planCamera(story, AT_1X);
      const own = [...story.roster.values()].filter((robot) => robot.own).map((robot) => robot.id);
      for (const shot of plan.shots) {
        const now = snapshotIndexAt(plan.times, shot.start);
        const snapshot = story.timeline.snapshots[now]!;
        const until = shot.start + 2.5;
        const known: TileCoord[] = [
          ...Object.values(snapshot.robots).flatMap((robot) =>
            robot.position === "dock" ? [] : [robot.position],
          ),
          ...snapshot.bombs.map((bomb) => bomb.at),
          // The player's own orders: where their robots will walk and aim.
          ...story.timeline.snapshots
            .slice(now, snapshotIndexAt(plan.times, until) + 1)
            .flatMap((later) =>
              own.flatMap((id) => {
                const position = later.robots[id]?.position;
                return position === undefined || position === "dock" ? [] : [position];
              }),
            ),
          ...story.shots
            .filter((fired) => own.includes(fired.shooterId))
            .map((fired) => fired.aimedAt),
          // Where an enemy has already been seen.
          ...story.contacts
            .filter(
              (contact) =>
                contact.kind === "spotted" && contact.tick <= (story.timeline.ticks[now] ?? 0),
            )
            .map((contact) => contact.at),
          // Shots already in the air or landed.
          ...story.shots
            .filter((fired) => fired.firedAt <= (story.timeline.ticks[now] ?? 0))
            .flatMap((fired) => [fired.aimedAt, fired.landedAt]),
          ...story.timeline.ticks
            .slice(0, now + 1)
            .flatMap((tick) =>
              (story.timeline.eventsByTick.get(tick) ?? []).flatMap((event) =>
                event.kind === "bomb-exploded" || event.kind === "self-destructed"
                  ? [event.at]
                  : [],
              ),
            ),
        ];
        const { width, height } = story.initialState.arena;
        if (shot.frame.halfX === width / 2 && shot.frame.halfZ === height / 2) continue;
        // Each side of the box is a known place plus the margin, or the closest framing.
        const { x, z, halfX, halfZ } = shot.frame;
        const reaches = (pick: (tile: TileCoord) => number, centre: number, half: number) =>
          [-1, 1].every((side) =>
            known.some(
              (tile) => Math.abs(pick(tile) + 0.5 - (centre + side * (half - 1.6))) < 0.01,
            ),
          );
        expect(
          halfX === 4 || reaches((tile) => tile.x, x, halfX),
          `${label} at ${shot.start}s: x`,
        ).toBe(true);
        expect(
          halfZ === 2.8 || reaches((tile) => tile.y, z, halfZ),
          `${label} at ${shot.start}s: z`,
        ).toBe(true);
        const middle = (pick: (tile: TileCoord) => number, centre: number) =>
          known.some((a) =>
            known.some((b) => Math.abs((pick(a) + pick(b)) / 2 + 0.5 - centre) < 0.01),
          );
        expect(
          middle((tile) => tile.x, x),
          `${label} at ${shot.start}s: centre x`,
        ).toBe(true);
        expect(
          middle((tile) => tile.y, z),
          `${label} at ${shot.start}s: centre z`,
        ).toBe(true);
      }
    }
  });

  it("looks the same up to the moment an enemy is spotted, wherever it was hiding", () => {
    const planWith = (at: TileCoord) => {
      const base = makeMatch({
        arena: makeOpenArena(48, 40),
        teamOneRobots: [makeRobot("me-r1", "team-1", "rifle", { x: 8, y: 10 })],
        teamTwoRobots: [],
      });
      const events: ParticipantResolutionEvent[] = [];
      for (let tick = 0; tick <= 1200; tick += 20)
        events.push({
          tick,
          seq: tick,
          kind: "command-start",
          robotId: "me-r1",
          commandIndex: 0,
        } as never);
      events.push({
        tick: 600,
        seq: 601,
        kind: "enemy-spotted",
        teamId: "team-1",
        enemyId: "foe-r1",
        at,
        contact: {
          id: "foe-r1",
          teamId: "team-2",
          teamColor: "blue",
          robotClass: "rifle",
          position: at,
          hp: 100,
          armor: 100,
          posture: "upright",
          scanHeading: "W",
          destroyed: false,
        },
      });
      events.sort((left, right) => left.tick - right.tick || left.seq - right.seq);
      const story = buildTurnStory(base, events, "team-1");
      return { plan: planCamera(story, AT_1X), spotted: timeOfTick(story, 600) };
    };
    const one = planWith({ x: 24, y: 10 });
    const other = planWith({ x: 8, y: 26 });
    const before = ({ plan, spotted }: typeof one) =>
      plan.shots.filter((shot) => shot.start < spotted).map((shot) => [shot.start, shot.frame]);
    expect(before(one)).toEqual(before(other));
    const after = shotAt(one.plan, one.spotted + 0.5)!;
    expect(inside(after.frame, { x: 24, y: 10 })).toBe(true);
  });
});

describe("camera distance", () => {
  it.each([
    [16 / 10, 0.78],
    [4 / 3, 0.78],
    [16 / 10, 0.95],
  ])("keeps all four corners in a %f picture from %f rad", (aspect, elevation) => {
    const fov = (38 * Math.PI) / 180;
    for (const frame of [
      { x: 0, z: 0, halfX: 4, halfZ: 2.8 },
      { x: 0, z: 0, halfX: 12, halfZ: 3 },
      { x: 0, z: 0, halfX: 4, halfZ: 11 },
    ]) {
      const distance = distanceForFrame(frame, { fov, aspect, elevation });
      let closest = 0;
      for (const [dx, dz] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const) {
        const [x, z] = [dx * frame.halfX, dz * frame.halfZ];
        const depth = distance - z * Math.cos(elevation);
        const right = x / (depth * Math.tan(fov / 2) * aspect);
        const up = (-z * Math.sin(elevation)) / (depth * Math.tan(fov / 2));
        expect(Math.abs(right)).toBeLessThanOrEqual(1 + 1e-9);
        expect(Math.abs(up)).toBeLessThanOrEqual(1 + 1e-9);
        closest = Math.max(closest, Math.abs(right), Math.abs(up));
      }
      // No further back than it has to be.
      expect(closest).toBeCloseTo(1, 5);
    }
  });
});

describe("framings near the arena's edge", () => {
  const arena = { width: 32, height: 24 };
  it("move inward, and still hold what they were made for", () => {
    const corner = keepOnBoard({ x: 0.5, z: 23.5, halfX: 4, halfZ: 2.8 }, arena);
    expect(corner.x).toBe(3);
    expect(corner.z).toBeCloseTo(22.2);
    expect(Math.abs(0.5 - corner.x)).toBeLessThan(4);
    expect(Math.abs(23.5 - corner.z)).toBeLessThan(2.8);
  });

  it("leave the middle of the board alone and centre a framing wider than it", () => {
    const middle = { x: 16, z: 12, halfX: 5, halfZ: 4 };
    expect(keepOnBoard(middle, arena)).toEqual(middle);
    expect(keepOnBoard({ x: 3, z: 3, halfX: 20, halfZ: 14 }, arena)).toMatchObject({
      x: 16,
      z: 12,
    });
  });
});
