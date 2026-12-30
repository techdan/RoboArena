import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HelpProvider } from "../help/HelpProvider";
import { PlannerMenuItems, type PlannerMenuItemsProps } from "./PlannerMenuItems";

const markup = (props: Partial<PlannerMenuItemsProps> = {}) =>
  renderToStaticMarkup(
    <HelpProvider>
      <PlannerMenuItems roomCode="ABC123" rules="tuned" savedLocally syncing={false} {...props} />
    </HelpProvider>,
  );

const extra = (
  <button type="button" className="planner-menu-item">
    Use on another device
  </button>
);

describe("the planner menu", () => {
  it("puts the page's extra items just above Resign", () => {
    const html = markup({ extras: extra, onResign: vi.fn() });
    const saved = html.indexOf("Saved locally");
    const added = html.indexOf("Use on another device");
    const resign = html.search(/resign/i);
    expect(saved).toBeGreaterThan(-1);
    expect(added).toBeGreaterThan(saved);
    expect(resign).toBeGreaterThan(added);
  });

  it("shows the extra items when there is no Resign", () => {
    const html = markup({ extras: extra });
    expect(html).toContain("Use on another device");
    expect(html).not.toMatch(/resign/i);
  });

  it("holds the sound control on both boards, above Resign", () => {
    for (const props of [{}, { onReplayCoach: vi.fn() }]) {
      const html = markup({ ...props, onResign: vi.fn() });
      expect(html.match(/aria-label="Mute sound"/g)).toHaveLength(1);
      expect(html.indexOf('aria-label="Volume"')).toBeLessThan(html.search(/resign/i));
    }
  });

  it("names the match's rules on both boards", () => {
    for (const props of [{}, { onReplayCoach: vi.fn() }]) {
      expect(markup(props)).toContain("RoboArena rules");
      expect(markup({ ...props, rules: "classic" })).toContain("Classic rules");
    }
  });

  it("sets the status lines apart from what can be pressed", () => {
    const html = markup({ extras: extra, onReplayCoach: vi.fn(), onResign: vi.fn() });
    const status = /<div class="planner-menu-status".*?<\/div>/s.exec(html)?.[0] ?? "";
    for (const line of ["Room ABC123", "RoboArena rules", "Seat verified", "Saved locally"])
      expect(status).toContain(line);
    expect(status).not.toMatch(/<button\b/);
    // The room code is the one thing to press here: the way back to the room.
    expect(status.match(/<a\b[^>]*>[^<]*<\/a>/g)).toHaveLength(1);
    expect(status).toMatch(/<a\b[^>]*href="\/room\/ABC123"[^>]*>Room ABC123<\/a>/);
  });

  it("announces how the plan is saved, also when it cannot be", () => {
    expect(markup()).toMatch(/role="status" aria-live="polite"[^>]*>.*?Saved locally/);
    expect(markup({ savedLocally: false })).toMatch(
      /role="status" aria-live="polite"[^>]*>.*?Memory only — storage unavailable/,
    );
  });

  it("keeps every action together, with Resign last", () => {
    const html = markup({ extras: extra, onReplayCoach: vi.fn(), onResign: vi.fn() });
    const actions = html.slice(html.indexOf("planner-menu-actions"));
    const order = ["Field Guide", "First turn guide", "Use on another device", "Resign"].map(
      (label) => actions.indexOf(label),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("offers the 3D-only items only where the 3D board asks for them", () => {
    expect(markup()).not.toContain("First turn guide");
    expect(markup({ onReplayCoach: vi.fn() })).toContain("First turn guide");
  });
});
