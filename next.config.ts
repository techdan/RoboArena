import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const PAGE_EXTENSIONS = ["tsx", "ts", "jsx", "js"];

export default function config(phase: string): NextConfig {
  return {
    reactStrictMode: true,
    // Lets a second local player use http://127.0.0.1:3000, whose separate
    // localStorage holds its own room seat token.
    allowedDevOrigins: ["127.0.0.1"],
    // A developer page is named `page.dev.tsx`: a route under `next dev`, and
    // left out of a production build altogether (404, none of its code shipped).
    pageExtensions:
      phase === PHASE_DEVELOPMENT_SERVER ? ["dev.tsx", ...PAGE_EXTENSIONS] : PAGE_EXTENSIONS,
  };
}
