/**
 * Balance-lab reports as data, with a Markdown and a self-contained HTML
 * renderer (docs/balance-lab.md). Markdown is for reading in the repository,
 * HTML adds the charts; both carry every number.
 */

import type { Arena } from "../../engine/types";
import type { Unit } from "./metrics";
import type { Manifest } from "./run";
import type { Interval } from "./stats";

export type Block =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "table";
      readonly columns: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | {
      readonly kind: "intervals";
      readonly title: string;
      readonly unit: Unit;
      readonly reference?: { readonly value: number; readonly label: string };
      /** The numbers already stand in a table nearby, so Markdown leaves them out. */
      readonly tabled?: true;
      readonly rows: readonly { readonly label: string; readonly value: Interval }[];
    }
  | {
      readonly kind: "heatmap";
      readonly title: string;
      readonly arena: Arena;
      readonly points: readonly (readonly [number, number])[];
    };

export interface Section {
  readonly heading: string;
  readonly blocks: readonly Block[];
}

export interface ReportDocument {
  readonly title: string;
  readonly intro: readonly string[];
  readonly manifest: Manifest;
  readonly sections: readonly Section[];
}

export const formatNumber = (value: number, unit: Unit): string => {
  if (!Number.isFinite(value)) return "–";
  if (unit === "share") return `${(value * 100).toFixed(1)}%`;
  return unit === "damage" && Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
};

const formatMargin = (margin: number, unit: Unit): string =>
  !Number.isFinite(margin)
    ? ""
    : ` ±${unit === "share" ? (margin * 100).toFixed(1) : margin.toFixed(margin >= 10 ? 0 : 1)}`;

export const formatInterval = (interval: Interval, unit: Unit): string =>
  formatNumber(interval.mean, unit) + formatMargin(interval.margin, unit);

/** A difference with its sign; shares are in percentage points. */
export const formatChange = (interval: Interval, unit: Unit): string => {
  if (!Number.isFinite(interval.mean)) return "–";
  const sign = interval.mean > 0 ? "+" : "";
  const value =
    unit === "share"
      ? `${(interval.mean * 100).toFixed(1)} pts`
      : formatNumber(interval.mean, unit);
  return sign + value + formatMargin(interval.margin, unit);
};

const describeManifest = (manifest: Manifest): string =>
  [
    manifest.size,
    `seed \`${manifest.seed}\``,
    `rules ${manifest.rulesets.map(({ name, hash }) => `${name} (\`${hash}\`)`).join(" and ")}`,
    `commit \`${manifest.commit}\`${manifest.uncommittedChanges ? " with uncommitted changes" : ""}`,
  ].join(", ");

const markdownTable = (
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): string => {
  const line = (cells: readonly string[]): string =>
    `| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`;
  return [line(columns), line(columns.map(() => "---")), ...rows.map(line)].join("\n");
};

