import { createNumbered, createUntitled } from "./new-untitled.ts";
import { noteLink } from "./vault-paths.ts";
import { typeColor } from "./type-color.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Popover } from "./base-popover";
import type { NoteHost, ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { objectErrorMessage } from "./objects-model";
import { SymbolPicker } from "./symbol-picker";
import { taskListChoices } from "./task-list-choices.ts";
import { DatePicker, useTaskStore } from "./task-parts";
import type { Box } from "./menu-anchor";

// The cards a note opens at the caret to ask for one thing: a day, or the type
// and the name of a new object. Loaded when one is first asked for.

export type InsertCard = { kind: "date" | "object" | "symbol" | "tasks" | "footnote"; name: string; x: number; y: number;
  /** A footnote's label, and whether the note refers to it already. */
  id?: string; known?: boolean };

export default function InsertCards({ card, host, note, sheet, onDone }: {
  card: InsertCard; host: NoteHost; sheet: boolean;
  /** The note it is opened in. */
  note: string;
  /** The Markdown to insert, or null when the card is closed without an answer. */
  onDone: (raw: string | null, created?: boolean) => void;
}) {
  const at: Box = { left: card.x, right: card.x, top: card.y, bottom: card.y, width: 0, height: 0 };
  if (card.kind === "date") return <Popover label={t("insert.chooseDate", "Choose a date")} anchor={at} sheet={sheet} onClose={() => onDone(null)}>
    <DatePicker value={null} onPick={(day) => onDone(day && `[[${day}]]`)} />
  </Popover>;
  if (card.kind === "symbol") return <Popover label={t("symbols.title", "Insert a symbol")} anchor={at} sheet={sheet} onClose={() => onDone(null)}>
    <SymbolPicker onPick={onDone} />
  </Popover>;
  if (card.kind === "tasks") return <TaskListCard note={note} anchor={at} sheet={sheet} onDone={onDone} />;
  if (card.kind === "footnote") return <FootnoteCard id={card.id!} known={!!card.known} text={card.name} anchor={at} sheet={sheet} onDone={onDone} />;
  return <NewObjectCard host={host} name={card.name} anchor={at} sheet={sheet} onDone={onDone} />;
}

/** What a footnote says; its number and its place in the note are not the user's concern. */
function FootnoteCard({ id, known, text, anchor, sheet, onDone }: { id: string; known: boolean; text: string; anchor: Box; sheet: boolean; onDone: (raw: string | null) => void }) {
  const [words, setWords] = useState(text);
  const title = known ? t("footnotes.textOf", "Text of footnote {id}", { id }) : t("footnotes.new", "Footnote {id}", { id });
  return <Popover label={title} title={title} anchor={anchor} sheet={sheet} onClose={() => onDone(null)}>
    <form className="insert-name" onSubmit={(event) => { event.preventDefault(); if (words.trim()) onDone(words); }}>
      <input autoFocus aria-label={t("footnotes.text", "Footnote text")} placeholder={t("footnotes.text", "Footnote text")} value={words} enterKeyHint="done"
        onChange={(event) => setWords(event.currentTarget.value)} />
      <div className="actions"><button type="submit" disabled={!words.trim()}>{t("footnotes.add", "Add footnote")}</button></div>
    </form>
  </Popover>;
}

/** Which tasks a new list shows. More can be set in the list itself, by its "Edit overview". */
function TaskListCard({ note, anchor, sheet, onDone }: { note: string; anchor: Box; sheet: boolean; onDone: (raw: string | null) => void }) {
  const store = useTaskStore();
  const [words, setWords] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const choices = useMemo(() => store ? taskListChoices(store.tasks, note, store.today, words).slice(0, 60) : [], [store, note, words]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [at]);
  return <Popover label={t("tasklist.title", "Insert a task list")} title={t("tasklist.title", "Insert a task list")} anchor={anchor} sheet={sheet} onClose={() => onDone(null)}>
    <input type="search" data-autofocus="" aria-label={t("tasklist.find", "Find a note, a folder or a tag")} placeholder={t("tasklist.find", "Find a note, a folder or a tag")} value={words}
      onChange={(event) => { setWords(event.currentTarget.value); setAt(0); }} onKeyDown={(event) => {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (step && choices.length) { event.preventDefault(); setAt((at + step + choices.length) % choices.length); }
        if (event.key === "Enter") { event.preventDefault(); if (choices[at]) onDone(choices[at].source); }
      }} />
    <div className="bv-list task-list-choices" ref={list} role="listbox" aria-label={t("tasklist.lists", "Lists")}>
      {choices.map((choice, index) => <button key={choice.id} type="button" role="option" aria-selected={index === at} className="bv-item" data-task-list={choice.id}
        onPointerMove={() => setAt(index)} onClick={() => onDone(choice.source)}>
        <span className="bv-item-label">{choice.label}</span>{choice.detail && <small>{choice.detail}</small>}{!store?.cut && <span className="count">{choice.count}</span>}</button>)}
    </div>
    {!choices.length && <p role="status">{t("tasklist.none", "No open tasks there.")}</p>}
  </Popover>;
}

function NewObjectCard({ host, name, anchor, sheet, onDone }: {
  host: NoteHost; name: string; anchor: Box; sheet: boolean; onDone: (raw: string | null, created?: boolean) => void;
}) {
  const [types, setTypes] = useState<ObjectType[] | null>(null);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const found = host.objectTypes && host.createObject ? host.objectTypes().then((set) => set.types, () => []) : Promise.resolve([]);
    void found.then((all) => {
      if (!live) return;
      setTypes(all);
      // Nothing to choose from: the note is made at once.
      if (!all.length) void create(null);
    });
    return () => { live = false; };
  }, [host]);
  const choosing = !!types?.length;
  useEffect(() => { if (choosing) list.current?.querySelector("button")?.focus(); }, [choosing]);

  /** Under the name that was typed, or as an untitled one: it is never asked for. Null makes a note without a type. */
  async function create(type: ObjectType | null) {
    if (saving) return;
    setSaving(true);
    setProblem("");
    const words = name.trim();
    try {
      const made = type ? words ? await host.createObject!({ type: type.name, title: words }) : (await createUntitled(host, type)).receipt
        : words ? await host.createNote!({ title: words, folder: "" })
          : await createNumbered(t("note.untitled", "Untitled note"), (title) => host.createNote!({ title, folder: "" }));
      onDone(await noteLink(host, made.path), true);
    } catch (error) {
      setProblem(objectErrorMessage(error));
      setSaving(false);
    }
  }

  const label = name.trim() ? t("mention.newNamed", "New object “{name}”…", { name: name.trim() }) : t("workspace.newObject", "New object");
  return <Popover label={label} anchor={anchor} sheet={sheet} title={label} onClose={() => { if (!saving) onDone(null); }}>
    <div className="bv-list" ref={list} role="group" aria-label={t("objects.types", "Object types")} onKeyDown={(event) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const rows = Array.from(event.currentTarget.querySelectorAll("button"));
      rows[(rows.indexOf(document.activeElement as HTMLButtonElement) + step + rows.length) % rows.length]?.focus();
    }}>
      {types?.map((each) => <button key={each.name} type="button" className="bv-item" data-new-type={each.name} disabled={saving} onClick={() => void create(each)}>
        <Icon name={iconFor(each.icon)} color={typeColor(each)} /><span className="bv-item-label">{each.name}</span></button>)}
      {types && host.createNote && !types.some((each) => each.name === "Note") && <button type="button" className="bv-item" data-new-type="" disabled={saving} onClick={() => void create(null)}>
        <Icon name="file" /><span className="bv-item-label">{t("note.plain", "Plain note")}</span></button>}
    </div>
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
  </Popover>;
}
