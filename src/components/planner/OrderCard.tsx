"use client";

import { X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { WeaponId } from "../../engine/types";
import { WEAPON_LABELS } from "../../planner/firingHelpers";

export interface OrderCardProps {
  readonly tone: "aim" | "scan" | "special" | "danger";
  readonly icon: LucideIcon;
  /** Accessible name of the card. */
  readonly label: string;
  readonly title: string;
  readonly cancelLabel: string;
  readonly onCancel: () => void;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

/**
 * The card for the order being set up. Its header and footer stay put and only
 * the middle can scroll, so the confirm button is never pushed out of sight.
 */
export function OrderCard(props: OrderCardProps) {
  const { icon: Icon } = props;
  return (
    <aside
      className="tactical-card order-card"
      data-tone={props.tone}
      aria-label={props.label}
      data-panel="order-card"
    >
      <header>
        <p className="eyebrow">
          <Icon size={13} aria-hidden="true" />
          <span>{props.title}</span>
        </p>
        <button
          type="button"
          className="cursor-pointer"
          onClick={props.onCancel}
          aria-label={props.cancelLabel}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="order-card-body">{props.children}</div>
      <footer>{props.footer}</footer>
    </aside>
  );
}

/** Weapon choice, shown only to robots that carry more than one. */
export function WeaponPicker({
  weapon,
  weapons,
  onWeapon,
}: {
  readonly weapon: WeaponId;
  readonly weapons: readonly WeaponId[];
  readonly onWeapon: (weapon: WeaponId) => void;
}) {
  if (weapons.length < 2) return null;
  return (
    <div className="shot-card-weapons" role="group" aria-label="Weapon">
      {weapons.map((option) => (
        <button
          key={option}
          type="button"
          className="cursor-pointer"
          aria-pressed={option === weapon}
          onClick={() => onWeapon(option)}
        >
          {WEAPON_LABELS[option].replace(" Launcher", "")}
        </button>
      ))}
    </div>
  );
}

/** A labelled slider with its value written out, large enough for a finger. */
export function CardSlider({
  name,
  label,
  valueText,
  value,
  min,
  max,
  inline = false,
  onChange,
}: {
  readonly name: string;
  readonly label: string;
  readonly valueText: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  /** Puts the slider beside its label, for short ranges in a full card. */
  readonly inline?: boolean;
  readonly onChange: (value: number) => void;
}) {
  return (
    <label className="card-slider" data-inline={inline ? "" : undefined}>
      <span>
        {label} <strong>{valueText}</strong>
      </span>
      <input
        type="range"
        className="cursor-pointer"
        name={name}
        min={min}
        max={max}
        step={1}
        value={value}
        aria-valuetext={valueText}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}