export const toMarkdown = (report: ReportDocument): string =>
  `${[
    `# ${report.title}`,
    ...report.intro,
    `Run: ${describeManifest(report.manifest)}. "±" is a 95% interval.`,
    ...report.sections.flatMap((section) => [
      `## ${section.heading}`,
      ...section.blocks.flatMap((block) => {
        switch (block.kind) {
          case "text":
            return [block.text];
          case "table":
            return [markdownTable(block.columns, block.rows)];
          case "intervals":
            if (block.tabled === true) return [];
            return [
              `**${block.title}**`,
              markdownTable(
                ["", "Value"],
                block.rows.map((row) => [row.label, formatInterval(row.value, block.unit)]),
              ),
            ];
          case "heatmap":
            return [];
        }
      }),
    ]),
  ].join("\n\n")}\n`;

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );

/** Escapes, then renders the two inline marks the reports use. */
const inline = (text: string): string =>
  escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

const LABEL_WIDTH = 220;
const PLOT_WIDTH = 460;
const ROW_HEIGHT = 26;

/** Round tick values that span the data and the reference line. */
const axisFor = (values: readonly number[], unit: Unit): readonly number[] => {
  if (unit === "share") {
    const low = Math.min(...values) >= 0.25 && Math.max(...values) <= 0.75 ? 0.25 : 0;
    return low === 0 ? [0, 0.25, 0.5, 0.75, 1] : [0.25, 0.375, 0.5, 0.625, 0.75];
  }
  const top = Math.max(1, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(top));
  const step = [0.25, 0.5, 1, 2.5].map((s) => s * magnitude).find((s) => top / s <= 5) ?? magnitude;
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, index) => index * step);
};

const intervalChart = (block: Extract<Block, { kind: "intervals" }>): string => {
  const rows = block.rows.filter((row) => Number.isFinite(row.value.mean));
  const ends = rows.flatMap(({ value }) => {
    const margin = Number.isFinite(value.margin) ? value.margin : 0;
    return [value.mean - margin, value.mean + margin];
  });
  const ticks = axisFor([...ends, ...(block.reference ? [block.reference.value] : [])], block.unit);
  const low = ticks[0]!;
  const high = ticks.at(-1)!;
  const x = (value: number): number =>
    LABEL_WIDTH + ((Math.min(high, Math.max(low, value)) - low) / (high - low)) * PLOT_WIDTH;
  const top = 26;
  const height = top + rows.length * ROW_HEIGHT + 26;
  const bottom = height - 22;
  const grid = ticks
    .map(
      (tick) =>
        `<line class="grid" x1="${x(tick)}" x2="${x(tick)}" y1="${top}" y2="${bottom}"/>` +
        `<text class="tick" x="${x(tick)}" y="${bottom + 16}" text-anchor="middle">${
          block.unit === "share" ? `${+(tick * 100).toFixed(1)}%` : +tick.toFixed(2)
        }</text>`,
    )
    .join("");
  const reference = block.reference
    ? `<line class="reference" x1="${x(block.reference.value)}" x2="${x(block.reference.value)}" y1="${top - 4}" y2="${bottom}"/>` +
      `<text class="tick" x="${x(block.reference.value)}" y="${top - 10}" text-anchor="middle">${escapeHtml(block.reference.label)}</text>`
    : "";
  const marks = rows
    .map((row, index) => {
      const y = top + (index + 0.5) * ROW_HEIGHT;
      const margin = Number.isFinite(row.value.margin) ? row.value.margin : 0;
      const tip = `${formatInterval(row.value, block.unit)}\n${row.label}, ${row.value.n.toLocaleString("en-US")} matches`;
      return (
        `<g class="mark" tabindex="0" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">` +
        `<rect class="hit" x="0" y="${y - ROW_HEIGHT / 2}" width="${LABEL_WIDTH + PLOT_WIDTH + 20}" height="${ROW_HEIGHT}"/>` +
        `<text class="label" x="${LABEL_WIDTH - 12}" y="${y + 4}" text-anchor="end">${escapeHtml(row.label)}</text>` +
        `<line class="whisker" x1="${x(row.value.mean - margin)}" x2="${x(row.value.mean + margin)}" y1="${y}" y2="${y}"/>` +
        `<circle class="dot" cx="${x(row.value.mean)}" cy="${y}" r="5"/></g>`
      );
    })
    .join("");
  return `<figure><figcaption>${inline(block.title)}</figcaption><div class="scroll"><svg viewBox="0 0 ${LABEL_WIDTH + PLOT_WIDTH + 20} ${height}" width="${LABEL_WIDTH + PLOT_WIDTH + 20}" height="${height}" role="group" aria-label="${escapeHtml(block.title)}">${grid}${reference}${marks}</svg></div>${htmlTable(
    ["", "Value", "Matches"],
    block.rows.map((row) => [
      row.label,
      formatInterval(row.value, block.unit),
      row.value.n.toLocaleString("en-US"),
    ]),
    "Show as a table",
  )}</figure>`;
};

const HEAT_STEPS = 7;

const heatmap = (block: Extract<Block, { kind: "heatmap" }>): string => {
  const { arena, points } = block;
  const size = Math.max(8, Math.min(16, Math.floor(560 / arena.width)));
  const counts = new Map<string, number>();
  for (const [x, y] of points) counts.set(`${x},${y}`, (counts.get(`${x},${y}`) ?? 0) + 1);
  const most = Math.max(1, ...counts.values());
  const cells = arena.tiles
    .flatMap((row, y) =>
      row.map(({ terrain }, x) => {
        const count = counts.get(`${x},${y}`) ?? 0;
        const step = Math.ceil((count / most) * HEAT_STEPS);
        const tip = `${count} destroyed\ntile ${x},${y} (${terrain})`;
        return `<rect class="${count > 0 ? `heat h${step}` : `t-${terrain}`}" x="${x * size}" y="${y * size}" width="${size - 1}" height="${size - 1}"${count > 0 ? ` data-tip="${escapeHtml(tip)}" tabindex="0" aria-label="${escapeHtml(tip)}"` : ""}/>`;
      }),
    )
    .join("");
  const legend = Array.from(
    { length: HEAT_STEPS },
    (_, index) => `<i class="heat-key h${index + 1}"></i>`,
  ).join("");
  return `<figure><figcaption>${inline(block.title)}</figcaption><div class="scroll"><svg viewBox="0 0 ${arena.width * size} ${arena.height * size}" width="${arena.width * size}" height="${arena.height * size}" role="group" aria-label="${escapeHtml(block.title)}">${cells}</svg></div><p class="legend">1 ${legend} ${most} destroyed on a tile. Walls, low walls and bushes are gray, light gray and outlined.</p></figure>`;
};

