"use client";

import { CheckCircle2, RefreshCw, TriangleAlert, X } from "lucide-react";
import type { MatchNotice } from "../../lib/presentation/matchNotices";

/** One message at a time, pinned to the top of match pages and clear of the planner's bar. */
export function MatchNoticeToast({
  notice,
  planning,
  busy,
  onRetry,
  onDismiss,
}: {
  readonly notice: MatchNotice;
  readonly planning: boolean;
  readonly busy: boolean;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}) {
  const good = notice.tone === "good";
  const Icon = good ? CheckCircle2 : TriangleAlert;
  return (
    <div
      className="site-toast"
      data-tone={notice.tone}
      data-planning={planning}
      role={good ? "status" : "alert"}
    >
      <Icon size={18} aria-hidden="true" />
      <div>
        <strong>{notice.title}</strong>
        <p>{notice.detail}</p>
      </div>
      {notice.action === "retry" ? (
        <button type="button" className="site-button" disabled={busy} onClick={onRetry}>
          <RefreshCw size={14} aria-hidden="true" /> Try now
        </button>
      ) : notice.action === "reload" ? (
        <button type="button" className="site-button" onClick={() => window.location.reload()}>
          <RefreshCw size={14} aria-hidden="true" /> Reload
        </button>
      ) : (
        <button
          type="button"
          className="site-button"
          data-variant="ghost"
          data-size="icon"
          aria-label="Close this message"
          onClick={onDismiss}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
