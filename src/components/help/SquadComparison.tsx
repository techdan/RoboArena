import { ChevronDown } from "lucide-react";
import {
  formatRange,
  formatSeconds,
  SQUAD_STATS,
  squadPrimer,
  squadStatBars,
  type ClassStats,
} from "../../lib/help/bootCamp";

const BARS = squadStatBars();
const PRIMER = new Map(squadPrimer().map((card) => [card.robotClass, card]));

const ammoLabel = (stats: ClassStats): string =>
  stats.ammo === "unlimited" ? "Unlimited" : `${stats.ammo} per match`;

/**
 * Field Guide Robots tab: the four v1 classes as Boot Camp shows them (arena
 * portrait, job, three ratings), with the full catalog numbers one tap away.
 * Every number comes from the engine catalog through `lib/help/bootCamp`.
 */
export function SquadComparison() {
  return (
    <ul className="guide-squad" aria-label="The four robots">
      {SQUAD_STATS.map((stats) => {
        const card = PRIMER.get(stats.robotClass);
        const bars = BARS.get(stats.robotClass) ?? [];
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
