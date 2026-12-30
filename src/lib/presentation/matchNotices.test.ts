import { describe, expect, it } from "vitest";
import type { ProtocolErrorCode } from "../net/protocol";
import { NoAnswerError, RoomRequestError, ServerProtocolError } from "../net/roomConnection";
import {
  connectionLostNotice,
  endedWhilePlanning,
  leaveLobbyPoints,
  listNames,
  playedWithoutYouCopy,
  requestNotice,
  requestReason,
  seatProblem,
  seatProblemCopy,
  showsOldState,
} from "./matchNotices";

const refusal = (code: ProtocolErrorCode, message = "Server words.") =>
  new RoomRequestError(code, message);

describe("match notices", () => {
  it("blames the connection only when the connection is the problem", () => {
    const refusals: readonly ProtocolErrorCode[] = [
      "STALE_TURN",
      "WRONG_PHASE",
      "ORDERS_LOCKED",
      "INVALID_ORDERS",
      "PLAY_ON_CHANGED",
      "RATE_LIMITED",
      "INTERNAL_ERROR",
      "INVALID_MESSAGE",
      "SEAT_LIMIT",
    ];
    for (const code of refusals) {
      const notice = requestNotice(refusal(code), "lock");
      expect(`${notice.title} ${notice.detail}`).not.toMatch(/reconnect|connection|offline/i);
    }
    expect(requestNotice(new NoAnswerError(false)).title).toContain("reach the game server");
    expect(connectionLostNotice(false).title).toContain("offline");
  });

  it("tells a player whether unsent orders are locked, and that they are kept", () => {
    expect(requestNotice(new NoAnswerError(false), "lock").detail).toMatch(/not locked.*kept/);
    expect(requestNotice(new NoAnswerError(false), "save").detail).toMatch(/draft is kept/);
    // Once sent, nobody can know: do not claim either way.
    expect(requestNotice(new NoAnswerError(true), "lock").detail).toMatch(/may have received/);
  });

  it("passes on why orders were refused and gives a support id only when there is one", () => {
    expect(requestNotice(refusal("INVALID_ORDERS", "Too many missiles.")).detail).toMatch(
      /^Too many missiles\. Your draft is kept/,
    );
    const failure = new RoomRequestError("INTERNAL_ERROR", "Raw text", "AB12CD34");
    expect(requestNotice(failure).detail).toContain("AB12CD34");
    expect(requestNotice(refusal("INTERNAL_ERROR")).detail).not.toContain("quote");
  });

  it("asks for a reload only when a reload helps", () => {
    expect(requestNotice(new ServerProtocolError()).action).toBe("reload");
    expect(requestNotice(refusal("INVALID_MESSAGE")).action).toBe("reload");
    expect(requestNotice(refusal("STALE_TURN")).action).toBeUndefined();
  });

  it("refreshes after a refusal that proves this page is behind", () => {
    expect(showsOldState(refusal("STALE_TURN"))).toBe(true);
    expect(showsOldState(refusal("INVALID_ORDERS"))).toBe(false);
    expect(showsOldState(new NoAnswerError(true))).toBe(false);
  });

  it("separates the reasons a device cannot open a match", () => {
    expect(seatProblem(refusal("UNAUTHORIZED"))).toBe("seat-invalid");
    expect(seatProblem(refusal("SIGNED_OUT"))).toBe("signed-out");
    expect(seatProblem(refusal("ROOM_NOT_FOUND"))).toBe("room-missing");
    expect(seatProblem(refusal("STALE_TURN"))).toBeUndefined();
    const titles = (["no-seat", "seat-invalid", "signed-out", "room-missing"] as const).map(
      (problem) => seatProblemCopy(problem).title,
    );
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("explains a match that ended under an open planner", () => {
    expect(endedWhilePlanning(3, ["Bravo"]).detail).toBe(
      "Bravo resigned, so your orders for Turn 3 are not needed any more.",
    );
    expect(endedWhilePlanning(3, []).detail).not.toContain("resigned");
    expect(listNames(["A", "B", "C"])).toBe("A, B and C");
  });

  it("says who hosts, or that the room closes, before a player leaves a lobby", () => {
    expect(leaveLobbyPoints({ isHost: true, otherNames: ["Bravo", "Echo"] }).join(" ")).toContain(
      "Bravo becomes the host",
    );
    expect(leaveLobbyPoints({ isHost: false, otherNames: ["Bravo"] }).join(" ")).not.toContain(
      "host",
    );
    expect(leaveLobbyPoints({ isHost: true, otherNames: [] }).join(" ")).toContain("room closes");
  });

  it("gives the server's own reason alone when no better title exists", () => {
    expect(requestReason(refusal("DUPLICATE_NAME", "Another team uses that name."))).toBe(
      "Another team uses that name.",
    );
    expect(requestReason(refusal("RATE_LIMITED", "Slow down."))).toMatch(/^Too many requests\. /);
    expect(requestReason(refusal("ROOM_NOT_FOUND", "Room not found."))).toMatch(
      /^There is no room with this code\. /,
    );
  });

  it("sums up what happened while a player was away", () => {
    expect(playedWithoutYouCopy([{ turnNumber: 2, placedRobots: 0, lostRobots: 0 }])).toEqual({
      title: "Turn 2 was played without your orders",
      detail:
        "The other teams agreed to play on while you were away. Your robots held still. You lost none.",
    });
    const both = playedWithoutYouCopy([
      { turnNumber: 1, placedRobots: 4, lostRobots: 0 },
      { turnNumber: 2, placedRobots: 0, lostRobots: 1 },
    ]);
    expect(both.title).toContain("Turns 1 to 2");
    expect(both.detail).toContain("4 robots of yours entered");
    expect(both.detail).toContain("You lost 1 robot.");
  });
});
