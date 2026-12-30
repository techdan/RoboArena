"use client";

import { useEffect, useState } from "react";
import type { MatchNotice } from "../../lib/presentation/matchNotices";

const GOOD_NOTICE_MS = 3_500;

/** One message at a time. Good news leaves by itself; a problem stays until it is dealt with. */
export function useNotice() {
  const [notice, setNotice] = useState<MatchNotice | null>(null);
  useEffect(() => {
    if (notice?.tone !== "good") return;
    const timer = window.setTimeout(() => setNotice(null), notice.showForMs ?? GOOD_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice] as const;
}
