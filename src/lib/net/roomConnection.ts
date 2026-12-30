/**
 * One long-lived WebSocket to a room.
 *
 * The server pushes a snapshot whenever something changes, so pages never poll.
 * This class keeps the socket alive across dropped networks, sleeping laptops
 * and suspended iPad tabs, and re-sends requests that were in flight: each keeps
 * its request id, so the server performs it at most once.
 */

import {
  parseClientMessage,
  parseServerMessageJson,
  PROTOCOL_VERSION,
  type ClientMessage,
  type MatchSnapshotMessage,
  type ProtocolErrorCode,
  type RoomLeftMessage,
  type RoomSnapshotMessage,
  type SeatCodeMessage,
  type ServerMessage,
  type TurnMovieMessage,
} from "./protocol";

/** Text frames, not protocol messages: Cloudflare answers them without waking the room. */
const PING = "ping";
const PONG = "pong";
/** Idle time before checking that the connection still works. */
export const PING_INTERVAL_MS = 45_000;
/** Silence after a ping that means the connection is gone. */
export const PONG_TIMEOUT_MS = 8_000;
/** Resolving a large turn can take the server several seconds. */
export const REQUEST_TIMEOUT_MS = 20_000;
export const FIRST_RETRY_MS = 500;
export const LAST_RETRY_MS = 30_000;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A client message without its envelope, which the connection adds. */
export type RoomRequest = DistributiveOmit<ClientMessage, "version" | "requestId">;

const REPLY_KINDS = {
  GetMatchState: "MatchSnapshot",
  SubmitOrders: "MatchSnapshot",
  LockOrders: "MatchSnapshot",
  ResignMatch: "MatchSnapshot",
  TurnResultAcknowledged: "MatchSnapshot",
  SetPlaybackPosition: "MatchSnapshot",
  ProposePlayOn: "MatchSnapshot",
  AgreePlayOn: "MatchSnapshot",
  ClosePlayOn: "MatchSnapshot",
  OpenRematch: "MatchSnapshot",
  GetTurnMovie: "TurnMovie",
  CreateSeatCode: "SeatCode",
  LeaveRoom: "RoomLeft",
  CreateRoom: "RoomSnapshot",
  JoinRoom: "RoomSnapshot",
  JoinRematch: "RoomSnapshot",
  ResumeRoom: "RoomSnapshot",
  UpdatePlayer: "RoomSnapshot",
  UpdateConfig: "RoomSnapshot",
  SetHomeSlot: "RoomSnapshot",
  SetReady: "RoomSnapshot",
  StartMatch: "RoomSnapshot",
  RemovePlayer: "RoomSnapshot",
  RedeemSeatCode: "RoomSnapshot",
  SignOutOtherDevices: "RoomSnapshot",
} as const satisfies Readonly<Record<ClientMessage["kind"], ServerMessage["kind"]>>;

interface Replies {
  readonly MatchSnapshot: MatchSnapshotMessage;
  readonly RoomSnapshot: RoomSnapshotMessage;
  readonly TurnMovie: TurnMovieMessage;
  readonly SeatCode: SeatCodeMessage;
  readonly RoomLeft: RoomLeftMessage;
}
export type ReplyTo<K extends ClientMessage["kind"]> = Replies[(typeof REPLY_KINDS)[K]];

/** The server understood the request and said no. */
export class RoomRequestError extends Error {
  constructor(
    readonly code: ProtocolErrorCode,
    message: string,
    readonly supportId?: string,
  ) {
    super(message);
    this.name = "RoomRequestError";
  }
}

/** This page and the server speak different versions. Only a reload helps. */
export class ServerProtocolError extends Error {
  constructor() {
    super("The room service returned an incompatible protocol response.");
    this.name = "ServerProtocolError";
  }
}

/** No answer arrived. `sent` tells whether the server may have done it anyway. */
export class NoAnswerError extends Error {
  constructor(readonly sent: boolean) {
    super(
      sent ? "The room service did not answer in time." : "The room service could not be reached.",
    );
    this.name = "NoAnswerError";
  }
}

/** `connecting` only before the first success; `outdated` never recovers. */
export type ConnectionStatus = "connecting" | "live" | "retrying" | "outdated";

/** The parts of a browser WebSocket used here, so tests can supply their own. */
export interface RoomSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "close" | "error" | "message",
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
}

export interface RoomConnectionOptions {
  readonly url: string;
  readonly createSocket?: (url: string) => RoomSocketLike;
  /** One-off requests give up on the first failure instead of retrying. */
  readonly reconnect?: boolean;
}

interface PendingRequest {
  readonly message: ClientMessage;
  readonly settle: (result: ServerMessage | Error) => void;
  sent: boolean;
}

const OPEN = 1;

export class RoomConnection {
  readonly #options: RoomConnectionOptions;
  readonly #pending = new Map<string, PendingRequest>();
  readonly #messageListeners = new Set<(message: ServerMessage) => void>();
  readonly #statusListeners = new Set<(status: ConnectionStatus) => void>();
  #socket: RoomSocketLike | undefined;
  #status: ConnectionStatus = "connecting";
  #greeting: (() => RoomRequest | undefined) | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setTimeout> | undefined;
  #retryDelay = FIRST_RETRY_MS;
  #closed = false;

  constructor(options: RoomConnectionOptions) {
    this.#options = options;
  }

  get status(): ConnectionStatus {
    return this.#status;
  }

