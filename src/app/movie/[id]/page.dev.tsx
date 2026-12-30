/** Art-review movies, under `next dev` only. The player demo is ../demo. */

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FieldGuideButton } from "../../../components/help/HelpProvider";
import { MovieExperience } from "../../../components/MovieExperience";
import { SiteHeader } from "../../../components/site/SiteHeader";
import { SoundControl } from "../../../components/sound/SoundControl";
import {
  createLineupMovie,
  createShowcaseMovie,
  createTerrainSheetMovie,
} from "../../../lib/replays/showcaseMovie";

interface MoviePageProps {
  readonly params: Promise<{ readonly id: string }>;
  readonly searchParams: Promise<{ readonly t?: string }>;
}

const SHEETS = {
  showcase: { title: "Arena showcase", create: createShowcaseMovie },
  lineup: { title: "Robot lineup", create: createLineupMovie },
  terrain: { title: "Terrain sheet", create: createTerrainSheetMovie },
} as const;

const sheetFor = (id: string) =>
  Object.hasOwn(SHEETS, id) ? SHEETS[id as keyof typeof SHEETS] : undefined;

export async function generateMetadata({ params }: MoviePageProps): Promise<Metadata> {
  return { title: sheetFor((await params).id)?.title ?? "Turn movie" };
}

export default async function SheetPage({ params, searchParams }: MoviePageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const sheet = sheetFor(id);
  if (sheet === undefined) notFound();
  const requestedTick = id === "showcase" ? Number(query.t ?? 0) : 0;
  const movie = sheet.create();

  return (
    <main className="site-page site-dev-page">
      <SiteHeader label={sheet.title} rail>
        <FieldGuideButton />
        <SoundControl />
      </SiteHeader>
      <div className="site-dev-head">
        <div className="site-field">
          <h1 className="site-display site-dev-title">Four-team melee</h1>
          <p className="site-fine">
            Turn {movie.turnNumber} of a seeded autoplay match on {movie.arenaName}, resolved by the
            real engine. Sixteen robots, every class, one turn.
          </p>
        </div>
        <p className="site-label">
          {movie.hits} hits · {movie.destroyed} destroyed
        </p>
      </div>
      <div className="site-dev-movie">
        <MovieExperience
          initialState={movie.initialState}
          events={movie.events}
          viewerTeamId={null}
          initialTick={Number.isFinite(requestedTick) ? Math.max(0, requestedTick) : 0}
        />
      </div>
    </main>
  );
}
