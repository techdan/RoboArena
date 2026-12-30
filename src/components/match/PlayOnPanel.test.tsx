import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PlayOnStatus } from "../../lib/net/protocol";
import { PlayOnPanel } from "./PlayOnPanel";

const teams = [
  { id: "a", name: "Alpha Unit" },
  { id: "b", name: "Bravo Guard" },
  { id: "c", name: "Charlie Line" },
];
const render = (playOn: PlayOnStatus) =>
  renderToStaticMarkup(
    <PlayOnPanel
      playOn={playOn}
      teams={teams}
      selfPlayerId="a"
      turnNumber={3}
      busy={false}
      onPropose={() => undefined}
      onAgree={() => undefined}
      onClose={() => undefined}
    />,
  );

describe("the offer to play on", () => {
  const voterIds = ["a", "b"];
  const absentPlayerIds = ["c"];

  it("never names the team that has not locked as the reason for the wait", () => {
    const offer = render({ status: "available", voterIds, absentPlayerIds });
    const vote = render({
      status: "open",
      voteId: "vote",
      proposedBy: "b",
      agreedPlayerIds: ["b"],
      voterIds,
      absentPlayerIds,
    });
    for (const html of [offer, vote]) {
      expect(html).toContain("There is no hurry.");
      expect(html).not.toContain("Charlie Line");
    }
    expect(vote).toContain("Bravo Guard asks to play Turn 3 now.");
  });
});
