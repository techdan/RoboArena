import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playMatchSound, soundForChange } from "./matchSounds";
import { playInterfaceSound } from "./useSound";

vi.mock("./useSound", () => ({ playInterfaceSound: vi.fn(() => true) }));

type Moment = Parameters<typeof soundForChange>[1];

const at = (status: Moment["status"], more: Partial<Moment> = {}): Moment => ({
  status,
  locked: false,
  selfPlayerId: "me",
  match: {
    teams: [
      { id: "me", side: 1 },
      { id: "them", side: 2 },
    ],
  },
  ...more,
});
const planning = at("planning");
const waiting = at("waiting", { locked: true });
const ready = at("turn-ready");
const won = at("finished", { outcome: "won", winningSide: 1 });

describe("which change in a match is heard", () => {
  it("says nothing about what was already so when the page opened", () => {
    for (const now of [planning, waiting, ready, won])
      expect(soundForChange(undefined, now)).toBeNull();
  });

  it("announces a movie that becomes ready while the page is open", () => {
    expect(soundForChange(waiting, ready)).toBe("turn-ready");
    // The others played the turn on without this player.
    expect(soundForChange(planning, ready)).toBe("turn-ready");
    // A player who is out follows along without ever locking.
    expect(soundForChange(at("waiting"), ready)).toBe("turn-ready");
  });

  it("does not announce a movie again, or another one behind it", () => {
    expect(soundForChange(ready, ready)).toBeNull();
  });

  it("confirms a lock once the server has it", () => {
    expect(soundForChange(planning, waiting, true)).toBe("locked-in");
    // Locked on another device, or the answer was lost with the connection.
    expect(soundForChange(planning, waiting)).toBe("locked-in");
  });

  it("makes one sound, not two, for the lock that completes a turn", () => {
    expect(soundForChange(planning, ready, true)).toBe("locked-in");
    expect(soundForChange(ready, ready)).toBeNull();
  });

  it("does not confirm a lock twice when the answer follows a reconnection", () => {
    expect(soundForChange(waiting, waiting, true)).toBeNull();
    expect(soundForChange(ready, ready, true)).toBeNull();
  });

  it("does not take a resignation for a lock", () => {
    expect(soundForChange(planning, at("waiting"))).toBeNull();
  });

  it("is silent when the next turn opens and when saved orders come back", () => {
    expect(soundForChange(ready, planning)).toBeNull();
    expect(soundForChange(planning, planning)).toBeNull();
  });

  it("plays the win for the winner only", () => {
    expect(soundForChange(ready, won)).toBe("victory");
    // Everyone else resigned while this player was planning.
    expect(soundForChange(planning, won)).toBe("victory");
    expect(soundForChange(ready, { ...won, winningSide: 2 })).toBeNull();
    expect(soundForChange(ready, at("finished", { outcome: "draw" }))).toBeNull();
    expect(soundForChange(ready, at("finished"))).toBeNull();
  });
});

describe("the win is heard once per match on a device", () => {
  const play = vi.mocked(playInterfaceSound);
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
      },
    });
    play.mockReset().mockReturnValue(true);
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("is not repeated by a second tab, but is heard for the next match", () => {
    playMatchSound("one", ready, won);
    playMatchSound("one", ready, won);
    expect(play.mock.calls).toEqual([["victory"]]);
    playMatchSound("two", ready, won);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("is not used up by a tab in the background, which stays silent", () => {
    play.mockReturnValueOnce(false);
    playMatchSound("one", ready, won);
    playMatchSound("one", ready, won);
    playMatchSound("one", ready, won);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("still plays when storage is blocked", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("blocked");
      },
    });
    playMatchSound("one", ready, won);
    expect(play).toHaveBeenCalledOnce();
  });
});
