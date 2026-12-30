import type { ReactNode } from "react";
import { SiteHeader } from "./SiteHeader";

/** A page with one thing to say and a way on: no such address, room or seat. */
export function MessagePage({
  eyebrow,
  title,
  text,
  actions,
  children,
}: {
  readonly eyebrow: ReactNode;
  readonly title: string;
  readonly text: string;
  readonly actions: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <main className="site-page site-center-page">
      <div className="site-hero" data-blur="true" aria-hidden="true">
        <div className="site-hero-image" />
      </div>
      <SiteHeader />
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
    </main>
  );
}
