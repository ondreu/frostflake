import { typeColor } from "./type-color.ts";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChoiceCards, type ChoiceCard } from "./choice-cards";
import { errorMessage } from "./host";
import { Icon, iconFor } from "./icons";
import { t } from "./i18n";
import {
  countOf, draftOf, includeUnsure, membersOf, mergeTypes, patchType, renameType, sameName, splitsOf, splitType,
  toChoices, type Draft, type DraftType,
} from "./import-draft";
import {
  UNAVAILABLE, changeLines, doneText, foundSummary, noteCount, noticeText, reasonText, safeDestination, skipLines,
  stoppedImport, type ImportHost, type Preview, type RunResult, type Skip, type Suggested,
} from "./import-model";
import { kindLabel, PROPERTY_KINDS, type PropertyKind } from "./objects-model";
import { holdsLeave } from "./leave-safely";
import "./import-wizard.css";

/** Welcome and Settings both open this. Nothing is written before the last
 *  step, and then only into one new notebook: the source is only read. */

type Step = "source" | "types" | "preview" | "running" | "done";
type Way = "objects" | "keep";

const WAYS: ChoiceCard<Way>[] = [
  { value: "objects", icon: "objects", recommended: true,
    label: t("import.way.objects", "Turn it into objects"),
    detail: t("import.way.objectsDetail", "Books, people, projects and other things in your notes get a type. You check each one first.") },
  { value: "keep", icon: "folder", label: t("import.way.keep", "Keep it as it is"),
    detail: t("import.way.keepDetail", "The same folders and files, copied.") },
];

const nameOf = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/i, "");

/** A list that may have thousands of lines, shown a page at a time. */
function Lines<Item>({ items, line, className = "" }: { items: Item[]; line: (item: Item) => ReactNode; className?: string }) {
  const [shown, setShown] = useState(20);
  return <>
    <ul className={`import-lines ${className}`}>{items.slice(0, shown).map((item, index) => <li key={index}>{line(item)}</li>)}</ul>
    {items.length > shown && <button type="button" className="ghost" onClick={() => setShown(shown + 100)}>
      {t("import.showMore", "Show more ({count} left)", { count: (items.length - shown).toLocaleString("en") })}</button>}
  </>;
}

function Fold({ title, items, lead, open }: { title: string; items: string[]; lead?: string; open?: boolean }) {
  if (!items.length) return null;
  return <details open={open}><summary>{`${title} (${items.length.toLocaleString("en")})`}</summary>
    {lead && <p className="instruction">{lead}</p>}<Lines items={items} line={(item) => item} /></details>;
}

function Properties({ type, counted, onChange }: { type: DraftType; counted: boolean; onChange: (change: Partial<DraftType>) => void }) {
  if (!type.properties.length) return null;
  const set = (index: number, change: Partial<DraftType["properties"][number]>) =>
    onChange({ properties: type.properties.map((map, at) => at === index ? { ...map, ...change } : map) });
  return <section className="import-section">
    <h3>{t("import.properties", "Properties")}</h3>
    <p className="instruction">{t("import.propertiesHint", "Checked ones belong to the type and can have a new name. The others stay on their notes.")}</p>
    <ul className="import-properties">
      {type.properties.map((map, index) => <li key={map.from}>
        <input type="checkbox" checked={map.to !== null}
          aria-label={t("import.propertyOn", "{name} belongs to the type", { name: map.from })}
          onChange={(event) => set(index, { to: event.currentTarget.checked ? map.from : null })} />
        <span>{map.from}{counted && <small>{noteCount(map.notes)}</small>}</span>
        {map.to !== null && <>
          <input value={map.to} aria-label={t("import.propertyName", "New name of {name}", { name: map.from })}
            onChange={(event) => set(index, { to: event.currentTarget.value })} />
          <select value={map.kind} aria-label={t("import.propertyKind", "Kind of {name}", { name: map.from })}
            onChange={(event) => set(index, { kind: event.currentTarget.value })}>
            {PROPERTY_KINDS.map((kind) => <option key={kind} value={kind}>{kindLabel(kind as PropertyKind)}</option>)}
          </select>
        </>}
      </li>)}
    </ul>
  </section>;
}

