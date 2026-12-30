"use client";

import { Eye, Radar, SlidersHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import type { IntelPreferences, IntelView } from "../../../planner/intel/preferences";
import { keepFromBoard } from "./shared";

const FLOOR_VIEWS: readonly {
  readonly view: IntelView;
  readonly label: string;
  readonly title: string;
  readonly icon: LucideIcon;
}[] = [
  {
    view: "danger",
    label: "Danger",
    title: "Shade the ground known enemies can fire on",
    icon: TriangleAlert,
  },
  {
    view: "coverage",
    label: "Coverage",
    title: "Shade the ground your squad is watching at the time marker",
    icon: Radar,
  },
  {
    view: "sight",
    label: "Sight",
    title: "Shade what a robot on the inspected tile could see",
    icon: Eye,
  },
];

const NOTES: readonly { readonly view: IntelView; readonly label: string }[] = [
  { view: "inspector", label: "Tile details" },
  { view: "warnings", label: "Blast warnings" },
  { view: "notes", label: "Robot notes" },
];

/** Switches for what the board and panels show. One shaded view at a time. */
export function IntelToggles({
  preferences,
  onToggle,
}: {
  readonly preferences: IntelPreferences;
  readonly onToggle: (view: IntelView) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  return (
    <div className="intel-toggles" {...keepFromBoard}>
      <div className="intel-toggle-row" role="group" aria-label="Shade the board">
        {FLOOR_VIEWS.map(({ view, label, title, icon: Icon }) => (
          <button
            key={view}
            type="button"
            className="cursor-pointer"
            title={title}
            aria-pressed={preferences[view]}
            onClick={() => onToggle(view)}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
        <button
          type="button"
          className="intel-toggle-more cursor-pointer"
          aria-label="Choose which details to show"
          title="Choose which details to show"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((current) => !current)}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
        </button>
      </div>
      {open ? (
        <div className="intel-toggle-menu" id={menuId} role="group" aria-label="Details to show">
          {NOTES.map(({ view, label }) => (
            <label key={view} className="cursor-pointer">
              <input
                type="checkbox"
                className="cursor-pointer"
                checked={preferences[view]}
                onChange={() => onToggle(view)}
              />
              {label}
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
