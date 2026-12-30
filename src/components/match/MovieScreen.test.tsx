/** What stands around a turn's movie belongs to that turn. */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createCannedMovie } from "../../lib/replays/cannedMovie";
import { serializeMatchState } from "../../lib/net/protocol";
import { MovieScreen } from "./MovieScreen";

vi.mock("../MovieExperience", () => ({ MovieExperience: () => null }));

type Props = Parameters<typeof MovieScreen>[0];

const { initialState } = await createCannedMovie();
const self = initialState.teams[0]!;

const page = (unseenTurnNumbers: readonly number[]): string =>
  renderToStaticMarkup(
    <MovieScreen
      snapshot={
        { selfPlayerId: self.id, revision: 1, unseenTurnNumbers } as unknown as Props["snapshot"]
      }
      match={initialState}
      turn={
        {
          turnNumber: 1,
          initialState: serializeMatchState(initialState),
          events: [],
          playbackTick: 0,
        } as unknown as Props["turn"]
      }
      rewatch={null}
      busy={false}
      actions={{} as Props["actions"]}
    />,
  );

describe("the page around a movie", () => {
  it("shows how the teams stand after the newest turn", () => {
    expect(page([1])).toContain(`${self.name} (you)`);
  });

  it("does not show a later turn's losses while its movie is still unwatched", () => {
    expect(page([1, 2, 3])).not.toContain(`${self.name} (you)`);
  });
});
