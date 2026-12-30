"use client";

import {
  Bomb,
  Bot,
  ChevronRight,
  Clock,
  Crosshair,
  Eye,
  Flame,
  Footprints,
  LayoutGrid,
  Lock,
  Map,
  PersonStanding,
  Radar,
  ScanEye,
  SquareMousePointer,
  TriangleAlert,
  Users,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { helpTopics, type HelpTab, type HelpTopic, type HelpTopicId } from "../../lib/help/content";
import { NEW_ROOM_RULES, rulesetFor } from "../../lib/setup/rulesChoice";
import type { RulesChoice } from "../../lib/setup/validate";
import { BootCampLink } from "./BootCampPrompt";
import { GuideRules } from "./GuideRules";
import { SquadComparison } from "./SquadComparison";

const TABS: readonly { readonly id: HelpTab; readonly label: string; readonly icon: LucideIcon }[] =
  [
    { id: "robots", label: "Robots", icon: Bot },
    { id: "terrain", label: "Terrain", icon: Map },
    { id: "actions", label: "Actions", icon: Footprints },
    { id: "views", label: "Views", icon: Eye },
    { id: "formations", label: "Formations", icon: Users },
  ];

const TOPIC_ICONS: Readonly<Partial<Record<HelpTopicId, LucideIcon>>> = {
  "action:movement": Footprints,
  "action:posture": PersonStanding,
  "action:scan-direction": ScanEye,
  "action:aim-fire": Crosshair,
  "action:scan-fire": Radar,
  "action:zap": Zap,
  "action:place-bomb": Bomb,
  "action:self-destruct": Flame,
  "action:timeline": Clock,
  "action:lock-orders": Lock,
  "view:danger": TriangleAlert,
  "view:coverage": Radar,
  "view:sight": Eye,
  "view:tile-details": SquareMousePointer,
  "view:destroy-chance": Crosshair,
  "view:blast-warnings": Bomb,
  "view:last-seen": X,
};

/** Terrain rows show the tile as it looks in the arena (scripts/capture-terrain-tiles.mjs). */
function TopicArt({ topic }: { readonly topic: HelpTopic }) {
  if (topic.id.startsWith("terrain:")) {
    return (
      <img
        className="guide-topic-tile"
        src={`/assets/site/terrain/${topic.id.slice("terrain:".length)}.jpg`}
        alt=""
        width={84}
        height={84}
      />
    );
  }
  const Icon = TOPIC_ICONS[topic.id] ?? LayoutGrid;
  return (
    <span className="guide-topic-icon" aria-hidden="true">
      <Icon size={20} />
    </span>
  );
}

export function FieldGuideDialog({
  initialTab,
  rules: chosenRules,
  onClose,
  onTopic,
}: {
  readonly initialTab: HelpTab;
  /** Null when no room or match is on screen. */
  readonly rules: RulesChoice | null;
  readonly onClose: () => void;
  readonly onTopic: (id: HelpTopicId, trigger: HTMLElement) => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
    closeRef.current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  // The robot cards carry everything the robot topics say, so that tab lists no rows.
  const rules = chosenRules ?? NEW_ROOM_RULES;
  const topics =
    tab === "robots" ? [] : helpTopics(rulesetFor(rules)).filter((topic) => topic.tab === tab);
  return (
    <dialog
      ref={dialogRef}
      className="field-guide"
      aria-labelledby="field-guide-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <header className="field-guide-header">
        <div>
          <p className="site-label" data-tone="rail">
            Reference
          </p>
          <h2 id="field-guide-title" className="site-display">
            Field Guide
          </h2>
        </div>
        <div className="field-guide-header-actions">
          <BootCampLink newTab />
          <button
            ref={closeRef}
            type="button"
            className="guide-close"
            onClick={onClose}
            aria-label="Close Field Guide"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="site-tabs field-guide-tabs" role="tablist" aria-label="Field Guide sections">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="site-tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            <Icon size={15} aria-hidden="true" /> {label}
          </button>
        ))}
      </div>
      <div className="field-guide-list" role="tabpanel" data-tab={tab}>
        <GuideRules rules={rules} chosen={chosenRules !== null} />
        {tab === "robots" ? <SquadComparison rules={rules} /> : null}
        {topics.length === 0 ? null : (
          <ul className="guide-topics">
            {topics.map((topic) => (
              <li key={topic.id}>
                <button
                  type="button"
                  className="guide-topic"
                  onClick={(event) => onTopic(topic.id, event.currentTarget)}
                >
                  <TopicArt topic={topic} />
                  <span className="guide-topic-copy">
                    <strong>{topic.title}</strong>
                    <span>{topic.summary}</span>
                  </span>
                  <ChevronRight className="guide-topic-more" size={18} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
