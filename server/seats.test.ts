/** Seats on several devices, rematches and leaving the lobby (docs/spec.md §2). */

import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { configForLength } from "../src/lib/setup/validate";
import { seatPlayers, startRoom, requireToken } from "./__fixtures__/rooms";
import { hashSeatCode } from "./roomCodes";
import {
  MAX_SEAT_CODE_FAILURES,
  MAX_SEAT_DEVICES,
  RoomService,
  SEAT_CODE_FAILURE_WINDOW_MS,
  SEAT_CODE_SECONDS,
} from "./rooms";
import { RoomStorage } from "./storage";

const setup = () => {
  const clock = { now: 1_000_000 };
  const storage = new RoomStorage(":memory:");
  return { clock, storage, service: new RoomService(storage, { now: () => clock.now }) };
};

describe("one seat on several devices", () => {
  it("opens the same seat on another device and keeps the first one signed in", async () => {
    const { service } = setup();
    const { code, players } = await startRoom(service, 2);
    const [host] = players;
    const issued = await service.createSeatCode(code, host!.token);
    expect(issued).toMatchObject({ validForSeconds: 600, devices: 1 });
    const opened = await service.redeemSeatCode(code, issued.seatCode);
    const secondToken = requireToken(opened.participantToken);
    expect(opened.selfPlayerId).toBe(host!.id);
    expect(secondToken).not.toBe(host!.token);
    for (const token of [host!.token, secondToken])
      expect(service.getMatchSnapshot(code, token, "r").selfPlayerId).toBe(host!.id);
  });

  it("works once, and stores neither the code nor the new token", async () => {
    const { service, storage } = setup();
    const { code, players } = await seatPlayers(service, 2);
    const { seatCode } = await service.createSeatCode(code, players[1]!.token);
    expect(JSON.stringify(storage.loadRoom(code))).not.toContain(seatCode);
    expect(storage.loadRoom(code)!.players[1]!.seatCode!.hash).toBe(hashSeatCode(code, seatCode));
    const opened = await service.redeemSeatCode(code, seatCode);
    const saved = JSON.stringify(storage.loadRoom(code));
    expect(saved).not.toContain(opened.participantToken);
    expect(saved).toContain(createHash("sha256").update(opened.participantToken!).digest("hex"));
    await expect(service.redeemSeatCode(code, seatCode)).rejects.toMatchObject({
      code: "SEAT_CODE_INVALID",
    });
  });

  it("expires after ten minutes, and a new code replaces the last one", async () => {
    const { service, clock } = setup();
    const { code, players } = await seatPlayers(service, 1);
    const first = await service.createSeatCode(code, players[0]!.token);
    const second = await service.createSeatCode(code, players[0]!.token);
    await expect(service.redeemSeatCode(code, first.seatCode)).rejects.toMatchObject({
      code: "SEAT_CODE_INVALID",
    });
    clock.now += SEAT_CODE_SECONDS * 1000;
    await expect(service.redeemSeatCode(code, second.seatCode)).rejects.toMatchObject({
      code: "SEAT_CODE_INVALID",
    });
    const third = await service.createSeatCode(code, players[0]!.token);
    clock.now += SEAT_CODE_SECONDS * 1000 - 1;
    await expect(service.redeemSeatCode(code, third.seatCode)).resolves.toMatchObject({
      selfPlayerId: players[0]!.id,
    });
  });

  it("stops guessing for a while, even across restarts", async () => {
    const { service, storage, clock } = setup();
    const { code, players } = await seatPlayers(service, 1);
    const { seatCode } = await service.createSeatCode(code, players[0]!.token);
    for (let guess = 0; guess < MAX_SEAT_CODE_FAILURES; guess += 1)
      await expect(service.redeemSeatCode(code, "AAAAAAAA")).rejects.toMatchObject({
        code: "SEAT_CODE_INVALID",
      });
    const restarted = new RoomService(storage, { now: () => clock.now });
    // The right code is refused too: an attacker must not learn that it was right.
    await expect(restarted.redeemSeatCode(code, seatCode)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    // The seat itself is untouched, and the pause ends by itself.
    expect(restarted.resumeRoom(code, players[0]!.token).selfPlayerId).toBe(players[0]!.id);
    clock.now += SEAT_CODE_FAILURE_WINDOW_MS;
    const fresh = await restarted.createSeatCode(code, players[0]!.token);
    await expect(restarted.redeemSeatCode(code, fresh.seatCode)).resolves.toBeDefined();
  });

  it("gives a code no meaning in another room", async () => {
    const { service } = setup();
    const first = await seatPlayers(service, 1);
    const second = await seatPlayers(service, 1);
    const { seatCode } = await service.createSeatCode(first.code, first.players[0]!.token);
    await expect(service.redeemSeatCode(second.code, seatCode)).rejects.toMatchObject({
      code: "SEAT_CODE_INVALID",
    });
  });

  it("limits devices, and signs out every other one on request", async () => {
    const { service } = setup();
    const { code, players } = await seatPlayers(service, 2);
    const host = players[0]!;
    const tokens = [host.token];
    for (let device = 1; device < MAX_SEAT_DEVICES; device += 1) {
      const { seatCode } = await service.createSeatCode(code, tokens.at(-1)!);
      tokens.push(requireToken((await service.redeemSeatCode(code, seatCode)).participantToken));
    }
    await expect(service.createSeatCode(code, host.token)).rejects.toMatchObject({
      code: "SEAT_LIMIT",
    });
    const kept = tokens[2]!;
    await service.signOutOtherDevices(code, kept);
    for (const token of tokens) {
      const resume = () => service.resumeRoom(code, token);
      if (token === kept) expect(resume().selfPlayerId).toBe(host.id);
      else expect(resume).toThrow(/does not own a seat/);
    }
    expect(service.resumeRoom(code, players[1]!.token).selfPlayerId).toBe(players[1]!.id);
    await expect(service.createSeatCode(code, kept)).resolves.toMatchObject({ devices: 1 });
  });

  it("cancels an unused code when the other devices are signed out", async () => {
    const { service } = setup();
    const { code, players } = await seatPlayers(service, 1);
    const { seatCode } = await service.createSeatCode(code, players[0]!.token);
    await service.signOutOtherDevices(code, players[0]!.token);
    await expect(service.redeemSeatCode(code, seatCode)).rejects.toMatchObject({
      code: "SEAT_CODE_INVALID",
    });
  });
});

describe("rematch", () => {
  const finishedRoom = async () => {
    const context = setup();
    const { service } = context;
    const { code, players } = await seatPlayers(service, 2);
    await service.updateConfig(code, players[0]!.token, {
      ...configForLength("battle"),
      turnLengthSeconds: 30,
    });
    for (const player of players) await service.setReady(code, player.token, true);
    const matchId = (await service.startMatch(code, players[0]!.token)).room.matchId!;
    return { ...context, code, players, matchId };
  };

  it("is refused until the match is over", async () => {
    const { service, code, players, matchId } = await finishedRoom();
    await expect(
      service.openRematch(code, players[0]!.token, matchId, "early"),
    ).rejects.toMatchObject({ code: "WRONG_PHASE" });
  });

  it("puts two players who press it at once in one new room with the same settings", async () => {
    const { service, storage, code, players, matchId } = await finishedRoom();
    await service.resignMatch(code, players[1]!.token, matchId, "resign");
    const invitations = await Promise.all(
      players.map((player) => service.openRematch(code, player.token, matchId, "open")),
    );
    const [mine, theirs] = invitations.map((snapshot) => snapshot.rematch!);
    expect(mine).toEqual(theirs);
    expect(mine!.config).toEqual(storage.loadRoom(code)!.config);
    expect(service.participantRoomStatus(code, players[0]!.id)?.rematchRoom).toBe(mine!.code);

    // In production the new room is another server. It has only these messages.
    const elsewhere = new RoomService(new RoomStorage(":memory:"));
    const join = (name: string, color: "red" | "blue") =>
      elsewhere.joinRematch({
        code: mine!.code,
        rematchId: mine!.id,
        config: mine!.config,
        name,
        color,
      });
    const [first, second] = await Promise.all([join("Red", "red"), join("Blue", "blue")]);
    expect(first.room.code).toBe(second.room.code);
    expect(elsewhere.publicRoom(mine!.code)).toMatchObject({
      phase: "setup",
      rematch: true,
      hostPlayerId: first.selfPlayerId,
      config: { turnLengthSeconds: 30, gameLength: "battle" },
      players: [
        { name: "Red", ready: false },
        { name: "Blue", ready: false },
      ],
    });
    // Someone who was not in the first match can still join with the room code.
    await expect(elsewhere.joinRoom(mine!.code, "Friend", "green")).resolves.toBeDefined();
  });

  it("keeps the rules of the first match, also from a room saved without the choice", async () => {
    for (const rules of ["tuned", "classic", undefined] as const) {
      const { service, storage } = setup();
      const { code, players } = await seatPlayers(service, 2);
      const saved = structuredClone(storage.loadRoom(code)!);
      if (rules === undefined) delete (saved.config as { rules?: unknown }).rules;
      else saved.config = { ...saved.config, rules };
      storage.saveRoom(saved);
      for (const player of players) await service.setReady(code, player.token, true);
      const matchId = (await service.startMatch(code, players[0]!.token)).room.matchId!;
      const revision = storage.loadRoom(code)!.match!.state.config.rulesRevision;
      expect(revision).toBe(rules === "tuned" ? 6 : 5);
      await service.resignMatch(code, players[1]!.token, matchId, "resign");
      const { rematch } = await service.openRematch(code, players[0]!.token, matchId, "open");

      const storageElsewhere = new RoomStorage(":memory:");
      const elsewhere = new RoomService(storageElsewhere);
      const seats = [];
      for (const [name, color] of [
        ["Red", "red"],
        ["Blue", "blue"],
      ] as const)
        seats.push(
          await elsewhere.joinRematch({
            code: rematch!.code,
            rematchId: rematch!.id,
            config: rematch!.config,
            name,
            color,
          }),
        );
      for (const seat of seats)
        await elsewhere.setReady(rematch!.code, requireToken(seat.participantToken), true);
      await elsewhere.startMatch(rematch!.code, requireToken(seats[0]!.participantToken));
      expect(storageElsewhere.loadRoom(rematch!.code)!.match!.state.config.rulesRevision).toBe(
        revision,
      );
    }
  });

  it("rejects an invitation whose id and code do not belong together", async () => {
    const { service } = setup();
    const { code } = await seatPlayers(service, 1);
    const attempt = (target: string) =>
      service.joinRematch({
        code: target,
        rematchId: "3a1f3cf2-6d0e-4a4e-9a55-3f1f4c1f0a11",
        config: configForLength("battle"),
        name: "Intruder",
        color: "blue",
      });
    await expect(attempt(code)).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });
    await expect(attempt("ZZZZZZ")).rejects.toMatchObject({ code: "ROOM_NOT_FOUND" });
  });
});

