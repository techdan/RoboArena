"use client";

import { Crosshair, Minus, Plus } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Arena, Posture, RobotState, TileCoord, WeaponId } from "../../engine/types";
import { blastDamagePresentation, fireActionCount } from "../../planner/combatPresentation";
import { previewAim, type AuthorizedContact, type HitEstimate } from "../../planner/firingHelpers";
import { explosiveSpread, isExplosive, spreadText } from "../../planner/scatter";
import { OrderCard, WeaponPicker } from "./OrderCard";

export interface ShotCardProps {
  readonly arena: Arena;
  readonly shooter: RobotState;
  readonly shooterName: string;
  /** The locked target, or the hovered tile while choosing. */
  readonly target: TileCoord | null;
  readonly locked: boolean;
  readonly weapon: WeaponId;
  readonly weapons: readonly WeaponId[];
  readonly shots: number;
  readonly maxShots: number;
  readonly ammo: number | "unlimited";
  readonly firingIntervalTicks: number;
  readonly assumedPosture: Posture;
  readonly authorizedContacts: readonly AuthorizedContact[];
  /** The match's own rules. */
  readonly rules?: Ruleset;
  /** What the chosen shots are worth, and who a blast could catch. */
  readonly facts?: ReactNode;
  readonly onWeapon: (weapon: WeaponId) => void;
  readonly onShots: (shots: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const STATUS_COPY = {
  "shooter-docked": "Deploy this robot before aiming.",
  "out-of-range": "Too far for this weapon.",
  "angle-blocked": "Behind the robot. Face this way first.",
  "sight-blocked": "A wall is in the way.",
} as const;

const POSTURE_COPY: Readonly<Record<Posture, string>> = {
  upright: "standing",
  ducking: "ducking",
  crouching: "crouching",
};

const PLACE_COPY: Readonly<Record<HitEstimate["coverSource"], string>> = {
  none: "in the open",
  "target-bush": "in a bush",
  "adjacent-bush": "beside a bush",
  "target-low-wall": "behind a low wall",
  "adjacent-low-wall": "beside a low wall",
};

/**
 * Aim in place: the floor shows the odds everywhere, and this card gives the
 * exact numbers for the chosen tile before anything is committed.
 */
export function ShotCard(props: ShotCardProps) {
  const { arena, shooter, target, weapon, authorizedContacts, rules = ORIGINAL_RULES } = props;
  const preview = useMemo(
    () =>
      target === null
        ? null
        : previewAim({ arena, shooter, target, weapon, authorizedContacts }, rules),
    [arena, authorizedContacts, rules, shooter, target, weapon],
  );
  const contact = preview?.authorizedContact ?? null;
  const estimate =
    preview?.estimates.find(
      (entry) => entry.posture === (contact === null ? props.assumedPosture : contact.posture),
    ) ?? preview?.estimates[0];
  const blast = blastDamagePresentation(weapon, rules);
  const count = fireActionCount(weapon, props.shots);
  const seconds = (props.shots * props.firingIntervalTicks) / 60;
  const eligible = preview?.status === "eligible";
  const spread =
    eligible && target !== null && isExplosive(weapon) && shooter.position !== "dock"
      ? explosiveSpread({
          weapon,
          shooter: shooter.position,
          heading: shooter.scanHeading,
          target,
        })
      : null;
  return (
    <OrderCard
      tone="aim"
      icon={Crosshair}
      label="Aim and fire"
      title={`Aim · ${props.shooterName}`}
      cancelLabel="Cancel aim"
      onCancel={props.onCancel}
      footer={
        <>
          <div className="shot-card-stepper" role="group" aria-label="Shots">
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Fewer shots"
              disabled={props.shots <= 1}
              onClick={() => props.onShots(props.shots - 1)}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
            <output aria-live="polite">{count.primary}</output>
            <button
              type="button"
              className="cursor-pointer"
              aria-label="More shots"
              disabled={props.shots >= props.maxShots}
              onClick={() => props.onShots(props.shots + 1)}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="order-card-confirm cursor-pointer"
            disabled={!props.locked || !eligible}
            onClick={props.onConfirm}
          >
            Confirm
          </button>
        </>
      }
    >
      <WeaponPicker weapon={weapon} weapons={props.weapons} onWeapon={props.onWeapon} />
      {target === null || preview === null ? (
        <p className="order-card-note">Tap any lit tile to aim. Brighter tiles are better shots.</p>
      ) : (
        <>
          <p className="shot-card-target">
            {contact?.label ?? `Tile ${target.x},${target.y}`}
            <span>
              {" "}
              · {preview.distance} tile{preview.distance === 1 ? "" : "s"} away
            </span>
          </p>
          {!eligible ? (
            <p className="shot-card-blocked">
              {STATUS_COPY[preview.status as keyof typeof STATUS_COPY] ??
                "This tile can't be targeted."}
            </p>
          ) : spread !== null ? (
            <>
              <div className="shot-card-big" data-kind="blast">
                <strong>Blast</strong>
                <span>
                  reaches {blast?.radius ?? 0} tiles around
                  <br />
                  {(blast?.bands.split(" · ")[0] ?? "").replace("impact ", "")} damage at the centre
                </span>
              </div>
              <p className="order-card-note">{spreadText(spread)}</p>
            </>
          ) : (
            <>
              <div className="shot-card-big">
                <strong>{estimate?.chancePercent ?? 0}%</strong>
                <span>
                  to hit, each shot
                  {estimate?.damageRange == null ? null : (
                    <>
                      <br />
                      {estimate.damageRange.minimum}–{estimate.damageRange.maximum} damage
                    </>
                  )}
                </span>
              </div>
              {estimate === undefined ? null : (
                <p className="order-card-note">
                  {contact === null ? "For a robot " : "It is "}
                  {POSTURE_COPY[estimate.posture]} {PLACE_COPY[estimate.coverSource]}.
                </p>
              )}
            </>
          )}
        </>
      )}
      {props.facts}
      <p className="order-card-cost">
        {seconds.toFixed(1)}s ·{" "}
        {props.ammo === "unlimited" ? "unlimited ammo" : `${props.ammo} left`}
      </p>
    </OrderCard>
  );
}
