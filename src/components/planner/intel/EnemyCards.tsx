"use client";

import { ChevronDown, ChevronUp, Navigation } from "lucide-react";
import { useId, useState } from "react";
import type { Heading } from "../../../engine/types";
import { WEAPON_LABELS } from "../../../planner/firingHelpers";
import type { EnemyCard } from "../../../planner/intel/enemyCards";
import { HEADINGS } from "../../../planner/presentation";
import { PostureIcon } from "../PostureIcon";
import { HEADING_WORDS, keepFromBoard, POSTURE_WORDS, TeamLamp } from "./shared";

const CLASS_WORDS = { rifle: "Rifle", burst: "Burst", auto: "Auto", missile: "Missile" } as const;

/** Points up for north, as the board does before it is turned. */
const FacingArrow = ({ heading }: { readonly heading: Heading }) => (
  <Navigation
    size={13}
    aria-hidden="true"
    style={{ transform: `rotate(${HEADINGS.indexOf(heading) * 45 - 45}deg)` }}
  />
);

const className = (card: EnemyCard): string =>
  card.robotClass === null
    ? "Unknown class"
    : (CLASS_WORDS[card.robotClass as keyof typeof CLASS_WORDS] ?? card.robotClass);

/** Known enemies, one card each, with nothing the player's own side has not seen. */
export function EnemyCards({
  cards,
  focusedId = null,
  onFocus,
  startOpen = false,
}: {
  readonly cards: readonly EnemyCard[];
  /** The enemy picked out on the board. */
  readonly focusedId?: string | null;
  readonly onFocus: (enemyId: string | null) => void;
  readonly startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const listId = useId();
  if (cards.length === 0) return null;
  const inSight = cards.filter((card) => card.certainty === "seen").length;
  return (
    <section className="intel-card enemy-cards" aria-label="Known enemies" {...keepFromBoard}>
      <button
        type="button"
        className="enemy-cards-head cursor-pointer"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
      >
        <strong>Known enemies</strong>
        <span>
          {inSight} in sight
          {cards.length > inSight ? ` · ${cards.length - inSight} earlier` : ""}
        </span>
        {open ? (
          <ChevronDown size={15} aria-hidden="true" />
        ) : (
          <ChevronUp size={15} aria-hidden="true" />
        )}
      </button>
      {open ? (
        <ul id={listId}>
          {cards.map((card) => (
            <li key={card.id}>
              <button
                type="button"
                className="enemy-card cursor-pointer"
                data-certainty={card.certainty}
                aria-pressed={card.id === focusedId}
                onClick={() => onFocus(card.id === focusedId ? null : card.id)}
              >
                <span className="enemy-card-name">
                  <TeamLamp color={card.teamColor} />
                  <strong>{card.label}</strong>
                  <span>{className(card)}</span>
                </span>
                {card.health === null ? null : (
                  <span className="enemy-card-health">
                    <i aria-hidden="true">
                      <b style={{ width: `${(100 * card.health.hp) / card.health.armor}%` }} />
                    </i>
                    {card.health.hp}/{card.health.armor}
                    {card.certainty === "seen" ? "" : " then"}
                  </span>
                )}
                {card.posture === null && card.facing === null ? null : (
                  <span className="enemy-card-stance">
                    {card.posture === null ? null : (
                      <>
                        <PostureIcon posture={card.posture} />
                        {POSTURE_WORDS[card.posture]}
                        {card.certainty === "seen" ? "" : " then"}
                      </>
                    )}
                    {card.facing === null ? null : (
                      <>
                        <FacingArrow heading={card.facing} />
                        faces {HEADING_WORDS[card.facing]}
                      </>
                    )}
                  </span>
                )}
                <span>
                  {card.weapons
                    .map(
                      ({ id, range, limited }) =>
                        `${WEAPON_LABELS[id]}${limited ? ", if any left," : ""} ${range} tiles`,
                    )
                    .join(" · ")}
                </span>
                <span>
                  {card.lastSeen}
                  {card.tilesSince === null || card.tilesSince === 0
                    ? ""
                    : `, up to ${card.tilesSince} tiles from there now`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
