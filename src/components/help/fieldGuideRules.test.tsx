import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SquadComparison } from "./SquadComparison";
import { GuideRules } from "./GuideRules";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the Field Guide", () => {
  it("shows the robots of the rules on screen", () => {
    const tuned = text(renderToStaticMarkup(<SquadComparison rules="tuned" />));
    const classic = text(renderToStaticMarkup(<SquadComparison rules="classic" />));
    expect(tuned).toContain("Per hit 22–29");
    expect(tuned).toContain("Armor 120 HP");
    expect(classic).toContain("Per hit 10–17");
    expect(classic).not.toContain("Per hit 22–29");
    expect(tuned.match(/Armor 100 HP/g)).toHaveLength(1);
    expect(classic.match(/Armor 100 HP/g)).toHaveLength(2);
  });

  it("names those rules, and says when they are only the default for new rooms", () => {
    const line = (props: Parameters<typeof GuideRules>[0]) =>
      text(renderToStaticMarkup(<GuideRules {...props} />));
    expect(line({ rules: "classic", chosen: true })).toContain("Classic rules");
    expect(line({ rules: "classic", chosen: true })).toContain("10–17");
    expect(line({ rules: "tuned", chosen: true })).toContain("RoboArena rules");
    expect(line({ rules: "tuned", chosen: false })).toContain("New rooms");
    expect(line({ rules: "tuned", chosen: true })).not.toContain("New rooms");
  });
});