function TypeCard({ type, draft, found, onDraft }: {
  type: DraftType; draft: Draft; found: Suggested["suggestions"]; onDraft: (draft: Draft) => void;
}) {
  const [open, setOpen] = useState(false);
  const kinds = type.from.flatMap((from) => found.types.find((kind) => kind.id === from.suggestion) ?? []);
  const parts = type.from.flatMap((from) => found.types.flatMap((kind) => kind.splits ?? [])
    .flatMap((split) => split.parts).find((part) => part.id === from.part) ?? []);
  const reasons = parts.length === type.from.length ? parts.map((part) => t("import.reason.part", "Split from {kind}: {part}", { kind: kinds[0]?.plural ?? "", part: part.label }))
    : kinds.flatMap((kind) => kind.reasons.slice(0, 3)).map(reasonText);
  const examples = parts.length ? [] : kinds.flatMap((kind) => kind.examples).slice(0, 5).map(nameOf);
  const splits = splitsOf(type, found);
  const others = draft.types.filter((other) => other.key !== type.key);
  const members = membersOf(type, found);
  const unsure = type.from.some((from) => from.include_unsure);
  const listed = unsure ? [...members.sure, ...members.unsure] : members.sure;
  const count = countOf(draft, type, found);
  const change = (next: Partial<DraftType>) => onDraft(patchType(draft, type.key, next));
  return <li className="import-type" data-on={type.on} data-import-type={type.key}>
    <div className="import-type-head">
      <label className="import-type-check"><input type="checkbox" checked={type.on}
        aria-label={t("import.useType", "Make {name} a type", { name: type.plural || type.name })}
        onChange={(event) => change({ on: event.currentTarget.checked })} /></label>
      <Icon name={iconFor(type.icon)} color={typeColor(type)} />
      <div className="import-type-text">
        <b>{type.plural || type.name}<span>{noteCount(count)}</span></b>
        <p>{reasons.join(", ")}</p>
        {examples.length > 0 && <p className="import-examples">{t("import.examples", "Such as {names}", { names: examples.join(", ") })}</p>}
        {!type.on && <p>{t("import.typeOff", "These stay plain notes.")}</p>}
        {sameName(draft, type) && <p>{t("import.sameName", "Another type has this name. They will be one type.")}</p>}
        {members.unsure.length > 0 && members.sure.length > 0 && type.on && <label className="import-check">
          <input type="checkbox" checked={unsure} onChange={(event) => onDraft(includeUnsure(draft, type.key, event.currentTarget.checked))} />
          {members.unsure.length === 1 ? t("import.unsure.one", "Also 1 note that may be one")
            : t("import.unsure.many", "Also {count} notes that may be one", { count: members.unsure.length.toLocaleString("en") })}
        </label>}
      </div>
      <button type="button" className="ghost" aria-expanded={open} onClick={() => setOpen(!open)}
        aria-label={open ? t("import.closeType", "Close {name}", { name: type.plural }) : t("import.changeType", "Change {name}", { name: type.plural })}>
        {open ? t("common.close", "Close") : t("import.change", "Change")}</button>
    </div>
    {open && <div className="import-type-edit">
      <div className="import-pair">
        <label>{t("import.typeName", "One is called")}
          <input value={type.name} onChange={(event) => onDraft(renameType(draft, type.key, event.currentTarget.value))} /></label>
        <label>{t("import.typePlural", "Many are called")}
          <input value={type.plural} onChange={(event) => change({ plural: event.currentTarget.value })} /></label>
      </div>
      {(others.length > 0 || splits.length > 0) && <div className="import-pair">
        {others.length > 0 && <label>{t("import.merge", "Put together with")}
          <select value="" onChange={(event) => onDraft(mergeTypes(draft, type.key, event.currentTarget.value))}>
            <option value="">{t("import.mergeNone", "Keep separate")}</option>
            {others.map((other) => <option key={other.key} value={other.key}>{other.plural || other.name}</option>)}
          </select></label>}
        {splits.length > 0 && <label>{t("import.split", "Split into several")}
          <select value="" onChange={(event) => onDraft(splitType(draft, type.key, Number(event.currentTarget.value), found))}>
            <option value="">{t("import.splitNone", "Keep as one")}</option>
            {splits.map((split, index) => <option key={index} value={index}>
              {t("import.splitBy", "By {by}: {parts}", {
                by: split.by === "folder" ? t("import.by.folder", "folder") : split.by === "tag" ? t("import.by.tag", "tag") : split.property ?? "",
                parts: split.parts.slice(0, 3).map((part) => part.label).join(", ") + (split.parts.length > 3 ? "…" : ""),
              })}</option>)}
          </select></label>}
      </div>}
      <Properties type={type} counted={!parts.length} onChange={change} />
      {listed.length > 0 && <details><summary>{t("import.notes", "Notes ({count})", { count: listed.length.toLocaleString("en") })}</summary>
        <p className="instruction">{t("import.notesHint", "Uncheck a note to keep it a plain note.")}</p>
        <Lines items={listed} line={(path) => <label className="import-check">
          <input type="checkbox" checked={draft.notes[path] === undefined || draft.notes[path] === type.key}
            onChange={(event) => {
              const { [path]: _, ...rest } = draft.notes;
              onDraft({ ...draft, notes: event.currentTarget.checked ? rest : { ...rest, [path]: null } });
            }} />{path}</label>} />
      </details>}
    </div>}
  </li>;
}

