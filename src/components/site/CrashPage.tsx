"use client";

import { Home, RotateCcw } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { MessagePage } from "./MessagePage";

/**
 * Both ways on load the page afresh. After a crash the 3D, sound and connection
 * code may be left half-working, and a link inside the app keeps all of it. It
 * would also do nothing when the page that crashed is the home page.
 */
export function CrashActions() {
  return (
    <>
      <button
        type="button"
        className="site-button"
        data-variant="go"
        data-size="lg"
        onClick={() => window.location.reload()}
      >
        <RotateCcw size={16} aria-hidden="true" /> Try again
      </button>
      <a className="site-button" data-size="lg" href="/">
        <Home size={16} aria-hidden="true" /> Go to the home page
      </a>
    </>
  );
}

/** An alert, because it replaces what the player was looking at. */
export const crashEyebrow: ReactNode = (
  <p className="site-label" data-tone="rail" role="alert">
    Something went wrong
  </p>
);

/** What a player sees instead of a page that crashed. The details go to the console only. */
export function CrashPage({ error }: { readonly error: unknown }) {
  useEffect(() => {
    console.error("RoboArena page crashed:", error);
    document.title = "Something went wrong · RoboArena";
  }, [error]);
  return (
    <MessagePage
      freshLoad
      eyebrow={crashEyebrow}
      title="This page stopped working"
      text="Your matches are safe on the server, and so are the orders you locked. Orders you have not locked yet are saved in this browser after every change. Try again to pick up where you were."
      actions={<CrashActions />}
    />
  );
}
