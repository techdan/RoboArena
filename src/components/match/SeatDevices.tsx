"use client";

import { Copy, MonitorSmartphone, Share2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SeatCodeMessage } from "../../lib/net/protocol";
import { RoomRequestError } from "../../lib/net/roomConnection";
import { requestNotice, SEAT_OPENED_NOTICE } from "../../lib/presentation/matchNotices";
import { formatSeatCode, seatLink } from "../../lib/net/seatLink";
import { ConfirmPanel } from "./ConfirmPanel";
import { copyText, shareLink, usesShareSheet } from "./share";

interface SeatDevicesProps {
  readonly roomCode: string;
  /** The seat code another device last used. */
  readonly usedCode: string | undefined;
  readonly onCreateCode: () => Promise<SeatCodeMessage>;
  readonly onSignOutOthers: () => Promise<void>;
  /** Class of the menu or toolbar the button sits in. */
  readonly buttonClass?: string;
}

/** Opens the same seat on another device, and signs other devices out again. */
export function SeatDevices(props: SeatDevicesProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={props.buttonClass ?? "site-button"}
        {...(props.buttonClass === undefined ? { "data-variant": "ghost" } : {})}
        onClick={() => setOpen(true)}
      >
        <MonitorSmartphone size={15} aria-hidden="true" /> Use on another device
      </button>
      {open ? <SeatDevicesDialog {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const minutesLeft = (expiresAt: number, now: number): number =>
  Math.max(0, Math.ceil((expiresAt - now) / 60_000));

function SeatDevicesDialog({
  roomCode,
  usedCode,
  onCreateCode,
  onSignOutOthers,
  onClose,
}: SeatDevicesProps & { readonly onClose: () => void }) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [issued, setIssued] = useState<{
    readonly seatCode: string;
    readonly expiresAt: number;
  } | null>(null);
  // The dialog itself hands the focus back to the button that opened it, but only
  // while it is still on the page.
  const close = useCallback(() => {
    ref.current?.close();
    onClose();
  }, [onClose]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
    // The planner's one-key orders listen on the window. Keys pressed here still
    // work the buttons, but must not plan anything on the board behind.
    const keepKey = (event: KeyboardEvent) => event.stopPropagation();
    window.addEventListener("keydown", keepKey, { capture: true });
    return () => {
      window.removeEventListener("keydown", keepKey, { capture: true });
      dialog?.close();
    };
  }, []);
  useEffect(() => {
    if (issued === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [issued]);

  // The code on show did its job. The page behind says so.
  const used = issued !== null && issued.seatCode === usedCode;
  useEffect(() => {
    if (!used) return;
    if (confirmingSignOut) {
      setIssued(null);
      setMessage(`${SEAT_OPENED_NOTICE.title}.`);
    } else close();
  }, [close, confirmingSignOut, used]);

  const explain = (caught: unknown) => {
    if (caught instanceof RoomRequestError) setMessage(caught.message);
    else {
      const { title, detail } = requestNotice(caught);
      setMessage(`${title}. ${detail}`);
    }
  };
  const createCode = async () => {
    setBusy(true);
    setMessage(undefined);
    try {
      const { seatCode, validForSeconds } = await onCreateCode();
      const createdAt = Date.now();
      setNow(createdAt);
      setIssued({ seatCode, expiresAt: createdAt + validForSeconds * 1000 });
    } catch (caught) {
      explain(caught);
    } finally {
      setBusy(false);
    }
  };
  const signOutOthers = async () => {
    setBusy(true);
    setMessage(undefined);
    try {
      await onSignOutOthers();
      setConfirmingSignOut(false);
      setIssued(null);
      setMessage("Done. Your seat is open on this device only.");
    } catch (caught) {
      explain(caught);
    } finally {
      setBusy(false);
    }
  };
  const expired = issued !== null && now >= issued.expiresAt;
  const link = issued === null ? "" : seatLink(window.location.origin, roomCode, issued.seatCode);

  return (
    <dialog
      ref={ref}
      className="room-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="room-dialog-body">
        <header>
          <h2 id={titleId}>Use on another device</h2>
          <button
            type="button"
            className="site-button"
            data-variant="ghost"
            data-size="icon"
            aria-label="Close"
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p>
          Play the same seat from a tablet or a second computer. This device keeps the seat too, so
          you can go back and forth.
        </p>
        {issued === null || expired ? (
          <>
            {expired ? <p className="site-alert">That code has expired.</p> : null}
            <button
              type="button"
              className="site-button"
              data-variant="go"
              data-size="lg"
              disabled={busy}
              onClick={() => void createCode()}
            >
              {busy
                ? "Making a code…"
                : issued === null
                  ? "Make a link and code"
                  : "Make a new one"}
            </button>
            <p className="site-fine">Works once, for ten minutes.</p>
          </>
        ) : (
          <>
            <div className="room-seat-code">
              <span className="site-label">Seat code for room {roomCode}</span>
              <output aria-label={issued.seatCode.split("").join(" ")}>
                {formatSeatCode(issued.seatCode)}
              </output>
              <span className="site-fine" role="status">
                Works once. {minutesLeft(issued.expiresAt, now)} min left.
              </span>
            </div>
            <div className="site-confirm-actions">
              <button
                type="button"
                className="site-button"
                data-variant="go"
                // The button that had the focus is gone.
                autoFocus
                onClick={() => {
                  void shareLink({
                    title: "RoboArena seat",
                    text: "Open my RoboArena seat on this device",
                    url: link,
                  }).then((result) => {
                    if (result === "copied")
                      setMessage("Link copied. Open it on your other device.");
                    if (result === "failed")
                      setMessage("The link could not be copied. Type the code instead.");
                  });
                }}
              >
                <Share2 size={15} aria-hidden="true" />{" "}
                {usesShareSheet() ? "Send link" : "Copy link"}
              </button>
              <button
                type="button"
                className="site-button"
                data-variant="ghost"
                onClick={() =>
                  void copyText(issued.seatCode).then((copied) =>
                    setMessage(copied ? "Code copied." : "The code could not be copied."),
                  )
                }
              >
                <Copy size={15} aria-hidden="true" /> Copy code
              </button>
            </div>
            <p>
              Open the link there. Or go to room <strong>{roomCode}</strong> there, choose{" "}
              <strong>I already have a seat</strong> and type the code. Anyone with it can play your
              seat, so send it only to yourself.
            </p>
          </>
        )}
        {message === undefined ? null : (
          <p className="room-dialog-message" role="status">
            {message}
          </p>
        )}
        {confirmingSignOut ? (
          <ConfirmPanel
            title="Sign out your other devices?"
            points={[
              "Every other device with this seat stops working in this room.",
              "Orders not yet saved to the server on those devices are lost.",
              "An unused seat code stops working. This device stays signed in.",
            ]}
            confirmLabel="Sign them out"
            tone="danger"
            busy={busy}
            onCancel={() => setConfirmingSignOut(false)}
            onConfirm={() => void signOutOthers()}
          />
        ) : (
          <button
            type="button"
            className="site-button"
            data-variant="ghost"
            onClick={() => setConfirmingSignOut(true)}
          >
            Sign out other devices…
          </button>
        )}
      </div>
    </dialog>
  );
}
