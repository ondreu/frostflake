import { useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import {
  UNAVAILABLE, NEW_VAULT, INTRO_VAULT, doneVault, exactVault,
  changeLines, countSummary, safeDestination, skipLines, sourceLabel,
  type ImportHost, type Preview, type RunResult,
} from "./import-model";

/** Welcome and Settings both open this wizard. Preview first, run second.
 *  It never overwrites: the destination must be a folder that does not yet
 *  exist. Undo is deleting that one folder. */

function Summary({ preview, vault }: { preview: Preview; vault: boolean }) {
  const { probe, plan } = preview;
  const skips = skipLines(plan?.skipped ?? probe.skipped);
  const changes = changeLines(plan?.files ?? []);
  return (
    <div className="import-summary" data-import-summary>
      <p className="instruction" data-import-kind>{sourceLabel(probe.kind)}</p>
      <p data-import-counts>{countSummary(probe.counts)}</p>
      {plan && <p className="instruction" data-import-destination>
        {vault ? exactVault(plan.destination)
          : t("import.exactDestination", "Exact destination: {path}", { path: plan.destination })}
      </p>}
      <h3>{t("import.limits", "Named limits")}</h3>
      <ul>{probe.limits.map((limit) => <li key={limit}>{limit}</li>)}</ul>
      <h3>{t("import.skipped", "Skipped files and why")}</h3>
      {skips.length ? <ul>{skips.map((line) => <li key={line}>{line}</li>)}</ul>
        : <p className="instruction">{t("import.none", "None.")}</p>}
      <h3>{t("import.changed", "Changes made to files")}</h3>
      {changes.length ? <ul>{changes.map((line) => <li key={line}>{line}</li>)}</ul>
        : <p className="instruction">{t("import.byteExact", "None — every file is copied byte for byte.")}</p>}
      {!!plan?.broken_links.length && <>
        <h3>{t("import.broken", "Links that will not resolve")}</h3>
        <ul>{plan.broken_links.map((link) => <li key={link}>{`[[${link}]]`}</li>)}</ul>
      </>}
    </div>
  );
}

export function ImportWizard({ host, onClose, onDone }: {
  host: ImportHost | null; onClose: () => void; onDone?: () => void;
}) {
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [run, setRun] = useState<RunResult | null>(null);
  const [message, setMessage] = useState(host ? "" : UNAVAILABLE);
  const [working, setWorking] = useState(false);
  const vault = host?.destinationKind === "vault";
  const needsPicker = host?.sourceNeedsPicker === true;

  async function choose() {
    try {
      const picked = await host?.pickSource?.();
      if (picked) { setSource(picked); setPreview(null); setRun(null); }
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function chooseZip() {
    try {
      const picked = await host?.pickZip?.();
      if (picked) { setSource(picked); setPreview(null); setRun(null); }
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function show(event: FormEvent) {
    event.preventDefault();
    const target = safeDestination(destination);
    if (!host || !source || !target) return;
    setWorking(true);
    setMessage("");
    setRun(null);
    try {
      const result = await host.preview(source, target);
      setPreview(result);
      if (!result.plan) setMessage(t("import.noPlan", "The preview has no destination yet."));
    } catch (error) {
      setMessage(errorMessage(error));
      setPreview(null);
    } finally {
      setWorking(false);
    }
  }

  async function execute() {
    const target = safeDestination(destination);
    if (!host || !source || !target || !preview?.plan) return;
    setWorking(true);
    setMessage("");
    try {
      setRun(await host.run(source, target));
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  return (
    <form className="welcome-card import-wizard" onSubmit={(event) => void show(event)}
      aria-labelledby="import-heading" data-import-wizard>
      <button type="button" className="ghost welcome-back" onClick={onClose} disabled={working}>
        <Icon name="chevron" />{t("common.back", "Back")}
      </button>
      <h1 id="import-heading">{t("import.title", "Import notes…")}</h1>
      <p className="instruction">{vault ? INTRO_VAULT
        : t("import.intro", "Preview before you write. The source is never changed; everything lands in one new folder.")}</p>
      <label>
        {t("import.source", "Source folder or Notion export ZIP")}
        <span className="welcome-where">
          <input value={source} readOnly={needsPicker}
            onChange={(event) => setSource(event.currentTarget.value)} />
          {host?.pickSource && <button type="button" className="secondary" onClick={() => void choose()}>
            {host?.pickZip
              ? t("import.chooseFolder", "Choose folder…")
              : t("import.choose", "Choose…")}
          </button>}
          {host?.pickZip && <button type="button" className="secondary" onClick={() => void chooseZip()}>
            {t("import.chooseZip", "Choose ZIP…")}
          </button>}
        </span>
      </label>
      <label>
        {vault ? NEW_VAULT : t("import.destination", "New destination folder")}
        <input value={destination} onChange={(event) => { setDestination(event.currentTarget.value); setPreview(null); setRun(null); }} />
      </label>
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" disabled={working || !host || !source || (needsPicker && !source) || !safeDestination(destination)}>
          {t("import.preview", "Preview import")}
        </button>
        <button type="button" className="secondary" disabled={working || !preview?.plan} onClick={() => void execute()}>
          {t("import.run", "Run import")}
        </button>
      </div>
      {preview && <Summary preview={preview} vault={vault} />}
      {run && <p role="status" data-import-run>
        {vault ? doneVault(run)
          : t("import.done", "Wrote {notes} notes and {attachments} attachments. Report: {report}. Undo by deleting the destination folder.",
            { notes: run.notes_written, attachments: run.attachments_written, report: run.report_path })}
      </p>}
      {run && onDone && <button type="button" className="secondary" onClick={() => {
        if (host?.open) void host.open(run.destination).then(onDone, (error) => setMessage(errorMessage(error)));
        else onDone();
      }}>
        {t("import.openVault", "Open the imported vault")}
      </button>}
    </form>
  );
}
