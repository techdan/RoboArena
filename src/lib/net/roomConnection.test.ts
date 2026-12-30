import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "./protocol";
import {
  LAST_RETRY_MS,
  NoAnswerError,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  RoomConnection,
  RoomRequestError,
  ServerProtocolError,
  type RoomSocketLike,
} from "./roomConnection";

type SocketEvent = "open" | "close" | "error" | "message";

class FakeSocket implements RoomSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  readonly #listeners = new Map<SocketEvent, ((event: { data: unknown }) => void)[]>();

  addEventListener(type: SocketEvent, listener: (event: { data: unknown }) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  emit(type: SocketEvent, data?: unknown): void {
    if (type === "open") this.readyState = 1;
    if (type === "close") this.readyState = 3;
    for (const listener of this.#listeners.get(type) ?? []) listener({ data });
  }
  /** Parsed protocol messages, without keepalive text. */
  messages(): { kind: string; requestId: string }[] {
    return this.sent
      .filter((text) => text.startsWith("{"))
      .map((text) => JSON.parse(text) as { kind: string; requestId: string });
  }
}

const TOKEN = "t".repeat(43);
const resume = { kind: "ResumeRoom", code: "ABC234", token: TOKEN } as const;

const snapshot = (requestId: string): string =>
  JSON.stringify({
    version: 1,
    requestId,
    kind: "RoomSnapshot",
    room: {
      code: "ABC234",
      phase: "setup",
      hostPlayerId: "host",
      config: {
        gameLength: "melee",
        arenaName: "rubble-one",
        formation: "beginner",
        turnLengthSeconds: 15,
      },
      players: [
        { id: "host", name: "Host", color: "red", ready: false, connected: true, isHost: true },
      ],
    },
    selfPlayerId: "host",
  } satisfies ServerMessage);

const setup = (options: { readonly reconnect?: boolean } = {}) => {
  const sockets: FakeSocket[] = [];
  const connection = new RoomConnection({
    url: "ws://rooms/ABC234",
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    ...options,
  });
  const statuses: string[] = [];
  connection.subscribeStatus((status) => statuses.push(status));
  return { connection, sockets, statuses, latest: () => sockets.at(-1)! };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a long-lived room connection", () => {
  it("greets on every connection and passes on what the server pushes", () => {
    const { connection, latest, sockets, statuses } = setup();
    const received: string[] = [];
    connection.subscribe((message) => received.push(message.requestId));
    connection.open(() => resume);
    latest().emit("open");
    expect(latest().messages()).toMatchObject([{ kind: "ResumeRoom" }]);
    latest().emit("message", snapshot("broadcast"));
    expect(received).toEqual(["broadcast"]);

    latest().emit("close");
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    latest().emit("open");
    expect(latest().messages()).toMatchObject([{ kind: "ResumeRoom" }]);
    expect(statuses).toEqual(["live", "retrying", "live"]);
  });

  it("re-sends an unanswered request with the same id after a dropped connection", async () => {
    const { connection, latest } = setup();
    connection.open();
    latest().emit("open");
    const answer = connection.request(resume, "request-1");
    latest().emit("close");
    vi.advanceTimersByTime(500);
    latest().emit("open");
    expect(latest().messages()).toMatchObject([{ kind: "ResumeRoom", requestId: "request-1" }]);
    latest().emit("message", snapshot("request-1"));
    await expect(answer).resolves.toMatchObject({ kind: "RoomSnapshot" });
    latest().emit("close");
    vi.advanceTimersByTime(1000);
    latest().emit("open");
    expect(latest().messages()).toEqual([]);
  });

  it("waits longer between attempts, up to half a minute, and starts over once it works", () => {
    const { connection, sockets, latest } = setup();
    connection.open();
    const waits: number[] = [];
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const count = sockets.length;
      latest().emit("close");
      let waited = 0;
      while (sockets.length === count) {
        vi.advanceTimersByTime(100);
        waited += 100;
      }
      waits.push(waited);
    }
    expect(waits.slice(0, 4)).toEqual([500, 1000, 2000, 4000]);
    expect(waits.at(-1)).toBe(LAST_RETRY_MS);
    latest().emit("open");
    latest().emit("message", "pong");
    const count = sockets.length;
    latest().emit("close");
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(count + 1);
  });

  it("notices a connection that died silently", () => {
    const { connection, latest, sockets, statuses } = setup();
    connection.open();
    latest().emit("open");
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    expect(latest().sent).toEqual(["ping"]);
    latest().emit("message", "pong");
    vi.advanceTimersByTime(PING_INTERVAL_MS + PONG_TIMEOUT_MS - 1);
    expect(statuses).toEqual(["live"]);
    vi.advanceTimersByTime(1);
    expect(statuses).toEqual(["live", "retrying"]);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    // The dead socket's late events are ignored.
    sockets[0]!.emit("close");
    expect(sockets).toHaveLength(2);
  });

  it("reconnects at once when the page wakes up", () => {
    const { connection, latest, sockets } = setup();
    connection.open();
    for (let attempt = 0; attempt < 7; attempt += 1) {
      latest().emit("close");
      vi.advanceTimersByTime(LAST_RETRY_MS);
    }
    latest().emit("close");
    const count = sockets.length;
    connection.retryNow();
    expect(sockets).toHaveLength(count + 1);
    connection.retryNow();
    expect(sockets).toHaveLength(count + 1);
    latest().emit("open");
    connection.retryNow();
    expect(latest().sent).toEqual(["ping"]);
  });

  it("reports a refusal with its code", async () => {
    const { connection, latest } = setup();
    connection.open();
    latest().emit("open");
    const answer = connection.request(resume, "request-1");
    latest().emit(
      "message",
      JSON.stringify({
        version: 1,
        requestId: "request-1",
        kind: "ProtocolError",
        code: "UNAUTHORIZED",
        message: "No seat.",
      }),
    );
    await expect(answer).rejects.toBeInstanceOf(RoomRequestError);
    await expect(answer).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("says whether an unanswered request may have arrived", async () => {
    const { connection, latest } = setup();
    connection.open();
    const unsent = connection.request(resume);
    const early = expect(unsent).rejects.toMatchObject({ name: "NoAnswerError", sent: false });
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    await early;
    latest().emit("open");
    const late = connection.request(resume);
    const answered = expect(late).rejects.toMatchObject({ name: "NoAnswerError", sent: true });
    vi.advanceTimersByTime(REQUEST_TIMEOUT_MS);
    await answered;
  });

  it("stops for good when the server speaks another version", async () => {
    const { connection, latest, sockets, statuses } = setup();
    connection.open();
    latest().emit("open");
    const answer = connection.request(resume);
    latest().emit("message", JSON.stringify({ version: 2, kind: "Surprise" }));
    await expect(answer).rejects.toBeInstanceOf(ServerProtocolError);
    expect(statuses).toEqual(["live", "outdated"]);
    latest().emit("close");
    connection.retryNow();
    vi.advanceTimersByTime(LAST_RETRY_MS * 2);
    expect(sockets).toHaveLength(1);
    await expect(connection.request(resume)).rejects.toBeInstanceOf(ServerProtocolError);
  });

  it("gives up at once when asked not to retry, and after it is closed", async () => {
    const { connection, latest, sockets } = setup({ reconnect: false });
    connection.open();
    const answer = connection.request(resume);
    latest().emit("error");
    latest().emit("close");
    await expect(answer).rejects.toBeInstanceOf(NoAnswerError);
    vi.advanceTimersByTime(LAST_RETRY_MS * 2);
    expect(sockets).toHaveLength(1);
    await expect(connection.request(resume)).rejects.toBeInstanceOf(NoAnswerError);
  });
});