describe("leaving the lobby", () => {
  it("lets only the host remove a player, and only before the start", async () => {
    const { service } = setup();
    const { code, players } = await seatPlayers(service, 3);
    const [host, second, third] = players;
    await expect(service.removePlayer(code, second!.token, third!.id)).rejects.toMatchObject({
      code: "HOST_ONLY",
    });
    await expect(service.removePlayer(code, host!.token, host!.id)).rejects.toMatchObject({
      code: "INVALID_CONFIG",
    });
    const { room } = await service.removePlayer(code, host!.token, third!.id);
    expect(room.players.map((player) => player.id)).toEqual([host!.id, second!.id]);
    expect(() => service.resumeRoom(code, third!.token)).toThrow(/does not own a seat/);
    // The freed name, colour and corner can be taken again.
    await expect(service.joinRoom(code, "Team 3", "green")).resolves.toBeDefined();

    const started = await startRoom(service, 2);
    await expect(
      service.removePlayer(started.code, started.players[0]!.token, started.players[1]!.id),
    ).rejects.toMatchObject({ code: "ROOM_STARTED" });
    await expect(service.leaveRoom(started.code, started.players[1]!.token)).rejects.toMatchObject({
      code: "ROOM_STARTED",
    });
  });

  it("passes hosting on when the host leaves, and closes the room after the last player", async () => {
    const { service, storage } = setup();
    const { code, players } = await seatPlayers(service, 3);
    await service.leaveRoom(code, players[0]!.token);
    expect(service.publicRoom(code)).toMatchObject({ hostPlayerId: players[1]!.id });
    expect(service.publicRoom(code).players.map((player) => player.isHost)).toEqual([true, false]);
    for (const player of players.slice(1)) await service.setReady(code, player.token, true);
    await service.leaveRoom(code, players[1]!.token);
    await service.leaveRoom(code, players[2]!.token);
    expect(storage.loadRoom(code)).toBeUndefined();
    await expect(service.joinRoom(code, "Late", "red")).rejects.toMatchObject({
      code: "ROOM_NOT_FOUND",
    });
  });
});
