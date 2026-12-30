/**
 * Captures the Field Guide's terrain pictures from the real 3D renderer, using
 * the /movie/terrain sheet (one 2×2 patch of each terrain type in a cleared
 * band of the showcase arena, seen from the whole-arena overview camera).
 *
 * Re-run after any change to the arena look:
 *   1. start the site:   npm run dev
 *   2. capture:          node scripts/capture-terrain-tiles.mjs [baseUrl]
 *
 * Writes public/assets/site/terrain/<terrain>.jpg. Pass --probe to save the
 * whole canvas to tmp-terrain-sheet.png instead, for re-measuring PATCHES.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const probe = args.includes("--probe");
const baseUrl = (args.find((arg) => !arg.startsWith("--")) ?? "http://localhost:3000").replace(
  /\/+$/,
  "",
);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "public/assets/site/terrain");
const SETTLE_MS = 9_000;
// Patch centres as fractions of the canvas in the overview camera
// (TERRAIN_SHEET in lib/replays/showcaseMovie.ts: x = 1 + 3i, y = 11..12).
const PATCHES = {
  open: [0.196, 0.494],
  rough: [0.287, 0.494],
  "low-wall": [0.379, 0.494],
  wall: [0.468, 0.494],
  bush: [0.56, 0.494],
  crevice: [0.651, 0.494],
  "outer-wall": [0.748, 0.484],
};
const SIZE = 84;

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1200 },
    deviceScaleFactor: 2,
  });
  await page.goto(`${baseUrl}/movie/terrain`, { waitUntil: "networkidle" });
  await page.addStyleTag({ content: ".movie-view-toolbar { opacity: 0 !important; }" });
  await page.waitForTimeout(SETTLE_MS);
  await page
    .getByRole("button", { name: /overview/i })
    .first()
    .click();
  await page.waitForTimeout(2500);
  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  if (box === null) throw new Error("The terrain sheet canvas did not render.");
  if (probe) {
    const path = resolve(root, "tmp-terrain-sheet.png");
    await page.screenshot({ path, clip: box, scale: "css" });
    console.log(`Wrote ${path} (${Math.round(box.width)}×${Math.round(box.height)})`);
  } else {
    for (const [terrain, [fx, fy]] of Object.entries(PATCHES)) {
      const path = resolve(outDir, `${terrain}.jpg`);
      await page.screenshot({
        path,
        type: "jpeg",
        quality: 85,
        clip: {
          x: box.x + box.width * fx - SIZE / 2,
          y: box.y + box.height * fy - SIZE / 2,
          width: SIZE,
          height: SIZE,
        },
      });
      console.log(`Wrote ${path}`);
    }
  }
} finally {
  await browser.close();
}
