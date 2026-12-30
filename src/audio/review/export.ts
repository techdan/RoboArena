/**
 * Renders every take of every effect to a WAV file, measures each one, and
 * builds the listening page into a single HTML file that opens without a server.
 *
 *   npx tsx src/audio/review/export.ts [folder]      (default: out/sound-review)
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { EFFECT_IDS, effectDefinition } from "../catalog";
import { renderEffect } from "../synth";
import type { Signal } from "../synth/dsp";
import { measure } from "../synth/measure";
import type { TakeReport } from "./page";
import { encodeWav } from "./wav";

const SHAPE_SLICES = 64;

const shapeOf = (samples: Signal): readonly number[] => {
  const slices = Array.from({ length: SHAPE_SLICES }, (_, index) => {
    let peak = 0;
    const from = Math.floor((index * samples.length) / SHAPE_SLICES);
    const to = Math.floor(((index + 1) * samples.length) / SHAPE_SLICES);
    for (let at = from; at < to; at += 1) peak = Math.max(peak, Math.abs(samples[at] ?? 0));
    return peak;
  });
  const top = Math.max(...slices);
  return slices.map((value) => Math.round((value / top) * 100) / 100);
};

const folder = resolve(process.argv[2] ?? "out/sound-review");
mkdirSync(join(folder, "wav"), { recursive: true });

const takes: TakeReport[] = [];
for (const id of EFFECT_IDS)
  for (let take = 0; take < effectDefinition(id).variants; take += 1) {
    const samples = renderEffect(id, take);
    const { loudness, truePeakDb, seconds } = measure(samples);
    takes.push({ id, take, loudness, truePeakDb, seconds, shape: shapeOf(samples) });
    writeFileSync(join(folder, "wav", `${id}-${take + 1}.wav`), encodeWav([samples]));
  }

const table = [
  "effect,take,target LUFS,loudness LUFS,true peak dB,seconds",
  ...takes.map(({ id, take, loudness, truePeakDb, seconds }) =>
    [
      id,
      take + 1,
      effectDefinition(id).loudness,
      loudness.toFixed(2),
      truePeakDb.toFixed(2),
      seconds.toFixed(3),
    ].join(","),
  ),
].join("\n");
writeFileSync(join(folder, "measurements.csv"), `${table}\n`);

const { outputFiles } = await build({
  entryPoints: [join(dirname(fileURLToPath(import.meta.url)), "page.tsx")],
  outdir: folder,
  bundle: true,
  write: false,
  minify: true,
  format: "iife",
  jsx: "automatic",
  target: "es2022",
  // Photographs the site's stylesheet uses; nothing on this page shows them.
  external: ["/assets/*"],
  define: {
    "process.env.NODE_ENV": '"production"',
    // A page opened from disk may not start a worker; the engine then makes its
    // sounds between frames instead.
    "import.meta.url": '""',
    __TAKES__: JSON.stringify(takes),
  },
});
const part = (extension: string) =>
  outputFiles.find(({ path }) => path.endsWith(extension))?.text ?? "";
writeFileSync(
  join(folder, "index.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RoboArena sounds</title>
<style>${part(".css")}</style>
</head>
<body>
<div id="root"></div>
<script>${part(".js").replaceAll("</script", "<\\/script")}</script>
</body>
</html>
`,
);

const off = takes.map(({ id, loudness }) => Math.abs(loudness - effectDefinition(id).loudness));
console.log(`${takes.length} takes of ${EFFECT_IDS.length} effects in ${folder}`);
console.log(`Furthest from target loudness: ${Math.max(...off).toFixed(2)} dB`);
console.log(`Highest true peak: ${Math.max(...takes.map((t) => t.truePeakDb)).toFixed(2)} dB`);
console.log(
  `Lengths: ${Math.min(...takes.map((t) => t.seconds)).toFixed(2)} to ${Math.max(...takes.map((t) => t.seconds)).toFixed(2)} s`,
);
