// Picks what goes along with a message: notes, one folder, or an image of the vault.
import { FileIcon, useApart } from "./file-icon";
import { usePaths } from "./use-paths.ts";
import { findPaths, newList } from "./vault-paths.ts";
import { useEffect, useMemo, useState } from "react";
import { attachmentKey, isImagePath, vaultImage, type Attachment } from "./ai-attachments";
import { AiDialog } from "./ai-frame";
import { vaultFiles } from "./canvas-tools";
import type { NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { shownName } from "./note-names.ts";

export type AttachKind = "note" | "folder" | "image";

const TITLES: Record<AttachKind, string> = {
  note: t("ai.attach.notesTitle", "Attach notes"), folder: t("ai.attach.folderTitle", "Attach a folder"), image: t("ai.attach.imageTitle", "Attach an image"),
};
const SHOWN = 200;

export default function AttachPicker({ host, kind, current, onAdd, onClose }: {
  host: NoteHost; kind: AttachKind; current: readonly Attachment[]; onAdd: (items: Attachment[]) => void; onClose: () => void;
}) {
  const [images, setImages] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (kind !== "image") return;
    let live = true;
    vaultFiles(host).then((all) => all.filter(isImagePath)).then((found) => { if (live) setImages(found); }, () => { if (live) setImages([]); });
    return () => { live = false; };
  }, [host, kind]);
  const named = usePaths(host, kind === "image" ? null : { endings: [".md"], ...(kind === "folder" ? { folders: true } : {}) }, query);
  const paths = kind === "image" ? images : named.paths;
  const have = useMemo(() => new Set(current.map(attachmentKey)), [current]);
  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (paths ?? []).filter((path) => !have.has(`${kind}:${path}`) && words.every((word) => `${path} ${shownName(path)}`.toLowerCase().includes(word)));
  }, [paths, query, kind, have]);
  const more = Math.max(rows.length, kind === "image" || named.all ? 0 : named.total) - SHOWN;
  /** How many notes each folder on the screen holds. */
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [list] = useState(newList);
  const folders = kind === "folder" ? rows.slice(0, SHOWN).join("\n") : "";
  useEffect(() => {
    if (!folders) return;
    let live = true;
    const asked = folders.split("\n");
    findPaths(host, asked.map((folder) => ({ folder, endings: [".md"], limit: 0 })), list)
      .then((found) => { if (live) setCounts((now) => new Map([...now, ...asked.map((folder, at) => [folder, found[at].total] as const)])); }, () => {});
    return () => { live = false; };
  }, [host, folders, list]);
  const add = (item: Attachment) => { onAdd([item]); onClose(); };
  function choose(path: string) {
    if (kind === "note") setPicked((now) => now.includes(path) ? now.filter((other) => other !== path) : [...now, path]);
    else if (kind === "folder") add({ kind, path });
    else void vaultImage(host, path).then(add, (error) => setProblem((error as Error)?.message ?? String(error)));
  }
  const apart = useApart(kind === "note" ? rows : null);
  return <AiDialog title={TITLES[kind]} onClose={onClose}>
    <label className="ai-find"><Icon name="search" /><input type="search" autoFocus value={query} aria-label={TITLES[kind]}
      placeholder={kind === "folder" ? t("ai.attach.findFolder", "Find a folder") : kind === "image" ? t("ai.attach.findImage", "Find an image") : t("hearth.findNote", "Find a note")}
      onChange={(event) => setQuery(event.currentTarget.value)} /></label>
    {problem && <p className="ai-error" role="alert">{problem}</p>}
    {paths === null ? <p className="ai-quiet">{t("common.loading", "Loading…")}</p> : rows.length === 0 ? <p className="ai-quiet">{t("ai.attach.none", "Nothing found")}</p>
      : <ul className="ai-pick">{rows.slice(0, SHOWN).map((path) => {
        const parts = path.split("/").slice(0, -1), name = kind === "note" ? shownName(path) : path.split("/").pop();
        return <li key={path}><button type="button" aria-pressed={kind === "note" ? picked.includes(path) : undefined} onClick={() => choose(path)}>
          <FileIcon path={path} name={kind === "note" ? (picked.includes(path) ? "check" : "file") : kind} /><span>{name}</span>
          <small>{kind === "folder" ? counts.has(path) && t("ai.attach.count", "{count} notes", { count: String(counts.get(path)) }) : apart(path) ?? parts.join("/")}</small></button></li>;
      })}</ul>}
    {more > 0 && <p className="ai-quiet">{t("ai.attach.more", "Type to see the other {count}.", { count: String(more) })}</p>}
    {kind === "note" && <div className="ai-dialog-foot"><button type="button" className="primary" disabled={!picked.length}
      onClick={() => { onAdd(picked.map((path) => ({ kind: "note", path }))); onClose(); }}>
      {picked.length > 1 ? t("ai.attach.addMany", "Attach {count} notes", { count: String(picked.length) }) : t("ai.attach.add", "Attach")}</button></div>}
  </AiDialog>;
}
