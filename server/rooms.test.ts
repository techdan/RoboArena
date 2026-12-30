/** Phase 8 authoritative room and durable-storage integration tests. */

import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import {
  deserializeMatchState,
  parseServerMessageJson,
  PROTOCOL_VERSION,
  type ClientMessage,
  type MatchSnapshotMessage,
  type RoomSnapshotMessage,
  type ServerMessage,
} from "../src/lib/net/protocol";
import { configForLength, type PlayerColor } from "../src/lib/setup/validate";
import { verifyReplay } from "../src/engine/replay";
import { seatPlayers } from "./__fixtures__/rooms";
import {
  createRoomServer,
  errorMessage,
  MAX_CLIENT_MESSAGE_BYTES,
  MESSAGE_RATE_LIMIT,
} from "./index";
import { canonicalReplay, createAuthoritativeMatch } from "./matches";
import { makeFfaMatch, makeOpenArena, makeRobot } from "../src/engine/__fixtures__/match.js";
import type { TurnOrders } from "../src/engine/types.js";
import { assertUniqueV1Seating, RoomError, RoomService, type PlayerRecord } from "./rooms";
import { RoomStorage } from "./storage";

const requireToken = (token: string | undefined): string => {
  if (token === undefined)
    throw new Error("Expected the room service to issue a participant token.");
  return token;
};

// Real sockets, SQLite files and several clients at once: slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

