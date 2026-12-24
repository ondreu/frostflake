import { useCallback, useEffect, useState } from "react";
import type { NoteHost, SearchIndex } from "./host";
import { t } from "./i18n";
import { megabytes } from "./search-view.ts";
import { Row, SetCard } from "./settings";

const count = (value: number) => value.toLocaleString("en-US");
/** How often to ask while notes are read. */
const EVERY = 1000;

/** Settings, Search: what search keeps on this device, how large it is, and a way to begin it again. */
export function SearchIndexSettings({ host }: { host: NoteHost }) {
  const index = host.searchIndex;
  const [status, setStatus] = useState<Awaited<ReturnType<SearchIndex["status"]>>>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const look = useCallback(async () => {
    try { setStatus(await index?.status() ?? null); } catch { /* asked again */ }
  }, [index]);
  const reading = status?.reading ?? null;
  useEffect(() => {
    void look();
    if (!reading) return;
    const timer = setInterval(() => void look(), EVERY);
    return () => clearInterval(timer);
  }, [look, !reading]);
  if (!index || !status) return null;
  const rebuild = async () => {
    setStarting(true);
    setFailed(false);
    try { await index.rebuild(); } catch { setFailed(true); }
    await look();
    setStarting(false);
  };
  return <SetCard title={t("searchIndex.title", "Faster search")}>
    <Row title={t("searchIndex.size", "Saved for search")}
      hint={t("searchIndex.what", "{size} for this vault. Frostflake remembers which words are in which notes, so it opens and searches fast. It keeps this up to date by itself, on this device only. Rebuilding does not change your notes.",
        { size: megabytes(status.bytes) })}>
      <button type="button" className="secondary" disabled={starting || !!reading} onClick={() => void rebuild()}>{t("searchIndex.rebuild", "Rebuild")}</button>
    </Row>
    {reading && <div className="model-progress">
      <span role="status">{t("searchModel.reading", "Reading your notes: {done} of {total}. You can go on working.", { done: count(reading.done), total: count(reading.total) })}</span>
      <progress max={reading.total} value={reading.done} aria-label={t("searchModel.read", "Notes read")} />
    </div>}
    {failed && <p role="alert" className="notice">{t("searchIndex.failed", "This could not be made again. Free some space and try again.")}</p>}
  </SetCard>;
}
