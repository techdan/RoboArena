import type { ReactNode } from "react";
import { SiteHeader } from "./SiteHeader";

interface MessagePanelProps {
  readonly eyebrow: ReactNode;
  readonly title: string;
  readonly text: string;
  readonly actions: ReactNode;
  readonly children?: ReactNode;
}

/** One thing to say and a way on, in the middle of whatever page it is on. */
export function MessagePanel({ eyebrow, title, text, actions, children }: MessagePanelProps) {
  return (
    <div className="site-center">
      <section className="site-panel site-message" aria-labelledby="message-title">
        {eyebrow}
        <h1 id="message-title" className="site-display site-message-title">
          {title}
        </h1>
        <p>{text}</p>
        <div className="site-confirm-actions">{actions}</div>
        {children}
      </section>
    </div>
  );
}

/** A whole page of it: no such address, room or seat, or a crash. */
export function MessagePage({
  freshLoad = false,
  ...panel
}: MessagePanelProps & {
  /** The wordmark loads the home page afresh instead of moving there inside the app. */
  readonly freshLoad?: boolean;
}) {
  return (
    <main className="site-page site-center-page">
      <div className="site-hero" data-blur="true" aria-hidden="true">
        <div className="site-hero-image" />
      </div>
      <SiteHeader freshLoad={freshLoad} />
      <MessagePanel {...panel} />
    </main>
  );
}
