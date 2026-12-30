import { Home } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { MessagePage } from "../components/site/MessagePage";

export const metadata: Metadata = { title: "Page not found" };

/** Any address the site does not have. */
export default function NotFound() {
  return (
    <MessagePage
      eyebrow={
        <span className="site-code" role="img" aria-label="Error 404">
          {["4", "0", "4"].map((digit, index) => (
            <span key={index} className="site-code-cell" aria-hidden="true">
              {digit}
            </span>
          ))}
        </span>
      }
      title="There is nothing at this address"
      text="It may have a typing mistake. The home page lists the matches you play in this browser, and you can join a room there with its code."
      actions={
        <Link className="site-button" data-variant="go" data-size="lg" href="/">
          <Home size={16} aria-hidden="true" /> Go to the home page
        </Link>
      }
    />
  );
}
