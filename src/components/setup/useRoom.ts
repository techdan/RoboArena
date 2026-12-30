"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  forgetRoom,
  NO_SEAT_TOKEN,
  rememberMatch,
  rememberRoom,
  roomServerUrl,
  roomToken,
} from "../../lib/net/client";
import type { ClientMessage, RoomSnapshotMessage } from "../../lib/net/protocol";
import {
  RoomConnection,
  RoomRequestError,
  type ConnectionStatus,
  type RoomRequest,
} from "../../lib/net/roomConnection";
import { seatCodeFromHash, usedSeatCode } from "../../lib/net/seatLink";
import {
  OUTDATED_NOTICE,
  requestReason,
  SEAT_OPENED_NOTICE,
} from "../../lib/presentation/matchNotices";
import { roomCodeSchema, type PlayerColor } from "../../lib/setup/validate";
import { useNotice } from "../match/useNotice";

type RoomView =
  | { readonly kind: "opening" }
  /** No seat on this device: join, or open an existing seat with a code. */
  | { readonly kind: "claim" }
  | { readonly kind: "lobby"; readonly snapshot: RoomSnapshotMessage }
  | { readonly kind: "missing" };

type RoomChangeKind =
  "SetReady" | "SetHomeSlot" | "UpdatePlayer" | "UpdateConfig" | "RemovePlayer" | "StartMatch";
type RoomChange = {
  [K in RoomChangeKind]: Omit<Extract<RoomRequest, { readonly kind: K }>, "code" | "token">;
}[RoomChangeKind];

/** Why a remembered seat stopped working, said on the join page that replaces it. */
const seatLostReason = (error: RoomRequestError): string | undefined => {
  switch (error.code) {
    case "SEAT_REMOVED":
      return "The host removed your team from this room. You can join again if a seat is free.";
    case "SIGNED_OUT":
      return "You signed this device out. Your seat is still open on your other device.";
    case "UNAUTHORIZED":
      return "The seat saved on this device no longer works. Join again, or open your seat with a code from your other device.";
    default:
      return undefined;
  }
};

