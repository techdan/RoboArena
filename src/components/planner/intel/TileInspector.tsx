"use client";

import { Footprints, X } from "lucide-react";
import type { CoverClass, Posture, Terrain } from "../../../engine/types";
import { formatGameTime } from "../../../lib/formatTime";
import type { EnemyFire } from "../../../planner/intel/danger";
import type { TileReport, TravelReport } from "../../../planner/intel/tileReport";
import { PostureIcon } from "../PostureIcon";
import { keepFromBoard, POSTURE_WORDS, TeamLamp } from "./shared";

const TERRAIN_WORDS: Readonly<Record<Terrain, string>> = {
  open: "Open ground",
  rough: "Rough ground",
  bush: "Bush",
  "low-wall": "Low Wall",
  wall: "Wall",
  "outer-wall": "Outer Wall",
  crevice: "Crevice",
};

/** Cover classes run from 4, none at all, to 1, the best there is. */
const COVER_WORDS: Readonly<Record<CoverClass, string>> = {
  4: "None",
  3: "Light",
  2: "Good",
  1: "Best",
};

const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];
const FIRE_LINES = 4;

/** Null for a robot still in its dock: its own card says so already. */
const travelText = (travel: TravelReport, robotName: string): string | null => {
  switch (travel.kind) {
    case "docked":
      return null;
    case "here":
      return `${robotName} ends its orders here`;
    case "unreachable":
      return `${robotName} cannot walk here`;
    case "reachable": {
      const rise = travel.mustRise ? " after rising" : "";
      const arrival = travel.withinTurn
        ? `there at ${formatGameTime(travel.arrivesAt)}`
        : "not before this turn ends";
      return `${robotName} needs ${formatGameTime(travel.ticks)}${rise}, ${arrival}`;
    }
  }
};

const FireLine = ({ fire }: { readonly fire: EnemyFire }) => {
  const now = fire.now?.status === "eligible" ? fire.now.chancePercent : null;
  const remembered = fire.enemy.certainty === "remembered";
  return (
    <li data-certainty={fire.enemy.certainty}>
      <TeamLamp color={fire.enemy.teamColor} />
      <span>{fire.enemy.label}</span>
      <strong>{now ?? fire.afterTurning?.chancePercent ?? 0}%</strong>
      <small>
        {remembered
          ? "if still there"
          : now === null
            ? "only after turning"
            : fire.explosives
              ? "now, may carry shells"
              : "now"}
      </small>
    </li>
  );
};

/** Everything the player may know about one tile. */
export function TileInspector({
  report,
  robotName,
  onClose,
}: {
  readonly report: TileReport;
  readonly robotName: string | null;
  /** The way out after a long press; with only a mouse, leaving the board does it. */
  readonly onClose?: () => void;
}) {
  const { tile, cover, sides, travel, fire, posture } = report;
  const covered = sides.filter((side) => side.cover !== "blocked").map((side) => side.heading);
  const walk = travel === null || robotName === null ? null : travelText(travel, robotName);
  const walled = sides.filter((side) => side.cover === "blocked").map((side) => side.heading);
  return (
    <section
      className="intel-card tile-inspector"
      aria-label={`Tile ${tile.x},${tile.y}`}
      data-panel="tile-inspector"
      {...keepFromBoard}
    >
      <header>
        <strong>{TERRAIN_WORDS[report.terrain]}</strong>
        <span>
          {tile.x},{tile.y}
          {report.ground === "slow" ? " · slow" : ""}
        </span>
        {onClose === undefined ? null : (
          <button
            type="button"
            className="cursor-pointer"
            aria-label="Close tile details"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </header>
      {cover === null ? (
        <p>No robot can stand here.</p>
      ) : (
        <>
          <dl className="tile-cover" aria-label="Cover this tile gives">
            {POSTURES.map((option) => (
              <div
                key={option}
                data-current={option === posture}
                data-cover={cover[option]}
                title={`Cover while ${POSTURE_WORDS[option]}`}
              >
                <dt>
                  <PostureIcon posture={option} />
                  <span className="sr-only">Cover {POSTURE_WORDS[option]}</span>
                </dt>
                <dd>
                  {option === "crouching" && !report.crouchingAllowed
                    ? "Can't"
                    : COVER_WORDS[cover[option]]}
                </dd>
              </div>
            ))}
          </dl>
          {covered.length === 0 ? null : (
            <p className="tile-sides">More cover against fire from {covered.join(", ")}</p>
          )}
          {walled.length === 0 ? null : (
            <p className="tile-sides">Wall to the {walled.join(", ")}</p>
          )}
        </>
      )}
      {walk === null ? null : (
        <p className="tile-travel">
          <Footprints size={14} aria-hidden="true" />
          {walk}
        </p>
      )}
      {cover === null ? null : fire.length === 0 ? (
        <p>No known enemy could fire here now.</p>
      ) : (
        <>
          <p>Chance to hit a {POSTURE_WORDS[posture]} robot here:</p>
          <ul className="tile-fire">
            {fire.slice(0, FIRE_LINES).map((entry) => (
              <FireLine key={entry.enemy.id} fire={entry} />
            ))}
          </ul>
          {fire.length > FIRE_LINES ? <p>and {fire.length - FIRE_LINES} more</p> : null}
        </>
      )}
    </section>
  );
}