function Types({ draft, found, onDraft }: { draft: Draft; found: Suggested; onDraft: (draft: Draft) => void }) {
  const { suggestions } = found;
  // A card stays where it is while it is switched on and off.
  const [likely] = useState(() => new Set(suggestions.types.filter((kind) => kind.recommended).map((kind) => kind.id)));
  const first = (type: DraftType) => type.from.some((from) => likely.has(from.suggestion));
  const cards = (types: DraftType[]) => <ul className="import-types">{types.map((type) =>
    <TypeCard key={type.key} type={type} draft={draft} found={suggestions} onDraft={onDraft} />)}</ul>;
  const rest = draft.types.filter((type) => !first(type));
  return <>
    {!draft.types.length && <p>{t("import.noTypes", "No kinds of things were found, so every note becomes a plain note. You can give notes a type later.")}</p>}
    {cards(draft.types.filter(first))}
    {rest.length > 0 && <section className="import-section">
      <h3>{t("import.lessSure", "Less certain")}</h3>
      <p className="instruction">{t("import.lessSureHint", "Only a few notes or weak signs. They stay plain notes unless you check them.")}</p>
      {cards(rest)}
    </section>}
    {suggestions.undecided.length > 0 && <section className="import-section">
      <h3>{t("import.undecided", "Could be two things ({count})", { count: suggestions.undecided.length })}</h3>
      <p className="instruction">{t("import.undecidedHint", "They stay plain notes unless you choose.")}</p>
      <Lines className="import-notes import-undecided" items={suggestions.undecided} line={(note) => <>
        <span>{note.path}</span>
        <select value={draft.notes[note.path] ?? ""} aria-label={t("import.whatIs", "What {note} is", { note: nameOf(note.path) })}
          onChange={(event) => onDraft({ ...draft, notes: { ...draft.notes, [note.path]: event.currentTarget.value || null } })}>
          <option value="">{t("import.plainNote", "Plain note")}</option>
          {draft.types.filter((type) => type.on).map((type) => <option key={type.key} value={type.key}>{type.name}</option>)}
        </select></>} />
    </section>}
  </>;
}

const lost = (skip: Skip) => skip.reason === "unreadable";

