"use client";

import { ArrowRight, GraduationCap, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  bootCampHref,
  rememberBootCamp,
  shouldShowBootCampPrompt,
} from "../../lib/help/bootCampStorage";

const SQUAD_ART = ["rifle", "burst", "auto", "missile"] as const;

/** First-visit invitation to Boot Camp; dismissal is remembered per browser. */
export function BootCampPrompt({ returnTo }: { readonly returnTo?: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(shouldShowBootCampPrompt());
  }, []);
  if (!visible) return null;
  return (
    <aside className="boot-camp-prompt" aria-label="New player Boot Camp">
      <div className="boot-camp-prompt-art" aria-hidden="true">
        {SQUAD_ART.map((robotClass) => (
          <span key={robotClass} data-class={robotClass}>
            <img src={`/assets/site/robots/${robotClass}.jpg`} alt="" width={52} height={52} />
          </span>
        ))}
      </div>
      <div className="boot-camp-prompt-copy">
        <p className="site-label" data-tone="rail">
          <GraduationCap size={13} aria-hidden="true" /> New to RoboArena?
        </p>
        <p>
          <strong>Take the two-minute Boot Camp:</strong> your four robot classes, weapons and
          cover, and a plan for your first turn.
        </p>
      </div>
      <Link className="site-button" data-variant="go" href={bootCampHref(returnTo)}>
        Start Boot Camp
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
      <button
        type="button"
        className="site-button"
        data-variant="ghost"
        data-size="icon"
        aria-label="Dismiss Boot Camp invitation"
        onClick={() => {
          setVisible(false);
          rememberBootCamp("dismissed");
        }}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </aside>
  );
}

/** Always-available way back into Boot Camp. */
export function BootCampLink({
  returnTo,
  newTab = false,
}: {
  readonly returnTo?: string;
  readonly newTab?: boolean;
}) {
  return (
    <Link
      className="site-button header-help-button"
      href={bootCampHref(returnTo)}
      {...(newTab ? { target: "_blank", rel: "noopener" } : {})}
    >
      <GraduationCap size={15} aria-hidden="true" /> Boot Camp
      {newTab ? <span className="sr-only"> (opens in a new tab)</span> : null}
    </Link>
  );
}
