import type { Metadata } from "next";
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
    <main className="desktop-viewport-gate site-page site-dev-page">
      <SiteHeader label="Replay demo" rail>
        <FieldGuideButton />
        <SoundControl />
      </SiteHeader>
      <div className="site-dev-head">
        <h1 className="site-display site-dev-title">After-action playback</h1>
        <p className="site-label">240 ticks · 12 fps · event order verified</p>
      </div>
      <div className="site-dev-grid">
        <div className="site-dev-movie">
          <MovieExperience
            initialState={movie.initialState}
            events={movie.events}
            viewerTeamId={null}
            initialTick={initialTick}
          />
        </div>
        <aside className="site-panel site-dev-brief" aria-labelledby="demo-brief-title">
          <h2 id="demo-brief-title" className="site-label">
            What to watch
          </h2>
          <ol>
            <li>Ember Rifle advances five tiles along the northern lane.</li>
            <li>A rifle hit shows the compact impact cue.</li>
            <li>The final blast uses the larger destruction effect.</li>
          </ol>
          <p className="site-fine">
            Scrubbing, idle skipping and playback speed only choose which recorded frame to show.
            They never change the result.
          </p>
        </aside>
      </div>
    </main>
  );
}