function Summary({ preview }: { preview: Preview }) {
  const { probe, plan } = preview;
  if (!plan) return null;
  const { objects } = plan;
  return (
    <div className="import-section" data-import-summary>
      {objects ? <>
        <ul className="import-totals" data-import-counts>
          {objects.types.map((kind) => <li key={kind.name}><Icon name={iconFor(kind.icon)} color={typeColor(kind)} />
            {`${kind.notes.toLocaleString("en")} ${kind.notes === 1 ? kind.name : kind.plural}`}</li>)}
          <li><Icon name="file" />{objects.plain_notes === 1 ? t("import.plain.one", "1 plain note")
            : t("import.plain.many", "{count} plain notes", { count: objects.plain_notes.toLocaleString("en") })}</li>
          {plan.counts.attachments > 0 && <li><Icon name="folder" />{plan.counts.attachments === 1 ? t("import.file.one", "1 other file")
            : t("import.file.many", "{count} other files", { count: plan.counts.attachments.toLocaleString("en") })}</li>}
        </ul>
        <p>{t("import.objectsWhat", "Notes of one type get one folder and the same properties. {links} links follow their notes to the new places. All text, properties and files are kept.",
          { links: objects.links_updated.toLocaleString("en") })}</p>
        {objects.notices.map((notice) => {
          const [title, lead] = noticeText(notice.kind);
          return <Fold key={notice.kind} title={title} lead={lead} items={notice.paths} />;
        })}
      </> : <p data-import-counts>{foundSummary(probe)} {t("import.keepWhat", "Folders, names and text stay the same.")}</p>}
      <Fold open title={t("import.unreadable", "Could not be read, so not in the copy")} items={plan.skipped.filter(lost).map((skip) => skip.path)} />
      <Fold title={t("import.changed", "What changes in files")} items={changeLines(plan.files)} />
      <Fold title={t("import.skipped", "Left out")} items={skipLines(plan.skipped.filter((skip) => !lost(skip)))} />
      <Fold title={t("import.broken", "Links that already lead nowhere")} items={plan.broken_links}
        lead={t("import.brokenHint", "They stay as they are written.")} />
      {!objects && <Fold title={t("import.linkProblems", "Links that need a look")} items={plan.link_problems ?? []}
        lead={t("import.linkProblemsHint", "They stay as they are written.")} />}
      <Fold title={t("import.limits", "Limits")} items={plan.limits} />
    </div>
  );
}

