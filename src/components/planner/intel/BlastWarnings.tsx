"use client";

import { ShieldCheck, TriangleAlert } from "lucide-react";
import type { BlastHazard } from "../../../planner/intel/blastSafety";
import { blastTitle, exposureOutcome } from "../../../planner/intel/turnCheck";

/** Own robots inside own blasts, by name. */
export function BlastWarnings({
  hazards,
  nameOf,
  enemyName,
  sayWhenClear = false,
}: {
  readonly hazards: readonly BlastHazard[];
  readonly nameOf: (robotId: string) => string;
  readonly enemyName: (enemyId: string) => string;
  /** Beside an order being set up, "nobody is in the way" is worth knowing too. */
  readonly sayWhenClear?: boolean;
}) {
  const unsafe = hazards.filter((hazard) => hazard.exposures.length > 0);
  if (unsafe.length === 0)
    return sayWhenClear && hazards.length > 0 ? (
      <p className="blast-clear">
        <ShieldCheck size={15} aria-hidden="true" />
        None of your robots is planned inside the blast.
      </p>
    ) : null;
  return (
    <ul className="blast-warnings" role="status">
      {unsafe.map((hazard) => (
        <li key={hazard.id}>
          <TriangleAlert size={15} aria-hidden="true" />
          <div>
            <strong>
              {blastTitle(
                hazard,
                nameOf,
                hazard.targetEnemyId === null ? null : enemyName(hazard.targetEnemyId),
              )}
            </strong>
            {hazard.exposures.map((exposure) => (
              <span key={exposure.robotId}>
                {nameOf(exposure.robotId)}: {exposureOutcome(exposure)}
              </span>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}
