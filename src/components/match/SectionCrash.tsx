"use client";

import { useState } from "react";
import { clearPlannerDraft, loadPlannerDraft } from "../../planner/draft";
import { CrashActions, crashEyebrow } from "../site/CrashPage";
import { MessagePage, MessagePanel } from "../site/MessagePage";
import { ConfirmPanel } from "./ConfirmPanel";

/** In place of a movie that crashed. The page around it still works. */
export function MovieCrash() {
  return (
    <MessagePanel
      eyebrow={crashEyebrow}
      title="The movie stopped working"
      text="Your match and this movie are safe on the server. Try again, or go on without it and watch it later."
      actions={<CrashActions />}
    />
  );
}

/**
 * In place of a planner that crashed. The orders stay in this browser. They can
 * also be what the planner trips over, so there is a way to give them up.
 */
export function PlannerCrash({
  matchId,
  teamId,
  turnNumber,
  savedToServer,
}: {
  readonly matchId: string;
  readonly teamId: string;
  readonly turnNumber: number;
  /** The server holds orders for this turn that the player saved but did not lock. */
  readonly savedToServer: boolean;
}) {
  const [draft] = useState(() => loadPlannerDraft(window.localStorage, matchId, teamId, ""));
  const kept = draft.kind === "restored" && draft.envelope.orders.turnNumber === turnNumber;
  // Orders of an earlier turn, or ones that cannot be read, can stop it as well.
  const discardable = draft.kind === "restored" || draft.kind === "corrupt";
  const [discarding, setDiscarding] = useState(false);
  const opensWith = savedToServer
    ? "The planner opens with the orders you last saved to the server."
    : `No orders for Turn ${turnNumber} are saved on the server, so the planner opens without any.`;
  return (
    <MessagePage
      freshLoad
      eyebrow={crashEyebrow}
      title="The planner stopped working"
      text={
        kept
          ? "Your match is safe on the server. The orders you were giving are saved in this browser, up to your last change. Try again to carry on with them."
          : `Your match is safe on the server. This browser holds no orders for Turn ${turnNumber}. ${opensWith}`
      }
      actions={<CrashActions />}
    >
      {!discardable ? null : discarding ? (
        <ConfirmPanel
          title="Discard the orders saved in this browser?"
          points={["They are deleted for good.", opensWith]}
          confirmLabel="Discard orders"
          tone="danger"
          onConfirm={() => {
            clearPlannerDraft(window.localStorage, matchId, teamId);
            window.location.reload();
          }}
          onCancel={() => setDiscarding(false)}
        />
      ) : (
        <>
          <p>If the planner stops every time, the orders saved in this browser may be the cause.</p>
          <button
            type="button"
            className="site-button"
            data-variant="ghost"
            onClick={() => setDiscarding(true)}
          >
            Discard them…
          </button>
        </>
      )}
    </MessagePage>
  );
}
