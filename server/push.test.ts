/** One open connection per page: what the server sends without being asked. */

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { MatchSnapshotMessage, RoomSnapshotMessage } from "../src/lib/net/protocol";
import { createTestConnections, type TestSocket } from "./__fixtures__/connections";
import { seatPlayers, startRoom, type SeatedPlayer } from "./__fixtures__/rooms";
import { emptyOrders } from "./matches";
import { RoomService } from "./rooms";
import { SqlRoomStorage } from "./sqlStorage";
import { nodeSqlExecutor, RoomStorage } from "./storage";

const setup = () => {
  const storage = new RoomStorage(":memory:");
  const service = new RoomService(storage);
  return { storage, service, net: createTestConnections(service, storage) };
};

const matches = (socket: TestSocket): MatchSnapshotMessage[] =>
  socket.take().flatMap((message) => (message.kind === "MatchSnapshot" ? [message] : []));

const openMatch = async (count: number) => {
  const { service, storage, net } = setup();
  const room = await startRoom(service, count);
  const seats = await Promise.all(
    room.players.map(async (player) => {
      const socket = net.connect();
      await net.request(socket, { kind: "GetMatchState", code: room.code, token: player.token });
      return { ...player, socket };
    }),
  );
  for (const { socket } of seats) socket.take();
  const lock = (seat: SeatedPlayer & { socket: TestSocket }, turnNumber: number) =>
    net.request(seat.socket, {
      kind: "LockOrders",
      code: room.code,
      token: seat.token,
      matchId: room.matchId,
      orders: emptyOrders(turnNumber),
    });
  return { service, storage, net, ...room, seats, lock };
};

describe("match updates on an open connection", () => {
  it("tells every screen about a lock, a new turn and the end of the match", async () => {
    const { net, seats, lock, code, matchId } = await openMatch(2);
    const [a, b] = seats as [(typeof seats)[0], (typeof seats)[0]];
    await lock(a, 1);
    expect(matches(b.socket).at(-1)).toMatchObject({
      requestId: "broadcast",
      status: "planning",
      lockedPlayerIds: [a.id],
    });
    await lock(b, 1);
    expect(matches(a.socket).at(-1)).toMatchObject({
      status: "turn-ready",
      unseenTurnNumbers: [1],
    });
    await net.request(b.socket, { kind: "ResignMatch", code, token: b.token, matchId });
    // The survivor still has a movie to watch, then the results.
    expect(matches(a.socket).at(-1)).toMatchObject({ status: "turn-ready" });
    await net.request(a.socket, {
      kind: "TurnResultAcknowledged",
      code,
      token: a.token,
      matchId,
      turnNumber: 1,
    });
    expect(matches(a.socket).at(-1)).toMatchObject({ status: "finished", outcome: "won" });
  });

  it("sends a movie once per connection, and again on request or reconnect", async () => {
    const { net, seats, lock, code, matchId } = await openMatch(2);
    const [a, b] = seats as [(typeof seats)[0], (typeof seats)[0]];
    await lock(a, 1);
    a.socket.take();
    await lock(b, 1);
    expect(matches(a.socket).flatMap((snapshot) => snapshot.unseenTurns)).toHaveLength(1);

    // Someone else's change repeats the news, not the movie.
    await net.request(b.socket, {
      kind: "TurnResultAcknowledged",
      code,
      token: b.token,
      matchId,
      turnNumber: 1,
    });
    const [update] = matches(a.socket).slice(-1);
    expect(update).toMatchObject({ unseenTurns: [], unseenTurnNumbers: [1] });

    const asked = await net.request(a.socket, { kind: "GetMatchState", code, token: a.token });
    expect(asked).toMatchObject({ unseenTurns: [{ turnNumber: 1 }] });
    const movie = await net.request(a.socket, {
      kind: "GetTurnMovie",
      code,
      token: a.token,
      matchId,
      turnNumber: 1,
    });
    expect(movie).toMatchObject({ kind: "TurnMovie", turn: { turnNumber: 1 } });

    const reopened = net.connect();
    await net.request(reopened, { kind: "ResumeRoom", code, token: a.token });
    await net.request(b.socket, {
      kind: "SubmitOrders",
      code,
      token: b.token,
      matchId,
      orders: emptyOrders(2),
    });
    expect(matches(reopened)[0]).toMatchObject({ unseenTurns: [{ turnNumber: 1 }] });
  });

  it("keeps a movie bookmark private", async () => {
    const { net, seats, lock, code, matchId } = await openMatch(2);
    const [a, b] = seats as [(typeof seats)[0], (typeof seats)[0]];
    await lock(a, 1);
    await lock(b, 1);
    b.socket.take();
    await net.request(a.socket, {
      kind: "SetPlaybackPosition",
      code,
      token: a.token,
      matchId,
      turnNumber: 1,
      tick: 30,
    });
    expect(b.socket.take()).toEqual([]);
  });

  it("does not look like a conflicting edit when another team locks", async () => {
    const { net, seats, lock, code } = await openMatch(3);
    const [a, b, c] = seats as [(typeof seats)[0], (typeof seats)[0], (typeof seats)[0]];
    const before = await net.request(c.socket, { kind: "GetMatchState", code, token: c.token });
    await lock(a, 1);
    await lock(b, 1);
    const after = matches(c.socket).at(-1)!;
    expect(after.lockedPlayerIds).toEqual([a.id, b.id]);
    expect(after.revision).toBe((before as MatchSnapshotMessage).revision);
  });

  it("answers a keepalive without spending the message allowance", async () => {
    const { net } = setup();
    const socket = net.connect();
    for (let count = 0; count < 100; count += 1) await net.raw(socket, "ping");
    expect(new Set(socket.raw)).toEqual(new Set(["pong"]));
    expect(socket.state.messageTimes).toEqual([]);
  });
});

