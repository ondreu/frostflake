import { useEffect, useId, useRef, useState } from "react";
import type { Json, NoteHost, PropertyEdit, VaultTag } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { tagProperty, typedTags } from "./note-tags.ts";
import { TagLink } from "./open-tag";
import { usePendingList } from "./pending-list.ts";

const named = (tags: VaultTag[]): string[] => tags.flatMap(({ name, children }) => [name, ...named(children)]);

/** A note's tags right under its title: a click lists the notes that have one, and they are added and removed there. */
export function NoteTagRow({ host, properties, canWrite, busy, onEdit }: {
  host: NoteHost; properties: readonly [string, Json][]; canWrite: boolean;
  /** Another note is opening: this one is looked at, not used. */
  busy?: boolean;
  onEdit: (edit: PropertyEdit) => Promise<unknown>;
}) {
  const { key, tags } = tagProperty(properties);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const list = useId();
  const more = useRef<HTMLButtonElement>(null);
  // The last tag takes the property with it: an empty one says nothing.
  const { add, remove } = usePendingList(tags, (next) => onEdit(next.length ? { set: { [key]: next } } : { remove: [key] }));
  useEffect(() => {
    if (!adding) return;
    let live = true;
    void host.tagTree?.().then(({ tags: all }) => { if (live) setKnown(named(all)); }, () => {});
    return () => { live = false; };
  }, [adding, host]);
  const finish = () => { setAdding(false); setDraft(""); };
  const keep = () => { const words = typedTags(draft); if (words.length) add(words); setDraft(""); };
  if (!tags.length && !canWrite) return null;
  return <div className="note-tags" aria-label={t("tags.ofNote", "Tags")} contentEditable={false} inert={busy}>
    {tags.map((tag, at) => <span key={`${tag}:${at}`} className="tag note-tag"><TagLink className="note-tag-name" tag={tag} />
      {canWrite && <button type="button" className="note-tag-x" aria-label={t("tags.removeOne", "Remove the tag {tag}", { tag })} onClick={() => remove(tag)}><Icon name="x" /></button>}</span>)}
    {canWrite && (adding ? <>
      <input className="note-tag-input" autoFocus aria-label={t("tags.addOne", "Add a tag")} placeholder={t("tags.name", "Name of a tag")} value={draft} list={list}
        autoCapitalize="off" spellCheck={false} enterKeyHint="done" onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => { keep(); finish(); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          // Another one may follow; an empty field is done.
          if (event.key === "Enter" || event.key === ",") { event.preventDefault(); if (draft.trim()) keep(); else { finish(); more.current?.focus(); } }
          if (event.key === "Escape") { event.preventDefault(); finish(); }
          if (event.key === "Backspace" && !draft && tags.length) remove(tags[tags.length - 1]);
        }} />
      <datalist id={list}>{known.filter((name) => !tags.includes(name)).map((name) => <option key={name} value={name} />)}</datalist></>
      : <button ref={more} type="button" className="note-tag-add" data-add-tag onClick={() => setAdding(true)}><Icon name="plus" />{t("tags.add", "Add tag")}</button>)}
  </div>;
}
