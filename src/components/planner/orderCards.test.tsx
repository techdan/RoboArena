/** The order cards show the numbers of the rules they are given. */

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import { TUNED_RULES } from "../../engine/tunedRules";
import type { WeaponId } from "../../engine/types";
import { HelpProvider } from "../help/HelpProvider";
import { ScanCard } from "./ScanCard";
import { ShotCard } from "./ShotCard";
import { SpecialCard } from "./SpecialCard";

/** Markup without the marks React leaves between pieces of text. */
const render = (card: ReactElement) =>
  renderToStaticMarkup(<HelpProvider>{card}</HelpProvider>).replaceAll("<!-- -->", "");

const actions = { onConfirm: vi.fn(), onCancel: vi.fn() };

const shotCard = (weapon: WeaponId, rules: Ruleset) =>
  render(
    <ShotCard
      {...actions}
      rules={rules}
      arena={makeOpenArena(12, 5)}
      shooter={makeRobot("r1", "team-1", "rifle", { x: 1, y: 2 }, { scanHeading: "E" })}
      shooterName="Rifle"
      target={{ x: 6, y: 2 }}
      locked
      weapon={weapon}
      weapons={[weapon]}
      shots={1}
      maxShots={3}
      ammo="unlimited"
      firingIntervalTicks={rules.weapons[weapon].firingIntervalTicks}
      assumedPosture="upright"
      authorizedContacts={[]}
      onWeapon={vi.fn()}
      onShots={vi.fn()}
    />,
  );

const withWeapon = (weapon: WeaponId, change: Partial<Ruleset["weapons"][WeaponId]>): Ruleset => ({
  ...TUNED_RULES,
  weapons: { ...TUNED_RULES.weapons, [weapon]: { ...TUNED_RULES.weapons[weapon], ...change } },
});

describe("order cards", () => {
  it("give the Rifle's damage under each ruleset", () => {
    // Someone standing in the open takes 4 more than the gun's own roll.
    const { coverDamage } = TUNED_RULES.directFire;
    expect(coverDamage[TUNED_RULES.cover.open.upright]).toBe(4);
    expect(shotCard("rifle", TUNED_RULES)).toContain("26–33 damage");
    expect(shotCard("rifle", ORIGINAL_RULES)).toContain("14–21 damage");
  });

  it("give a blast's reach and damage from the rules", () => {
    const { blast } = TUNED_RULES.weapons["grenade-launcher"];
    const [centre] = blast!.damageAtRadius;
    const wider = withWeapon("grenade-launcher", {
      blast: {
        ...blast!,
        radius: 4,
        damageAtRadius: [{ base: 70, mask: 7 }, ...Array(4).fill(centre)],
      },
    });
    expect(shotCard("grenade-launcher", TUNED_RULES)).toContain(
      `${centre!.base}–${centre!.base + centre!.mask} damage`,
    );
    const html = shotCard("grenade-launcher", wider);
    expect(html).toContain("reaches 4 tiles around");
    expect(html).toContain("70–77 damage");
  });

  it("end the scan slider where the gun's range ends", () => {
    const html = render(
      <ScanCard
        {...actions}
        rules={withWeapon("rifle", { maxRange: 9 })}
        shooterName="Rifle"
        robotClass="rifle"
        weapon="rifle"
        weapons={["rifle"]}
        ammo="unlimited"
        maxDistance={9}
        seconds={3}
        secondsLeft={10}
        onWeapon={vi.fn()}
        onDistance={vi.fn()}
        onSeconds={vi.fn()}
      />,
    );
    expect(html).toMatch(/max="9"/);
    expect(html).not.toMatch(/max="18"/);
  });

  it("give the Time Bomb's reach from the rules", () => {
    const { timeBomb } = TUNED_RULES;
    const html = render(
      <SpecialCard
        {...actions}
        rules={{
          ...TUNED_RULES,
          timeBomb: { ...timeBomb, blast: { ...timeBomb.blast, radius: 7 } },
        }}
        kind="place-bomb"
        robotName="Rifle"
        seconds={3}
        onSeconds={vi.fn()}
      />,
    );
    expect(html).toContain("within 7 tiles");
  });
});
