/**
 * The deployed room service, run in workerd: the real `worker/index.ts`, its
 * SQLite Durable Object and hibernatable WebSockets. `npm run test:worker`.
 *
 * Named `.spec.ts` so the Node unit run (`*.test.ts`) does not pick it up.
 */
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { TurnOrders } from "../../src/engine/types.js";
import {
  PROTOCOL_VERSION,
  parseServerMessage,
  type ClientMessage,
  type MatchSnapshotMessage,
  type RoomSnapshotMessage,
  type ServerMessage,
} from "../../src/lib/net/protocol.js";
import { HOME_CORNER_LABELS } from "../../src/lib/setup/validate.js";

type Outgoing = ClientMessage extends infer Message
  ? Message extends ClientMessage
    ? Omit<Message, "version">
    : never
  : never;

/** Generous for a loaded machine, and well inside the test's own timeout. */
const REPLY_TIMEOUT_MS = 20_000;

/** Who the room says is connected, or "" for a message that does not say. */
const presence = (message: ServerMessage) =>
  message.kind === "RoomSnapshot"
    ? message.room.players.map((player) => player.connected).join()
    : "";

const summary = (message: ServerMessage) =>
  `${message.kind}/${message.requestId}[${presence(message)}]`;

/** A browser stand-in: queues everything the room sends until a test asks. */
async function connect(path: string) {
  const response = await exports.default.fetch(`https://rooms.test${path}`, {
    headers: { Upgrade: "websocket" },
  });
  const socket = response.webSocket;
  if (socket === null) throw new Error(`No WebSocket for ${path}: ${response.status}`);
  socket.accept();
  const inbox: ServerMessage[] = [];
  let arrived = () => {};
  socket.addEventListener("message", (event) => {
    inbox.push(parseServerMessage(JSON.parse(String(event.data))));
    arrived();
  });

  /** The first queued or future message that matches; earlier ones stay queued. */
  const next = async (match: (message: ServerMessage) => boolean): Promise<ServerMessage> => {
    const unmatched = () =>
      new Error(`Nothing matched on ${path}. Queued: ${inbox.map(summary).join(", ") || "none"}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(unmatched()), REPLY_TIMEOUT_MS);
    });
    try {
      for (;;) {
        const index = inbox.findIndex(match);
        if (index >= 0) return inbox.splice(index, 1)[0]!;
        await Promise.race([new Promise<void>((resolve) => (arrived = resolve)), deadline]);
      }
    } finally {
      clearTimeout(timer);
    }
  };

  const reply = async (message: Outgoing): Promise<ServerMessage> => {
    socket.send(JSON.stringify({ version: PROTOCOL_VERSION, ...message }));
    const answer = await next((candidate) => candidate.requestId === message.requestId);
    if (answer.kind === "ProtocolError") throw new Error(`${answer.code}: ${answer.message}`);
    return answer;
  };

  return {
    next,
    reply,
    room: async (message: Outgoing) => (await reply(message)) as RoomSnapshotMessage,
    match: async (message: Outgoing) => (await reply(message)) as MatchSnapshotMessage,
    close: () => socket.close(1000, "done"),
  };
}

const roomObject = (code: string) => env.ROOMS.get(env.ROOMS.idFromName(code));

/**
 * Drop the object's memory while Cloudflare keeps its sockets open, as
 * hibernation does. The marker proves the instance really was replaced.
 */
async function hibernate(code: string) {
  await runInDurableObject(roomObject(code), (instance) => {
    Object.assign(instance, { awakeSinceBeforeEviction: true });
  });
  await evictDurableObject(roomObject(code));
  return async () =>
    runInDurableObject(roomObject(code), (instance) => {
      expect(instance).not.toHaveProperty("awakeSinceBeforeEviction");
    });
}

const own = (snapshot: MatchSnapshotMessage) =>
  snapshot.match.teams.find((team) => team.id === snapshot.selfPlayerId)!;

/** Turn one: every robot leaves the dock for an open tile of its home corner. */
const deployOrders = (snapshot: MatchSnapshotMessage): TurnOrders => {
  const team = own(snapshot);
  const { arena } = snapshot.match;
  const home = arena.homeAreas.find((area) => area.corner === HOME_CORNER_LABELS[team.homeSlot!])!;
  const open = home.tiles.filter(({ x, y }) => arena.tiles[y]![x]!.terrain === "open");
  return {
    turnNumber: snapshot.match.turnNumber,
    timelines: team.robots.map((robot, index) => ({
      robotId: robot.id,
      segments: [{ kind: "deploy", to: open[index]! }],
    })),
  };
};

const deployedTiles = (orders: TurnOrders) =>
  orders.timelines.map(({ segments }) => (segments[0] as { readonly to: unknown }).to);

describe("room Worker", () => {
  it("answers health checks and refuses anything that is not a room socket", async () => {
    const health = await exports.default.fetch("https://rooms.test/health");
    expect(await health.json()).toEqual({ ok: true, protocolVersion: PROTOCOL_VERSION });
    expect((await exports.default.fetch("https://rooms.test/nowhere")).status).toBe(404);
    expect((await exports.default.fetch("https://rooms.test/rooms/ABC234")).status).toBe(426);
  });

  it("answers a ping itself, so a sleeping room is not woken", async () => {
    const code = "PQR234";
    const response = await exports.default.fetch(`https://rooms.test/rooms/${code}`, {
      headers: { Upgrade: "websocket" },
    });
    const socket = response.webSocket!;
    socket.accept();
    await evictDurableObject(roomObject(code));

    const reply = new Promise((resolve) =>
      socket.addEventListener("message", (event) => resolve(event.data), { once: true }),
    );
    socket.send("ping");
    expect(await reply).toBe("pong");
    // Set only when the runtime replied without calling the object.
    await runInDurableObject(roomObject(code), (_, state) => {
      const [kept] = state.getWebSockets();
      expect(state.getWebSocketAutoResponseTimestamp(kept!)).not.toBeNull();
    });
    socket.close(1000, "done");
  });

  it("plays a turn across two hibernations without dropping a socket", async () => {
    const host = await connect("/rooms/new/create-1");
    const created = await host.room({
      requestId: "create-1",
      kind: "CreateRoom",
      name: "Turn Host",
      color: "red",
    });
    const { code } = created.room;
    const hostToken = created.participantToken!;

    const guest = await connect(`/rooms/${code}`);
    const joined = await guest.room({
      requestId: "join-1",
      kind: "JoinRoom",
      code,
      name: "Turn Guest",
      color: "blue",
    });
    const guestToken = joined.participantToken!;
    expect(joined.room.players.map((player) => player.name)).toEqual(["Turn Host", "Turn Guest"]);

    const hostAuth = { code, token: hostToken };
    const guestAuth = { code, token: guestToken };
    await host.room({ requestId: "ready-h", kind: "SetReady", ...hostAuth, ready: true });
    await guest.room({ requestId: "ready-g", kind: "SetReady", ...guestAuth, ready: true });
    const started = await host.room({ requestId: "start", kind: "StartMatch", ...hostAuth });
    const matchId = started.room.matchId!;

    const hostView = await host.match({ requestId: "view-h", kind: "GetMatchState", ...hostAuth });
    const hostOrders = deployOrders(hostView);
    const hostLock = await host.match({
      requestId: "lock-h",
      kind: "LockOrders",
      ...hostAuth,
      matchId,
      orders: hostOrders,
    });
    expect(hostLock.status).toBe("waiting");

    // The host's locked orders now exist only in SQLite.
    const assertFirstWake = await hibernate(code);
    const guestView = await guest.match({
      requestId: "view-g",
      kind: "GetMatchState",
      ...guestAuth,
    });
    const guestOrders = deployOrders(guestView);
    const resolved = await guest.match({
      requestId: "lock-g",
      kind: "LockOrders",
      ...guestAuth,
      matchId,
      orders: guestOrders,
    });
    await assertFirstWake();
    expect(resolved.status).toBe("turn-ready");
    expect(resolved.unseenTurns.map((turn) => turn.turnNumber)).toEqual([1]);
    expect(resolved.unseenTurns[0]!.events.length).toBeGreaterThan(0);

    // The host has sent nothing since the wake and is still told the result.
    await host.next(
      (message) => message.kind === "MatchSnapshot" && message.status === "turn-ready",
    );

    const assertSecondWake = await hibernate(code);
    const resumed = await host.room({ requestId: "resume-h", kind: "ResumeRoom", ...hostAuth });
    await assertSecondWake();
    // The guest has not spoken since, so this presence was rebuilt from sockets.
    expect(resumed.room.players.map((player) => player.connected)).toEqual([true, true]);

    // A new socket, as after a reload, reads the stored match back.
    const reloaded = await connect(`/rooms/${code}`);
    const after = await reloaded.match({
      requestId: "reload",
      kind: "GetMatchState",
      ...hostAuth,
    });
    expect(after.match.turnNumber).toBe(2);
    expect(own(after).robots.map((robot) => robot.position)).toEqual(deployedTiles(hostOrders));

    reloaded.close();
    guest.close();
    host.close();
  });

  it("plays on without a missing player, moves a seat and opens one rematch", async () => {
    const host = await connect("/rooms/new/create-3");
    const created = await host.room({
      requestId: "create-3",
      kind: "CreateRoom",
      name: "Alpha",
      color: "red",
    });
    const { code } = created.room;
    const join = async (name: string, color: "blue" | "green") => {
      const player = await connect(`/rooms/${code}`);
      const joined = await player.room({
        requestId: `join-${name}`,
        kind: "JoinRoom",
        code,
        name,
        color,
      });
      return { ...player, auth: { code, token: joined.participantToken! } };
    };
    const alpha = { ...host, auth: { code, token: created.participantToken! } };
    const beta = await join("Beta", "blue");
    const gamma = await join("Gamma", "green");
    for (const [index, player] of [alpha, beta, gamma].entries())
      await player.room({
        requestId: `ready-${index}`,
        kind: "SetReady",
        ...player.auth,
        ready: true,
      });
    const started = await alpha.room({
      requestId: "start-3",
      kind: "StartMatch",
      ...alpha.auth,
    });
    const matchId = started.room.matchId!;
    const view = (player: typeof alpha, requestId: string) =>
      player.match({ requestId, kind: "GetMatchState", ...player.auth });
    const gammaId = (await view(gamma, "view-gamma")).selfPlayerId;

    for (const [index, player] of [alpha, beta].entries())
      await player.match({
        requestId: `lock-${index}`,
        kind: "LockOrders",
        ...player.auth,
        matchId,
        orders: deployOrders(await view(player, `view-${index}`)),
      });
    const asked = await alpha.match({
      requestId: "ask",
      kind: "ProposePlayOn",
      ...alpha.auth,
      matchId,
      turnNumber: 1,
      absentPlayerIds: [gammaId],
    });
    const vote = asked.playOn!;
    if (vote.status !== "open") throw new Error("The vote did not open.");

    // The vote waits in SQLite, not in the object's memory.
    const assertWake = await hibernate(code);
    const played = await beta.match({
      requestId: "agree",
      kind: "AgreePlayOn",
      ...beta.auth,
      matchId,
      voteId: vote.voteId,
    });
    await assertWake();
    expect(played.match.turnNumber).toBe(2);
    // Gamma has sent nothing since the wake and is told anyway.
    const told = (await gamma.next(
      (message) => message.kind === "MatchSnapshot" && message.playedWithoutYou !== undefined,
    )) as MatchSnapshotMessage;
    expect(told.playedWithoutYou!.map((turn) => turn.turnNumber)).toEqual([1]);
    expect(own(told).robots.every((robot) => robot.position !== null)).toBe(true);

    // The same seat on a second device, across another hibernation.
    const offered = await gamma.reply({
      requestId: "code",
      kind: "CreateSeatCode",
      ...gamma.auth,
    });
    if (offered.kind !== "SeatCode") throw new Error(offered.kind);
    await (
      await hibernate(code)
    )();
    const tablet = await connect(`/rooms/${code}`);
    const redeem = { kind: "RedeemSeatCode" as const, code, seatCode: offered.seatCode };
    const opened = await tablet.room({ requestId: "redeem", ...redeem });
    expect(opened.participantToken).not.toBe(gamma.auth.token);
    await expect(tablet.reply({ requestId: "redeem-again", ...redeem })).rejects.toThrow(
      "SEAT_CODE_INVALID",
    );
    const tabletView = await tablet.match({
      requestId: "view-tablet",
      kind: "GetMatchState",
      code,
      token: opened.participantToken!,
    });
    expect(tabletView.selfPlayerId).toBe(gammaId);

    // Results wait until a player has seen the last movie, so Alpha watches it.
    await alpha.match({
      requestId: "watched-a",
      kind: "TurnResultAcknowledged",
      ...alpha.auth,
      matchId,
      turnNumber: 1,
    });
    // Two resignations end it. Two players press Rematch at once.
    await alpha.match({ requestId: "out-a", kind: "ResignMatch", ...alpha.auth, matchId });
    const over = await beta.match({
      requestId: "out-b",
      kind: "ResignMatch",
      ...beta.auth,
      matchId,
    });
    expect(over).toMatchObject({ status: "finished", outcome: "won" });
    const invitations = await Promise.all(
      [alpha, beta].map((player, index) =>
        player.match({
          requestId: `rematch-${index}`,
          kind: "OpenRematch",
          ...player.auth,
          matchId,
        }),
      ),
    );
    const { rematch } = invitations[0]!;
    expect(invitations[1]!.rematch).toEqual(rematch);
    expect(rematch!.code).not.toBe(code);

    // A separate Durable Object, created by whichever of the two arrives first.
    const arrive = async (name: string, color: "red" | "blue") => {
      const player = await connect(`/rooms/${rematch!.code}`);
      await player.room({
        requestId: `arrive-${name}`,
        kind: "JoinRematch",
        code: rematch!.code,
        rematchId: rematch!.id,
        config: started.room.config,
        name,
        color,
      });
      return player;
    };
    const arrivals = await Promise.all([arrive("Alpha", "red"), arrive("Beta", "blue")]);
    const both = (await arrivals[0].next(
      (message) => message.kind === "RoomSnapshot" && message.room.players.length === 2,
    )) as RoomSnapshotMessage;
    expect(both.room.players.map((player) => player.name).sort()).toEqual(["Alpha", "Beta"]);
    expect(both.room.players.filter((player) => player.id === both.room.hostPlayerId)).toHaveLength(
      1,
    );
    for (const player of [alpha, beta, gamma, tablet, ...arrivals]) player.close();
  });

  it("keeps presence right when a closing socket is what wakes the object", async () => {
    const host = await connect("/rooms/new/create-2");
    const created = await host.room({
      requestId: "create-2",
      kind: "CreateRoom",
      name: "Still Here",
      color: "green",
    });
    const { code } = created.room;
    const guest = await connect(`/rooms/${code}`);
    await guest.room({
      requestId: "join-2",
      kind: "JoinRoom",
      code,
      name: "Leaving Now",
      color: "yellow",
    });
    // The host's second tab, which shares the seat.
    const secondTab = await connect(`/rooms/${code}`);
    await secondTab.room({
      requestId: "tab-2",
      kind: "ResumeRoom",
      code,
      token: created.participantToken!,
    });

    const assertWake = await hibernate(code);
    guest.close();
    await host.next((message) => presence(message) === "true,false");
    await assertWake();

    // One of the host's two sockets is left, so the seat stays occupied. A
    // count that forgot the first socket on waking would empty it here.
    const assertSecondWake = await hibernate(code);
    secondTab.close();
    await host.next((message) => presence(message) === "true,false");
    await assertSecondWake();
    host.close();
  });
});
