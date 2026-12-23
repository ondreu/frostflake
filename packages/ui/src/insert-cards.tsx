import { useEffect, useRef, useState } from "react";
import { Popover } from "./base-popover";
import type { NoteHost, ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { objectErrorMessage } from "./objects-model";
import { DatePicker } from "./task-parts";
import type { Box } from "./menu-anchor";

// The cards a note opens at the caret to ask for one thing: a day, or the type
// and the name of a new object. Loaded when one is first asked for.

export type InsertCard = { kind: "date" | "object"; name: string; x: number; y: number };

export default function InsertCards({ card, host, sheet, onDone }: {
  card: InsertCard; host: NoteHost; sheet: boolean;
  /** The Markdown to insert, or null when the card is closed without an answer. */
  onDone: (raw: string | null, created?: boolean) => void;
}) {
  const at: Box = { left: card.x, right: card.x, top: card.y, bottom: card.y, width: 0, height: 0 };
  if (card.kind === "date") return <Popover label={t("insert.chooseDate", "Choose a date")} anchor={at} sheet={sheet} onClose={() => onDone(null)}>
    <DatePicker value={null} onPick={(day) => onDone(day && `[[${day}]]`)} />
  </Popover>;
  return <NewObjectCard host={host} name={card.name} anchor={at} sheet={sheet} onDone={onDone} />;
}

function NewObjectCard({ host, name, anchor, sheet, onDone }: {
  host: NoteHost; name: string; anchor: Box; sheet: boolean; onDone: (raw: string | null, created?: boolean) => void;
}) {
  const [types, setTypes] = useState<ObjectType[] | null>(null);
  // Undefined while the type is being chosen; null makes a note without one.
  const [type, setType] = useState<ObjectType | null | undefined>(undefined);
  const [title, setTitle] = useState(name);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const found = host.objectTypes && host.createObject ? host.objectTypes().then((set) => set.types, () => []) : Promise.resolve([]);
    void found.then((all) => {
      if (!live) return;
      setTypes(all);
      // Nothing to choose from: straight to the name.
      if (!all.length) setType(null);
    });
    return () => { live = false; };
  }, [host]);
  const choosing = type === undefined;
  useEffect(() => { if (choosing && types?.length) list.current?.querySelector("button")?.focus(); }, [choosing, types]);

  async function create() {
    const words = title.trim();
    if (!words || saving || type === undefined) return;
    setSaving(true);
    setProblem("");
    try {
      const made = type ? await host.createObject!({ type: type.name, title: words }) : await host.createNote!({ title: words, folder: "" });
      onDone(`[[${made.path.replace(/\.md$/i, "")}]]`, true);
    } catch (error) {
      setProblem(objectErrorMessage(error));
      setSaving(false);
    }
  }

  const label = t("workspace.newObject", "New object");
  return <Popover label={label} anchor={anchor} sheet={sheet} title={type ? t("objects.newType", "New {type}", { type: type.name }) : label}
    onBack={type !== undefined && types?.length ? () => { setType(undefined); setProblem(""); } : undefined} onClose={() => { if (!saving) onDone(null); }}>
    {choosing ? <div className="bv-list" ref={list} role="group" aria-label={t("objects.types", "Object types")} onKeyDown={(event) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const rows = Array.from(event.currentTarget.querySelectorAll("button"));
      rows[(rows.indexOf(document.activeElement as HTMLButtonElement) + step + rows.length) % rows.length]?.focus();
    }}>
      {types?.map((each) => <button key={each.name} type="button" className="bv-item" data-new-type={each.name} onClick={() => setType(each)}>
        <Icon name={iconFor(each.icon)} /><span className="bv-item-label">{each.name}</span></button>)}
      {types && host.createNote && !types.some((each) => each.name === "Note") && <button type="button" className="bv-item" data-new-type="" onClick={() => setType(null)}>
        <Icon name="file" /><span className="bv-item-label">{t("note.plain", "Plain note")}</span></button>}
    </div> : <form className="insert-name" onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <input autoFocus aria-label={t("objects.name", "Name")} placeholder={t("objects.name", "Name")} value={title} disabled={saving} enterKeyHint="done"
        onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setTitle(event.currentTarget.value); setProblem(""); }} />
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="actions"><button type="submit" disabled={saving || !title.trim()}>{t("objects.createAndLink", "Create and link")}</button></div>
    </form>}
  </Popover>;
}
