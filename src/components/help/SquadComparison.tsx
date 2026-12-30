import { ChevronDown } from "lucide-react";
import {
  formatRange,
  formatSeconds,
  squadPrimer,
  squadStatBars,
  squadStats,
  type ClassStats,
} from "../../lib/help/bootCamp";
import { rulesetFor } from "../../lib/setup/rulesChoice";
import { RULES_CHOICES, type RulesChoice } from "../../lib/setup/validate";

const squadUnder = (choice: RulesChoice) => {
  const rules = rulesetFor(choice);
  const squad = squadStats(rules);
  return {
    squad,
    bars: squadStatBars(squad),
    primer: new Map(squadPrimer(rules).map((card) => [card.robotClass, card])),
  };
};
const SQUADS = new Map(RULES_CHOICES.map((choice) => [choice, squadUnder(choice)]));

const ammoLabel = (stats: ClassStats): string =>
  stats.ammo === "unlimited" ? "Unlimited" : `${stats.ammo} per match`;

/**
 * Field Guide Robots tab: the four v1 classes as Boot Camp shows them (arena
 * portrait, job, three ratings), with the full catalog numbers one tap away.
 * Every number comes from the rules on screen through `lib/help/bootCamp`.
 */
export function SquadComparison({ rules }: { readonly rules: RulesChoice }) {
  const { squad, bars: allBars, primer } = SQUADS.get(rules)!;
  return (
    <ul className="guide-squad" aria-label="The four robots">
      {squad.map((stats) => {
        const card = primer.get(stats.robotClass);
        const bars = allBars.get(stats.robotClass) ?? [];
        if (card === undefined) return null;
        return (
          <li key={stats.robotClass} className="guide-robot" data-class={stats.robotClass}>
            <img
              className="guide-robot-portrait"
              src={`/assets/site/robots/${stats.robotClass}.jpg`}
              alt={`${stats.label} robot in the arena`}
              width={150}
              height={150}
            />
            <div className="guide-robot-body">
              <p className="guide-robot-role">{card.role}</p>
              <h3 className="guide-robot-name">{stats.label}</h3>
              <p className="guide-robot-job">{card.job}</p>
              <dl className="site-squad-ratings">
                {card.ratings.map((rating) => (
                  <div key={rating.label}>
                    <dt>{rating.label}</dt>
                    <dd aria-label={`${rating.label} ${rating.dots} of 5`}>
                      {Array.from({ length: 5 }, (_, index) => (
                        <span key={index} data-on={index < rating.dots} aria-hidden="true" />
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
              <span className="site-squad-weapon">{card.weapon}</span>
            </div>
            <details className="guide-robot-numbers">
              <summary>
                Full numbers <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <ul
                className="guide-robot-bars"
                aria-label={`${stats.label} stats compared with the squad`}
              >
                {bars.map((bar) => (
                  <li key={bar.id}>
                    <span>{bar.label}</span>
                    <span className="guide-robot-track" aria-hidden="true">
                      <span style={{ width: `${Math.round(bar.fill * 100)}%` }} />
                    </span>
                    <strong>{bar.value}</strong>
                  </li>
                ))}
              </ul>
              <dl className="guide-robot-facts">
                <div>
                  <dt>Per hit</dt>
                  <dd>
                    {formatRange(stats.damagePerHit)}
                    {stats.kind === "explosive" ? " blast" : ""}
                  </dd>
                </div>
                <div>
                  <dt>Per trigger</dt>
                  <dd>
                    {stats.shotsPerTrigger} {stats.kind === "explosive" ? "missile" : "bullet"}
                    {stats.shotsPerTrigger === 1 ? "" : "s"}
                  </dd>
                </div>
                <div>
                  <dt>Interval</dt>
                  <dd>
                    {formatSeconds(stats.aimIntervalTicks)} aim ·{" "}
                    {formatSeconds(stats.scanIntervalTicks)} scan
                  </dd>
                </div>
                <div>
                  <dt>Range · ammo</dt>
                  <dd>
                    {stats.range} tiles · {ammoLabel(stats)}
                  </dd>
                </div>
              </dl>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
