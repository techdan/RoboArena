import Link from "next/link";
import { type ReactNode } from "react";
import { CloudOff, GraduationCap, Save, Scale, ShieldCheck } from "lucide-react";
import { RULES_DETAILS } from "../../lib/setup/rulesChoice";
import type { RulesChoice } from "../../lib/setup/validate";
import { FieldGuideButton } from "../help/HelpProvider";
import { ResignControl } from "../match/ResignControl";
import { GraphicsQualityControl } from "../GraphicsQualityControl";
import { SoundControl } from "../sound/SoundControl";

export interface PlannerMenuItemsProps {
  readonly roomCode: string;
  /** The rules this match was created with. */
  readonly rules: RulesChoice;
  readonly savedLocally: boolean;
  readonly syncing: boolean;
  /** Set on the 3D board, which has the guide and graphics settings. */
  readonly onReplayCoach?: (() => void) | undefined;
  /** Items the match page adds, such as moving the seat to another device. */
  readonly extras?: ReactNode;
  readonly onResign?: (() => void) | undefined;
}

/** What the planner menu holds, shared by the 3D and 2D boards. */
export function PlannerMenuItems({
  roomCode,
  rules,
  savedLocally,
  syncing,
  onReplayCoach,
  extras,
  onResign,
}: PlannerMenuItemsProps) {
  return (
    <>
      {onReplayCoach === undefined ? null : <GraphicsQualityControl />}
      <div className="sound-row">
        <span>Sound</span>
        <SoundControl />
      </div>
      <FieldGuideButton />
      {onReplayCoach === undefined ? null : (
        <button type="button" className="planner-menu-item cursor-pointer" onClick={onReplayCoach}>
          <GraduationCap size={14} aria-hidden="true" /> First turn guide
        </button>
      )}
      <Link className="planner-menu-item" href={`/room/${roomCode}`}>
        Room {roomCode}
      </Link>
      <span className="planner-menu-item">
        <Scale size={14} aria-hidden="true" /> {RULES_DETAILS[rules].name} rules
      </span>
      <span className="planner-menu-item">
        <ShieldCheck size={14} aria-hidden="true" /> Seat verified
      </span>
      <span className="planner-menu-item" role="status" aria-live="polite">
        {savedLocally ? (
          <Save size={14} aria-hidden="true" />
        ) : (
          <CloudOff size={14} aria-hidden="true" />
        )}
        {savedLocally ? "Saved locally" : "Memory only — storage unavailable"}
      </span>
      {extras}
      {onResign === undefined ? null : <ResignControl onResign={onResign} disabled={syncing} />}
    </>
  );
}
