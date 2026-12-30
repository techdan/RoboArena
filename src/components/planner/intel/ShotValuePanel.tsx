"use client";

import type { ShotValue } from "../../../planner/intel/shotValue";
import { chanceText, damageText } from "../../../planner/intel/turnCheck";

const MOST_BARS = 12;

/** Evenly spread shot counts, always with the first and the last. */
export const shotSteps = (shots: number): readonly number[] => {
  const bars = Math.min(MOST_BARS, shots);
  return bars <= 1
    ? [shots]
    : Array.from({ length: bars }, (_, index) =>
        Math.round(1 + (index * (shots - 1)) / (bars - 1)),
      );
};

/** What the chosen shots are worth against one known enemy. */
export function ShotValuePanel({
  value,
  targetName,
}: {
  readonly value: ShotValue;
  readonly targetName: string;
}) {
  if (value.status !== "eligible") return null;
  const shots = value.outcomes.length;
  const total = value.outcomes[shots - 1]!;
  const steps = shotSteps(shots);
  return (
    <section className="shot-value" aria-label={`Worth of ${shots} shots on ${targetName}`}>
      <p className="shot-value-head">
        <strong>{chanceText(total.destroyChance)}</strong>
        <span>
          to destroy {targetName} with {shots === 1 ? "1 shot" : `${shots} shots`}
        </span>
      </p>
      {shots > 1 ? (
        <ol className="shot-value-bars" aria-label="Chance to destroy it after each shot">
          {steps.map((step) => {
            const chance = value.outcomes[step - 1]!.destroyChance;
            return (
              <li key={step} title={`${step} shots: ${chanceText(chance)}`}>
                <i style={{ height: `${Math.max(3, chance * 100)}%` }} aria-hidden="true" />
                <span className="sr-only">{`${step} shots: ${chanceText(chance)}`}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      <p>
        Expect {Math.round(total.expectedDamage)} of its {value.targetHp} health
        {value.damagePerHit === null ? "" : `, ${damageText(value.damagePerHit)} per hit`}
      </p>
      <p className="intel-assumes">If it stays there and keeps its posture.</p>
    </section>
  );
}