describe("lobby updates on an open connection", () => {
  const openLobby = async (count: number) => {
    const { service, storage, net } = setup();
    const { code, players } = await seatPlayers(service, count);
    const seats = await Promise.all(
      players.map(async (player) => {
        const socket = net.connect();
        await net.request(socket, { kind: "ResumeRoom", code, token: player.token });
        return { ...player, socket };
      }),
    );
    for (const { socket } of seats) socket.take();
    return { service, storage, net, code, seats };
  };
  const rooms = (socket: TestSocket): RoomSnapshotMessage[] =>
    socket.take().flatMap((message) => (message.kind === "RoomSnapshot" ? [message] : []));

  it("tells a removed player why, then stops sending them the room", async () => {
    const { net, code, seats } = await openLobby(3);
    const [host, second, third] = seats as [
      (typeof seats)[0],
      (typeof seats)[0],
      (typeof seats)[0],
    ];
    await net.request(host.socket, {
      kind: "RemovePlayer",
      code,
      token: host.token,
      playerId: third.id,
    });
    expect(third.socket.take()).toMatchObject([{ kind: "ProtocolError", code: "SEAT_REMOVED" }]);
    expect(rooms(second.socket).at(-1)!.room.players).toHaveLength(2);
    await net.request(second.socket, { kind: "SetReady", code, token: second.token, ready: true });
    expect(third.socket.take()).toEqual([]);
  });

  it("answers a retried departure, and tells the others who hosts now", async () => {
    const { net, code, seats } = await openLobby(2);
    const [host, second] = seats as [(typeof seats)[0], (typeof seats)[0]];
    const leave = { kind: "LeaveRoom", code, token: host.token } as const;
    expect(await net.request(host.socket, leave, "leave")).toMatchObject({
      kind: "RoomLeft",
      code,
    });
    expect(await net.request(host.socket, leave, "leave")).toMatchObject({
      kind: "RoomLeft",
      code,
    });
    expect(rooms(second.socket).at(-1)!.room).toMatchObject({ hostPlayerId: second.id });
    expect(
      await net.request(
        second.socket,
        { kind: "LeaveRoom", code, token: second.token },
        "last-leave",
      ),
    ).toMatchObject({ kind: "RoomLeft" });
  });

  it("tells the device that made a seat code when it is used, and nobody else", async () => {
    const { net, code, seats } = await openLobby(2);
    const [host, second] = seats as [(typeof seats)[0], (typeof seats)[0]];
    const issued = await net.request(host.socket, {
      kind: "CreateSeatCode",
      code,
      token: host.token,
    });
    if (issued.kind !== "SeatCode") throw new Error("Expected a seat code.");
    for (const socket of [host.socket, second.socket]) socket.take();
    const codesSeenBy = (socket: TestSocket) =>
      socket.take().filter((message) => message.kind === "SeatCode");

    const tablet = net.connect();
    await net.request(tablet, { kind: "RedeemSeatCode", code, seatCode: "WRNGCDE2" });
    expect(codesSeenBy(host.socket)).toEqual([]);

    const redeem = { kind: "RedeemSeatCode", code, seatCode: issued.seatCode } as const;
    await net.request(tablet, redeem, "redeem");
    // Only fields that pages opened before this existed accept, under an id they ignore.
    expect(codesSeenBy(host.socket)).toEqual([
      {
        version: 1,
        requestId: "broadcast",
        kind: "SeatCode",
        seatCode: issued.seatCode,
        validForSeconds: issued.validForSeconds,
        devices: 2,
      },
    ]);
    expect(codesSeenBy(second.socket)).toEqual([]);
    expect(codesSeenBy(tablet)).toEqual([]);

    // A lost answer that is asked for again is not a second device.
    await net.request(tablet, redeem, "redeem");
    expect(codesSeenBy(host.socket)).toEqual([]);
  });

  it("signs out only the other devices of the same seat", async () => {
    const { service, net, code, seats } = await openLobby(2);
    const [host, second] = seats as [(typeof seats)[0], (typeof seats)[0]];
    const { seatCode } = await service.createSeatCode(code, host.token);
    const tablet = net.connect();
    // Spaces and case as a person would type it.
    const typed = `${seatCode.slice(0, 4)} ${seatCode.slice(4)}`.toLowerCase();
    const redeem = { kind: "RedeemSeatCode", code, seatCode: typed } as const;
    const opened = await net.request(tablet, redeem, "redeem");
    expect(opened).toMatchObject({ kind: "RoomSnapshot", selfPlayerId: host.id });
    // A lost answer is retried with the same request and yields the same seat token.
    const retried = await net.request(tablet, redeem, "redeem");
    expect((retried as RoomSnapshotMessage).participantToken).toBe(
      (opened as RoomSnapshotMessage).participantToken,
    );
    for (const socket of [host.socket, tablet, second.socket]) socket.take();
    await net.request(host.socket, { kind: "SignOutOtherDevices", code, token: host.token });
    expect(tablet.take()).toMatchObject([{ kind: "ProtocolError", code: "SIGNED_OUT" }]);
    expect(
      rooms(second.socket)
        .at(-1)!
        .room.players.every((player) => player.connected),
    ).toBe(true);
  });

  it("keeps a seat connected until its last device goes, however often a close is reported", async () => {
    const { service, net, code, seats } = await openLobby(2);
    const [host, second] = seats as [(typeof seats)[0], (typeof seats)[0]];
    const { seatCode } = await service.createSeatCode(code, host.token);
    const tablet = net.connect();
    await net.request(tablet, { kind: "RedeemSeatCode", code, seatCode });
    second.socket.take();
    net.reportClosed(tablet);
    net.reportClosed(tablet);
    const seen = () => rooms(second.socket).at(-1)!.room.players[0]!.connected;
    expect(seen()).toBe(true);
    net.close(host.socket);
    expect(seen()).toBe(false);
  });

  it("writes no seat code and no token anywhere in the database", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const service = new RoomService(storage);
    const net = createTestConnections(service, storage);
    const { code, players } = await seatPlayers(service, 1);
    const issued = await net.request(net.connect(), {
      kind: "CreateSeatCode",
      code,
      token: players[0]!.token,
    });
    if (issued.kind !== "SeatCode") throw new Error("Expected a seat code.");
    const opened = await net.request(net.connect(), {
      kind: "RedeemSeatCode",
      code,
      seatCode: issued.seatCode,
    });
    const token = (opened as RoomSnapshotMessage).participantToken;
    expect(token).toBeDefined();
    const stored = JSON.stringify(
      ["rooms", "request_results", "service_metadata"].map((table) =>
        database.prepare(`SELECT * FROM ${table}`).all(),
      ),
    );
    expect(stored).toContain("RoomSnapshot");
    for (const secret of [issued.seatCode, token, players[0]!.token])
      expect(stored).not.toContain(secret);
  });
});
