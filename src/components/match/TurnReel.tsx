"use client";

/** More chips than this do not fit the match bar on a tablet; the rest go in a menu. */
const MOST_CHIPS = 3;

/** Rewatch earlier turns as separate movies. The latest turn stays the default. */
export function TurnReel({
  turns,
  currentTurn,
  selectedTurn,
  loadingTurn,
  onSelect,
}: {
  /** Turns already watched, oldest first. */
  readonly turns: readonly number[];
  /** The turn the page plays by default; listed last as "new". */
  readonly currentTurn: number | null;
  readonly selectedTurn: number | null;
  readonly loadingTurn: number | null;
  readonly onSelect: (turnNumber: number | null) => void;
}) {
  if (turns.length === 0) return null;
  const chips = turns.slice(-MOST_CHIPS);
  const older = turns.slice(0, -MOST_CHIPS);
  return (
    <nav className="site-reel" aria-label="Rewatch earlier turns">
      <span className="site-label">Rewatch</span>
      {older.length === 0 ? null : (
        <select
          className="site-button room-reel-select"
          data-size="chip"
          aria-label="Older turns"
          value={selectedTurn !== null && older.includes(selectedTurn) ? selectedTurn : ""}
          onChange={(event) => onSelect(Number(event.currentTarget.value))}
        >
          <option value="" disabled>
            Older
          </option>
          {older.map((turn) => (
            <option key={turn} value={turn}>
              Turn {turn}
            </option>
          ))}
        </select>
      )}
      {chips.map((turn) => (
        <button
          key={turn}
          type="button"
          className="site-button"
          data-size="chip"
          aria-pressed={selectedTurn === turn}
          aria-busy={loadingTurn === turn}
          aria-label={`Turn ${turn}`}
          onClick={() => onSelect(turn)}
        >
          {loadingTurn === turn ? "…" : `T${turn}`}
        </button>
      ))}
      {currentTurn !== null ? (
        <button
          type="button"
          className="site-button"
          data-size="chip"
          aria-pressed={selectedTurn === null}
          aria-label={`Turn ${currentTurn}, latest`}
          onClick={() => onSelect(null)}
        >
          T{currentTurn} · new
        </button>
      ) : null}
    </nav>
  );
}
