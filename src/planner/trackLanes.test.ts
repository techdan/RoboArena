import { describe, expect, it } from "vitest";
import { lanesBesideCard, loadLanes, saveLanes } from "./trackLanes";

const memory = (saved: Record<string, string> = {}) => ({
  getItem: (key: string) => saved[key] ?? null,
  setItem: (key: string, value: string) => {
    saved[key] = value;
  },
});

describe("timeline lanes", () => {
  it("opens with only the selected robot's lane", () => {
    expect(loadLanes(memory())).toBe("selected");
    expect(loadLanes(null)).toBe("selected");
    expect(loadLanes(memory({ "roboarena.plannerLanes": "sideways" }))).toBe("selected");
  });

  it("remembers the player's choice", () => {
    const storage = memory();
    saveLanes(storage, "all");
    expect(loadLanes(storage)).toBe("all");
    saveLanes(storage, "selected");
    expect(loadLanes(storage)).toBe("selected");
  });

  it("keeps working where the browser blocks storage", () => {
    const blocked = {
      getItem: (): string | null => {
        throw new Error("blocked");
      },
      setItem: (): void => {
        throw new Error("blocked");
      },
    };
    expect(() => saveLanes(blocked, "all")).not.toThrow();
    expect(loadLanes(blocked)).toBe("selected");
  });

  it("leaves the player's lanes alone while an order is set up, where its card has room", () => {
    const tall = { robots: 4, windowHeight: 900, touch: false };
    expect(lanesBesideCard("all", tall)).toBe("all");
    expect(lanesBesideCard("selected", tall)).toBe("selected");
  });

  it("folds to one lane for the order card on an iPad", () => {
    expect(lanesBesideCard("all", { robots: 4, windowHeight: 820, touch: true })).toBe("selected");
    expect(lanesBesideCard("all", { robots: 4, windowHeight: 768, touch: true })).toBe("selected");
    expect(lanesBesideCard("all", { robots: 6, windowHeight: 900, touch: false })).toBe("selected");
  });
});