  /**
   * Connect and stay connected. `greeting` is sent first on every connection:
   * it signs this page in and fetches whatever it missed.
   */
  open(greeting?: () => RoomRequest | undefined): void {
    this.#greeting = greeting;
    this.#connect();
  }

  /** Messages no `request` is waiting for: pushed updates and the greeting's answer. */
  subscribe(listener: (message: ServerMessage) => void): () => void {
    this.#messageListeners.add(listener);
    return () => this.#messageListeners.delete(listener);
  }

  subscribeStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  request<K extends ClientMessage["kind"]>(
    request: Extract<RoomRequest, { readonly kind: K }>,
    requestId: string = crypto.randomUUID(),
  ): Promise<ReplyTo<K>> {
    const message = parseClientMessage({ version: PROTOCOL_VERSION, requestId, ...request });
    return new Promise<ReplyTo<K>>((resolve, reject) => {
      if (this.#closed || this.#status === "outdated") {
        reject(this.#closed ? new NoAnswerError(false) : new ServerProtocolError());
        return;
      }
      const timer = setTimeout(() => settle(new NoAnswerError(pending.sent)), REQUEST_TIMEOUT_MS);
      const settle = (result: ServerMessage | Error) => {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        if (result instanceof Error) reject(result);
        else if (result.kind === "ProtocolError")
          reject(new RoomRequestError(result.code, result.message, result.supportId));
        else if (result.kind === REPLY_KINDS[request.kind]) resolve(result as ReplyTo<K>);
        else reject(new ServerProtocolError());
      };
      const pending: PendingRequest = { message, settle, sent: false };
      this.#pending.set(requestId, pending);
      if (this.#socket?.readyState === OPEN) this.#transmit(this.#socket, pending);
      else this.retryNow();
    });
  }

  /** The browser is back online or the page is visible again: find out where we stand. */
  retryNow(): void {
    if (this.#closed || this.#status === "outdated") return;
    if (this.#socket?.readyState === OPEN) {
      this.#ping(this.#socket);
      return;
    }
    if (this.#socket !== undefined) return;
    this.#retryDelay = FIRST_RETRY_MS;
    this.#connect();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#pingTimer);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(1000);
    for (const pending of [...this.#pending.values()]) {
      pending.settle(new NoAnswerError(pending.sent));
    }
  }

  #setStatus(status: ConnectionStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    for (const listener of [...this.#statusListeners]) listener(status);
  }

  #connect(): void {
    if (this.#closed || this.#socket !== undefined) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    const socket = (this.#options.createSocket ?? ((url) => new WebSocket(url)))(this.#options.url);
    this.#socket = socket;
    socket.addEventListener("open", () => {
      if (this.#socket !== socket) return;
      const greeting = this.#greeting?.();
      if (greeting !== undefined) {
        // Its answer reaches the page through `subscribe`, a refusal included.
        const requestId = crypto.randomUUID();
        socket.send(
          JSON.stringify(parseClientMessage({ version: PROTOCOL_VERSION, requestId, ...greeting })),
        );
      }
      for (const pending of this.#pending.values()) this.#transmit(socket, pending);
      this.#schedulePing(socket);
      this.#setStatus("live");
    });
    socket.addEventListener("message", (event) => {
      if (this.#socket !== socket) return;
      // Anything the server sends proves the connection works.
      this.#retryDelay = FIRST_RETRY_MS;
      this.#schedulePing(socket);
      const text = String(event.data);
      if (text !== PONG) this.#receive(text);
    });
    socket.addEventListener("close", () => this.#lose(socket));
    // Browsers always follow an error with a close.
    socket.addEventListener("error", () => undefined);
  }

  #transmit(socket: RoomSocketLike, pending: PendingRequest): void {
    pending.sent = true;
    socket.send(JSON.stringify(pending.message));
  }

  #receive(text: string): void {
    let message: ServerMessage;
    try {
      message = parseServerMessageJson(text);
    } catch {
      this.#setStatus("outdated");
      const socket = this.#socket;
      this.#socket = undefined;
      clearTimeout(this.#pingTimer);
      socket?.close(1002, "Incompatible room protocol");
      for (const pending of [...this.#pending.values()]) pending.settle(new ServerProtocolError());
      return;
    }
    const pending = this.#pending.get(message.requestId);
    if (pending !== undefined) pending.settle(message);
    else for (const listener of [...this.#messageListeners]) listener(message);
  }

  #lose(socket: RoomSocketLike): void {
    if (this.#socket !== socket) return;
    this.#socket = undefined;
    clearTimeout(this.#pingTimer);
    if (this.#closed) return;
    if (this.#options.reconnect === false) {
      this.close();
      return;
    }
    this.#setStatus(this.#status === "connecting" ? "connecting" : "retrying");
    // Spread reconnects out, so a restarted server is not hit by every page at once.
    const delay = this.#retryDelay * (0.75 + Math.random() * 0.5);
    this.#retryDelay = Math.min(this.#retryDelay * 2, LAST_RETRY_MS);
    this.#retryTimer = setTimeout(() => this.#connect(), delay);
  }

  #schedulePing(socket: RoomSocketLike): void {
    clearTimeout(this.#pingTimer);
    this.#pingTimer = setTimeout(() => this.#ping(socket), PING_INTERVAL_MS);
  }

  /** A half-dead socket stays "open" for minutes, so silence is the only evidence. */
  #ping(socket: RoomSocketLike): void {
    clearTimeout(this.#pingTimer);
    socket.send(PING);
    this.#pingTimer = setTimeout(() => {
      socket.close();
      this.#lose(socket);
    }, PONG_TIMEOUT_MS);
  }
}
