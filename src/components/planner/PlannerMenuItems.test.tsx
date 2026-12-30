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

  it("offers the 3D-only items only where the 3D board asks for them", () => {
    expect(markup()).not.toContain("First turn guide");
    expect(markup({ onReplayCoach: vi.fn() })).toContain("First turn guide");
  });
});
