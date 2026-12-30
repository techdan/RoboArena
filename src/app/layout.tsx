import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "./site.css";
import "./planner-bar.css";
import "./rooms.css";
import "./planner-layout.css";
import "./planner-intel.css";
import "./movie.css";
import "./help.css";
import { HelpProvider } from "../components/help/HelpProvider";
import { siteFonts } from "./fonts";

export const metadata: Metadata = {
  title: { default: "RoboArena", template: "%s · RoboArena" },
  description:
    "Program a robot team in private, then see every team move at once. Online, 2–4 players, no account.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={siteFonts} suppressHydrationWarning>
      <body>
        <HelpProvider>{children}</HelpProvider>
      </body>
    </html>
  );
}
