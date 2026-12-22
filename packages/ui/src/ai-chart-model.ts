// A chart in an answer: the numbers the model gave, checked, and the same
// chart as a self-contained artifact for a note or for Hearth.
export type ChartPoint = { label: string; value: number; detail?: string };
export type ChartView = { name: string; points: ChartPoint[] };
export type Chart = { title: string; subtitle: string; kind: "bar" | "line"; views: ChartView[] };

const word = (value: unknown, limit: number) => typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, limit) : "";

export function chartFrom(value: Record<string, unknown>): Chart | null {
  const views = (Array.isArray(value.views) ? value.views : []).slice(0, 5).flatMap((view: any) => {
    const points = (Array.isArray(view?.points) ? view.points : []).slice(0, 60).flatMap((point: any) => {
      const number = typeof point?.value === "string" && point.value.trim() ? Number(point.value) : point?.value;
      const label = word(point?.label, 60);
      return label && typeof number === "number" && Number.isFinite(number) ? [{ label, value: number, ...(word(point.detail, 200) ? { detail: word(point.detail, 200) } : {}) }] : [];
    });
    return points.length ? [{ name: word(view.name, 40) || "Values", points }] : [];
  });
  const title = word(value.title, 120);
  return title && views.length ? { title, subtitle: word(value.subtitle, 200), kind: value.kind === "line" ? "line" : "bar", views } : null;
}

/** Round steps from zero (or below, for negative values) that hold every value. */
export function chartScale(points: readonly ChartPoint[]): { low: number; high: number; ticks: number[] } {
  const low = Math.min(0, ...points.map((point) => point.value)), high = Math.max(0, ...points.map((point) => point.value));
  const span = high - low || 1;
  const rough = span / 4, power = 10 ** Math.floor(Math.log10(rough));
  const whole = points.every((point) => Number.isInteger(point.value));
  const step = Math.max(whole ? 1 : 0, [1, 2, 5, 10].map((factor) => factor * power).find((value) => value >= rough)!);
  const from = Math.floor(low / step), to = Math.max(from + 1, Math.ceil(high / step));
  const ticks = Array.from({ length: to - from + 1 }, (_, index) => Number(((from + index) * step).toPrecision(12)));
  return { low: ticks[0], high: ticks.at(-1)!, ticks };
}

export const chartNumber = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function chartTable(chart: Chart): string {
  const cell = (text: string) => text.replaceAll("|", "\\|").replace(/\s+/g, " ");
  return chart.views.map((view) => `${chart.views.length > 1 ? `### ${view.name}\n\n` : ""}| ${cell(view.name)} | Value |\n| --- | ---: |\n${
    view.points.map((point) => `| ${cell(point.label)} | ${point.value} |`).join("\n")}\n`).join("\n");
}

/** The chart as an artifact: fixed code of this app, with the numbers as data. */
export function chartArtifact(chart: Chart): string {
  const data = JSON.stringify(chart).replaceAll("<", "\\u003c");
  const title = chart.title.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><main><h2 id="title"></h2><p id="sub"></p><div id="views" data-ui="chips" role="group" aria-label="View"></div><div id="rows"></div></main>
<script>
const chart = ${data};
const $ = id => document.getElementById(id);
$("title").textContent = chart.title;
$("sub").textContent = chart.subtitle;
const draw = index => {
  const view = chart.views[index];
  const top = Math.max(...view.points.map(point => Math.abs(point.value)), 1);
  $("views").textContent = "";
  if (chart.views.length > 1) chart.views.forEach((other, at) => {
    const chip = document.createElement("button");
    chip.setAttribute("data-ui", "chip");
    chip.setAttribute("aria-pressed", String(at === index));
    chip.textContent = other.name;
    chip.addEventListener("click", () => draw(at));
    $("views").appendChild(chip);
  });
  $("rows").textContent = "";
  for (const point of view.points) {
    const row = document.createElement("div");
    row.setAttribute("style", "display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr) auto;gap:12px;padding:6px 0;line-height:1.3");
    const label = document.createElement("span");
    label.textContent = point.label;
    const track = document.createElement("span");
    const bar = document.createElement("span");
    bar.setAttribute("style", "display:block;height:14px;border-radius:0 4px 4px 0;background-color:currentColor;opacity:.65;width:" + (Math.abs(point.value) / top * 100) + "%");
    track.appendChild(bar);
    const value = document.createElement("strong");
    value.textContent = String(point.value);
    row.append(label, track, value);
    if (point.detail) row.setAttribute("title", point.detail);
    $("rows").appendChild(row);
  }
};
draw(0);
</script>
`;
}
