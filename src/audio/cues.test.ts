import { describe, expect, it } from "vitest";
import type { CanonicalTurnRecord } from "../../server/matches";
import { projectTurnResult } from "../../server/view";
import { makeMatch, makeRobot } from "../engine/__fixtures__/match";
import { resolveTurn } from "../engine/resolver.js";
import type { MatchState, ResolutionEvent, TurnOrders } from "../engine/types";
import { buildTurnStory } from "../lib/explain/turnStory";
import { deserializeMatchState, type ParticipantResolutionEvent } from "../lib/net/protocol";
import { createShowcaseMovie } from "../lib/replays/showcaseMovie";
import { buildMovieTimeline } from "../renderer/animations";
import { buildSoundCues, type SoundCue } from "./cues";

const match = (): MatchState =>
  makeMatch({
    teamOneRobots: [makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "E" })],
    teamTwoRobots: [makeRobot("b", "team-2", "missile", { x: 5, y: 1 }, { scanHeading: "W" })],
  });

const cuesOf = (
  state: MatchState,
  events: readonly ParticipantResolutionEvent[],
): readonly SoundCue[] =>
  [...buildSoundCues(buildMovieTimeline(state, events), state.arena).values()].flat();

const named = (cues: readonly SoundCue[]) => cues.map((cue) => cue.effect);

/** Numbers events in order, so each test can list only what matters. */
const sequence = (
  events: readonly (ParticipantResolutionEvent extends infer E
    ? E extends { readonly seq: number }
      ? Omit<E, "seq">
      : never
    : never)[],
): ParticipantResolutionEvent[] =>
  events.map((event, seq) => ({ ...event, seq }) as ParticipantResolutionEvent);

const shot = (tick: number, impactTick: number, outcome: "hit" | "miss" | "blast") =>
  [
    {
      tick,
      kind: "projectile-launched",
      projectileId: `p${tick}`,
      shooterId: "a",
      shotIndex: 0,
      weapon: "rifle",
      from: { x: 1, y: 1 },
      target: { x: 5, y: 1 },
    },
    {
      tick: impactTick,
      kind: "projectile-impacted",
      projectileId: `p${tick}`,
      weapon: "rifle",
      target: { x: 5, y: 1 },
      outcome,
    },
  ] as const;

