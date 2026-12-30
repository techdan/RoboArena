"use client";

import { MonitorSmartphone } from "lucide-react";
import { useState, type FormEvent } from "react";
import { formatSeatCode, parseSeatCode } from "../../lib/net/seatLink";
import type { PlayerColor } from "../../lib/setup/validate";
import { BootCampLink } from "../help/BootCampPrompt";
import { FieldGuideButton } from "../help/HelpProvider";
import { ResetLocalData } from "../site/ResetLocalData";
import { RoomCode } from "../site/RoomCode";
import { SiteHeader } from "../site/SiteHeader";
import { TeamColorPicker } from "../site/TeamColorPicker";

/** For a device without a seat: join as a new team, or open a seat held on another device. */
export function ClaimSeat({
  code,
  offeredSeatCode,
  hasSeat,
  error,
  busy,
  onJoin,
  onOpenSeat,
  onDismissSeatCode,
}: {
  readonly code: string;
  /** From a seat link this page was opened with. */
  readonly offeredSeatCode: string | undefined;
  /** This device already plays in this room. */
  readonly hasSeat: boolean;
  readonly error: string | undefined;
  readonly busy: boolean;
  readonly onJoin: (name: string, color: PlayerColor) => void;
  readonly onOpenSeat: (seatCode: string) => void;
  readonly onDismissSeatCode: () => void;
}) {
  const [name, setName] = useState("Azure Unit");
  const [color, setColor] = useState<PlayerColor>("blue");
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState<string>();
  const openingSeat = offeredSeatCode !== undefined || typing;
  const problem = typedError ?? error;

  const openTyped = (event: FormEvent) => {
    event.preventDefault();
    const seatCode = parseSeatCode(typed);
    if (seatCode === undefined) {
      setTypedError("Seat codes have eight letters or numbers, such as ABCD-2345.");
      return;
    }
    setTypedError(undefined);
    onOpenSeat(seatCode);
  };
  const alert =
    problem === undefined ? null : (
      <p className="site-alert" role="alert">
        {problem}
      </p>
    );

  return (
    <main className="site-page site-center-page">
      <div className="site-hero" data-blur="true" aria-hidden="true">
        <div className="site-hero-image" />
      </div>
      <SiteHeader>
        <BootCampLink returnTo={`/room/${code}`} />
        <FieldGuideButton />
      </SiteHeader>
      <div className="site-center">
        <section className="site-panel site-claim" aria-labelledby="claim-title">
          <p className="site-label" data-tone="rail">
            {openingSeat ? "Your seat" : "You’re invited"}
          </p>
          <RoomCode code={code} />
          <h1 id="claim-title" className="site-display site-claim-title">
            {openingSeat ? "Open your seat" : "Claim your seat"}
          </h1>
          {offeredSeatCode !== undefined ? (
            <div className="site-claim-form">
              <p className="room-claim-text">
                This link opens a seat you hold on another device. Both devices keep it, so you can
                go back and forth.
              </p>
              {hasSeat ? (
                <p className="site-alert" data-tone="rail">
                  This device already has a seat in this room. Opening the link puts the linked seat
                  here instead.
                </p>
              ) : null}
              {alert}
              <button
                className="site-button"
                data-variant="go"
                data-size="lg"
                type="button"
                disabled={busy}
                onClick={() => onOpenSeat(offeredSeatCode)}
              >
                <MonitorSmartphone size={16} aria-hidden="true" />
                {busy ? "Opening…" : "Open my seat here"}
              </button>
              <button
                className="site-button"
                data-variant="ghost"
                type="button"
                onClick={onDismissSeatCode}
              >
                {hasSeat ? "Keep the seat on this device" : "Join as a new team instead"}
              </button>
              <p className="site-fine">Seat code {formatSeatCode(offeredSeatCode)} works once.</p>
            </div>
          ) : typing ? (
            <form className="site-claim-form" onSubmit={openTyped}>
              <p className="room-claim-text">
                On the device you play on, choose <strong>Use on another device</strong>. Then type
                the code it shows.
              </p>
              <div className="site-field">
                <label className="site-label" htmlFor="claim-seat-code">
                  Seat code
                </label>
                <input
                  id="claim-seat-code"
                  className="site-input room-seat-input"
                  name="seat-code"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  autoFocus
                  placeholder="ABCD-2345"
                  maxLength={12}
                  value={typed}
                  onChange={(event) => setTyped(event.currentTarget.value.toUpperCase())}
                  required
                />
              </div>
              {alert}
              <button
                className="site-button"
                data-variant="go"
                data-size="lg"
                type="submit"
                disabled={busy}
              >
                {busy ? "Opening…" : "Open my seat"}
              </button>
              <button
                className="site-button"
                data-variant="ghost"
                type="button"
                onClick={() => {
                  setTyping(false);
                  setTypedError(undefined);
                }}
              >
                Join as a new team instead
              </button>
            </form>
          ) : (
            <form
              className="site-claim-form"
              onSubmit={(event) => {
                event.preventDefault();
                onJoin(name, color);
              }}
            >
              <div className="site-field">
                <label className="site-label" htmlFor="claim-team-name">
                  Team name
                </label>
                <input
                  id="claim-team-name"
                  className="site-input"
                  name="team-name"
                  autoComplete="off"
                  spellCheck={false}
                  value={name}
                  maxLength={24}
                  onChange={(event) => setName(event.currentTarget.value)}
                  required
                />
              </div>
              <TeamColorPicker value={color} onChange={setColor} />
              {alert === null ? null : (
                <div className="site-claim-error">
                  {alert}
                  <ResetLocalData />
                </div>
              )}
              <button
                className="site-button"
                data-variant="go"
                data-size="lg"
                type="submit"
                disabled={busy}
              >
                {busy ? "Joining…" : "Join room"}
              </button>
              <button
                className="site-button"
                data-variant="ghost"
                type="button"
                onClick={() => setTyping(true)}
              >
                <MonitorSmartphone size={15} aria-hidden="true" /> I already have a seat
              </button>
              <p className="site-fine">
                Next you pick your corner in the lobby. Up to four teams can join until the host
                starts the match.
              </p>
            </form>
          )}
        </section>
      </div>
    </main>
  );
}
