"use client";

import { Bomb, Skull, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { TIME_BOMB_BLAST } from "../../engine/constants";
import { SPECIAL_COMMAND_SECONDS } from "./FireControlStrip";
import { CardSlider, OrderCard } from "./OrderCard";

export interface SpecialCardProps {
  readonly kind: "zap" | "place-bomb" | "self-destruct";
  readonly robotName: string;
  readonly seconds: number;
  /** Which of the player's own robots the blast would catch. */
  readonly facts?: ReactNode;
  readonly onSeconds: (seconds: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const COPY = {
  zap: {
    icon: Zap,
    name: "Zap",
    confirm: "Add zap",
    body: (robot: string) =>
      `${robot} zaps any enemy standing on its own tile, up to once a second.`,
  },
  "place-bomb": {
    icon: Bomb,
    name: "Place Bomb",
    confirm: "Add bomb",
    body: (robot: string) =>
      `${robot} leaves its Time Bomb here. It blasts every robot within ${TIME_BOMB_BLAST.radius} tiles, yours too.`,
  },
  "self-destruct": {
    icon: Skull,
    name: "Self Destruct",
    confirm: "Blow it up",
    body: (robot: string) =>
      `${robot} explodes on its own tile and blasts every robot within ${TIME_BOMB_BLAST.radius} tiles, itself included. Nothing can follow it.`,
  },
} as const;

/** Zap, Place Bomb and Self Destruct: what it does, how long, and one button. */
export function SpecialCard(props: SpecialCardProps) {
  const copy = COPY[props.kind];
  const seconds = `${props.seconds} second${props.seconds === 1 ? "" : "s"}`;
  return (
    <OrderCard
      tone={props.kind === "self-destruct" ? "danger" : "special"}
      icon={copy.icon}
      label={copy.name}
      title={`${copy.name} · ${props.robotName}`}
      cancelLabel={`Cancel ${copy.name}`}
      onCancel={props.onCancel}
      footer={
        <button
          type="button"
          className="order-card-confirm cursor-pointer"
          onClick={props.onConfirm}
        >
          {copy.confirm}
        </button>
      }
    >
      <p className="order-card-note">{copy.body(props.robotName)}</p>
      {props.kind === "self-destruct" ? null : (
        <CardSlider
          name={props.kind === "zap" ? "zap-seconds" : "bomb-fuse-seconds"}
          label={props.kind === "zap" ? "For" : "Goes off after"}
          valueText={seconds}
          value={props.seconds}
          min={SPECIAL_COMMAND_SECONDS[props.kind].min}
          max={SPECIAL_COMMAND_SECONDS[props.kind].max}
          onChange={props.onSeconds}
        />
      )}
      {props.facts}
    </OrderCard>
  );
}
