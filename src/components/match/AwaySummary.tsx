"use client";

import type { TurnPlayedWithoutYou } from "../../lib/net/protocol";
import { playedWithoutYouCopy } from "../../lib/presentation/matchNotices";

/** What a returning player missed, with the choice to watch it or go straight on. */
export function AwaySummary({
  turns,
  unseenTurnNumbers,
  busy,
  onSkip,
}: {
  readonly turns: readonly TurnPlayedWithoutYou[];
  readonly unseenTurnNumbers: readonly number[];
  readonly busy: boolean;
  readonly onSkip: (throughTurn: number) => void;
}) {
  const { title, detail } = playedWithoutYouCopy(turns);
  const last = unseenTurnNumbers.at(-1);
  return (
    <section className="site-panel room-away" aria-label="While you were away">
      <div>
        <h2>{title}</h2>
        <p>{detail}</p>
      </div>
      {last === undefined ? null : (
        <button
          type="button"
          className="site-button"
          disabled={busy}
          onClick={() => onSkip(last)}
          title="You can still rewatch these turns later"
        >
          Skip {unseenTurnNumbers.length === 1 ? "this movie" : "these movies"}
        </button>
      )}
    </section>
  );
}
