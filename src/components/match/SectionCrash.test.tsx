import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plannerDraftKey, savePlannerDraft } from "../../planner/draft";
import { CrashPage } from "../site/CrashPage";
import { MatchSectionBoundary } from "./MatchSectionBoundary";
import { PlannerCrash } from "./SectionCrash";

const browserWith = (values: Map<string, string>) => {
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  vi.stubGlobal("window", { localStorage });
  return localStorage;
};
const planner = (savedToServer: boolean) =>
  renderToStaticMarkup(
    <PlannerCrash matchId="m" teamId="t" turnNumber={3} savedToServer={savedToServer} />,
  );

afterEach(() => vi.unstubAllGlobals());

describe("a crash", () => {
  it("shows what is kept and two ways on, and nothing of the error itself", () => {
    const page = renderToStaticMarkup(<CrashPage error={new Error("tiles[3] is undefined")} />);
    expect(page).toContain("safe on the server, and so are the orders you locked");
    expect(page).toContain("saved in this browser after every change");
    expect(page).toContain("Try again");
    expect(page.match(/<a [^>]*href="\/"/g)).toHaveLength(2);
    expect(page).not.toContain("tiles[3]");
  });

  it("swaps only the section that crashed", () => {
    const boundary = new MatchSectionBoundary({
      section: "movie",
      resetKey: "1",
      fallback: "crashed",
      children: "movie",
    });
    expect(boundary.render()).toBe("movie");
    boundary.state = MatchSectionBoundary.getDerivedStateFromError();
    expect(boundary.render()).toBe("crashed");
  });
});

describe("a crashed planner", () => {
  it("keeps the orders in this browser and discards them only after a second step", () => {
    const values = new Map<string, string>();
    savePlannerDraft(browserWith(values), "m", "t", {
      authoritativeRevision: "r",
      orders: { turnNumber: 3, timelines: [] },
    });
    const page = planner(false);
    expect(page).toContain("saved in this browser, up to your last change");
    expect(page).toContain("Discard them…");
    expect(page).not.toContain("deleted for good");
    expect(values.size).toBe(1);
  });

  it("promises only orders that this browser really holds", () => {
    browserWith(new Map());
    expect(planner(false)).toContain("This browser holds no orders for Turn 3");
    expect(planner(false)).toContain("opens without any");
    expect(planner(true)).toContain("opens with the orders you last saved to the server");
    expect(planner(true)).not.toContain("Discard");
  });

  it("offers to discard an old or unreadable draft without calling it kept", () => {
    const values = new Map<string, string>();
    savePlannerDraft(browserWith(values), "m", "t", {
      authoritativeRevision: "r",
      orders: { turnNumber: 2, timelines: [] },
    });
    for (const spoil of [false, true]) {
      if (spoil) values.set(plannerDraftKey("m", "t"), "{broken");
      expect(planner(false)).toContain("holds no orders for Turn 3");
      expect(planner(false)).toContain("Discard them…");
    }
  });
});
