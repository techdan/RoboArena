# Sound

Effects only, no music. Every sound is generated in code, so there are no
recordings and no licences to manage.

## Listen to everything

```bash
npx tsx src/audio/review/export.ts
```

This writes `out/sound-review/` (ignored by git):

- `index.html`: open it with a double click, no server needed. It plays every
  effect, staged moments and a whole recorded turn through the game's own engine.
- `wav/`: every take as a WAV file.
- `measurements.csv`: loudness, peak and length of each take.

## How it fits together

| File                   | Job                                                               |
| ---------------------- | ----------------------------------------------------------------- |
| `catalog.ts`           | Every effect: loudness, takes, priority. **The mix is set here.** |
| `synth/`               | Recipes that turn an effect's name into samples. Pure functions.  |
| `cues.ts`              | Pure function: movie timeline in, timed sounds out.               |
| `soundtrack.ts`        | Holds each sound until the picture's own clock has reached it.    |
| `followMovie.ts`       | Joins the movie's feed to a soundtrack.                           |
| `engine.ts`            | Talks to the browser: starting, resting, voices, freeing nodes.   |
| `mixer.ts`             | Echo, limiter and the ceiling that makes clipping impossible.     |
| `settings.ts`          | Mute and the two levels, remembered on the device.                |
| `../components/sound/` | The mute and volume control, and the React hooks.                 |

## Use it on a screen

```tsx
<SoundControl />; // mute button and volume panel, last in the page's header; the planner has it in its menu
playInterfaceSound("order-added"); // any button; safe when sound is off
useMovieSound(feed, story.timeline, arena); // the whole turn movie
```

The match page keeps audio ready for as long as it is open (`useSoundReady` in
`MatchGate`), so a sound carries on when one screen gives way to the next.
`matchSounds.ts` decides which change in a match is heard: orders locked, a movie
that becomes ready while the page is open, and a win. `plannerSounds.ts` does the
same for a plan: an order added, an order refused, and undo. Nothing is heard for
hover, selection, dragging, redo, removing an order or rehearsing.

The movie needs nothing more: `feed` tells the soundtrack about beats, jumps,
speed and slow motion, where a tile is on screen, and what time it is for the
scene. Pass the timeline from `buildTurnStory`, which leaves out what the viewer
could not see.

## Rules worth keeping

- **Nothing hidden may be heard.** `cues.ts` reads only events the player was
  sent, and never `command-start`. A player's own hit on a robot they cannot see
  sounds like a miss, because the picture shows no hit either.
- **Never use the engine's random source.** It decides who gets hit.
- **A seek is silent.** Old sounds are never replayed after a jump.
- **Go by the scene's clock, never the time of day.** A busy graphics chip makes
  the scene skip frames, mostly during explosions. Sounds queued ahead were heard
  up to half a second before their blast.
- **The echo must be made at the device's sample rate.** Browsers refuse any
  other, and the whole game goes silent.
- Loudness targets are LUFS over the loudest 400 ms. Tests hold every take within
  1 dB of its target and under a -1 dB peak.
