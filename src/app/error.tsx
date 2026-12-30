"use client";

import { CrashPage } from "../components/site/CrashPage";

/** A crash anywhere below the root layout that nothing closer has caught. */
export default function ErrorPage({ error }: { readonly error: unknown }) {
  return <CrashPage error={error} />;
}
