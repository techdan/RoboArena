/** Playing a turn on without absent teams (docs/spec.md §2, "Playing on"). */

import { describe, expect, it } from "vitest";
import { makeFfaMatch, makeOpenArena, makeRobot } from "../src/engine/__fixtures__/match";
import { verifyReplay } from "../src/engine/replay";
import type { MatchState, TurnOrders } from "../src/engine/types";
import { startRoom } from "./__fixtures__/rooms";
import {
  acknowledgeTurn,
  agreeToPlayOn,
  canonicalReplay,
  closePlayOnVote,
  createAuthoritativeMatch,
  emptyOrders,
  holdStillOrders,
  lockParticipantOrders,
  participantStatus,
  playOnTerms,
  proposePlayOn,
  resignParticipant,
  resolvePendingTurn,
  submitParticipantOrders,
  type AuthoritativeMatchRecord,
} from "./matches";
import { RoomService } from "./rooms";
import { RoomStorage } from "./storage";
import { participantMatchSnapshot } from "./view";

const CORNERS = [
  { x: 1, y: 1 },
  { x: 6, y: 1 },
  { x: 6, y: 6 },
  { x: 1, y: 6 },
] as const;

const fieldState = (count: number): MatchState =>
  makeFfaMatch(
    ["a", "b", "c", "d"].slice(0, count).map((id, index) => ({
      id,
      robots: [makeRobot(`${id}1`, id, "rifle", CORNERS[index]!)],
    })),
  );

const newMatch = (count: number, state = fieldState(count)) =>
  createAuthoritativeMatch(
    state,
    state.teams.map((team) => team.id),
  );

const lock = (match: AuthoritativeMatchRecord, ...ids: string[]) => {
  for (const id of ids)
    lockParticipantOrders(match, id, emptyOrders(match.state.turnNumber), "seed", "nonce");
};

const propose = (match: AuthoritativeMatchRecord, by: string, absent: string[], voteId = "v1") =>
  proposePlayOn(
    match,
    by,
    { turnNumber: match.state.turnNumber, absentPlayerIds: absent, voteId },
    "seed",
    "nonce",
  );

const viewOf = (match: AuthoritativeMatchRecord, playerId: string) =>
  participantMatchSnapshot({
    requestId: "r",
    roomCode: "ABC234",
    matchId: "m",
    playerId,
    match,
  });

