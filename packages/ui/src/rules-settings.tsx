import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { errorMessage, type DailySettings, type InboxDone, type NoteHost, type RulePreview, type VaultRule } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { inboxDone } from "./inbox-finish.ts";
import { addDays, todayString } from "./daily-model.ts";
import { useNotebook } from "./notebook-kind";
import {
  doneWords, draftRule, getsWords, matchWords, previewNotes, removeRow, ruleDraft, standardDaily, standardInbox, unfinished,
  type ConditionDraft, type ConditionKind, type RuleDraft,
} from "./rules-model.ts";
import { Row, SetCard, Toggle, useSettings } from "./settings";
import { SCOPE } from "./settings-catalog.ts";
import { GLOBAL_FILTER } from "./tasks-model.ts";
import { useVaultRules } from "./use-rules.ts";
import { titleOf } from "./note-names.ts";
import { findTasks } from "./task-list.ts";
import { foldersOfVault } from "./vault-paths.ts";

// Settings: what belongs to the Inbox, what is a daily note, which checkboxes
// are tasks, and what finishing a capture does. A rule is a draft with its
// result beside it until it is saved. The core decides what a rule finds.

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const nameOf = (path: string) => titleOf(path) ?? path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** Asks again a moment after the last change; the answer to an older question is dropped. */
function useAnswer<T>(ask: (() => Promise<T>) | null, key: string): { value: T | null; problem: string; asking: boolean } {
  const [answer, setAnswer] = useState<{ key: string; value: T | null; problem: string }>({ key: "", value: null, problem: "" });
  const latest = useRef(ask);
  latest.current = ask;
  useEffect(() => {
    if (!latest.current) return;
    let live = true;
    const timer = window.setTimeout(() => {
      latest.current?.().then((value) => { if (live) setAnswer({ key, value, problem: "" }); },
        (error) => { if (live) setAnswer({ key, value: null, problem: errorMessage(error) }); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [key]);
  return { value: answer.value, problem: answer.key === key ? answer.problem : "", asking: answer.key !== key };
}

/** The count, the notes behind it, and the two buttons that end a draft. */
function Foot({ words, notes, paths, count = paths.length, problem, dirty, busy, canSave, onSave, onDiscard, extra }: {
  words: string; notes: string[]; paths: string[]; /** Of the paths, when only some are here. */ count?: number; problem: string; dirty: boolean; busy: boolean; canSave: boolean;
  onSave: () => void; onDiscard: () => void; extra?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return <div className="rule-foot">
    <div className="rule-count" role="status">
      <p>{problem ? <span role="alert">{problem}</span> : words}
        {!problem && paths.length > 0 && <> <button type="button" className="link" aria-expanded={shown} aria-controls={id} onClick={() => setShown(!shown)}>
          {shown ? t("rules.hide", "Hide them") : t("rules.show", "Show them")}</button></>}</p>
      {!problem && notes.map((note) => <small key={note}>{note}</small>)}
      {dirty && <small>{t("rules.changesNothing", "Saving changes no note.")}</small>}
    </div>
    {extra}
    {dirty && <div className="rule-buttons">
      <button type="button" className="secondary" disabled={busy} onClick={onDiscard}>{t("rules.discard", "Discard")}</button>
      <button type="button" className="primary" disabled={busy || !canSave} data-rule-save onClick={onSave}>{busy ? t("common.saving", "Saving…") : t("common.save", "Save")}</button>
    </div>}
    {shown && !problem && <ul className="rule-found" id={id}>{paths.slice(0, 100).map((path) => <li key={path} title={path}>
      <span>{nameOf(path)}</span><small>{path.slice(0, Math.max(0, path.lastIndexOf("/")))}</small></li>)}
      {count > 100 && <li><small>{t("rules.andMore", "and {count} more", { count: count - Math.min(100, paths.length) })}</small></li>}</ul>}
  </div>;
}

const KINDS: { id: ConditionKind; label: string }[] = [
  { id: "folder", label: t("rules.folder", "Folder") }, { id: "property", label: t("rules.property", "Property") }, { id: "tag", label: t("rules.tag", "Tag") },
];

/** The conditions of one rule. */
function Conditions({ says, fresh, draft, disabled, folders, onChange }: {
  says: string;
  /** What is said of the condition new notes get, and of the others. */
  fresh: { this: string; use: string };
  draft: RuleDraft; disabled: boolean; folders: string[]; onChange: (draft: RuleDraft) => void;
}) {
  const id = useId();
  const row = (index: number, part: Partial<ConditionDraft>) => onChange({ ...draft, rows: draft.rows.map((one, at) => (at === index ? { ...one, ...part } : one)) });
  const several = draft.rows.length > 1;
  return <>
    <div className="rule-head">
      <b>{several ? says : says.replace(/\s*:?$/, "")}</b>
      {several && <div className="seg" role="group" aria-label={t("rules.match", "How many must be true")}>
        <button type="button" aria-pressed={draft.match === "all"} disabled={disabled} onClick={() => onChange({ ...draft, match: "all" })}>{t("rules.all", "All of these")}</button>
        <button type="button" aria-pressed={draft.match === "any"} disabled={disabled} onClick={() => onChange({ ...draft, match: "any" })}>{t("rules.any", "Any of these")}</button>
      </div>}
    </div>
    <ul className="rule-list">
      {draft.rows.map((one, index) => <li className="rule-row" key={index} data-kind={one.kind}>
        <select aria-label={t("rules.kind", "Condition {number}", { number: index + 1 })} value={one.kind} disabled={disabled}
          onChange={(event) => row(index, { kind: event.currentTarget.value as ConditionKind, value: "", to: "" })}>
          {KINDS.map(({ id: kind, label }) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <div className="rule-values">
          <input aria-label={KINDS.find(({ id: kind }) => kind === one.kind)!.label} value={one.value} disabled={disabled} list={one.kind === "folder" ? id : undefined}
            autoCapitalize="off" autoCorrect="off" spellCheck={false}
            placeholder={one.kind === "folder" ? t("rules.folderHint", "The whole vault") : one.kind === "tag" ? "#tag" : t("rules.propertyHint", "name")}
            onChange={(event) => row(index, { value: event.currentTarget.value })} />
          {one.kind === "property" && <><span>{t("rules.is", "is")}</span>
            <input aria-label={t("rules.value", "Value")} value={one.to} disabled={disabled} placeholder={t("rules.anyValue", "anything")}
              autoCapitalize="off" onChange={(event) => row(index, { to: event.currentTarget.value })} /></>}
        </div>
        {several && <button type="button" className="icobtn" disabled={disabled} aria-label={t("rules.remove", "Remove condition {number}", { number: index + 1 })}
          onClick={() => onChange(removeRow(draft, index))}><Icon name="x" /></button>}
        {several && draft.match === "any" && <p className="rule-new">{index === draft.fresh ? fresh.this
          : <button type="button" className="link" disabled={disabled} onClick={() => onChange({ ...draft, fresh: index })}>{fresh.use}</button>}</p>}
      </li>)}
    </ul>
    <datalist id={id}>{folders.map((path) => <option key={path} value={path} />)}</datalist>
    <button type="button" className="ghost rule-add" disabled={disabled} onClick={() => onChange({ ...draft, rows: [...draft.rows, { kind: "tag", value: "", to: "" }] })}>
      <Icon name="plus" />{t("rules.add", "Add a condition")}</button>
  </>;
}

function useFolders(host: NoteHost): string[] {
  const [folders, setFolders] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    foldersOfVault(host).then((all) => { if (live) setFolders(all.filter((folder) => !folder.startsWith("."))); }, () => {});
    return () => { live = false; };
  }, [host]);
  return folders;
}

/** A saved value being edited: the draft starts again when what is saved changes. */
function useDraft<T>(saved: T): [T, (next: T) => void] {
  const key = JSON.stringify(saved);
  const [draft, setDraft] = useState<{ key: string; value: T }>({ key, value: saved });
  return [draft.key === key ? draft.value : saved, (value) => setDraft({ key, value })];
}

/** Runs one save at a time and keeps what went wrong. */
function useSave(): { busy: boolean; problem: string; run: (work: () => Promise<void>) => void } {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  return { busy, problem, run: (work) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    work().catch((error) => setProblem(errorMessage(error))).finally(() => setBusy(false));
  } };
}

/** Settings → Inbox: what belongs to it, and what the check does. */
export function InboxRules({ host, canWrite, onSaved }: { host: NoteHost; canWrite: boolean; onSaved: () => void }) {
  const { settings } = useSettings();
  const objects = useNotebook() === "objects";
  const { rules, problem, version, save } = useVaultRules(host);
  const folders = useFolders(host);
  const own = rules?.inbox?.rule ?? null;
  const standard = useMemo(() => standardInbox(objects), [objects]);
  const saved = ruleDraft(own ?? standard);
  const [draft, setDraft] = useDraft(saved);
  const saving = useSave();
  const dirty = !same(draft, saved);
  const day = todayString();
  const rule = draftRule(draft);
  const ask = (which: VaultRule | undefined) => host.previewVaultRule!({ inbox: which ? { rule: which } : {} }, {} as DailySettings, day);
  const ready = rules !== null && !(dirty && unfinished(draft));
  const now = useAnswer(rules ? () => ask(own ?? undefined) : null, `${version} ${rules !== null} ${JSON.stringify(own)}`);
  const next = useAnswer<RulePreview>(ready ? () => ask(dirty ? rule : own ?? undefined) : null, `${version} ${ready} ${dirty} ${JSON.stringify(rule)}`);
  const done = inboxDone(rules, settings, objects);
  // The way captures are finished is kept as it is now, for every device.
  const keep = (next: VaultRule | undefined) => saving.run(async () => {
    await save({ inbox: { ...(next ? { rule: next } : {}), ...(next || rules?.inbox?.done ? { done } : {}) } });
    onSaved();
  });

  return <>
    {problem && <Broken problem={problem} canWrite={canWrite} busy={saving.busy} onReset={() => saving.run(async () => { await save({ inbox: {} }); onSaved(); })} />}
    {!objects && <SetCard title={t("rules.inbox", "What belongs to the Inbox")} scope={SCOPE.vault}>
      <Conditions says={t("rules.inboxSays", "A note is in the Inbox when it matches")} draft={draft} disabled={!canWrite || saving.busy || !rules} folders={folders} onChange={setDraft}
        fresh={{ this: t("rules.freshCapture", "New captures get this one."), use: t("rules.useCapture", "Use this one for new captures") }} />
      <Foot words={rules && !ready ? t("rules.fillIn", "Fill in each condition to see what matches.") : next.value ? matchWords(next.value.count, dirty ? now.value?.count ?? null : null) : t("rules.counting", "Counting…")}
        notes={[
          // The standard rule of an object notebook is wider than one list of conditions can say.
          ...(objects && rules && !own && !dirty ? [t("rules.inboxToo", "Notes with an inbox property count too, until you save a rule of your own.")] : []),
          ...(ready && next.value ? previewNotes(next.value) : []),
        ]} paths={ready ? next.value?.paths ?? [] : []} problem={saving.problem || (ready ? next.problem : "")}
        dirty={dirty} busy={saving.busy} canSave={canWrite && ready && !next.asking && !next.problem} onDiscard={() => setDraft(saved)} onSave={() => keep(rule)}
        extra={own && !dirty && canWrite && <button type="button" className="link" disabled={saving.busy} onClick={() => keep(undefined)}>{t("rules.standard", "Use the standard rule")}</button>} />
    </SetCard>}
    <DoneCard done={done} folders={folders} disabled={!canWrite || saving.busy || !rules} onChange={(done) => saving.run(async () => {
      await save({ inbox: { ...(own ? { rule: own } : {}), done } });
      onSaved();
    })} />
  </>;
}

function Broken({ problem, canWrite, busy, onReset }: { problem: string; canWrite: boolean; busy: boolean; onReset: () => void }) {
  return <SetCard title={t("rules.brokenTitle", "Rules of this vault")} scope={SCOPE.vault}>
    <div className="set-note"><p role="alert">{t("rules.broken", "The rules of this vault could not be read: {problem}", { problem })}</p>
      {canWrite && <button type="button" className="secondary" disabled={busy} onClick={onReset}>{t("rules.reset", "Start with the standard rules")}</button>}</div>
  </SetCard>;
}

/** What the check in the Inbox does. Each change counts at once. */
function DoneCard({ done, folders, disabled, onChange }: { done: InboxDone; folders: string[]; disabled: boolean; onChange: (done: InboxDone) => void }) {
  // What was typed for a part that is switched off now stays for the next time.
  const [folder, setFolder] = useState(done.folder ?? "Archive");
  const [property, setProperty] = useState(done.set?.property ?? "processed");
  const [value, setValue] = useState(done.set?.value ?? "true");
  const key = JSON.stringify(done);
  useEffect(() => {
    if (done.folder) setFolder(done.folder);
    if (done.set) { setProperty(done.set.property); setValue(done.set.value); }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const [held, setHeld] = useState(false);
  const id = useId();
  const change = (to: InboxDone["to"], set: boolean) => {
    // It has to do something, or the capture never leaves the list.
    if (to === "stay" && !set) { setHeld(true); return; }
    setHeld(false);
    const next: InboxDone = { to, ...(to === "folder" ? { folder: folder.trim() } : {}), ...(set ? { set: { property: property.trim(), value: value.trim() } } : {}) };
    if (JSON.stringify(next) !== JSON.stringify(done)) onChange(next);
  };
  const again = () => change(done.to, !!done.set);
  const enter = (event: { key: string; currentTarget: HTMLInputElement }) => { if (event.key === "Enter") event.currentTarget.blur(); };
  const labels = { trash: t("rules.doneTrash", "Move to Trash"), set: t("rules.doneSet", "Change a property"), folder: t("rules.doneFolder", "Move to a folder") };
  return <SetCard title={t("rules.done", "When a capture is done")} scope={SCOPE.vault}>
    <fieldset className="rule-done" disabled={disabled}>
      <Row title={labels.trash}><Toggle label={labels.trash} on={done.to === "trash"} onChange={(on) => change(on ? "trash" : "stay", !!done.set)} /></Row>
      <Row title={labels.set}>
        {done.set && <div className="rule-values">
          <input aria-label={t("rules.property", "Property")} value={property} autoCapitalize="off" onChange={(event) => setProperty(event.currentTarget.value)} onBlur={again} onKeyDown={enter} />
          <span>{t("rules.to", "to")}</span>
          <input aria-label={t("rules.value", "Value")} value={value} autoCapitalize="off" onChange={(event) => setValue(event.currentTarget.value)} onBlur={again} onKeyDown={enter} />
        </div>}
        <Toggle label={labels.set} on={!!done.set} onChange={(on) => change(done.to, on)} />
      </Row>
      <Row title={labels.folder}>
        {done.to === "folder" && <div className="rule-values">
          <input aria-label={t("rules.folder", "Folder")} list={id} value={folder} autoCapitalize="off" onChange={(event) => setFolder(event.currentTarget.value)} onBlur={again} onKeyDown={enter} />
          <datalist id={id}>{folders.map((path) => <option key={path} value={path} />)}</datalist></div>}
        <Toggle label={labels.folder} on={done.to === "folder"} onChange={(on) => change(on ? "folder" : "stay", !!done.set)} />
      </Row>
    </fieldset>
    <p className="rule-says" role="status">{held ? t("rules.doneOne", "One of these has to stay on. Switch on another one first.")
      : t("rules.doneSays", "The check in the Inbox: {what}. Undo takes it back.", { what: doneWords(done) })}</p>
  </SetCard>;
}

/** Settings → Daily notes: what is one, and what a new one is named. */
export function DailyRules({ host, canWrite, settings, onSaved }: { host: NoteHost; canWrite: boolean; settings: DailySettings; onSaved: () => void }) {
  const { rules, problem, version, save } = useVaultRules(host);
  const folders = useFolders(host);
  const own = rules?.daily ?? null;
  const standard = standardDaily(settings);
  const shown = own ?? standard;
  const saved = { rule: ruleDraft(shown.rule), format: shown.format };
  const [draft, setDraft] = useDraft(saved);
  const saving = useSave();
  const dirty = !same(draft, saved);
  const rule = draftRule(draft.rule);
  const tomorrow = addDays(todayString(), 1) ?? todayString();
  const ask = (daily: { rule: VaultRule; format: string }) => host.previewVaultRule!({ daily }, settings, tomorrow);
  const ready = rules !== null && !(dirty && (unfinished(draft.rule) || !draft.format.trim()));
  const key = `${version} ${ready} ${JSON.stringify(settings)}`;
  const now = useAnswer(rules ? () => ask(shown) : null, `${key} ${JSON.stringify(shown)}`);
  const next = useAnswer<RulePreview>(ready ? () => ask({ rule, format: draft.format.trim() }) : null, `${key} ${JSON.stringify([rule, draft.format])}`);
  const gets = getsWords(rule);
  const keep = (daily: { rule: VaultRule; format: string } | null) => saving.run(async () => { await save({ daily }); onSaved(); });
  const format = t("settings.daily.format", "File name format");
  return <>
    {problem && <Broken problem={problem} canWrite={canWrite} busy={saving.busy} onReset={() => keep(null)} />}
    <SetCard title={t("rules.daily", "What is a daily note")} scope={SCOPE.vault}>
      <Conditions says={t("rules.dailySays", "A note is a daily note when it matches")} draft={draft.rule} disabled={!canWrite || saving.busy || !rules} folders={folders}
        onChange={(rule) => setDraft({ ...draft, rule })}
        fresh={{ this: t("rules.freshDaily", "New daily notes get this one."), use: t("rules.useDaily", "Use this one for new daily notes") }} />
      <Row title={format} hint={t("rules.formatHint", "The day is read from the name, so it needs a year, a month and a day. For example, YYYY-MM-DD makes 2026-12-13.md; a / makes folders.")}>
        <input aria-label={format} value={draft.format} placeholder="YYYY-MM-DD" autoCapitalize="off" spellCheck={false} disabled={!canWrite || saving.busy || !rules}
          onChange={(event) => setDraft({ ...draft, format: event.currentTarget.value })} />
      </Row>
      {ready && next.value?.next && <p className="rule-says">{gets ? t("rules.nextWith", "Tomorrow’s note will be {path}, with {gets}.", { path: next.value.next, gets })
        : t("rules.next", "Tomorrow’s note will be {path}.", { path: next.value.next })}</p>}
      <Foot words={rules && !ready ? t("rules.fillIn", "Fill in each condition to see what matches.") : next.value ? matchWords(next.value.count, dirty ? now.value?.count ?? null : null) : t("rules.counting", "Counting…")}
        notes={ready && next.value ? previewNotes(next.value) : []} paths={ready ? next.value?.paths ?? [] : []} problem={saving.problem || (ready ? next.problem : "")}
        dirty={dirty} busy={saving.busy} canSave={canWrite && ready && !next.asking && !next.problem} onDiscard={() => setDraft(saved)}
        onSave={() => keep({ rule, format: draft.format.trim() })}
        extra={own && !dirty && canWrite && <button type="button" className="link" disabled={saving.busy} onClick={() => keep(null)}>{t("rules.standard", "Use the standard rule")}</button>} />
    </SetCard>
  </>;
}

/** Settings → Tasks: which checkboxes are tasks. */
export function TaskRule({ host, canWrite, onSaved }: { host: NoteHost; canWrite: boolean; onSaved: () => void }) {
  const [filter, setFilter] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void host.taskFilter!().then((tag) => { if (live) setFilter(tag ?? ""); }, () => { if (live) setFilter(null); });
    return () => { live = false; };
  }, [host, version]);
  const [draft, setDraft] = useDraft({ every: filter === "", tag: filter || GLOBAL_FILTER });
  const saving = useSave();
  const tag = draft.tag.trim().replace(/^#*/, "#");
  const wanted = draft.every ? "" : tag;
  const dirty = filter !== null && wanted !== filter;
  const ready = filter !== null && (draft.every || tag.length > 1);
  const count = (globalFilter: string) => findTasks(host, { global_filter: globalFilter || null, today: "" });
  const now = useAnswer(filter !== null ? () => count(filter ?? "") : null, `${version} ${filter}`);
  const next = useAnswer(ready ? () => count(wanted) : null, `${version} ${ready} ${wanted}`);
  if (filter === null) return null;
  const which = t("rules.whichTasks", "Which checkboxes are tasks"), label = t("rules.taskTag", "Task tag");
  const found = next.value?.total ?? 0, before = now.value?.total ?? found;
  const tasks = found === 1 ? t("rules.taskOne", "1 task") : t("rules.taskMany", "{count} tasks", { count: found });
  return <SetCard title={t("rules.tasks", "What is a task")} scope={SCOPE.vault}>
    <Row title={which}>
      <div className="seg" role="group" aria-label={which}>
        <button type="button" aria-pressed={!draft.every} disabled={!canWrite || saving.busy} onClick={() => setDraft({ ...draft, every: false })}>{t("rules.tasksTagged", "Those with a tag")}</button>
        <button type="button" aria-pressed={draft.every} disabled={!canWrite || saving.busy} onClick={() => setDraft({ ...draft, every: true })}>{t("rules.tasksEvery", "Every checkbox")}</button>
      </div>
    </Row>
    {!draft.every && <Row title={label} hint={t("rules.taskTagHint", "A new task gets it. The app hides it everywhere except in Source.")}>
      <input aria-label={label} value={draft.tag} placeholder={GLOBAL_FILTER} autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={!canWrite || saving.busy}
        onChange={(event) => setDraft({ ...draft, tag: event.currentTarget.value })} />
    </Row>}
    <Foot words={!ready ? t("rules.fillTag", "Write the tag to see its tasks.") : next.asking && !next.value ? t("rules.counting", "Counting…") : !dirty || found === before ? `${tasks}.`
      : found > before ? t("rules.moreThanNow", "{notes}, {count} more than now.", { notes: tasks, count: found - before })
      : t("rules.fewerThanNow", "{notes}, {count} fewer than now.", { notes: tasks, count: before - found })}
      notes={dirty && filter && ready ? [t("rules.oldTag", "Checkboxes that only have {tag} become ordinary ones.", { tag: filter })].filter(() => !draft.every) : []}
      paths={ready ? [...new Set(next.value?.tasks.map((task) => task.path) ?? [])] : []} count={next.value?.counts.notes} problem={saving.problem || (ready ? next.problem : "")} dirty={dirty} busy={saving.busy}
      canSave={canWrite && ready && !next.asking && !next.problem} onDiscard={() => setDraft({ every: filter === "", tag: filter || GLOBAL_FILTER })}
      onSave={() => saving.run(async () => { await host.saveTaskFilter!(wanted); setVersion((value) => value + 1); onSaved(); })} />
  </SetCard>;
}
