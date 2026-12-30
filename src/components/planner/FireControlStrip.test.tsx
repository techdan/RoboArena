import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import { AimFireControls, ScanFireControls } from "./FireControlStrip";
import { TargetingLegend } from "./TargetingLegend";

const noop = vi.fn();

describe("compact fire controls", () => {
  it("renders Scan's only inputs without a redundant weapon selector", () => {
    const html = renderToStaticMarkup(
      <ScanFireControls
        rules={ORIGINAL_RULES}
        weapon="rifle"
        maxDistance={12}
        seconds={10}
        onDistanceChange={noop}
        onSecondsChange={noop}
        onCancel={noop}
        onConfirm={noop}
      />,
    );
    expect(html).toContain("Scan &amp; Fire");
    expect(html).toContain("Rifle");
    expect(html).toContain('name="scan-maximum-distance"');
    expect(html).toContain('name="scan-seconds"');
    expect(html).not.toContain("<select");
    expect(html).not.toContain("Target posture");
  });

  it("keeps Aim review disabled until a legal target exists", () => {
    const html = renderToStaticMarkup(
      <AimFireControls
        weapon="rifle"
        target={null}
        shots={3}
        maxShots={12}
        firingIntervalTicks={30}
        canReview={false}
        onShotsChange={noop}
        onCancel={noop}
        onReview={noop}
      />,
    );
    expect(html).toContain("Choose tile");
    expect(html).toContain('name="aim-fire-seconds"');
    expect(html).toContain('value="1.5"');
    expect(html).toContain("3 shots");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Review<\/button>/);
  });

  it("labels Burst fire time as bursts instead of generic shots", () => {
    const html = renderToStaticMarkup(
      <AimFireControls
        weapon="burst-gun"
        target={{ x: 4, y: 2 }}
        shots={3}
        maxShots={12}
        firingIntervalTicks={15}
        canReview
        onShotsChange={noop}
        onCancel={noop}
        onReview={noop}
      />,
    );
    expect(html).toContain("3 bursts");
    expect(html).not.toContain("bullets");
  });
});

describe("targeting map legend", () => {
  it("keeps chance bands, blocked states and the assumed posture over the map", () => {
    const html = renderToStaticMarkup(
      <TargetingLegend
        overlay={{
          mode: "scan",
          origin: { x: 2, y: 2 },
          heading: "E",
          maxDistance: 12,
          weapon: "rifle",
          target: null,
          seconds: 10,
          opportunityTicks: 20,
          assumedPosture: "upright",
          resolution: "direct-hit-roll",
          tiles: [],
        }}
        onAssumedPosture={noop}
        onBlockBoardHover={noop}
      />,
    );
    expect(html).toContain('aria-label="Targeting overlay legend"');
    expect(html).toContain("Chance to hit");
    expect(html).toContain("75–94%");
    expect(html).toContain("Behind robot");
    // The posture trio is icon-only; the names live on the buttons.
    expect(html).toContain("<legend>If it is</legend>");
    expect(html).toContain('aria-label="Odds against a standing robot"');
    expect(html).toContain("posture-silhouette");
  });
});
