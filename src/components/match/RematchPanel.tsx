"use client";

import { Swords } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { rememberRoom, requestOnce, roomToken } from "../../lib/net/client";
import type { MatchSnapshotMessage, RematchInvitation } from "../../lib/net/protocol";
import { RoomRequestError } from "../../lib/net/roomConnection";
import { requestNotice } from "../../lib/presentation/matchNotices";
import type { PlayerColor } from "../../lib/setup/validate";

/** A new room with the same settings. One press invites everyone; each player joins for themselves. */
export function RematchPanel({
  rematch,
  teams,
  selfPlayerId,
  onOpen,
}: {
  readonly rematch: RematchInvitation | undefined;
  readonly teams: readonly { readonly id: string; readonly name: string; readonly color: string }[];
  readonly selfPlayerId: string;
  readonly onOpen: () => Promise<MatchSnapshotMessage | undefined>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const self = teams.find((team) => team.id === selfPlayerId);
  const opener = teams.find((team) => team.id === rematch?.openedBy);

  const join = async () => {
    if (self === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const invitation = rematch ?? (await onOpen())?.rematch;
      if (invitation === undefined) return;
      const { id: rematchId, code, config } = invitation;
      if (roomToken(code) === null) {
        try {
          const joined = await requestOnce<"JoinRematch">({
            kind: "JoinRematch",
            code,
            rematchId,
            config,
            name: self.name,
            color: self.color as PlayerColor,
          });
          if (joined.participantToken !== undefined) rememberRoom(code, joined.participantToken);
        } catch (caught) {
          // Somebody else took this name or colour there. The room page asks for another.
          const taken =
            caught instanceof RoomRequestError &&
            (caught.code === "DUPLICATE_NAME" || caught.code === "DUPLICATE_COLOR");
          if (!taken) throw caught;
        }
      }
      router.push(`/room/${code}`);
    } catch (caught) {
      setError(
        caught instanceof RoomRequestError && caught.code === "ROOM_STARTED"
          ? "The rematch has already started without your team."
          : caught instanceof RoomRequestError && caught.code === "ROOM_FULL"
            ? "All four seats in the rematch are taken."
            : requestNotice(caught).title,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="room-rematch" data-invited={rematch === undefined ? "false" : "true"}>
      <button
        type="button"
        className="site-button"
        data-variant="go"
        data-size="lg"
        disabled={busy}
        onClick={() => void join()}
      >
        <Swords size={16} aria-hidden="true" />
        {busy ? "Opening…" : rematch === undefined ? "Rematch" : "Join the rematch"}
      </button>
      <p className="site-fine" role="status">
        {error ??
          (rematch === undefined
            ? "Opens a new room with the same settings. Everyone in this match sees an invitation here."
            : `${opener === undefined || opener.id === selfPlayerId ? "You opened" : `${opener.name} opened`} a new room with the same settings: ${rematch.code}. It starts once everyone who joins is ready.`)}
      </p>
    </div>
  );
}
