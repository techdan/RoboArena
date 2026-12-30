"use client";

import type { Posture, TileCoord } from "../../../engine/types";
import { formatGameTime } from "../../../lib/formatTime";
import {
  COVERAGE_KEY,
  DANGER_KEY,
  REMEMBERED_KEY,
  type FloorKeyEntry,
} from "../../../planner/intel/floorLayers";
import { PostureIcon } from "../PostureIcon";
import { FloorSwatch, keepFromBoard, POSTURE_WORDS } from "./shared";

const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];

const Key = ({ style, label }: FloorKeyEntry) => (
  <li>
    <FloorSwatch style={style} />
    {label}
  </li>
);

export type IntelLegendProps =
  | {
      readonly view: "danger";
      readonly posture: Posture;
      readonly onPosture: (posture: Posture) => void;
      /** Whether any enemy is in sight, and whether any is only remembered. */
      readonly anySeen: boolean;
      readonly anyRemembered: boolean;
      /** Whether the board outlines how far a remembered enemy could have got. */
      readonly anyBounded: boolean;
    }
  | { readonly view: "coverage"; readonly tick: number; readonly scanning: boolean }
  | { readonly view: "sight"; readonly tile: TileCoord | null };

/** What the shading means and, in one line, what it takes for granted. */
export function IntelLegend(props: IntelLegendProps) {
  return (
    <section className="intel-legend" aria-label={`${props.view} view key`} {...keepFromBoard}>
      {props.view === "danger" ? (
        <DangerKey {...props} />
      ) : props.view === "coverage" ? (
        <>
          <p>
            Ground your squad faces with a clear view at {formatGameTime(props.tick)}. A robot in
            cover can still go unnoticed.
          </p>
          <ul>
            <Key {...COVERAGE_KEY.one} />
            <Key {...COVERAGE_KEY.more} />
            {props.scanning ? <Key {...COVERAGE_KEY.firing} /> : null}
            <li>
              <i className="intel-swatch" aria-hidden="true" />
              Nobody looking
            </li>
          </ul>
        </>
      ) : (
        <p>
          {props.tile === null
            ? "Point at a tile to see what a robot there could see."
            : `Clear view from tile ${props.tile.x},${props.tile.y} on every side. A robot there watches only the half it faces.`}
        </p>
      )}
    </section>
  );
}

function DangerKey({
  posture,
  onPosture,
  anySeen,
  anyRemembered,
  anyBounded,
}: Extract<IntelLegendProps, { view: "danger" }>) {
  if (!anySeen && !anyRemembered)
    return <p>No known enemies yet, so there is nothing to shade. Unseen ones may be anywhere.</p>;
  return (
    <>
      <div className="intel-postures" role="group" aria-label="Posture to judge by">
        {POSTURES.map((option) => (
          <button
            key={option}
            type="button"
            className="cursor-pointer"
            aria-label={`Judge a ${POSTURE_WORDS[option]} robot`}
            title={`Judge a ${POSTURE_WORDS[option]} robot`}
            aria-pressed={option === posture}
            onClick={() => onPosture(option)}
          >
            <PostureIcon posture={option} />
          </button>
        ))}
      </div>
      <p>
        Best chance to hit a {POSTURE_WORDS[posture]} robot, from where known enemies stand and face
        now. They may move and turn.
      </p>
      <ul>
        {anySeen ? DANGER_KEY.map((entry) => <Key key={entry.style} {...entry} />) : null}
        {anyRemembered ? (
          <>
            <li>
              {REMEMBERED_KEY.map(({ style }) => (
                <FloorSwatch key={style} style={style} />
              ))}
              Last seen there: {REMEMBERED_KEY.map(({ label }) => label.toLowerCase()).join(", ")}
            </li>
            {anyBounded ? (
              <li>
                <i className="intel-swatch" data-outline="" aria-hidden="true" />
                As far as it could be by now
              </li>
            ) : null}
          </>
        ) : null}
      </ul>
    </>
  );
}