describe("sound cues follow the movie's timing", () => {
  it("sounds a shot when it leaves and its hit when it lands", () => {
    const cues = cuesOf(
      match(),
      sequence([
        ...shot(60, 70, "hit"),
        {
          tick: 70,
          kind: "damaged",
          damageKind: "direct",
          sourceId: "a",
          shotIndex: 0,
          targetId: "b",
          damage: 12,
        },
      ]),
    );
    expect(cues).toMatchObject([
      { tick: 60, delay: 0, effect: "rifle-shot", at: { x: 1, y: 1 } },
      { tick: 70, delay: 0, effect: "armour-hit-light", at: { x: 5, y: 1 } },
    ]);
  });

  it("waits out the flight when old rules land a shot on the tick it was fired", () => {
    const cues = cuesOf(match(), sequence([...shot(60, 60, "miss")]));
    expect(named(cues)).toEqual(["rifle-shot", "miss-ground"]);
    // tracerFlightSeconds(4 tiles)
    expect(cues[1]?.delay).toBeCloseTo(0.132, 3);
  });

  it("lands a round on time even when the gun fires again on that tick", () => {
    const cues = cuesOf(
      match(),
      sequence([
        ...shot(60, 70, "hit"),
        ...shot(70, 80, "miss"),
        {
          tick: 70,
          kind: "damaged",
          damageKind: "direct",
          sourceId: "a",
          shotIndex: 0,
          targetId: "b",
          damage: 20,
        },
      ]),
    );
    expect(cues.find((cue) => cue.effect === "armour-hit-heavy")).toMatchObject({
      tick: 70,
      delay: 0,
    });
  });

  it("gives one trigger pull one sound, however many rounds it sends", () => {
    const [launch] = shot(60, 65, "miss");
    const cues = cuesOf(
      match(),
      sequence(
        [0, 1, 2].map((shotIndex) => ({
          ...launch,
          weapon: "burst-gun" as const,
          projectileId: `p${shotIndex}`,
          shotIndex,
        })),
      ),
    );
    expect(named(cues)).toEqual(["burst-shot"]);
  });

  it("flies a missile from its launcher to its target, then lands it", () => {
    const cues = cuesOf(
      match(),
      sequence(
        shot(60, 120, "blast").map((event) => ({ ...event, weapon: "missile-launcher" as const })),
      ),
    );
    expect(cues).toMatchObject([
      { tick: 60, effect: "missile-launch" },
      { tick: 60, effect: "missile-flight", at: { x: 1, y: 1 }, to: { x: 5, y: 1 } },
      { tick: 120, delay: 0, effect: "missile-impact", at: { x: 5, y: 1 } },
    ]);
    const flight = cues[1]!;
    expect(flight.delay + flight.seconds!).toBeCloseTo(1, 5);
  });

  it("hears chassis weight in the footsteps and stops them when the walk ends", () => {
    const steps = sequence([
      { tick: 30, kind: "move-step", robotId: "a", to: { x: 2, y: 1 } },
      { tick: 30, kind: "move-step", robotId: "b", to: { x: 4, y: 1 } },
    ]);
    const cues = cuesOf(match(), steps);
    expect(new Set(named(cues))).toEqual(new Set(["step-strider", "step-titan"]));
    for (const cue of cues) expect(cue.delay).toBeLessThanOrEqual(0.5);
  });

  it("does not double the strides of two tiles crossed in quick succession", () => {
    const cues = cuesOf(
      match(),
      sequence([
        { tick: 15, kind: "move-step", robotId: "a", to: { x: 2, y: 1 } },
        { tick: 25, kind: "move-step", robotId: "a", to: { x: 3, y: 1 } },
      ]),
    );
    expect(cues.filter((cue) => cue.tick === 15)).toHaveLength(1);
    expect(cues.filter((cue) => cue.tick === 25)).toHaveLength(2);
  });

  it("joins a turn through several headings into one motor sound", () => {
    const cues = cuesOf(
      match(),
      sequence([
        { tick: 5, kind: "scan-rotated", robotId: "a", heading: "SE" },
        { tick: 10, kind: "scan-rotated", robotId: "a", heading: "S" },
        { tick: 15, kind: "scan-rotated", robotId: "a", heading: "SW" },
        { tick: 200, kind: "scan-rotated", robotId: "a", heading: "S" },
      ]),
    );
    expect(cues.map((cue) => [cue.effect, cue.tick])).toEqual([
      ["servo-turn", 5],
      ["servo-turn", 200],
    ]);
    expect(cues[0]?.seconds).toBeGreaterThan(cues[1]?.seconds ?? 0);
  });

  it("joins two posture levels into one movement and tells down from up", () => {
    const cues = cuesOf(
      match(),
      sequence([
        { tick: 10, kind: "posture-changed", robotId: "a", posture: "ducking" },
        { tick: 20, kind: "posture-changed", robotId: "a", posture: "crouching" },
        { tick: 200, kind: "posture-changed", robotId: "a", posture: "upright" },
      ]),
    );
    expect(named(cues)).toEqual(["posture-down", "posture-up"]);
  });

  it("drops a deploying robot in and lands it with the picture", () => {
    const state = makeMatch({
      teamOneRobots: [makeRobot("a", "team-1", "rifle", "dock")],
    });
    const cues = cuesOf(
      state,
      sequence([{ tick: 0, kind: "deployed", robotId: "a", to: { x: 1, y: 1 } }]),
    );
    expect(cues).toMatchObject([
      { effect: "deploy-fall", delay: 0, seconds: 0.7 },
      { effect: "deploy-landing", delay: 0.7 },
    ]);
  });

  it("lets a self-destructing robot go up once, not twice", () => {
    const cues = cuesOf(
      match(),
      sequence([
        { tick: 30, kind: "self-destructed", robotId: "a", at: { x: 1, y: 1 } },
        { tick: 30, kind: "destroyed", robotId: "a" },
        { tick: 30, kind: "destroyed", robotId: "b" },
      ]),
    );
    expect(named(cues)).toEqual(["self-destruct", "robot-destroyed"]);
    expect(cues[1]?.at).toEqual({ x: 5, y: 1 });
  });

  it("covers a full four-team turn with sane, ordered cues", () => {
    const movie = createShowcaseMovie();
    const timeline = buildMovieTimeline(movie.initialState, movie.events);
    const cues = buildSoundCues(timeline, movie.initialState.arena);
    const all = [...cues.values()].flat();
    expect(all.length).toBeGreaterThan(200);
    for (const [tick, list] of cues) {
      expect(timeline.ticks).toContain(tick);
      const delays = list.map((cue) => cue.delay);
      expect(delays).toEqual([...delays].sort((a, b) => a - b));
      for (const cue of list) {
        expect(cue.gain).toBeGreaterThan(0);
        expect(cue.gain).toBeLessThanOrEqual(1);
        expect(cue.delay).toBeGreaterThanOrEqual(0);
        expect(cue.delay).toBeLessThan(1.5);
      }
    }
    expect(named(all).filter((effect) => effect === "robot-destroyed")).toHaveLength(11);
  });

  it("gives the same cues for the same movie", () => {
    const movie = createShowcaseMovie();
    const build = () =>
      buildSoundCues(
        buildMovieTimeline(movie.initialState, movie.events),
        movie.initialState.arena,
      );
    expect([...build()]).toEqual([...build()]);
  });
});

