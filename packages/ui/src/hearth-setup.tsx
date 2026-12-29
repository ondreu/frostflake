import { FileIcon, useApart } from "./file-icon";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { NoteHost } from "./host";
import { habitKeys, habitSource, MAX_HABITS, type Habit } from "./hearth-habit-template";
import { Icon } from "./icons";
import { t } from "./i18n";
import { shownName } from "./note-names.ts";
import { usePaths } from "./use-paths.ts";
import { NOTES } from "./vault-paths.ts";

/** What a card needs before it is added. `source` is made later, once a new file has its final name. */
export type CardSetup = { title?: string; notePath?: string; habits?: Habit[]; habitFile?: boolean };

export function habitCardSource(habits: Habit[], file?: string): string {
  return habitSource(file ? { target: "csv", path: file, habits } : { target: "daily", habits });
}

/** A searchable list of the vault's notes. A click or Enter picks one; nothing is typed as a path. */
export function NoteChooser({ host, recent = [], value, onPick, artifacts = false, label = artifacts ? t("hearth.chooseArtifact", "Choose an artifact") : t("hearth.chooseNote", "Choose a note") }: {
  host: NoteHost; recent?: readonly string[]; value?: string; onPick(path: string): void; label?: string;
  /** Artifact files instead of notes. */
  artifacts?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // The order of the opening stays while the picker is open.
  const [first] = useState(recent);
  const read = usePaths(host, artifacts ? { endings: [".artifact.html"] } : NOTES, query, { keep: first }).paths;
  const paths = useMemo(() => {
    const order = new Map(first.map((path, index) => [path, index]));
    return read && read.filter((path) => (artifacts ? /\.artifact\.html$/i.test(path) : /\.md$/i.test(path) && !/\.excalidraw\.md$/i.test(path)) && !path.split("/").some((part) => part.startsWith(".")))
      .sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b));
  }, [read, first, artifacts]);
  const shown = useMemo(() => {
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return (paths ?? []).filter((path) => words.every((word) => `${path} ${shownName(path)}`.toLocaleLowerCase().includes(word))).slice(0, 60);
  }, [paths, query]);
  const apart = useApart(shown);
  return <div className="hearth-notes">
    <label className="hearth-library__search"><Icon name="search" /><span className="visually-hidden">{label}</span>
      <input type="search" autoFocus value={query} placeholder={artifacts ? t("hearth.findArtifact", "Find an artifact") : t("hearth.findNote", "Find a note")} aria-controls="hearth-note-list" aria-label={label}
        aria-activedescendant={shown[active] ? `hearth-note-${active}` : undefined} role="combobox" aria-expanded="true"
        onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = Math.max(0, Math.min(shown.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
            setActive(next);
            document.getElementById(`hearth-note-${next}`)?.scrollIntoView({ block: "nearest" });
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (shown[active]) onPick(shown[active]);
          }
        }} /></label>
    <ul id="hearth-note-list" role="listbox" aria-label={label}>
      {paths !== null && !shown.length && <li className="hearth-notes__none">{query ? artifacts ? t("hearth.noArtifact", "No artifact matches.") : t("hearth.noNote", "No note matches.") : artifacts ? t("hearth.noArtifacts", "This vault has no artifact files yet.") : t("hearth.noNotes", "This vault has no notes yet.")}</li>}
      {shown.map((path, index) => <li key={path} id={`hearth-note-${index}`} role="option" aria-selected={index === active} data-chosen={path === value || undefined}
        onPointerMove={() => setActive(index)} onClick={() => onPick(path)}>
        <FileIcon path={path} /><span>{shownName(path)}</span>
        <small>{apart(path) ?? (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")}</small>
      </li>)}
    </ul>
  </div>;
}

const IDEAS = [t("hearth.habit.read", "Read"), t("hearth.habit.move", "Exercise"), t("hearth.habit.water", "Drink water"), t("hearth.habit.sleep", "Sleep early")];

/** Names the habits and says plainly what a tick writes, before the card exists. */
export function HabitForm({ host, canWrite, busy, onDone, onBack }: {
  host: NoteHost; canWrite: boolean; busy: boolean; onDone(setup: CardSetup): void; onBack(): void;
}) {
  const [names, setNames] = useState<string[]>([""]);
  const [file, setFile] = useState(false);
  const [mayFile, setMayFile] = useState(false);
  useEffect(() => {
    let live = true;
    // The table file has a fixed place in a folder vault; an object notebook files things by type.
    void Promise.resolve(host.notebookKind?.()).then((kind) => { if (live) setMayFile(canWrite && Boolean(host.importAttachment) && kind !== "objects"); }, () => {});
    return () => { live = false; };
  }, [host, canWrite]);
  const habits = habitKeys(names);
  const set = (index: number, value: string) => setNames(names.map((name, at) => at === index ? value : name));
  const submit = (event: FormEvent) => { event.preventDefault(); if (habits.length && !busy) onDone({ habits, habitFile: file }); };
  return <form className="hearth-habits" onSubmit={submit}>
    <fieldset><legend>{t("hearth.habit.names", "What do you want to keep up?")}</legend>
      {names.map((name, index) => <div className="hearth-habits__row" key={index}>
        <input type="text" value={name} maxLength={40} autoFocus={index === names.length - 1} aria-label={t("hearth.habit.name", "Habit {number}", { number: index + 1 })}
          placeholder={IDEAS[index % IDEAS.length]} onChange={(event) => set(index, event.currentTarget.value)} />
        {names.length > 1 && <button type="button" className="hearth-library__close" aria-label={t("hearth.habit.remove", "Remove habit {number}", { number: index + 1 })}
          onClick={() => setNames(names.filter((_, at) => at !== index))}><Icon name="x" /></button>}
      </div>)}
      <div className="hearth-habits__ideas">
        {names.length < MAX_HABITS && <button type="button" className="hearth-library__secondary" onClick={() => setNames([...names, ""])}><Icon name="plus" />{t("hearth.habit.more", "Another habit")}</button>}
        {IDEAS.filter((idea) => !names.some((name) => name.trim().toLowerCase() === idea.toLowerCase())).map((idea) => <button key={idea} type="button" className="hearth-habits__idea"
          onClick={() => { const free = names.findIndex((name) => !name.trim()); if (free >= 0) set(free, idea); else if (names.length < MAX_HABITS) setNames([...names, idea]); }}>{idea}</button>)}
      </div>
    </fieldset>
    <fieldset><legend>{t("hearth.habit.where", "Where should ticks be kept?")}</legend>
      <label><input type="radio" name="habit-place" checked={!file} onChange={() => setFile(false)} />
        <span><strong>{t("hearth.habit.daily", "In my daily notes")}</strong><small>{habits.length
          ? t("hearth.habit.dailyKeys", "A tick writes “{key}: true” at the top of that day’s note. If the day has no note yet, the tick creates it.", { key: habits[0].key })
          : t("hearth.habit.dailyHint", "A tick writes one line at the top of that day’s note. If the day has no note yet, the tick creates it.")}</small></span></label>
      {mayFile && <label><input type="radio" name="habit-place" checked={file} onChange={() => setFile(true)} />
        <span><strong>{t("hearth.habit.file", "In one table file")}</strong><small>{t("hearth.habit.fileHint", "Adds habits.csv to Attachments, one row per day. Your notes stay untouched.")}</small></span></label>}
    </fieldset>
    <div className="hearth-library__actions">
      <button type="button" className="hearth-library__text-button" onClick={onBack}>{t("common.back", "Back")}</button>
      <button type="submit" className="hearth-library__primary" disabled={busy || !habits.length}>{t("hearth.habit.add", "Add habits")}</button>
    </div>
  </form>;
}
