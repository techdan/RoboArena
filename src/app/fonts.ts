import { Big_Shoulders, JetBrains_Mono } from "next/font/google";

// Site-page faces only. The planner and movie keep their existing font stack;
// these variables are read by `site.css` and nowhere else.
const display = Big_Shoulders({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-site-display",
  display: "swap",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["500", "700"],
  variable: "--font-site-mono",
  display: "swap",
});

/** For the `<html>` element of the layout and of `global-error.tsx`, which replaces it. */
export const siteFonts = `${display.variable} ${mono.variable}`;
