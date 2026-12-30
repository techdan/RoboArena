"use client";

import { BookOpen, CircleHelp } from "lucide-react";
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { HelpTab, HelpTopicId } from "../../lib/help/content";
import type { RulesChoice } from "../../lib/setup/validate";
import type { PopoverAnchor } from "./InfoPopover";
import { Tooltip } from "./Tooltip";

const FieldGuideDialog = lazy(() =>
  import("./FieldGuideDialog").then((module) => ({ default: module.FieldGuideDialog })),
);
const InfoPopover = lazy(() =>
  import("./InfoPopover").then((module) => ({ default: module.InfoPopover })),
);

interface HelpContextValue {
  readonly openGuide: (tab?: HelpTab) => void;
  readonly openTopic: (id: HelpTopicId, anchor: HTMLElement | PopoverAnchor) => void;
  readonly setRules: (rules: RulesChoice | null) => void;
}

const HelpContext = createContext<HelpContextValue | null>(null);

const pointFor = (anchor: HTMLElement | PopoverAnchor): PopoverAnchor => {
  if (!(anchor instanceof HTMLElement)) return anchor;
  const bounds = anchor.getBoundingClientRect();
  return { x: bounds.right + 8, y: bounds.top };
};

export function HelpProvider({ children }: { readonly children: ReactNode }) {
  const [guideTab, setGuideTab] = useState<HelpTab | null>(null);
  const [rules, setRules] = useState<RulesChoice | null>(null);
  const [popover, setPopover] = useState<{
    readonly id: HelpTopicId;
    readonly anchor: PopoverAnchor;
  } | null>(null);
  const guideRestoreFocusRef = useRef<HTMLElement | null>(null);
  const popoverRestoreFocusRef = useRef<HTMLElement | null>(null);
  const closePopover = useCallback(() => {
    setPopover(null);
    queueMicrotask(() => popoverRestoreFocusRef.current?.focus());
  }, []);
  const openTopic = useCallback((id: HelpTopicId, anchor: HTMLElement | PopoverAnchor) => {
    popoverRestoreFocusRef.current =
      anchor instanceof HTMLElement
        ? anchor
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    setPopover({ id, anchor: pointFor(anchor) });
  }, []);
  const openGuide = useCallback((tab: HelpTab = "robots") => {
    guideRestoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPopover(null);
    setGuideTab(tab);
  }, []);
  const closeGuide = useCallback(() => {
    setGuideTab(null);
    queueMicrotask(() => guideRestoreFocusRef.current?.focus());
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, select, textarea, [contenteditable='true']")
      )
        return;
      if (event.key.toLowerCase() === "h" || event.key === "?") {
        event.preventDefault();
        openGuide();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openGuide]);
  return (
    <HelpContext.Provider value={{ openGuide, openTopic, setRules }}>
      {children}
      {guideTab === null ? null : (
        <Suspense
          fallback={
            <div className="help-backdrop" role="status">
              Loading Field Guide…
            </div>
          }
        >
          <FieldGuideDialog
            initialTab={guideTab}
            rules={rules}
            onClose={closeGuide}
            onTopic={openTopic}
          />
        </Suspense>
      )}
      {popover === null ? null : (
        <Suspense fallback={null}>
          <InfoPopover
            topicId={popover.id}
            rules={rules}
            anchor={popover.anchor}
            onClose={closePopover}
          />
        </Suspense>
      )}
    </HelpContext.Provider>
  );
}

export function useHelp(): HelpContextValue {
  const value = useContext(HelpContext);
  if (value === null) throw new Error("useHelp must be used inside HelpProvider.");
  return value;
}

/** While this screen is open, help shows the numbers of its room or match. */
export function useHelpRules(rules: RulesChoice): void {
  const { setRules } = useHelp();
  useEffect(() => {
    setRules(rules);
    return () => setRules(null);
  }, [rules, setRules]);
}

export function HelpButton({
  topic,
  label,
}: {
  readonly topic: HelpTopicId;
  readonly label: string;
}) {
  const { openTopic } = useHelp();
  return (
    <Tooltip label={`About ${label}`}>
      <button
        className="help-button"
        type="button"
        aria-label={`About ${label}`}
        onClick={(event) => openTopic(topic, event.currentTarget)}
      >
        <CircleHelp size={14} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export function FieldGuideButton({ tab = "robots" }: { readonly tab?: HelpTab }) {
  const { openGuide } = useHelp();
  return (
    <button type="button" className="site-button header-help-button" onClick={() => openGuide(tab)}>
      <BookOpen size={15} aria-hidden="true" /> Field Guide
    </button>
  );
}
