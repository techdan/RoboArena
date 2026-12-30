import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type { MovieRoster } from "../../lib/explain/roster";
import { healthBand } from "../../lib/presentation/health";
import type { MovieSnapshot } from "../../renderer/animations";
import type { MovieFeed } from "../../renderer/movieFeed";
import { MovieOverlay } from "../replay/MovieOverlay";
import { SquadRail } from "./SquadRail";

const nothing = () => undefined;
const base = makeRobot("r1", "t1", "rifle", { x: 0, y: 0 });
const armor = base.definition.armor;

const railAt = (hp: number): string =>
  renderToStaticMarkup(
    <SquadRail
      robots={[{ ...base, hp }]}
      names={new Map([["r1", "Rifle"]])}
      orders={{ turnNumber: 1, timelines: [] }}
      selectedRobotId="r1"
      budgetTicks={900}
      rules={ORIGINAL_RULES}
      onSelect={nothing}
      onClear={nothing}
    />,
  );

const movieBandAt = (hp: number): string | undefined => {
  const roster: MovieRoster = new Map([
    [
      "r1",
      {
        id: "r1",
        name: "Rifle",
        tag: "Rifle",
        teamId: "t1",
        teamName: "Red Unit",
        teamColor: "red",
        robotClass: "rifle",
        armor,
        own: true,
      },
    ],
  ]);
  const snapshot = {
    tick: 0,
    bombs: [],
    robots: { r1: { hp, destroyed: hp <= 0 } },
  } as unknown as MovieSnapshot;
  const html = renderToStaticMarkup(
    <MovieOverlay
      stage={null}
      feed={{} as MovieFeed}
      roster={roster}
      snapshot={snapshot}
      furniture=""
    />,
  );
  return /data-band="(\w+)"/.exec(html)?.[1];
};

describe("squad list health", () => {
  it("changes colour at the same health as the movie's name tags", () => {
    for (let hp = 1; hp <= armor; hp += 1) expect(healthBand(hp / armor)).toBe(movieBandAt(hp));
  });

  it("colours the bar by health", () => {
    expect(railAt(armor)).toContain('data-band="good"');
    expect(railAt(Math.round(armor * 0.5))).toContain('data-band="worn"');
    expect(railAt(Math.round(armor * 0.2))).toContain('data-band="low"');
  });

  it("says the health in figures too, so colour is never the only sign", () => {
    const hp = Math.round(armor * 0.2);
    expect(railAt(hp)).toMatch(new RegExp(`squad-card-health[^>]*>.*?${hp}<`));
    expect(railAt(hp)).toContain(`Health ${hp} of ${armor}, low`);
    expect(railAt(armor)).toContain(`Health ${armor} of ${armor}"`);
  });
});
