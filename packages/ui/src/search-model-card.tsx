import { useState } from "react";
import type { NoteHost, SearchModelStatus } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { megabytes } from "./search-view.ts";
import { Row, SetCard } from "./settings";
import { useSearchModel } from "./use-search.ts";

const DISMISSED = "pkm-search-model-offer";
const count = (value: number) => value.toLocaleString("en-US");

/** The most the model was seen to take while it opens, in megabytes. */
const MEMORY = 700;
/** What the browser says this device has, in gigabytes; not every one does. */
const deviceMemory = () => (navigator as { deviceMemory?: number }).deviceMemory;

/** Said before the download and next to the model: its size is not only on the disk. */
function MemoryWarning() {
  const has = deviceMemory();
  return <p className="model-memory"><Icon name="alert" /><span><b>{t("searchModel.memory", "Needs up to {size} MB of memory.", { size: MEMORY })}</b>{" "}
    {has !== undefined && has <= 4 ? t("searchModel.memoryLow", "This device has little memory: Frostflake may become slow or be closed. Better leave the model off here.")
      : t("searchModel.memoryWhy", "Leave the model off on a phone or a computer with little memory. Search by words works without it.")}</span></p>;
}

function problem(error: NonNullable<SearchModelStatus["error"]>): string {
  return error === "network" ? t("searchModel.network", "The download stopped. Check the connection and try again.")
    : error === "wrong_file" ? t("searchModel.wrongFile", "The downloaded file is not the expected one, so it was not kept. Try again later.")
      : t("searchModel.disk", "The model could not be saved. Free some space and try again.");
}

/** What is going on with the model, in one line, with a bar while it can be measured. */
function Progress({ status, cancel }: { status: SearchModelStatus; cancel: () => void }) {
  const { state, done, bytes, read } = status;
  if (state === "downloading") {
    return <div className="model-progress">
      <span role="status">{done >= bytes ? t("searchModel.checking", "Checking the download…")
        : t("searchModel.downloading", "Downloading: {done} of {total}", { done: megabytes(done), total: megabytes(bytes) })}</span>
      <progress max={bytes} value={done} aria-label={t("searchModel.download", "Download")} />
      <button type="button" className="secondary" onClick={cancel}>{t("searchModel.cancel", "Cancel")}</button>
    </div>;
  }
  if (state === "opening") return <p role="status">{t("searchModel.opening", "Getting the model ready…")}</p>;
  if (state === "ready" && read && read.done < read.total) {
    return <div className="model-progress">
      <span role="status">{t("searchModel.reading", "Reading your notes: {done} of {total}. You can go on working.", { done: count(read.done), total: count(read.total) })}</span>
      <progress max={read.total} value={read.done} aria-label={t("searchModel.read", "Notes read")} />
    </div>;
  }
  return null;
}

/**
 * Deep search's word about the model: the offer, until it is taken or put
 * aside, and then only what is under way. `wanted`: the user chose to search
 * by meaning, so an offer put aside is shown again.
 */
export function SearchModelCard({ host, wanted }: { host: NoteHost; wanted: boolean }) {
  const { status, act } = useSearchModel(host);
  const [aside, setAside] = useState(() => { try { return localStorage.getItem(DISMISSED) === "no"; } catch { return false; } });
  if (!host.searchModel) {
    return wanted ? <p className="model-card" role="status">{t("searchModel.never", "Search by meaning is not available here: nothing may be stored on this device. Search by words finds the same notes as always.")}</p> : null;
  }
  if (!status) return null;
  if (status.state === "off") {
    return wanted ? <p className="model-card" role="status">{t("searchModel.off", "Search by meaning is switched off on this device.")}</p> : null;
  }
  if (status.state !== "missing") {
    const busy = status.state !== "ready" || (status.read && status.read.done < status.read.total);
    return busy ? <div className="model-card"><Progress status={status} cancel={() => void act("cancel")} /></div> : null;
  }
  if (aside && !wanted && !status.error) return null;
  return <section className="model-card" aria-label={t("searchModel.title", "Search by meaning")}>
    <Icon name="spark" />
    <div>
      <h2>{t("searchModel.offer", "Find notes by meaning, too")}</h2>
      <p>{t("searchModel.what", "A model on this device finds notes that say the same in other words, and links similar notes in Flake. It knows many languages. It is downloaded once from {from}, {size}. Your notes and searches never leave this device.",
        { from: status.from, size: megabytes(status.bytes) })}</p>
      <MemoryWarning />
      {status.error && <p role="alert" className="notice">{problem(status.error)}</p>}
      <div className="model-actions">
        <button type="button" className="primary" onClick={() => void act("download")}>
          {t("searchModel.get", "Download {size}", { size: megabytes(status.bytes) })}</button>
        {!wanted && <button type="button" className="secondary" onClick={() => {
          setAside(true);
          try { localStorage.setItem(DISMISSED, "no"); } catch { /* asked again next time */ }
        }}>{t("searchModel.notNow", "Not now")}</button>}
      </div>
    </div>
  </section>;
}

/** Settings, Search: the same model, to get it later or to remove it. */
export function SearchModelSettings({ host }: { host: NoteHost }) {
  const { status, act } = useSearchModel(host);
  const [sure, setSure] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!status) return null;
  const { state, read } = status;
  const size = megabytes(status.bytes);
  return <SetCard title={t("searchModel.title", "Search by meaning")}>
    <Row title={t("searchModel.model", "Search model")}
      hint={state === "off" ? t("searchModel.off", "Search by meaning is switched off on this device.")
        : state === "ready" ? read && read.done >= read.total ? t("searchModel.ready", "On this device, {size}. It has read all {count} notes of this vault.", { size, count: count(read.total) })
          : t("searchModel.here", "On this device, {size}.", { size })
          : t("searchModel.what", "A model on this device finds notes that say the same in other words, and links similar notes in Flake. It knows many languages. It is downloaded once from {from}, {size}. Your notes and searches never leave this device.",
            { from: status.from, size })}>
      {state === "missing" && <button type="button" className="secondary" onClick={() => void act("download")}>{t("searchModel.get", "Download {size}", { size })}</button>}
      {state === "ready" && !sure && <button type="button" className="secondary" onClick={() => setSure(true)}>{t("searchModel.remove", "Remove…")}</button>}
    </Row>
    {state !== "off" && <MemoryWarning />}
    <Progress status={status} cancel={() => void act("cancel")} />
    {status.error && <p role="alert" className="notice">{problem(status.error)}</p>}
    {failed && <p role="alert" className="notice">{t("searchModel.removeFailed", "The model could not be removed. Close other Frostflake windows and try again.")}</p>}
    {sure && <div className="model-sure" role="group" aria-label={t("searchModel.remove", "Remove…")}>
      <p>{t("searchModel.sure", "This deletes the model and what it computed from this device, for every vault and every app here that uses it. Your notes stay as they are, and search by words goes on working.")}</p>
      <div className="model-actions">
        <button type="button" className="danger" onClick={() => { setSure(false); setFailed(false); void act("remove").catch(() => setFailed(true)); }}>{t("searchModel.removeNow", "Remove the model")}</button>
        <button type="button" className="secondary" onClick={() => setSure(false)}>{t("searchModel.keep", "Keep it")}</button>
      </div>
    </div>}
  </SetCard>;
}
