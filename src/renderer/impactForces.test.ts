/** Hits must push robots away from what actually hit them. */

import { describe, expect, it } from "vitest";
import { makeMatch, makeRobot } from "../engine/__fixtures__/match";
import type { TileCoord } from "../engine/types";
import type { ParticipantDamageEvent, ParticipantResolutionEvent } from "../lib/net/protocol";
import { buildMovieTimeline } from "./animations";
import { buildImpactForces, impactStrength } from "./impactForces";

/** r1 shoots from the west at e1 and e2. */
const state = makeMatch({
  teamOneRobots: [makeRobot("r1", "team-1", "missile", { x: 1, y: 4 })],
  teamTwoRobots: [
    makeRobot("e1", "team-2", "rifle", { x: 5, y: 4 }),
    makeRobot("e2", "team-2", "rifle", { x: 5, y: 2 }),
  ],
});

type Event = ParticipantResolutionEvent;
const launch = (seq: number, tick: number, id: string, shotIndex: number): Event => ({
  tick,
  seq,
  kind: "projectile-launched",
  projectileId: id,
  shooterId: "r1",
  shotIndex,
  weapon: "missile-launcher",
  from: { x: 1, y: 4 },
  target: { x: 5, y: 3 },
});
const blast = (seq: number, tick: number, id: string, target: TileCoord): Event => ({
  tick,
  seq,
  kind: "projectile-impacted",
  projectileId: id,
  weapon: "missile-launcher",
  target,
  outcome: "blast",
});
const damage = (
  seq: number,
  tick: number,
  fields: Partial<ParticipantDamageEvent> = {},
): ParticipantDamageEvent => ({
  tick,
  seq,
  kind: "damaged",
  damageKind: "blast",
  targetId: "e1",
  damage: 20,
  sourceId: "r1",
  shotIndex: 0,
  ...fields,
});
/** The same event as the server sends it when the source is hidden from the viewer. */
const hiddenDamage = (
  seq: number,
  tick: number,
  damageKind: ParticipantDamageEvent["damageKind"],
): ParticipantDamageEvent => ({
  tick,
  seq,
  kind: "damaged",
  damageKind,
  targetId: "e1",
  damage: 20,
});
const forcesOf = (events: readonly Event[]) => buildImpactForces(buildMovieTimeline(state, events));

describe("impact direction", () => {
  it("pushes a direct hit away from the shooter", () => {
    const hit = damage(0, 5, { damageKind: "direct" });
    expect(forcesOf([hit]).byEvent.get(hit)?.away).toEqual({ x: 1, y: 0 });
  });

  it("pushes a blast victim away from the blast, not the shooter", () => {
    const south = damage(2, 30);
    const north = damage(3, 30, { targetId: "e2" });
    const forces = forcesOf([
      launch(0, 5, "p1", 0),
      blast(1, 30, "p1", { x: 5, y: 3 }),
      south,
      north,
    ]);
    expect(forces.byEvent.get(south)?.away).toEqual({ x: 0, y: 1 });
    expect(forces.byEvent.get(north)?.away).toEqual({ x: 0, y: -1 });
  });

  it("gives no direction when the shooter is hidden", () => {
    const hidden = hiddenDamage(0, 5, "direct");
    expect(forcesOf([hidden]).byEvent.get(hidden)?.away).toBeNull();
  });

  it("gives no direction to a blast on the robot's own tile", () => {
    const hit = damage(2, 30);
    const forces = forcesOf([launch(0, 5, "p1", 0), blast(1, 30, "p1", { x: 5, y: 4 }), hit]);
    expect(forces.byEvent.get(hit)?.away).toBeNull();
  });

  it("matches each of two blasts on one tick to its own shot", () => {
    const first = damage(4, 30, { shotIndex: 0 });
    const second = damage(5, 30, { shotIndex: 1 });
    const forces = forcesOf([
      launch(0, 5, "p1", 0),
      launch(1, 5, "p2", 1),
      blast(2, 30, "p1", { x: 5, y: 3 }),
      blast(3, 30, "p2", { x: 6, y: 4 }),
      first,
      second,
    ]);
    expect(forces.byEvent.get(first)?.away).toEqual({ x: 0, y: 1 });
    expect(forces.byEvent.get(second)?.away).toEqual({ x: -1, y: 0 });
  });

  it("pushes away from Time Bombs and Self Destructs", () => {
    const bombed = damage(1, 30);
    const bomb: Event = {
      tick: 30,
      seq: 0,
      kind: "bomb-exploded",
      bombId: "b1",
      ownerId: "r1",
      at: { x: 7, y: 4 },
    };
    expect(forcesOf([bomb, bombed]).byEvent.get(bombed)?.away).toEqual({ x: -1, y: 0 });
    const caught = damage(1, 30);
    const self: Event = {
      tick: 30,
      seq: 0,
      kind: "self-destructed",
      robotId: "r1",
      at: { x: 5, y: 6 },
    };
    expect(forcesOf([self, caught]).byEvent.get(caught)?.away).toEqual({ x: 0, y: -1 });
  });

  it("uses a visible blast for a hidden owner only when it is the one explanation", () => {
    const hidden = hiddenDamage(4, 30, "blast");
    const near = blast(1, 30, "p1", { x: 5, y: 3 });
    expect(forcesOf([near, hidden]).byEvent.get(hidden)?.away).toEqual({ x: 0, y: 1 });
    const other = blast(2, 30, "p2", { x: 6, y: 4 });
    expect(forcesOf([near, other, hidden]).byEvent.get(hidden)?.away).toBeNull();
    const far = blast(1, 30, "p1", { x: 0, y: 0 });
    expect(forcesOf([far, hidden]).byEvent.get(hidden)?.away).toBeNull();
  });
});

describe("killing blow", () => {
  it("is the last hit, even when the robot dies on a later tick", () => {
    const graze = damage(0, 5, { damageKind: "direct", damage: 5 });
    const fatal = damage(3, 30, { damage: 80 });
    const forces = forcesOf([
      graze,
      launch(1, 5, "p1", 0),
      blast(2, 30, "p1", { x: 5, y: 3 }),
      fatal,
      { tick: 35, seq: 4, kind: "destroyed", robotId: "e1" },
    ]);
    expect(forces.killingBlows.get("e1")).toEqual({ away: { x: 0, y: 1 }, strength: 1.8 });
    expect(forces.killingBlows.has("e2")).toBe(false);
  });
});

describe("impact strength", () => {
  it("keeps a typical hit at today's level and separates grazes from heavy blasts", () => {
    expect(impactStrength(20)).toBeCloseTo(0.9);
    expect(impactStrength(7)).toBeLessThan(0.6);
    expect(impactStrength(85)).toBeGreaterThan(impactStrength(40) * 1.4);
  });
});
