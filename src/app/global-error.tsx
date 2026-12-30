"use client";

import "./globals.css";
import "./site.css";
import { CrashPage } from "../components/site/CrashPage";
import { siteFonts } from "./fonts";

/** A crash in the root layout itself. It replaces the layout, so it brings its own document. */
export default function GlobalErrorPage({ error }: { readonly error: unknown }) {
  return (
    <html lang="en" className={siteFonts}>
      <body>
        <CrashPage error={error} />
      </body>
    </html>
  );
}