describe("playing on without an absent team", () => {
  it("resolves only once every other team still playing has agreed", () => {
    const match = newMatch(4);
    lock(match, "a", "b", "c");
    propose(match, "a", ["d"]);
    expect(match.phase).toBe("planning");
    agreeToPlayOn(match, "b", "v1", "seed", "nonce");
    expect(match.phase).toBe("planning");
    expect(viewOf(match, "c").playOn).toEqual({
      status: "open",
      voteId: "v1",
      proposedBy: "a",
      absentPlayerIds: ["d"],
      voterIds: ["a", "b", "c"],
      agreedPlayerIds: ["a", "b"],
    });
    agreeToPlayOn(match, "c", "v1", "seed", "nonce");
    expect(match.phase).toBe("resolving");
    expect(resolvePendingTurn(match)).toBe(true);
    expect(match.turns[0]).toMatchObject({ turnNumber: 1, absentPlayerIds: ["d"] });
    expect(match.playOnVote).toBeUndefined();
    expect(verifyReplay(canonicalReplay(match))).toEqual({ ok: true });
  });

  it("is never offered in a two-player match", () => {
    const match = newMatch(2);
    lock(match, "a");
    expect(playOnTerms(match)).toBeUndefined();
    expect(viewOf(match, "a").playOn).toBeUndefined();
    expect(() => propose(match, "a", ["b"])).toThrow(/not available/);
  });

  it("never lets one player skip the rest alone", () => {
    // Three teams, one locked: the other two are both unlocked.
    const early = newMatch(3);
    lock(early, "a");
    expect(viewOf(early, "a").playOn).toBeUndefined();
    expect(() => propose(early, "a", ["b", "c"])).toThrow(/not available/);
    // A larger match that is down to two teams behaves like a two-player one.
    const late = newMatch(3);
    resignParticipant(late, "c", "s", "n");
    lock(late, "a");
    expect(playOnTerms(late)).toBeUndefined();
  });

  it("is open only to teams that have locked", () => {
    const match = newMatch(3);
    lock(match, "a", "b");
    expect(viewOf(match, "a").playOn).toMatchObject({ status: "available", voterIds: ["a", "b"] });
    expect(viewOf(match, "c").playOn).toBeUndefined();
    expect(() => propose(match, "c", ["c"])).toThrow(/not available/);
    propose(match, "a", ["c"]);
    expect(() => agreeToPlayOn(match, "c", "v1", "s", "n")).toThrow(/not available/);
    // The absent team is told about the proposal, so locking in time is possible.
    expect(viewOf(match, "c").playOn).toMatchObject({ status: "open", absentPlayerIds: ["c"] });
  });

  it("ends when a named team locks before the last agreement", () => {
    const match = newMatch(4);
    lock(match, "a", "b");
    propose(match, "a", ["c", "d"]);
    lock(match, "d");
    expect(match.phase).toBe("planning");
    expect(match.playOnVote).toBeUndefined();
    expect(() => agreeToPlayOn(match, "b", "v1", "s", "n")).toThrow(/no longer open/);
    // The next proposal needs the team that just locked as well.
    propose(match, "b", ["c"], "v2");
    agreeToPlayOn(match, "a", "v2", "s", "n");
    expect(match.phase).toBe("planning");
    agreeToPlayOn(match, "d", "v2", "s", "n");
    expect(match.phase).toBe("resolving");
  });

  it("resolves normally when the last absent team locks", () => {
    const match = newMatch(3);
    lock(match, "a", "b");
    propose(match, "a", ["c"]);
    lock(match, "c");
    expect(resolvePendingTurn(match)).toBe(true);
    expect(match.turns[0]).not.toHaveProperty("absentPlayerIds");
  });

  it("rejects a proposal naming teams the player was not shown", () => {
    const match = newMatch(4);
    lock(match, "a", "b", "c");
    expect(() => propose(match, "a", ["c", "d"])).toThrow(/no longer fits/);
    expect(match.playOnVote).toBeUndefined();
  });

  it("treats two identical proposals as one agreement", () => {
    const match = newMatch(3);
    lock(match, "a", "b");
    propose(match, "a", ["c"], "first");
    propose(match, "b", ["c"], "second");
    expect(match.phase).toBe("resolving");
  });

  it("lets a voter keep the turn open and forgets agreements after a resignation", () => {
    const match = newMatch(4);
    lock(match, "a", "b", "c");
    propose(match, "a", ["d"]);
    closePlayOnVote(match, "b", "v1");
    expect(match.playOnVote).toBeUndefined();
    closePlayOnVote(match, "b", "v1");
    propose(match, "a", ["d"], "v2");
    agreeToPlayOn(match, "b", "v2", "s", "n");
    resignParticipant(match, "c", "s", "n");
    expect(match.phase).toBe("planning");
    expect(match.playOnVote).toBeUndefined();
  });

  it("holds the absent team still and leaves its unlocked draft out", () => {
    const match = newMatch(3);
    const draft: TurnOrders = {
      turnNumber: 1,
      timelines: [
        { robotId: "c1", segments: [{ kind: "set-posture", posture: "ducking" } as const] },
      ],
    };
    submitParticipantOrders(match, "c", draft);
    lock(match, "a", "b");
    propose(match, "a", ["c"]);
    agreeToPlayOn(match, "b", "v1", "seed", "nonce");
    resolvePendingTurn(match);
    const robot = match.state.teams[2]!.robots[0]!;
    expect(robot).toMatchObject({ posture: "upright", position: CORNERS[2] });
    expect(match.turns[0]!.participantOrders["c"]).toEqual(emptyOrders(1));
    expect(verifyReplay(canonicalReplay(match))).toEqual({ ok: true });
  });

  it("places robots that never deployed on free home tiles", () => {
    const arena = makeOpenArena(8, 8);
    const state = makeFfaMatch(
      [
        { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 1, y: 1 })] },
        // Team b stands on one of the two tiles in c's south-east corner.
        { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 7, y: 7 })] },
        {
          id: "c",
          robots: [
            makeRobot("c1", "c", "rifle", "dock"),
            makeRobot("c2", "c", "burst", "dock", { hp: 0 }),
          ],
        },
      ],
      { arena },
    );
    const match = newMatch(3, state);
    expect(holdStillOrders(match, "c")).toEqual({
      turnNumber: 1,
      timelines: [{ robotId: "c1", segments: [{ kind: "deploy", to: { x: 6, y: 7 } }] }],
    });
    lock(match, "a", "b");
    propose(match, "b", ["c"]);
    agreeToPlayOn(match, "a", "v1", "seed", "nonce");
    resolvePendingTurn(match);
    expect(match.state.teams[2]!.robots[0]!.position).toEqual({ x: 6, y: 7 });
    expect(verifyReplay(canonicalReplay(match))).toEqual({ ok: true });
  });

  it("still places every robot when the corner has fewer free tiles than robots", () => {
    const state = makeFfaMatch([
      { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 4, y: 4 })] },
      { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 5, y: 4 })] },
      {
        id: "c",
        robots: ["c1", "c2", "c3"].map((id) => makeRobot(id, "c", "rifle", "dock")),
      },
    ]);
    expect(holdStillOrders(newMatch(3, state), "c").timelines).toHaveLength(3);
  });

  it("tells the returning player what happened, then lets them plan the next turn", () => {
    const state = makeFfaMatch([
      { id: "a", robots: [makeRobot("a1", "a", "rifle", { x: 1, y: 1 })] },
      { id: "b", robots: [makeRobot("b1", "b", "rifle", { x: 6, y: 1 })] },
      { id: "c", robots: [makeRobot("c1", "c", "rifle", "dock")] },
    ]);
    const match = newMatch(3, state);
    for (const turn of [1, 2]) {
      lock(match, "a", "b");
      propose(match, "a", ["c"], `v${turn}`);
      agreeToPlayOn(match, "b", `v${turn}`, "seed", "nonce");
      resolvePendingTurn(match);
      acknowledgeTurn(match, "a", turn);
      acknowledgeTurn(match, "b", turn);
    }
    const back = viewOf(match, "c");
    expect(back.status).toBe("turn-ready");
    expect(back.unseenTurnNumbers).toEqual([1, 2]);
    expect(back.unseenTurns.map((turn) => [turn.turnNumber, turn.absentTeamIds])).toEqual([
      [1, ["c"]],
    ]);
    expect(back.playedWithoutYou).toEqual([
      { turnNumber: 1, placedRobots: 1, lostRobots: 0 },
      { turnNumber: 2, placedRobots: 0, lostRobots: 0 },
    ]);
    // Acknowledging the latest turn skips the ones before it.
    acknowledgeTurn(match, "c", 2);
    expect(participantStatus(match, "c")).toBe("planning");
    expect(viewOf(match, "c").playedWithoutYou).toBeUndefined();
    lock(match, "c");
    expect(match.lockedPlayerIds).toEqual(["c"]);
  });

  it("survives a restart between the proposal and the last agreement", async () => {
    const path = `test-results/play-on-${crypto.randomUUID()}.sqlite`;
    const first = new RoomStorage(path);
    const { code, players, matchId } = await startRoom(new RoomService(first), 3);
    const [a, b, c] = players as [(typeof players)[0], (typeof players)[0], (typeof players)[0]];
    const service = new RoomService(first);
    for (const player of [a, b])
      await service.lockOrders(code, player.token, matchId, emptyOrders(1), "lock");
    const proposed = await service.proposePlayOn(
      code,
      a.token,
      matchId,
      { turnNumber: 1, absentPlayerIds: [c.id] },
      "propose",
    );
    if (proposed.playOn?.status !== "open") throw new Error("Expected an open proposal.");
    first.close();

    const second = new RoomStorage(path);
    const restarted = new RoomService(second);
    await expect(
      restarted.agreePlayOn(code, b.token, matchId, proposed.playOn.voteId, "agree"),
    ).resolves.toMatchObject({ status: "turn-ready" });
    const match = second.loadRoom(code)!.match!;
    expect(verifyReplay(canonicalReplay(match))).toEqual({ ok: true });
    // Every robot of the team that never deployed now stands in its corner.
    const absent = match.state.teams.find((team) => team.id === c.id)!;
    const home = match.state.arena.homeAreas[absent.homeSlot]!.tiles;
    const placed = absent.robots.map((robot) => robot.position);
    expect(
      placed.every((at) => at !== "dock" && home.some((t) => t.x === at.x && t.y === at.y)),
    ).toBe(true);
    expect(new Set(placed.map((at) => JSON.stringify(at))).size).toBe(absent.robots.length);
    // A late lock for the turn that was played is refused, not applied to the next one.
    await expect(
      restarted.lockOrders(code, c.token, matchId, emptyOrders(1), "late"),
    ).rejects.toMatchObject({ code: "STALE_TURN" });
    second.close();
  });
});