describe("sound gives nothing away", () => {
  const record = (
    initialState: MatchState,
    events: readonly ResolutionEvent[],
  ): CanonicalTurnRecord => ({
    turnNumber: 1,
    seed: "s",
    resolutionNonce: "n",
    orders: { turnNumber: 1, timelines: [] },
    participantOrders: {},
    initialState,
    events,
    eventDigest: "unused",
    nextStateDigest: "unused",
  });

  /** What one player hears: the server's message, then the story the movie shows them. */
  const heardBy = (turn: CanonicalTurnRecord, playerId: string): readonly SoundCue[] => {
    const sent = projectTurnResult(turn, playerId);
    const { timeline, initialState } = buildTurnStory(
      deserializeMatchState(sent.initialState),
      sent.events,
      playerId,
    );
    return [...buildSoundCues(timeline, initialState.arena).values()].flat();
  };

  const resolved = (state: MatchState, orders: TurnOrders): CanonicalTurnRecord => {
    const result = resolveTurn({ state, seed: "sound", orders });
    if (result.outcome !== "resolved") throw new Error(result.message);
    return record(state, result.events);
  };

  it("never lets an opponent hear a Time Bomb being armed, even in plain sight", () => {
    const base = makeMatch({
      teamOneRobots: [
        {
          ...makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "E" }),
          timeBombs: 1,
        },
      ],
      teamTwoRobots: [makeRobot("b", "team-2", "rifle", { x: 4, y: 1 }, { scanHeading: "W" })],
    });
    const state = {
      ...base,
      config: {
        ...base.config,
        rulesRevision: 3 as const,
        zapArmed: true as const,
        showEnemyPositions: true as const,
      },
    };
    const turn = resolved(state, {
      turnNumber: 1,
      timelines: [{ robotId: "a", segments: [{ kind: "place-bomb", fuseSeconds: 30 }] }],
    });
    // The opponent can see the robot, so this is not simply out of view.
    expect(
      projectTurnResult(turn, "team-2").initialState.teams.flatMap((team) => team.robots),
    ).toHaveLength(2);
    expect(named(heardBy(turn, "team-1"))).toContain("bomb-arm");
    expect(heardBy(turn, "team-2")).toEqual([]);
  });

  it("makes a hit on an unseen robot sound exactly like a miss", () => {
    const state = makeMatch({
      teamOneRobots: [makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "N" })],
      teamTwoRobots: [makeRobot("b", "team-2", "rifle", "dock")],
    });
    const heard = (outcome: "hit" | "miss") =>
      heardBy(
        record(state, [
          ...shot(60, 70, outcome).map((event, seq) => ({ ...event, seq })),
          ...(outcome === "hit"
            ? [
                {
                  tick: 70,
                  seq: 2,
                  kind: "damaged" as const,
                  damageKind: "direct" as const,
                  sourceId: "a",
                  shotIndex: 0,
                  targetId: "b",
                  damage: 20,
                  score: 90,
                },
              ]
            : []),
        ]),
        "team-1",
      );
    expect(named(heard("miss"))).toEqual(["rifle-shot", "miss-ground"]);
    expect(heard("hit")).toEqual(heard("miss"));
  });

  it("does not tell where a shot stopped when an unseen robot was in its way", () => {
    const state = makeMatch({
      teamOneRobots: [makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "W" })],
      teamTwoRobots: [makeRobot("b", "team-2", "rifle", { x: 3, y: 1 }, { scanHeading: "N" })],
    });
    const sent = projectTurnResult(record(state, []), "team-1");
    expect(sent.initialState.teams.flatMap((team) => team.robots)).toHaveLength(1);
    const heard = (stoppedAt: number, outcome: "hit" | "miss") => {
      const [launch, impact] = shot(60, 70, outcome);
      return heardBy(
        record(state, [
          { ...launch, seq: 0 },
          { ...impact, seq: 1, target: { x: stoppedAt, y: 1 } },
        ]),
        "team-1",
      );
    };
    expect(heard(5, "miss").map((cue) => cue.at.x)).toEqual([1, 5]);
    expect(heard(3, "hit")).toEqual(heard(5, "miss"));
  });

  it("does not name the weapon or place of an unseen shooter", () => {
    const state = makeMatch({
      teamOneRobots: [makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "N" })],
      teamTwoRobots: [makeRobot("b", "team-2", "auto", { x: 6, y: 6 }, { scanHeading: "N" })],
    });
    const [launch, impact] = shot(60, 70, "hit");
    const from = (x: number, weapon: "auto-rifle" | "rifle") =>
      heardBy(
        record(state, [
          { ...launch, seq: 0, shooterId: "b", weapon, from: { x, y: 6 }, target: { x: 1, y: 1 } },
          { ...impact, seq: 1, weapon, target: { x: 1, y: 1 } },
          {
            tick: 70,
            seq: 2,
            kind: "damaged",
            damageKind: "direct",
            sourceId: "b",
            shotIndex: 0,
            targetId: "a",
            damage: 9,
            score: 50,
          },
        ]),
        "team-1",
      );
    expect(named(from(6, "auto-rifle"))).toEqual(["armour-hit-light"]);
    expect(from(2, "rifle")).toEqual(from(6, "auto-rifle"));
  });

  it("stays the same when a hidden enemy moves somewhere else", () => {
    const heard = (x: number) => {
      const state = makeMatch({
        teamOneRobots: [makeRobot("a", "team-1", "rifle", { x: 1, y: 1 }, { scanHeading: "N" })],
        teamTwoRobots: [makeRobot("b", "team-2", "missile", { x: 6, y: 6 }, { scanHeading: "S" })],
      });
      return heardBy(
        record(state, [
          { tick: 20, seq: 0, kind: "move-step", robotId: "a", to: { x: 2, y: 1 } },
          { tick: 30, seq: 1, kind: "move-step", robotId: "b", to: { x, y: 6 } },
          { tick: 40, seq: 2, kind: "posture-changed", robotId: "b", posture: "ducking" },
          { tick: 50, seq: 3, kind: "scan-rotated", robotId: "b", heading: "W" },
        ]),
        "team-1",
      );
    };
    expect(new Set(named(heard(5)))).toEqual(new Set(["step-strider"]));
    expect(heard(7)).toEqual(heard(5));
  });

  it("only sounds events it is told about: each kind that stays silent is listed", () => {
    const silent = [
      { tick: 1, kind: "turn-start", turnNumber: 1 },
      { tick: 1, kind: "command-start", robotId: "b", commandIndex: 0, commandKind: "place-bomb" },
      {
        tick: 1,
        kind: "command-start",
        robotId: "b",
        commandIndex: 1,
        commandKind: "self-destruct",
      },
      { tick: 2, kind: "enemy-spotted", teamId: "team-1", enemyId: "b", at: { x: 5, y: 1 } },
      { tick: 3, kind: "scan-target-acquired", shooterId: "b", targetId: "a", distance: 4 },
      {
        tick: 4,
        kind: "fired",
        shooterId: "b",
        commandIndex: 0,
        weapon: "rifle",
        target: { x: 1, y: 1 },
        fireMode: "scan",
      },
      {
        tick: 5,
        kind: "shot-missed",
        shooterId: "b",
        shotIndex: 0,
        target: { x: 1, y: 1 },
        reason: "hit-roll",
      },
      { tick: 6, kind: "last-known-marker", teamId: "team-1", enemyId: "b", at: { x: 5, y: 1 } },
      { tick: 7, kind: "enemy-lost", teamId: "team-1", enemyId: "b", lastSeenAt: { x: 5, y: 1 } },
      { tick: 8, kind: "command-aborted", robotId: "b", commandIndex: 0, reason: "destroyed" },
      { tick: 9, kind: "turn-end", turnNumber: 1 },
    ] as const;
    expect(cuesOf(match(), sequence([...silent]))).toEqual([]);
  });
});