const htmlTable = (
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  summary?: string,
): string => {
  const table = `<div class="scroll"><table><thead><tr>${columns.map((c) => `<th scope="col">${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr>${row.map((cell, i) => (i === 0 ? `<th scope="row">${inline(cell)}</th>` : `<td>${inline(cell)}</td>`)).join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
  return summary === undefined
    ? table
    : `<details><summary>${escapeHtml(summary)}</summary>${table}</details>`;
};

const DARK = `color-scheme:dark;--page:#121212;--surface:#191919;--ink:#efefef;--muted:#9c9c9c;--grid:#2e2e2e;--series:#338ced;--wall:#6b6b6b;--low:#444;
--h1:#0e3d7e;--h2:#0f4a96;--h3:#1757ac;--h4:#2370cd;--h5:#338ced;--h6:#6aabf1;--h7:#b6d5f8;`;

const STYLE = `
:root{color-scheme:light;--page:#f6f6f6;--surface:#fff;--ink:#191919;--muted:#666;--grid:#e6e6e6;--series:#257de0;--wall:#8a8a8a;--low:#cfcfcf;
--h1:#b6d5f8;--h2:#84b9f3;--h3:#519ced;--h4:#257de0;--h5:#1b64be;--h6:#0f4a96;--h7:#0e3d7e;}
@media (prefers-color-scheme:dark){:root{${DARK}}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
main{max-width:900px;margin:0 auto;padding:32px 20px 80px}
h1{font-size:28px;line-height:1.2;margin:0 0 12px}h2{font-size:20px;margin:40px 0 8px}
p{max-width:70ch}.run{color:var(--muted);font-size:13px;max-width:none}
figure{margin:16px 0;padding:16px;background:var(--surface);border-radius:8px}figcaption{font-weight:600;margin-bottom:8px}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums;margin:8px 0}
th,td{padding:6px 12px 6px 0;text-align:left;border-bottom:1px solid var(--grid);vertical-align:top}thead th{color:var(--muted);font-weight:500}tbody th{font-weight:500}
summary{cursor:pointer;color:var(--muted);font-size:13px;margin-top:8px}code{font-size:.92em}
.grid{stroke:var(--grid)}.reference{stroke:var(--muted);stroke-width:1.5;stroke-dasharray:6 4}
.tick{fill:var(--muted);font-size:12px}.label{fill:var(--ink);font-size:13px}.hit{fill:transparent}
.whisker{stroke:var(--series);stroke-width:2;stroke-linecap:round}.dot{fill:var(--series);stroke:var(--surface);stroke-width:2}
.mark{outline:none}.mark:hover .hit,.mark:focus .hit{fill:var(--grid);opacity:.5}
.t-open,.t-rough{fill:var(--page)}.t-wall,.t-outer-wall{fill:var(--wall)}.t-low-wall{fill:var(--low)}.t-bush,.t-crevice{fill:none;stroke:var(--wall)}.t-crevice{stroke-dasharray:2 2}rect[class^=t-]{pointer-events:none}
${Array.from({ length: HEAT_STEPS }, (_, i) => `.h${i + 1}{fill:var(--h${i + 1});background:var(--h${i + 1})}`).join("")}
.heat:hover,.heat:focus{outline:2px solid var(--ink)}.heat-key{display:inline-block;width:16px;height:10px;margin-right:2px}.legend{color:var(--muted);font-size:13px}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--page);padding:6px 10px;border-radius:6px;font-size:13px;white-space:pre-line;display:none;z-index:1}#tip::first-line{font-weight:600}
`;

const SCRIPT = `
const tip=document.getElementById("tip");
const show=(el,x,y)=>{tip.textContent=el.dataset.tip;tip.style.display="block";
tip.style.left=Math.min(x+14,innerWidth-tip.offsetWidth-8)+"px";tip.style.top=Math.min(y+14,innerHeight-tip.offsetHeight-8)+"px"};
addEventListener("pointermove",e=>{const el=e.target.closest?.("[data-tip]");el?show(el,e.clientX,e.clientY):tip.style.display="none"});
addEventListener("focusin",e=>{const el=e.target.closest("[data-tip]");if(el){const b=el.getBoundingClientRect();show(el,b.left+b.width/2,b.bottom)}});
addEventListener("focusout",()=>tip.style.display="none");
`;

export const toHtml = (report: ReportDocument): string => {
  const body = report.sections
    .map(
      (section) =>
        `<section><h2>${inline(section.heading)}</h2>${section.blocks
          .map((block) => {
            switch (block.kind) {
              case "text":
                return `<p>${inline(block.text)}</p>`;
              case "table":
                return htmlTable(block.columns, block.rows);
              case "intervals":
                return intervalChart(block);
              case "heatmap":
                return heatmap(block);
            }
          })
          .join("")}</section>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(report.title)}</title><style>${STYLE}</style></head>
<body><main><h1>${escapeHtml(report.title)}</h1>${report.intro.map((text) => `<p>${inline(text)}</p>`).join("")}<p class="run">Run: ${inline(describeManifest(report.manifest))}. Lines show 95% intervals.</p>${body}</main><div id="tip" role="tooltip"></div><script>${SCRIPT}</script></body></html>
`;
};