describe("authoritative rooms", () => {
  it("returns an opaque support id without leaking unexpected failure details", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = errorMessage(
        "resolve-request",
        new Error("secret seed and hidden opponent order"),
      );
      expect(response).toMatchObject({ code: "INTERNAL_ERROR" });
      expect(response.supportId).toMatch(/^[A-Z0-9]{8}$/);
      expect(response.message).toContain(response.supportId);
      expect(JSON.stringify(response)).not.toContain("secret seed");
    } finally {
      log.mockRestore();
    }
  });

  it("assigns four unique Sides/Home slots and rejects a fifth player", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const players = [
      host,
      await service.joinRoom(host.room.code, "Blue Two", "blue"),
      await service.joinRoom(host.room.code, "Green Three", "green"),
      await service.joinRoom(host.room.code, "Yellow Four", "yellow"),
    ];
    await expect(service.joinRoom(host.room.code, "Fifth", "red")).rejects.toMatchObject({
      code: "ROOM_FULL",
    });
    for (const player of players)
      await service.setReady(host.room.code, requireToken(player.participantToken), true);
    const started = await service.startMatch(host.room.code, requireToken(host.participantToken));
    expect(started.room.players.map((player) => player.side)).toEqual([1, 2, 3, 4]);
    expect(started.room.players.map((player) => player.homeSlot)).toEqual([0, 1, 2, 3]);
    expect(new Set(started.room.players.map((player) => player.color)).size).toBe(4);
    expect(
      service.getMatchState(host.room.code, requireToken(host.participantToken)).teams,
    ).toHaveLength(4);
    storage.close();
  });

  it("auto-assigns corners, lets a player claim a free corner, and swaps a taken corner", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const guest = await service.joinRoom(host.room.code, "Blue Two", "blue");
    expect(host.room.players[0]!.homeSlot).toBe(0);
    const seated = service.resumeRoom(host.room.code, requireToken(host.participantToken));
    expect(seated.room.players.map((player) => player.homeSlot)).toEqual([0, 1]);
    // Requesting a held corner swaps the two seats; both must re-confirm readiness.
    await service.setReady(host.room.code, requireToken(host.participantToken), true);
    const swapped = await service.setHomeSlot(
      host.room.code,
      requireToken(guest.participantToken),
      0,
    );
    expect(swapped.room.players.map((player) => player.homeSlot)).toEqual([1, 0]);
    expect(swapped.room.players.map((player) => player.ready)).toEqual([false, false]);
    const moved = await service.setHomeSlot(
      host.room.code,
      requireToken(guest.participantToken),
      3,
    );
    expect(moved.room.players.map((player) => player.homeSlot)).toEqual([1, 3]);
    storage.close();
  });

  it("swaps corners in a full four-player room where every corner is held", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const guests = [
      await service.joinRoom(host.room.code, "Blue Two", "blue"),
      await service.joinRoom(host.room.code, "Green Three", "green"),
      await service.joinRoom(host.room.code, "Yellow Four", "yellow"),
    ];
    // Every corner is auto-assigned; the last joiner can still take NW from the host.
    const swapped = await service.setHomeSlot(
      host.room.code,
      requireToken(guests[2]!.participantToken),
      0,
    );
    expect(swapped.room.players.map((player) => player.homeSlot)).toEqual([3, 1, 2, 0]);
    storage.close();
  });

  it("carries chosen nonadjacent corners through start into match team state", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const guest = await service.joinRoom(host.room.code, "Blue Two", "blue");
    const hostToken = requireToken(host.participantToken);
    const guestToken = requireToken(guest.participantToken);
    await service.setHomeSlot(host.room.code, guestToken, 3);
    await service.setReady(host.room.code, hostToken, true);
    await service.setReady(host.room.code, guestToken, true);
    const started = await service.startMatch(host.room.code, hostToken);
    expect(started.room.players.map((player) => player.homeSlot)).toEqual([0, 3]);
    expect(started.room.players.map((player) => player.side)).toEqual([1, 2]);
    expect(
      service.getMatchState(host.room.code, hostToken).teams.map((team) => team.homeSlot),
    ).toEqual([0, 3]);
    storage.close();
  });

  it("carries the host's lobby arena look into every participant match snapshot", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const guest = await service.joinRoom(host.room.code, "Blue Two", "blue");
    const hostToken = requireToken(host.participantToken);
    const guestToken = requireToken(guest.participantToken);
    await expect(
      service.updateConfig(host.room.code, guestToken, {
        ...configForLength("melee"),
        arenaTheme: "neon",
      }),
    ).rejects.toThrow();
    const updated = await service.updateConfig(host.room.code, hostToken, {
      ...configForLength("melee"),
      arenaTheme: "factory",
    });
    expect(updated.room.config.arenaTheme).toBe("factory");
    await service.setReady(host.room.code, hostToken, true);
    await service.setReady(host.room.code, guestToken, true);
    await service.startMatch(host.room.code, hostToken);
    expect(service.getMatchSnapshot(host.room.code, hostToken, "s-1").arenaTheme).toBe("factory");
    expect(service.getMatchSnapshot(host.room.code, guestToken, "s-2").arenaTheme).toBe("factory");
    storage.close();
  });

  it("plays a new room by the tuned rules, and by the original's when the host picks Classic", async () => {
    const service = new RoomService(new RoomStorage(":memory:"));
    const start = async (rules?: "classic") => {
      const { code, players } = await seatPlayers(service, 2);
      const [host, guest] = players;
      if (rules !== undefined) {
        const config = { ...configForLength("melee"), rules };
        await expect(service.updateConfig(code, guest!.token, config)).rejects.toMatchObject({
          code: "HOST_ONLY",
        });
        const { room } = await service.updateConfig(code, host!.token, config);
        // Everyone in the room is shown the choice.
        expect(room.config.rules).toBe(rules);
      }
      for (const player of players) await service.setReady(code, player.token, true);
      await service.startMatch(code, host!.token);
      return players.map(({ token }) => {
        const snapshot = service.getMatchSnapshot(code, token, "r");
        const received = parseServerMessageJson(JSON.stringify(snapshot)) as MatchSnapshotMessage;
        const match = deserializeMatchState(received.match);
        const own = match.teams.find((team) => team.id === received.selfPlayerId)!;
        const missile = own.robots.find((robot) => robot.definition.class === "missile")!;
        return [match.config.rulesRevision, missile.hp, missile.definition.armor];
      });
    };
    expect(await start()).toEqual([
      [6, 120, 120],
      [6, 120, 120],
    ]);
    expect(await start("classic")).toEqual([
      [5, 100, 100],
      [5, 100, 100],
    ]);
  });

  it("rejects allied (duplicate Side or Home corner) seating before a match starts", () => {
    const seat = (
      id: string,
      side: NonNullable<PlayerRecord["side"]>,
      homeSlot: NonNullable<PlayerRecord["homeSlot"]>,
    ) =>
      ({
        id,
        tokenHash: `hash-${id}`,
        name: id,
        color: "red",
        ready: true,
        side,
        homeSlot,
      }) satisfies PlayerRecord;
    expect(() => assertUniqueV1Seating([seat("a", 1, 0), seat("b", 1, 1)])).toThrow(/unique Side/);
    expect(() => assertUniqueV1Seating([seat("a", 1, 0), seat("b", 2, 0)])).toThrow(/Home corner/);
    expect(() => assertUniqueV1Seating([seat("a", 1, 0), seat("b", 2, 1)])).not.toThrow();
  });

  it("tells a joiner which name and colours are taken, and what is free", async () => {
    const service = new RoomService(new RoomStorage(":memory:"));
    const { room } = service.createRoom("Ember Unit", "red");
    await expect(service.joinRoom(room.code, "Azure Unit", "red")).rejects.toThrow(
      "Another team plays in red. Pick blue, green or yellow.",
    );
    await service.joinRoom(room.code, "Azure Unit", "blue");
    // What the join form offers by default, so a third player meets it first.
    await expect(service.joinRoom(room.code, "azure unit", "blue")).rejects.toThrow(
      "Another team is already called Azure Unit and plays in blue. Pick another name, and green or yellow.",
    );
    await expect(service.joinRoom(room.code, "Violet Unit", "blue")).rejects.toThrow(
      "Another team plays in blue. Pick green or yellow.",
    );
    await expect(service.joinRoom(room.code, "Azure Unit", "green")).rejects.toThrow(
      "Another team is already called Azure Unit. Pick another name.",
    );
    await service.joinRoom(room.code, "Jade Unit", "green");
    await expect(service.joinRoom(room.code, "Violet Unit", "blue")).rejects.toThrow(
      "Another team plays in blue. Pick yellow.",
    );
  });

  it("enforces host authority, unique identity, readiness, and token ownership", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Host", "red");
    const guest = await service.joinRoom(host.room.code, "Guest", "blue");
    await expect(service.joinRoom(host.room.code, "Guest", "green")).rejects.toMatchObject({
      code: "DUPLICATE_NAME",
    });
    await expect(service.joinRoom(host.room.code, "Third", "blue")).rejects.toMatchObject({
      code: "DUPLICATE_COLOR",
    });
    await expect(
      service.updateConfig(
        host.room.code,
        requireToken(guest.participantToken),
        configForLength("battle"),
      ),
    ).rejects.toMatchObject({ code: "HOST_ONLY" });
    await expect(
      service.startMatch(host.room.code, requireToken(host.participantToken)),
    ).rejects.toMatchObject({ code: "NOT_READY" });
    await expect(
      service.startMatch(host.room.code, requireToken(guest.participantToken)),
    ).rejects.toMatchObject({ code: "HOST_ONLY" });
    expect(() => service.resumeRoom(host.room.code, "x".repeat(43))).toThrow(RoomError);
    expect(
      service.resumeRoom(host.room.code, requireToken(guest.participantToken)).selfPlayerId,
    ).toBe(guest.selfPlayerId);
    storage.close();
  });

  it("recovers seats, config, locked orders, and idempotency after restart", async () => {
    const path = resolve(`test-results/phase8-restart-${crypto.randomUUID()}.sqlite`);
    const firstStorage = new RoomStorage(path);
    const firstService = new RoomService(firstStorage);
    const host = firstService.createRoom("Durable Host", "red");
    const guest = await firstService.joinRoom(host.room.code, "Durable Guest", "blue");
    await firstService.updateConfig(
      host.room.code,
      requireToken(host.participantToken),
      configForLength("battle"),
    );
    expect(
      firstStorage.lockOrders({
        roomCode: host.room.code,
        turnNumber: 1,
        playerId: guest.selfPlayerId,
        orders: { timelines: [] },
        resolutionNonce: "nonce-1",
      }),
    ).toBe(true);
    firstStorage.close();

    const secondStorage = new RoomStorage(path);
    const secondService = new RoomService(secondStorage);
    const resumed = secondService.resumeRoom(host.room.code, requireToken(guest.participantToken));
    expect(resumed.selfPlayerId).toBe(guest.selfPlayerId);
    expect(resumed.room.config).toEqual(configForLength("battle"));
    expect(secondStorage.loadLockedOrders(host.room.code, 1)).toEqual([{ timelines: [] }]);
    expect(
      secondStorage.lockOrders({
        roomCode: host.room.code,
        turnNumber: 1,
        playerId: guest.selfPlayerId,
        orders: { timelines: ["duplicate"] },
        resolutionNonce: "nonce-2",
      }),
    ).toBe(false);
    secondStorage.close();
  });

  it("recovers a partial lock, resolves once, and preserves independent acknowledgement", async () => {
    const path = resolve(`test-results/phase11-turn-restart-${crypto.randomUUID()}.sqlite`);
    const firstStorage = new RoomStorage(path);
    const firstService = new RoomService(firstStorage);
    const host = firstService.createRoom("Turn Host", "red");
    const guest = await firstService.joinRoom(host.room.code, "Turn Guest", "blue");
    const hostToken = requireToken(host.participantToken);
    const guestToken = requireToken(guest.participantToken);
    await firstService.setReady(host.room.code, hostToken, true);
    await firstService.setReady(host.room.code, guestToken, true);
    const started = await firstService.startMatch(host.room.code, hostToken);
    const matchId = started.room.matchId!;
    await firstService.lockOrders(
      host.room.code,
      hostToken,
      matchId,
      { turnNumber: 1, timelines: [] },
      "host-lock",
    );
    expect(firstService.participantRoomStatus(host.room.code, host.selfPlayerId)).toEqual({
      status: "waiting",
      turnNumber: 1,
      waitingForPlayers: 1,
    });
    firstStorage.close();

    const secondStorage = new RoomStorage(path);
    const secondService = new RoomService(secondStorage);
    const resolved = await secondService.lockOrders(
      host.room.code,
      guestToken,
      matchId,
      { turnNumber: 1, timelines: [] },
      "guest-lock",
    );
    expect(resolved).toMatchObject({ status: "turn-ready", unseenTurns: [{ turnNumber: 1 }] });
    await expect(
      secondService.lockOrders(
        host.room.code,
        guestToken,
        matchId,
        { turnNumber: 1, timelines: [] },
        "guest-lock-retry-after-commit",
      ),
    ).resolves.toMatchObject({ status: "turn-ready" });
    await secondService.updatePlaybackPosition(
      host.room.code,
      hostToken,
      matchId,
      1,
      120,
      "movie-position",
    );
    expect(secondStorage.loadRoom(host.room.code)?.match?.turns).toHaveLength(1);
    secondStorage.close();

    const thirdStorage = new RoomStorage(path);
    const thirdService = new RoomService(thirdStorage);
    expect(thirdService.getMatchSnapshot(host.room.code, hostToken, "resume").unseenTurns).toEqual([
      expect.objectContaining({ turnNumber: 1, playbackTick: 120 }),
    ]);
    // Turn 2 is being planned, but the movie this player has yet to watch is Turn 1.
    expect(thirdService.participantRoomStatus(host.room.code, host.selfPlayerId)).toMatchObject({
      status: "turn-ready",
      turnNumber: 1,
    });
    const acknowledged = await thirdService.acknowledgeTurnResult(
      host.room.code,
      hostToken,
      matchId,
      1,
      "ack",
    );
    expect(acknowledged.status).toBe("planning");
    expect(thirdService.participantRoomStatus(host.room.code, host.selfPlayerId)).toMatchObject({
      status: "planning",
      turnNumber: 2,
    });
    expect(thirdService.getMatchSnapshot(host.room.code, guestToken, "guest").status).toBe(
      "turn-ready",
    );
    expect(thirdStorage.loadRoom(host.room.code)?.match?.turns).toHaveLength(1);
    thirdStorage.close();
  });

  it("recovers a staggered four-player turn across a restart, disconnect, and rejoin", async () => {
    const path = resolve(`test-results/phase11_6-ffa-restart-${crypto.randomUUID()}.sqlite`);
    const firstStorage = new RoomStorage(path);
    const firstService = new RoomService(firstStorage);
    const host = firstService.createRoom("Red One", "red");
    const tokens = [requireToken(host.participantToken)];
    const colors: readonly PlayerColor[] = ["blue", "green", "yellow"];
    const names = ["Blue Two", "Green Three", "Yellow Four"];
    for (let index = 0; index < 3; index += 1) {
      const joined = await firstService.joinRoom(host.room.code, names[index]!, colors[index]!);
      tokens.push(requireToken(joined.participantToken));
    }
    for (const token of tokens) await firstService.setReady(host.room.code, token, true);
    const started = await firstService.startMatch(host.room.code, tokens[0]!);
    const matchId = started.room.matchId!;
    const playerIds = started.room.players.map((player) => player.id);

    // Two of four players lock; a third disconnects; then the host process dies.
    const emptyTurn = { turnNumber: 1, timelines: [] };
    await firstService.lockOrders(host.room.code, tokens[0]!, matchId, emptyTurn, "lock-0");
    await firstService.lockOrders(host.room.code, tokens[1]!, matchId, emptyTurn, "lock-1");
    firstService.markDisconnected(playerIds[2]!);
    expect(firstService.participantRoomStatus(host.room.code, playerIds[0]!)).toMatchObject({
      status: "waiting",
      turnNumber: 1,
      waitingForPlayers: 2,
    });
    firstStorage.close();

    // Fresh process: the disconnected seat resumes and the last two players lock.
    const secondStorage = new RoomStorage(path);
    const secondService = new RoomService(secondStorage);
    const rejoined = secondService.resumeRoom(host.room.code, tokens[2]!);
    expect(rejoined.selfPlayerId).toBe(playerIds[2]!);
    secondService.markConnected(playerIds[2]!);
    await secondService.lockOrders(host.room.code, tokens[2]!, matchId, emptyTurn, "lock-2");
    const resolved = await secondService.lockOrders(
      host.room.code,
      tokens[3]!,
      matchId,
      emptyTurn,
      "lock-3",
    );
    expect(resolved).toMatchObject({ status: "turn-ready", unseenTurns: [{ turnNumber: 1 }] });

    // Independent acknowledgement across four clients: one advancing moves no one else.
    await secondService.acknowledgeTurnResult(host.room.code, tokens[0]!, matchId, 1, "ack-0");
    expect(secondService.participantRoomStatus(host.room.code, playerIds[0]!)?.status).toBe(
      "planning",
    );
    expect(secondService.participantRoomStatus(host.room.code, playerIds[1]!)?.status).toBe(
      "turn-ready",
    );

    // The durable four-player match verifies as a byte-identical canonical replay.
    const durableMatch = secondStorage.loadRoom(host.room.code)?.match;
    expect(durableMatch?.turns).toHaveLength(1);
    expect(verifyReplay(canonicalReplay(durableMatch!))).toEqual({ ok: true });
    secondStorage.close();
  });

  it("rejects conditional ammo overcommit before locking and resolves accepted orders after restart", async () => {
    const path = resolve(`test-results/audit-ammo-restart-${crypto.randomUUID()}.sqlite`);
    const storage = new RoomStorage(path);
    const setup = new RoomService(storage);
    const host = setup.createRoom("Missile", "red");
    const guest = await setup.joinRoom(host.room.code, "Moving target", "blue");
    const hostToken = requireToken(host.participantToken);
    const guestToken = requireToken(guest.participantToken);
    await setup.setReady(host.room.code, hostToken, true);
    await setup.setReady(host.room.code, guestToken, true);
    const started = await setup.startMatch(host.room.code, hostToken);
    const matchId = started.room.matchId!;
    const room = storage.loadRoom(host.room.code)!;
    const missile = makeRobot("missile", host.selfPlayerId, "missile", { x: 1, y: 1 });
    const state = makeFfaMatch(
      [
        {
          id: host.selfPlayerId,
          robots: [{ ...missile, ammo: { ...missile.ammo, "missile-launcher": 1 } }],
        },
        {
          id: guest.selfPlayerId,
          robots: [makeRobot("target", guest.selfPlayerId, "rifle", { x: 7, y: 1 })],
        },
      ],
      { arena: makeOpenArena(10, 8), turnLengthSeconds: 3 },
    );
    room.match = createAuthoritativeMatch(state, [host.selfPlayerId, guest.selfPlayerId]);
    room.matchState = state;
    storage.saveRoom(room);
    let service = new RoomService(storage);
    const scan = {
      kind: "scan-and-fire",
      weapon: "missile-launcher",
      maxDistance: 5,
      seconds: 1,
    } as const;
    const invalid: TurnOrders = {
      turnNumber: 1,
      timelines: [
        {
          robotId: "missile",
          segments: [
            scan,
            {
              kind: "aim-and-fire",
              weapon: "missile-launcher",
              target: { x: 8, y: 1 },
              repeat: false,
            },
          ],
        },
      ],
    };
    await expect(
      service.lockOrders(host.room.code, hostToken, matchId, invalid, "invalid-lock"),
    ).rejects.toMatchObject({ code: "INVALID_ORDERS" });
    expect(storage.loadRoom(host.room.code)!.match).toMatchObject({
      phase: "planning",
      lockedPlayerIds: [],
    });
    // Emulate a pending turn persisted by the old validator. Loading it must
    // preserve the private draft and reopen planning, rather than retry forever.
    const legacy = storage.loadRoom(host.room.code)!;
    const movement: TurnOrders = {
      turnNumber: 1,
      timelines: [
        {
          robotId: "target",
          segments: [{ kind: "move", posture: "upright", path: [{ to: { x: 6, y: 1 } }] }],
        },
      ],
    };
    legacy.match!.drafts = { [host.selfPlayerId]: invalid, [guest.selfPlayerId]: movement };
    legacy.match!.lockedPlayerIds = [host.selfPlayerId, guest.selfPlayerId];
    legacy.match!.phase = "resolving";
    legacy.match!.pendingResolution = {
      turnNumber: 1,
      seed: "legacy-seed",
      resolutionNonce: "legacy-nonce",
      orders: { turnNumber: 1, timelines: [...invalid.timelines, ...movement.timelines] },
    };
    storage.saveRoom(legacy);
    service = new RoomService(storage);
    const recovered = service.getMatchSnapshot(host.room.code, hostToken, "recovered");
    expect(recovered).toMatchObject({
      status: "planning",
      needsOrderReview: true,
      ownOrders: invalid,
    });
    expect(storage.loadRoom(host.room.code)!.match!.pendingResolution).toBeUndefined();
    await expect(
      service.lockOrders(host.room.code, hostToken, matchId, invalid, "retry-invalid-lock"),
    ).rejects.toMatchObject({ code: "INVALID_ORDERS" });
    await service.lockOrders(
      host.room.code,
      guestToken,
      matchId,
      {
        turnNumber: 1,
        timelines: [
          {
            robotId: "target",
            segments: [{ kind: "move", posture: "upright", path: [{ to: { x: 6, y: 1 } }] }],
          },
        ],
      },
      "guest-lock",
    );
    storage.close();

    const reopened = new RoomStorage(path);
    try {
      const resumed = new RoomService(reopened);
      const valid: TurnOrders = {
        turnNumber: 1,
        timelines: [
          {
            robotId: "missile",
            segments: [
              scan,
              { kind: "aim-and-fire", weapon: "rifle", target: { x: 8, y: 1 }, repeat: false },
            ],
          },
        ],
      };
      const result = await resumed.lockOrders(
        host.room.code,
        hostToken,
        matchId,
        valid,
        "host-lock",
      );
      expect(result.status).toBe("turn-ready");
      const persisted = reopened.loadRoom(host.room.code)!.match!;
      expect(persisted.pendingResolution).toBeUndefined();
      expect(persisted.turns).toHaveLength(1);
      expect(persisted.turns[0]!.events).toContainEqual(
        expect.objectContaining({ kind: "scan-target-acquired", tick: 30 }),
      );
      expect(verifyReplay(canonicalReplay(persisted))).toEqual({ ok: true });
    } finally {
      reopened.close();
    }
  });

  it("ends a match through the service when a player resigns", async () => {
    const storage = new RoomStorage(":memory:");
    const service = new RoomService(storage);
    const host = service.createRoom("Red One", "red");
    const guest = await service.joinRoom(host.room.code, "Blue Two", "blue");
    const hostToken = requireToken(host.participantToken);
    const guestToken = requireToken(guest.participantToken);
    await service.setReady(host.room.code, hostToken, true);
    await service.setReady(host.room.code, guestToken, true);
    const started = await service.startMatch(host.room.code, hostToken);
    const matchId = started.room.matchId!;

    const resigned = await service.resignMatch(host.room.code, guestToken, matchId, "resign-1");
    expect(resigned).toMatchObject({ status: "finished", outcome: "won", winningSide: 1 });

    // The remaining player also sees the resolved outcome, and the resigner
    // can no longer lock orders.
    expect(service.getMatchSnapshot(host.room.code, hostToken, "host-view")).toMatchObject({
      outcome: "won",
      winningSide: 1,
    });
    await expect(
      service.lockOrders(
        host.room.code,
        guestToken,
        matchId,
        { turnNumber: 1, timelines: [] },
        "x",
      ),
    ).rejects.toMatchObject({ code: "WRONG_PHASE" });
    storage.close();
  });

  it("never stores a participant token in the idempotency response cache", () => {
    const storage = new RoomStorage(":memory:");
    const response: RoomSnapshotMessage = {
      version: PROTOCOL_VERSION,
      requestId: "request-1",
      kind: "RoomSnapshot",
      room: {
        code: "ABC234",
        phase: "setup",
        hostPlayerId: "host",
        config: configForLength("melee"),
        players: [],
      },
      selfPlayerId: "host",
      participantToken: "sensitive-participant-token".padEnd(32, "x"),
    };
    storage.saveRequestResult("principal", response.requestId, response);
    expect(storage.getRequestResult("principal", response.requestId)).not.toHaveProperty(
      "participantToken",
    );
    storage.close();
  });
});

