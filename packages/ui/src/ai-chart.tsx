// A chart in an answer: bars or a line drawn by the app from checked numbers,
// with the value of each point on hover or focus and a plain table.
import { useId, useState } from "react";
import { chartArtifact, chartNumber, chartScale, chartTable, type Chart } from "./ai-chart-model";
import { artifactMarkdown } from "./artifact-markdown";
import { DotsMenu, type DotsItem } from "./ai-frame";
import type { NoteHost } from "./host";
import { t } from "./i18n";

export type CardTo = { host: NoteHost; onOpen: (path: string) => void; onChanged?: (path: string) => void; canWrite?: boolean;
  /** Adds a card to Hearth; absent where Hearth is off or the vault is read-only. */
  onHearth?: (card: { title: string; source: string }) => void };

/** The menu in the corner of a chart or an artifact, and what came of a choice. `more` is the card's own last entry. */
export function KeepMenu({ title, source, before = "", to, more }: { title: string; source: string; before?: string; to: CardTo; more: DotsItem }) {
  const [state, setState] = useState<{ path?: string; text?: string; busy?: boolean }>({});
  async function save(file: boolean) {
    setState({ busy: true });
    try {
      const name = title.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || (file ? "Artifact" : "Chart");
      const saved = file ? await to.host.importAttachment!({ name: `${name}.artifact.html`, folder: "", bytes: new TextEncoder().encode(source) })
        : await to.host.createNote!({ title: name, body: `${before}${artifactMarkdown(title, source).trimStart()}` });
      setState({ path: saved.path });
      to.onChanged?.(saved.path);
    } catch (error) { setState({ text: (error as Error)?.message ?? String(error) }); }
  }
  const items: DotsItem[] = [
    ...(to.host.importAttachment && to.canWrite !== false ? [{ id: "artifact", icon: "artifact" as const, label: t("ai.keep.artifact", "Save as an artifact"), disabled: state.busy, onSelect: () => void save(true) }] : []),
    ...(to.host.createNote && to.canWrite !== false ? [{ id: "note", icon: "file" as const, label: t("ai.keep.note", "Save as a note"), disabled: state.busy, onSelect: () => void save(false) }] : []),
    ...(to.onHearth ? [{ id: "hearth", icon: "home" as const, label: t("hearth.library.addToHearth", "Add to Hearth"), onSelect: () => to.onHearth!({ title, source }) }] : []),
    more,
  ];
  return <>
    <DotsMenu label={t("ai.keep.more", "More for {title}", { title })} title={t("ai.keep.moreShort", "More")} items={items} />
    {(state.text || state.path) && <p className="ai-kept" role="status">{state.text ?? (/\.html$/i.test(state.path!) ? t("ai.keep.savedArtifact", "Saved as an artifact.") : t("ai.keep.saved", "Saved as a new note."))}
      {state.path && <button type="button" className="link" onClick={() => to.onOpen(state.path!)}>{/\.html$/i.test(state.path) ? t("ai.keep.openArtifact", "Open the artifact") : t("ai.keep.open", "Open the note")}</button>}</p>}
  </>;
}

export default function ChartCard({ chart, to }: { chart: Chart; to: CardTo }) {
  const [index, setIndex] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const id = useId();
  const view = chart.views[Math.min(index, chart.views.length - 1)];
  const { points } = view;
  const scale = chartScale(points);
  const y = (value: number) => (value - scale.low) / (scale.high - scale.low) * 100;
  const x = (point: number) => (point + 0.5) / points.length * 100;
  const zero = y(0);
  // Labels never run into each other: every n-th is written, the rest show on hover.
  const every = Math.ceil(points.length / (points.some((point) => point.label.length > 6) ? 7 : 14));
  const shown = at === null ? null : points[at];
  return <article className="ai-artifact" aria-label={chart.title}>
    <header><b>{chart.title}</b>{chart.subtitle && <small>{chart.subtitle}</small>}</header>
    {chart.views.length > 1 && <div className="seg" role="group" aria-label={t("ai.chart.view", "View")}>
      {chart.views.map((item, place) => <button key={place} type="button" aria-pressed={place === index} onClick={() => { setIndex(place); setAt(null); }}>{item.name}</button>)}
    </div>}
    <div className="ai-chart" role="group" aria-label={t("ai.chart.points", "{name}: {count} values", { name: view.name, count: String(points.length) })} onPointerLeave={() => setAt(null)}>
      <div className="ai-chart-axis" aria-hidden="true">{scale.ticks.map((tick) => <span key={tick} style={{ bottom: `${y(tick)}%` }}>{chartNumber(tick)}</span>)}</div>
      <div className="ai-chart-plot">
        {scale.ticks.map((tick) => <i key={tick} className={tick === 0 ? "ai-chart-base" : "ai-chart-grid"} style={{ bottom: `${y(tick)}%` }} />)}
        {chart.kind === "line" && <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={points.map((point, place) => `${x(place)},${100 - y(point.value)}`).join(" ")} /></svg>}
        {points.map((point, place) => <button key={place} type="button" className={`ai-chart-hit${at === place ? " on" : ""}`}
          aria-label={`${point.label}: ${chartNumber(point.value)}${point.detail ? `. ${point.detail}` : ""}`} aria-describedby={at === place ? `${id}-tip` : undefined}
          style={{ left: `${place / points.length * 100}%`, width: `${100 / points.length}%` }}
          onPointerEnter={() => setAt(place)} onFocus={() => setAt(place)} onBlur={() => setAt(null)} onClick={() => setAt(place)}>
          {chart.kind === "line" ? <i className="ai-chart-dot" style={{ bottom: `${y(point.value)}%` }} />
            : <i className={`ai-chart-bar${point.value < 0 ? " below" : ""}`} style={{ bottom: `${Math.min(zero, y(point.value))}%`, height: `${Math.abs(y(point.value) - zero)}%` }} />}
          {place % every === 0 && <span aria-hidden="true">{point.label}</span>}
        </button>)}
        {shown && at !== null && <div id={`${id}-tip`} role="tooltip" className="ai-chart-tip" style={{ bottom: `${Math.max(zero, y(shown.value))}%`,
          ...(x(at) > 50 ? { right: `${100 - x(at)}%` } : { left: `${x(at)}%` }) }}>
          <b>{chartNumber(shown.value)}</b><span>{shown.label}</span>{shown.detail && <span>{shown.detail}</span>}</div>}
      </div>
    </div>
    {table && <div className="ai-chart-table"><table><thead><tr><th>{view.name}</th><th>{t("ai.chart.value", "Value")}</th></tr></thead>
      <tbody>{points.map((point, place) => <tr key={place}><td>{point.label}</td><td>{chartNumber(point.value)}</td></tr>)}</tbody></table></div>}
    <KeepMenu title={chart.title} source={chartArtifact(chart)} before={`${chart.subtitle ? `${chart.subtitle}\n\n` : ""}${chartTable(chart)}\n`} to={to}
      more={{ id: "numbers", icon: "table", label: table ? t("ai.chart.hideNumbers", "Hide the numbers") : t("ai.chart.numbers", "Show the numbers"), onSelect: () => setTable(!table) }} />
  </article>;
}
