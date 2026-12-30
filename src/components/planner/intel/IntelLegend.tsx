"use client";

import type { Posture, TileCoord } from "../../../engine/types";
import { formatGameTime } from "../../../lib/formatTime";
import type { FloorStyleId } from "../../../planner/intel/floorStyles";
import { PostureIcon } from "../PostureIcon";
import { FloorSwatch, keepFromBoard, POSTURE_WORDS } from "./shared";

const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];

const Key = ({
  style,
  wide = false,
  children,
}: {
  readonly style: FloorStyleId;
  readonly wide?: boolean;
  readonly children: string;
}) => (
  <li data-wide={wide}>
    <FloorSwatch style={style} />
    {children}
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
      /** Remembered enemies that could be anywhere by now. */
      readonly unbounded: number;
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
            <Key style="watched-one">One robot</Key>
            <Key style="watched-more">Two or more</Key>
            {props.scanning ? <Key style="watched-firing">Scan &amp; Fire reach</Key> : null}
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
  unbounded,
}: Extract<IntelLegendProps, { view: "danger" }>) {
  if (!anySeen && !anyRemembered)
    return <p>No known enemies yet, so there is nothing to shade. Unseen ones may be anywhere.</p>;
  return (
    <>
      <p>
        Best chance to hit a {POSTURE_WORDS[posture]} robot, from where known enemies stand and face
        now. They may move and turn.
      </p>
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
      <ul>
        {anySeen ? (
          <>
            <Key style="danger-low">Under 25%</Key>
            <Key style="danger-medium">25–49%</Key>
            <Key style="danger-high">50–74%</Key>
            <Key style="danger-severe">75% or more</Key>
          </>
        ) : null}
        {anyRemembered ? (
          <>
            <Key style="remembered-low" wide>
              From a last-seen spot, under 50%
            </Key>
            <Key style="remembered-high" wide>
              From a last-seen spot, 50% or more
            </Key>
            <li data-wide="true">
              <i className="intel-swatch" data-outline="" aria-hidden="true" />
              As far as it could be by now
            </li>
          </>
        ) : null}
      </ul>
      {unbounded > 0 ? (
        <p>
          {unbounded === 1 ? "One enemy" : `${unbounded} enemies`} seen too long ago to say how far
          {unbounded === 1 ? " it" : " they"} got.
        </p>
      ) : null}
    </>
  );
}