describe("WebSocket room integration", () => {
  it("keeps four connected clients on one public snapshot", async () => {
    const server = createRoomServer(":memory:");
    const { port } = await server.listen(0, "127.0.0.1");
    const sockets = await Promise.all(
      Array.from({ length: 4 }, () => openSocket(`ws://127.0.0.1:${port}`)),
    );
    try {
      const createMessage = {
        version: PROTOCOL_VERSION,
        requestId: "create",
        kind: "CreateRoom",
        name: "Alpha",
        color: "red",
      } as const;
      const host = await sendRequest(sockets[0]!, createMessage);
      const retriedHost = await sendRequest(sockets[0]!, createMessage);
      expect(retriedHost.room.code).toBe(host.room.code);
      expect(retriedHost.participantToken).toBe(host.participantToken);
      const colors: readonly PlayerColor[] = ["blue", "green", "yellow"];
      const joined = await Promise.all(
        sockets.slice(1).map((socket, index) =>
          sendRequest(socket, {
            version: PROTOCOL_VERSION,
            requestId: `join-${index}`,
            kind: "JoinRoom",
            code: host.room.code,
            name: `Team ${index + 2}`,
            color: colors[index]!,
          }),
        ),
      );
      const freshRetry = await sendRequest(sockets[0]!, createMessage);
      expect(freshRetry.room.players).toHaveLength(4);
      expect(freshRetry.participantToken).toBe(host.participantToken);
      const accesses = [host, ...joined];
      const resumed = await Promise.all(
        accesses.map((access, index) =>
          sendRequest(sockets[index]!, {
            version: PROTOCOL_VERSION,
            requestId: `resume-${index}`,
            kind: "ResumeRoom",
            code: host.room.code,
            token: requireToken(access.participantToken),
          }),
        ),
      );
      expect(
        resumed.every((access) => JSON.stringify(access.room) === JSON.stringify(resumed[0]!.room)),
      ).toBe(true);
      expect(resumed[0]!.room.players).toHaveLength(4);
      await Promise.all(
        accesses.map((access, index) =>
          sendRequest(sockets[index]!, {
            version: PROTOCOL_VERSION,
            requestId: `ready-${index}`,
            kind: "SetReady",
            code: host.room.code,
            token: requireToken(access.participantToken),
            ready: true,
          }),
        ),
      );
      const startMessage = {
        version: PROTOCOL_VERSION,
        requestId: "start",
        kind: "StartMatch",
        code: host.room.code,
        token: requireToken(host.participantToken),
      } as const;
      const started = await sendRequest(sockets[0]!, startMessage);
      expect(started.matchStatus).toMatchObject({ status: "planning", turnNumber: 1 });
      const retriedStart = await sendRequest(sockets[0]!, startMessage);
      expect(retriedStart.room.matchId).toBe(started.room.matchId);
      expect(retriedStart.matchStatus).toEqual(started.matchStatus);
      const cacheWrite = vi.spyOn(server.storage, "saveRequestResult");
      const snapshot = await sendMatchRequest(sockets[0]!, {
        version: PROTOCOL_VERSION,
        requestId: "planner-state",
        kind: "GetMatchState",
        code: host.room.code,
        token: requireToken(host.participantToken),
      });
      expect(snapshot.matchId).toBe(started.room.matchId);
      expect(snapshot.match.teams).toHaveLength(4);
      expect(snapshot.match.lastKnownMarkers).toEqual([]);
      for (let poll = 0; poll < 5; poll += 1) {
        const next = await sendMatchRequest(sockets[0]!, {
          version: PROTOCOL_VERSION,
          requestId: `poll-${poll}`,
          kind: "GetMatchState",
          code: host.room.code,
          token: requireToken(host.participantToken),
        });
        expect(next.matchId).toBe(snapshot.matchId);
      }
      expect(cacheWrite).not.toHaveBeenCalled();
      cacheWrite.mockRestore();
    } finally {
      for (const socket of sockets) socket.close();
      await server.close();
    }
  });

  it("does not share an anonymous idempotency result across different requests", async () => {
    const server = createRoomServer(":memory:");
    const { port } = await server.listen(0, "127.0.0.1");
    const socket = await openSocket(`ws://127.0.0.1:${port}`);
    try {
      const first = await sendRequest(socket, {
        version: PROTOCOL_VERSION,
        requestId: "same-caller-id",
        kind: "CreateRoom",
        name: "First Team",
        color: "red",
      });
      const second = await sendRequest(socket, {
        version: PROTOCOL_VERSION,
        requestId: "same-caller-id",
        kind: "CreateRoom",
        name: "Second Team",
        color: "blue",
      });
      expect(second.room.code).not.toBe(first.room.code);
      expect(second.participantToken).not.toBe(first.participantToken);
    } finally {
      socket.close();
      await server.close();
    }
  });

  it("replays a create request with the same seat token after a clean restart", async () => {
    const path = resolve(`test-results/phase8-request-restart-${crypto.randomUUID()}.sqlite`);
    const message = {
      version: PROTOCOL_VERSION,
      requestId: "durable-create-request",
      kind: "CreateRoom",
      name: "Restart Team",
      color: "green",
    } as const;
    const firstServer = createRoomServer(path);
    const firstAddress = await firstServer.listen(0, "127.0.0.1");
    const firstSocket = await openSocket(`ws://127.0.0.1:${firstAddress.port}`);
    const created = await sendRequest(firstSocket, message);
    firstSocket.close();
    await firstServer.close();

    const secondServer = createRoomServer(path);
    const secondAddress = await secondServer.listen(0, "127.0.0.1");
    const secondSocket = await openSocket(`ws://127.0.0.1:${secondAddress.port}`);
    try {
      const retried = await sendRequest(secondSocket, message);
      expect(retried.room.code).toBe(created.room.code);
      expect(retried.selfPlayerId).toBe(created.selfPlayerId);
      expect(retried.participantToken).toBe(created.participantToken);
    } finally {
      secondSocket.close();
      await secondServer.close();
    }
  });

  it("rate-limits sustained messages on one connection", async () => {
    const server = createRoomServer(":memory:");
    const { port } = await server.listen(0, "127.0.0.1");
    const socket = await openSocket(`ws://127.0.0.1:${port}`);
    try {
      const limited = new Promise<Extract<ServerMessage, { readonly kind: "ProtocolError" }>>(
        (resolveLimited, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Rate limit response timed out.")),
            5_000,
          );
          socket.on("message", (data) => {
            const response = JSON.parse(data.toString()) as ServerMessage;
            if (response.kind !== "ProtocolError" || response.code !== "RATE_LIMITED") return;
            clearTimeout(timeout);
            resolveLimited(response);
          });
        },
      );
      for (let index = 0; index <= MESSAGE_RATE_LIMIT; index += 1) {
        socket.send(
          JSON.stringify({
            version: PROTOCOL_VERSION,
            requestId: `rate-${index}`,
            kind: "GetMatchState",
            code: "ABC234",
            token: "x".repeat(32),
          }),
        );
      }
      await expect(limited).resolves.toMatchObject({ code: "RATE_LIMITED" });
    } finally {
      socket.close();
      await server.close();
    }
  });

  it("closes a connection that exceeds the raw payload ceiling", async () => {
    const server = createRoomServer(":memory:");
    const { port } = await server.listen(0, "127.0.0.1");
    const socket = await openSocket(`ws://127.0.0.1:${port}`);
    try {
      const closed = new Promise<number>((resolveClosed) => {
        socket.once("close", (code) => resolveClosed(code));
      });
      socket.send("x".repeat(MAX_CLIENT_MESSAGE_BYTES + 1));
      await expect(closed).resolves.toBe(1009);
    } finally {
      if (socket.readyState !== WebSocket.CLOSED) socket.close();
      await server.close();
    }
  });
});