export function ImportWizard({ host, onClose, onDone, mayOpen }: {
  host: ImportHost | null; onClose: () => void;
  /** The imported notebook is open: the page goes on with it. */
  onDone: () => void;
  /** Asked before the notebook at hand is left for the imported one. The import then also ends without opening it. */
  mayOpen?: () => Promise<boolean>;
}) {
  const [step, setStep] = useState<Step>("source");
  const [source, setSource] = useState("");
  const [destination, setDestination] = useState("");
  const [way, setWay] = useState<Way>("objects");
  const [found, setFound] = useState<Suggested | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [run, setRun] = useState<RunResult | null>(null);
  const [message, setMessage] = useState(host ? "" : UNAVAILABLE);
  const [working, setWorking] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);
  /** Not typed by the person: another folder of notes brings another one. */
  const suggested = useRef("");
  const vault = host?.destinationKind === "vault";
  const target = safeDestination(destination);

  // A new step starts at its heading, for the eye and for a screen reader.
  useEffect(() => {
    if (!started.current) { started.current = true; return; }
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("form")?.scrollIntoView({ block: "nearest" });
  }, [step]);

  async function pick(picker: (onFiles: (count: number) => void) => Promise<string | null>) {
    setMessage("");
    try {
      const picked = await picker((count) => setWorking(count === 1 ? t("import.copying.one", "Reading your notes: 1 file")
        : t("import.copying.many", "Reading your notes: {count} files", { count: count.toLocaleString("en") })));
      setWorking("");
      if (!picked) return;
      setSource(picked);
      setFound(null);
      setMessage("");
      if (vault && !destination) setDestination(picked.replace(/\.zip$/i, ""));
      if (host?.suggestDestination && (!destination || destination === suggested.current)) {
        const place = await host.suggestDestination(picked);
        if (place) setDestination(suggested.current = place);
      }
    } catch (error) {
      setWorking("");
      setMessage(errorMessage(error));
    }
  }

  async function work(label: string, action: () => Promise<void>) {
    setMessage("");
    setWorking(label);
    // One frame for the label: reading many notes keeps the page busy.
    await new Promise((resolve) => setTimeout(resolve, 30));
    try {
      await action();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking("");
    }
  }

  async function showPreview() {
    if (!host || !target) return;
    const choices = way === "objects" && draft && found ? toChoices(draft, found.suggestions) : undefined;
    setPreview(await host.preview(source, target, choices));
    setStep("preview");
  }

  const next = (event: FormEvent) => {
    event.preventDefault();
    if (!host || !target || working) return;
    if (step === "preview") { void execute(); return; }
    if (step === "types" || way === "keep") {
      void work(t("import.planning", "Planning every file…"), showPreview);
      return;
    }
    void work(t("import.reading", "Reading your notes…"), async () => {
      const result = await host.suggest(source, target);
      if (!found || JSON.stringify(found.suggestions) !== JSON.stringify(result.suggestions)) {
        setFound(result);
        setDraft(draftOf(result.suggestions));
      }
      setStep("types");
    });
  };

  async function execute() {
    if (!host || !target) return;
    const done = holdsLeave(() => t("import.leave", "Notes are being imported. Restart when that is done."));
    setMessage("");
    setProgress(null);
    setStep("running");
    try {
      setRun(await host.run(source, target, (done, total) => setProgress({ done, total })));
      setStep("done");
    } catch (error) {
      setMessage(errorMessage(error));
      setStep("preview");
    } finally {
      done();
    }
  }

  function back() {
    setMessage("");
    if (step === "types" || (step === "preview" && way === "keep")) setStep("source");
    else if (step === "preview") setStep("types");
    else onClose();
  }

  function startOver() {
    setMessage("");
    setPreview(null);
    setDestination("");
    setStep("source");
  }

  const titles: Record<Step, string> = {
    source: t("import.title", "Import notes"),
    types: t("import.typesTitle", "What your notes are"),
    preview: t("import.previewTitle", "Ready to import"),
    running: t("import.runningTitle", "Importing…"),
    done: t("import.doneTitle", "Your notes are in"),
  };
  async function openNotebook(from: string) {
    if (mayOpen && !await mayOpen()) return;
    await host!.open!(from);
    onDone();
  }
  const failed = run?.skipped.filter((skip) => skip.reason.startsWith("write failed")) ?? [];
  const stopped = preview?.plan?.resume ? stoppedImport() : null;

  return (
    <form className="welcome-card import-wizard" onSubmit={next} aria-labelledby="import-heading" data-import-wizard data-step={step}>
      {step !== "running" && step !== "done" && <button type="button" className="ghost welcome-back" onClick={back} disabled={!!working}>
        <Icon name="chevron" />{t("common.back", "Back")}
      </button>}
      <h2 id="import-heading" ref={heading} tabIndex={-1}>{titles[step]}</h2>
      {step === "source" && <>
        <p className="instruction">{t("import.intro", "From Obsidian, Notion, Bear or any folder of Markdown notes. Your original is only read; a copy goes into a new notebook.")}</p>
        <div className="import-section">
          <span className="welcome-label">{t("import.source", "Your notes")}</span>
          <div className="import-source">
            {source && host?.sourceNeedsPicker && <output data-import-source>{source}</output>}
            {!host?.sourceNeedsPicker && <input value={source} aria-label={t("import.sourcePath", "Folder or Notion ZIP")}
              onChange={(event) => { setSource(event.currentTarget.value); setFound(null); }} />}
            {host?.pickSource && <button type="button" className="secondary" disabled={!!working} onClick={() => void pick((onFiles) => host.pickSource!(t("import.source", "Your notes"), onFiles))}>
              {t("import.chooseFolder", "Choose folder…")}</button>}
            {host?.pickZip && <button type="button" className="secondary" disabled={!!working} onClick={() => void pick((onFiles) => host.pickZip!(t("import.source", "Your notes"), onFiles))}>
              {t("import.chooseZip", "Choose ZIP…")}</button>}
            {working && host?.stopPick && <button type="button" className="ghost" onClick={() => host.stopPick!()}>{t("common.stop", "Stop")}</button>}
          </div>
        </div>
        <label>
          {vault ? t("import.newNotebook", "Name of the new notebook") : t("import.destination", "New folder for the notebook")}
          <input value={destination} onChange={(event) => setDestination(event.currentTarget.value)} />
        </label>
        <ChoiceCards legend={t("import.way", "What should your notes become?")} name="import-way" value={way} onChange={setWay}
          disabled={!!working} options={WAYS} />
      </>}
      {step === "types" && found && draft && <>
        <p className="instruction">{t("import.typesIntro", "{found} Uncheck what is wrong and change what you like. Everything else stays a plain note.", { found: foundSummary(found.probe) })}</p>
        <Types draft={draft} found={found} onDraft={setDraft} />
      </>}
      {step === "preview" && preview && <>
        <p className="instruction" data-import-destination>{t("import.previewIntro", "Into the new notebook “{name}”. Nothing is written until you import.", { name: preview.plan?.destination ?? "" })}</p>
        {stopped && <div className="import-section" role="status" data-import-stopped>
          <p>{stopped.notice}</p>
        </div>}
        <Summary preview={preview} />
      </>}
      {step === "running" && <>
        <progress aria-labelledby="import-heading" {...(progress ? { value: progress.done, max: progress.total } : {})} />
        <p className="instruction" role="status">{progress
          ? t("import.progress", "{done} of {total} files", { done: progress.done.toLocaleString("en"), total: progress.total.toLocaleString("en") })
          : t("import.starting", "Reading your notes again and copying…")}</p>
      </>}
      {step === "done" && run && <div className="import-section" role="status" data-import-run>
        <p>{doneText(run)}</p>
        <Fold title={t("import.failed", "Could not be written")} items={skipLines(failed)} />
      </div>}
      {message && <p role="alert">{message}</p>}
      {working && <p className="instruction" role="status">{working}</p>}
      <div className="welcome-actions">
        {(step === "source" || step === "types") && <button type="submit" className="primary"
          disabled={!!working || !host || !source || !target || (step === "types" && draft?.types.some((type) => type.on && !type.name.trim()))}>
          {t("import.continue", "Continue")}</button>}
        {step === "types" && found && <button type="button" className="ghost" disabled={!!working}
          onClick={() => setDraft(draftOf(found.suggestions))}>{t("import.reset", "Start over")}</button>}
        {step === "preview" && stopped && <>
          <button type="submit" className="primary" disabled={!host || !!working}>
            {stopped.finish}</button>
          <button type="button" className="secondary" disabled={!!working} onClick={startOver}>
            {stopped.startOver}</button>
        </>}
        {step === "preview" && !stopped && <button type="submit" className="primary" disabled={!preview?.plan}>
          {t("import.run", "Import")}</button>}
        {step === "done" && run && host?.open && <button type="button" className="primary" onClick={() => void work("", () => openNotebook(run.destination))}>
          {t("import.openNotebook", "Open the notebook")}</button>}
        {step === "done" && run && (mayOpen || !host?.open) && <button type="button" className={host?.open ? "secondary" : "primary"} onClick={onClose}>
          {host?.open ? t("import.stay", "Stay here") : t("common.done", "Done")}</button>}
      </div>
    </form>
  );
}
