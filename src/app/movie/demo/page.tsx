import { ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { FieldGuideButton } from "../../../components/help/HelpProvider";
import { MovieExperience } from "../../../components/MovieExperience";
import { SiteHeader } from "../../../components/site/SiteHeader";
import { SoundControl } from "../../../components/sound/SoundControl";
import { createCannedMovie } from "../../../lib/replays/cannedMovie";

export const metadata: Metadata = { title: "Replay demo" };

export default async function ReplayDemoPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly t?: string }>;
}) {
  const requestedTick = Number((await searchParams).t ?? 0);
  const initialTick = Number.isFinite(requestedTick) ? Math.max(0, requestedTick) : 0;
  const movie = await createCannedMovie();

  return (
    <main className="desktop-viewport-gate site-page movie-demo">
      <SiteHeader label="Replay demo" rail>
        <FieldGuideButton />
        <SoundControl />
      </SiteHeader>
      <div className="movie-demo-head">
        <h1 className="site-display site-dev-title">Watch a turn</h1>
        <p>
          Every team’s orders run at the same time. Then each player gets a movie like this one,
          showing what their own robots could see. This one shows both sides.
        </p>
      </div>
      <div className="movie-demo-grid">
        <MovieExperience
          initialState={movie.initialState}
          events={movie.events}
          viewerTeamId={null}
          initialTick={initialTick}
        />
        <aside className="site-panel movie-demo-brief">
          <section aria-labelledby="demo-turn-title">
            <h2 id="demo-turn-title">In this turn</h2>
            <ol>
              <li>Ember’s Rifle walks three tiles and crouches.</li>
              <li>It hits Azure’s Missile, which was already damaged.</li>
              <li>A second hit destroys it.</li>
            </ol>
          </section>
          <section aria-labelledby="demo-controls-title">
            <h2 id="demo-controls-title">Try it</h2>
            <ul>
              <li>Drag the picture to look around. “Follow the action” brings the camera back.</li>
              <li>Drag the time line, or slow it down, to see a hit once more.</li>
              <li>In the recap at the end, pick a moment to jump back to it.</li>
            </ul>
          </section>
          <Link className="site-button" data-variant="go" href="/">
            Set up a match <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </aside>
      </div>
    </main>
  );
}