const openSocket = (url: string): Promise<WebSocket> =>
  new Promise((resolveOpen, reject) => {
    const socket = new WebSocket(url);
    socket.once("open", () => resolveOpen(socket));
    socket.once("error", reject);
  });

const sendRequest = <Message extends ClientMessage>(
  socket: WebSocket,
  message: Message,
): Promise<Extract<ServerMessage, { readonly kind: "RoomSnapshot" }>> =>
  new Promise((resolveResponse, reject) => {
    const onMessage = (data: WebSocket.RawData) => {
      const response = JSON.parse(data.toString()) as ServerMessage;
      if (response.requestId !== message.requestId) return;
      socket.off("message", onMessage);
      if (response.kind === "ProtocolError")
        reject(new Error(`${response.code} (${message.requestId}): ${response.message}`));
      else if (response.kind === "RoomSnapshot") resolveResponse(response);
      else reject(new Error(`Unexpected ${response.kind} response.`));
    };
    socket.on("message", onMessage);
    socket.send(JSON.stringify(message));
  });

const sendMatchRequest = (
  socket: WebSocket,
  message: Extract<ClientMessage, { readonly kind: "GetMatchState" }>,
): Promise<MatchSnapshotMessage> =>
  new Promise((resolveResponse, reject) => {
    const onMessage = (data: WebSocket.RawData) => {
      const response = JSON.parse(data.toString()) as ServerMessage;
      if (response.requestId !== message.requestId) return;
      socket.off("message", onMessage);
      if (response.kind === "ProtocolError")
        reject(new Error(`${response.code}: ${response.message}`));
      else if (response.kind === "MatchSnapshot") resolveResponse(response);
      else reject(new Error(`Unexpected ${response.kind} response.`));
    };
    socket.on("message", onMessage);
    socket.send(JSON.stringify(message));
  });
