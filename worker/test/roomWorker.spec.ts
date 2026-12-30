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