/** One room's lobby on this device, kept current by the server. */
export function useRoom(code: string) {
  const router = useRouter();
  const [view, setView] = useState<RoomView>({ kind: "opening" });
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useNotice();
  /** The seat code another device last used, so the window showing it can close. */
  const [usedCode, setUsedCode] = useState<string>();
  /** From a seat link. Nothing is opened until the player asks for it. */
  const [offeredSeatCode, setOfferedSeatCode] = useState<string>();
  const connectionRef = useRef<RoomConnection | null>(null);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    const takeSeatCode = () => {
      const seatCode = seatCodeFromHash(window.location.hash);
      if (seatCode === undefined) return;
      // Out of the address bar and history at once, so it is not shared by accident.
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
      setOfferedSeatCode(seatCode);
    };
    takeSeatCode();
    window.addEventListener("hashchange", takeSeatCode);
    return () => window.removeEventListener("hashchange", takeSeatCode);
  }, []);

  const show = useCallback((snapshot: RoomSnapshotMessage) => {
    if (snapshot.participantToken !== undefined) {
      tokenRef.current = snapshot.participantToken;
      rememberRoom(snapshot.room.code, snapshot.participantToken);
    }
    setView({ kind: "lobby", snapshot });
  }, []);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof RoomRequestError) {
        if (caught.code === "ROOM_NOT_FOUND") {
          forgetRoom(code);
          tokenRef.current = null;
          setError(undefined);
          setView({ kind: "missing" });
          return;
        }
        const lost = tokenRef.current === null ? undefined : seatLostReason(caught);
        if (lost !== undefined) {
          forgetRoom(code);
          tokenRef.current = null;
          setError(lost);
          setView({ kind: "claim" });
          return;
        }
      }
      setError(requestReason(caught));
    },
    [code],
  );

  useEffect(() => {
    tokenRef.current = roomToken(code);
    setError(undefined);
    if (!roomCodeSchema.safeParse(code).success) {
      setView({ kind: "missing" });
      return;
    }
    setView(tokenRef.current === null ? { kind: "claim" } : { kind: "opening" });
    const connection = new RoomConnection({ url: roomServerUrl({ code }) });
    connectionRef.current = connection;
    /** The greeting only asked whether the room exists, because this device has no seat. */
    let askedWithoutSeat = false;
    connection.subscribe((message) => {
      const used = usedSeatCode(message);
      if (used !== undefined) {
        setUsedCode(used);
        setNotice(SEAT_OPENED_NOTICE);
      } else if (message.kind === "RoomSnapshot") show(message);
      else if (message.kind === "ProtocolError") {
        // It does. Never judge a seat by this answer: the player may have joined since.
        if (askedWithoutSeat && message.code === "UNAUTHORIZED") return;
        fail(new RoomRequestError(message.code, message.message, message.supportId));
      }
    });
    connection.subscribeStatus(setStatus);
    setStatus(connection.status);
    const wake = () => {
      if (document.visibilityState === "visible") connection.retryNow();
    };
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    document.addEventListener("visibilitychange", wake);
    connection.open(() => {
      askedWithoutSeat = tokenRef.current === null;
      return { kind: "ResumeRoom", code, token: tokenRef.current ?? NO_SEAT_TOKEN };
    });
    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", wake);
      connection.close();
      if (connectionRef.current === connection) connectionRef.current = null;
    };
  }, [code, fail, setNotice, show]);

  const room = view.kind === "lobby" ? view.snapshot.room : undefined;
  const matchId = room?.phase === "active" ? room.matchId : undefined;
  useEffect(() => {
    if (matchId === undefined || offeredSeatCode !== undefined) return;
    rememberMatch(matchId, code);
    // Replaced, so that Back leaves the match instead of bouncing into it again.
    router.replace(`/match/${matchId}/edit`);
  }, [code, matchId, offeredSeatCode, router]);

  const ask = useCallback(
    <K extends ClientMessage["kind"]>(request: Extract<RoomRequest, { readonly kind: K }>) => {
      const connection = connectionRef.current;
      return connection === null
        ? Promise.reject(new RoomRequestError("UNAUTHORIZED", "This page is closed."))
        : connection.request<K>(request);
    },
    [],
  );
  /** Run one change; resolves to whether it worked. */
  const attempt = useCallback(
    async (work: () => Promise<void>): Promise<boolean> => {
      setBusy(true);
      setError(undefined);
      try {
        await work();
        return true;
      } catch (caught) {
        fail(caught);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [fail],
  );

  const actions = useMemo(() => {
    const seat = () => ({ code, token: tokenRef.current ?? "" });
    return {
      join: (name: string, color: PlayerColor) =>
        attempt(async () => show(await ask<"JoinRoom">({ kind: "JoinRoom", code, name, color }))),
      openSeat: (seatCode: string) =>
        attempt(async () => {
          show(await ask<"RedeemSeatCode">({ kind: "RedeemSeatCode", code, seatCode }));
          setOfferedSeatCode(undefined);
        }),
      dismissSeatCode: () => {
        setOfferedSeatCode(undefined);
        setError(undefined);
      },
      change: (request: RoomChange) =>
        attempt(async () =>
          show(
            (await ask({ ...request, ...seat() } as Extract<
              RoomRequest,
              { readonly kind: RoomChangeKind }
            >)) as RoomSnapshotMessage,
          ),
        ),
      leave: () =>
        attempt(async () => {
          await ask<"LeaveRoom">({ kind: "LeaveRoom", ...seat() });
          tokenRef.current = null;
          forgetRoom(code);
          router.push("/");
        }),
      createSeatCode: () => ask<"CreateSeatCode">({ kind: "CreateSeatCode", ...seat() }),
      signOutOtherDevices: async () => {
        await ask<"SignOutOtherDevices">({ kind: "SignOutOtherDevices", ...seat() });
      },
    };
  }, [ask, attempt, code, router, show]);

  return {
    view,
    status,
    error: status === "outdated" ? OUTDATED_NOTICE.detail : error,
    busy,
    notice,
    dismissNotice: () => setNotice(null),
    usedCode,
    offeredSeatCode,
    /** A seat this device would give up by opening another one. */
    hasSeat: view.kind === "lobby" || view.kind === "opening",
    actions,
  };
}
