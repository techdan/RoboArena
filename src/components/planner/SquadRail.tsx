"use client";

import { Eraser, Heart, HeartCrack } from "lucide-react";
import type { ReactNode } from "react";
import type { Ruleset } from "../../engine/ruleset";
import type { RobotState, TurnOrders } from "../../engine/types";
import { formatGameTime } from "../../lib/formatTime";
import { healthBand } from "../../lib/presentation/health";
import { timelineForRobot, timelineTiming } from "../../planner/segments";

/** Chassis and weapon for each class, as the rail and the command bar show it. */
export const CHASSIS: Readonly<Record<string, string>> = {
  rifle: "Strider · Rifle",
  burst: "Hound · Burst",
  auto: "Crab · Machine gun",
  missile: "Titan · Missile",
};

export interface SquadRailProps {
  readonly robots: readonly RobotState[];
  readonly names: ReadonlyMap<string, string>;
  readonly orders: TurnOrders;
  readonly selectedRobotId: string;
  readonly budgetTicks: number;
  /** The match's own rules. */
  readonly rules: Ruleset;
  /** Two-line cards for short windows, so the whole squad shows without scrolling. */
  readonly compact?: boolean;
  /** Short facts about how a robot's turn ends, shown on its card. */
  readonly notesFor?: (robotId: string) => ReactNode;
  readonly onSelect: (robotId: string) => void;
  readonly onClear: () => void;
}

/** The squad at a glance: who is selected, their health, and how much of the turn each has used. */
export function SquadRail({
  robots,
  names,
  orders,
  selectedRobotId,
  budgetTicks,
  rules,
  compact = false,
  notesFor,
  onSelect,
  onClear,
}: SquadRailProps) {
  return (
    <nav className="squad-rail" aria-label="Your squad" data-compact={compact}>
      {robots.map((robot, index) => {
        const segments = timelineForRobot(orders, robot.id).segments;
        const used = timelineTiming(robot, segments, budgetTicks, rules).at(-1)?.endTick ?? 0;
        const selected = robot.id === selectedRobotId;
        const destroyed = robot.hp <= 0;
        const health = Math.max(0, Math.min(1, robot.hp / robot.definition.armor));
        const band = healthBand(health);
        const HealthIcon = band === "low" ? HeartCrack : Heart;
        return (
          <div
            className="squad-card"
            data-selected={selected}
            data-destroyed={destroyed}
            data-clearable={selected && segments.length > 0}
            key={robot.id}
          >
            <button
              type="button"
              className="squad-card-select cursor-pointer"
              aria-pressed={selected}
              disabled={destroyed}
              onClick={() => onSelect(robot.id)}
            >
              <span className="squad-card-key" aria-hidden="true">
                {index + 1}
              </span>
              <span className="squad-card-name">
                {names.get(robot.id) ?? robot.definition.class}
              </span>
              <span className="squad-card-class">
                {CHASSIS[robot.definition.class] ?? robot.definition.class}
              </span>
              <span
                className="squad-card-health"
                data-band={band}
                role="img"
                aria-label={`Health ${robot.hp} of ${robot.definition.armor}${band === "low" ? ", low" : ""}`}
              >
                <HealthIcon size={12} aria-hidden="true" />
                <span className="squad-card-bar">
                  <i style={{ width: `${health * 100}%` }} />
                </span>
                <b>{robot.hp}</b>
              </span>
              <span className="squad-card-time" data-over={used > budgetTicks}>
                <span className="squad-card-bar" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, (used / budgetTicks) * 100)}%` }} />
                </span>
                {destroyed
                  ? "Destroyed"
                  : robot.position === "dock" && segments.length === 0
                    ? "Not deployed"
                    : `${formatGameTime(used)} / ${formatGameTime(budgetTicks)}`}
              </span>
            </button>
            {notesFor?.(robot.id)}
            {selected && segments.length > 0 ? (
              <button
                type="button"
                className="squad-card-clear cursor-pointer"
                onClick={onClear}
                aria-label={`Clear ${names.get(robot.id) ?? "robot"}'s plan`}
                title="Clear plan"
              >
                <Eraser size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}
