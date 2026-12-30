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
| `soundtrack.ts`        | Keeps those sounds in step with play, pause, seek and speed.      |
| `engine.ts`            | Talks to the browser: starting, resting, voices, freeing nodes.   |
| `mixer.ts`             | Echo, limiter and the ceiling that makes clipping impossible.     |
| `settings.ts`          | Mute and the two levels, remembered on the device.                |
| `../components/sound/` | The mute and volume control, and the React hooks.                 |

## Use it on a screen

```tsx
<SoundControl />; // mute button and volume panel
playInterfaceSound("order-added"); // any button; safe when sound is off

// Movie player. The object never changes, so timers can hold on to it.
const sound = useMovieSound(timeline, arena, screenOf);
sound.beat(tick, "play", speed); // or "step" for one step on, "seek" for any jump
sound.pause();
sound.resume();
sound.setSpeed(speed);
```

`screenOf(tile)` returns where a tile is on screen, x and y from -1 to 1.

## Rules worth keeping

- **Nothing hidden may be heard.** `cues.ts` reads only events the player was
  sent, and never `command-start`. A player's own hit on a robot they cannot see
  sounds like a miss, because the picture shows no hit either.
- **Never use the engine's random source.** It decides who gets hit.
- **A seek is silent.** Old sounds are never replayed after a jump.
- **The echo must be made at the device's sample rate.** Browsers refuse any
  other, and the whole game goes silent.
- Loudness targets are LUFS over the loudest 400 ms. Tests hold every take within
  1 dB of its target and under a -1 dB peak.
