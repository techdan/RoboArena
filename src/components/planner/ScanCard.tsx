"use client";

import { Radar } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { RobotClass, WeaponId } from "../../engine/types";
import { V1_CLASSES } from "../../lib/help/bootCamp";
import { scanOdds } from "../../planner/scanOdds";
import { isExplosive, SPREAD_RULE_TEXT } from "../../planner/scatter";
import { CardSlider, OrderCard, WeaponPicker } from "./OrderCard";

export interface ScanCardProps {
  readonly shooterName: string;
  readonly robotClass: RobotClass;
  readonly weapon: WeaponId;
  readonly weapons: readonly WeaponId[];
  readonly ammo: number | "unlimited";
  readonly maxDistance: number;
  readonly seconds: number;
  /** Seconds left in the turn after this robot's other orders. */
  readonly secondsLeft: number;
  /** The match's own rules. */
  readonly rules?: Ruleset;
  /** Which of the player's own robots a blast could catch. */
  readonly facts?: ReactNode;
  readonly onWeapon: (weapon: WeaponId) => void;
  readonly onDistance: (distance: number) => void;
  readonly onSeconds: (seconds: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Scan & Fire: how far to watch and for how long. The hit chance sits beside
 * the distance because watching less far aims better, which players could not
 * otherwise know.
 */
export function ScanCard(props: ScanCardProps) {
  const { weapon, maxDistance, seconds, rules = ORIGINAL_RULES } = props;
  const robotClass = V1_CLASSES.find((candidate) => candidate === props.robotClass);
  const odds = useMemo(
    () => (robotClass === undefined ? null : scanOdds(robotClass, maxDistance, rules)),
    [maxDistance, robotClass, rules],
  );
  const maxSeconds = Math.max(1, Math.min(40, props.secondsLeft));
  return (
    <OrderCard
      tone="scan"
      icon={Radar}
      label="Scan and fire"
      title={`Scan · ${props.shooterName}`}
      cancelLabel="Cancel scan"
      onCancel={props.onCancel}
      footer={
        <button
          type="button"
          className="order-card-confirm cursor-pointer"
          onClick={props.onConfirm}
        >
          Add scan
        </button>
      }
    >
      <WeaponPicker weapon={weapon} weapons={props.weapons} onWeapon={props.onWeapon} />
      <CardSlider
        name="scan-maximum-distance"
        label="Watch up to"
        valueText={`${maxDistance} tile${maxDistance === 1 ? "" : "s"}`}
        value={maxDistance}
        min={1}
        max={rules.weapons[weapon].maxRange}
        onChange={props.onDistance}
      />
      {isExplosive(weapon) ? (
        <p className="order-card-note">{SPREAD_RULE_TEXT[weapon]}</p>
      ) : odds === null ? null : (
        <>
          <dl className="scan-odds" aria-label="Chance to hit" aria-live="polite">
            <div>
              <dd>{odds.standing}%</dd>
              <dt>standing</dt>
            </div>
            <div>
              <dd>{odds.crouching}%</dd>
              <dt>crouching</dt>
            </div>
          </dl>
          <p className="order-card-note">
            {odds.distance} tile{odds.distance === 1 ? "" : "s"} away, in the open. A shorter watch
            aims better.
          </p>
        </>
      )}
      <CardSlider
        name="scan-seconds"
        label="For"
        valueText={`${seconds} second${seconds === 1 ? "" : "s"}`}
        value={Math.min(seconds, maxSeconds)}
        min={1}
        max={maxSeconds}
        inline
        onChange={props.onSeconds}
      />
      {props.facts}
      {props.ammo === "unlimited" ? null : (
        <p className="order-card-cost">
          {props.ammo} shot{props.ammo === 1 ? "" : "s"} left, all kept for this scan
        </p>
      )}
    </OrderCard>
  );
}
