import { FileIcon, useApart } from "./file-icon";
import { EMBEDDED } from "./vault-paths.ts";
import { usePaths } from "./use-paths.ts";
import { useEffect, useRef, useState, type RefObject } from "react";
import { webAddress, type FormatMark } from "./format-bar";
import type { BlockKindTarget, NoteHost } from "./host";
import { t } from "./i18n";
import { Icon, iconFor, type IconName } from "./icons";
import { PhoneSheet, SheetMenu, type SheetItem } from "./phone-sheet";
import { PhoneTools, hideKeyboard, useFieldFocus, type PhoneTool } from "./phone-tools";
import { SLASH_ITEMS } from "./slash-menu";
import { shownName } from "./note-names.ts";

export type PhoneBlockAction = "moveUp" | "moveDown" | "duplicate" | "delete";

const STYLES: { kind: BlockKindTarget; label: string }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text") },
  ...[1, 2, 3, 4, 5, 6].map((heading) => ({ kind: { heading }, label: t("block.headingN", "Heading {level}", { level: heading }) })),
  { kind: "bulletList", label: t("block.bullets", "Bulleted list") },
  { kind: "numberedList", label: t("block.numbers", "Numbered list") },
  { kind: "task", label: t("block.checkbox", "Checkbox") },
  { kind: "quote", label: t("block.quote", "Quote") },
];
const INSERTS = ["table", "code", "divider", "math", "mermaid"];
const key = (kind: BlockKindTarget | null | undefined) => !kind ? "" : typeof kind === "string" ? kind : `heading:${kind.heading}`;
const today = () => {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

/** The phone's formatting toolbar for the note itself: shown on the keyboard while the note has focus. */
export function PhoneFormatBar({ root, mark, transform, insertBlock, insertText, applyLink, linkHere, openLink, linkNote, attach, photo, record, comment, footnote, clearMarks, undo, redo,
  canUndo, canRedo, openBlockMenu, current, active = [], suggest, indent, blockAction, canMove, selected, select }: {
  root: RefObject<HTMLElement | null>;
  mark: (name: FormatMark) => void;
  transform: (target: BlockKindTarget) => void;
  insertBlock: (source: string) => void;
  insertText: (text: string) => void;
  applyLink: (url: string, embed: boolean, name?: string) => void;
  linkHere?: () => { address: string; name: string; fixed?: boolean } | null;
  openLink?: { current: (() => void) | null };
  linkNote: (path: string) => void;
  attach?: (files: File[]) => void;
  /** Opens the camera; its photo goes to the caret. */
  photo?: () => void;
  record?: () => void;
  comment?: () => void;
  footnote?: () => void;
  clearMarks: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  openBlockMenu: () => void;
  current: BlockKindTarget | null;
  active?: FormatMark[];
  suggest?: NoteHost;
  indent: (direction: 1 | -1) => void;
  blockAction: (action: PhoneBlockAction) => void;
  canMove: { up: boolean; down: boolean };
  /** How many whole blocks are selected; 0 while the caret is in text. */
  selected: number;
  /** Selects the caret's block, takes in the next one or leaves the last out, or ends the selection. */
  select: (change: "start" | "more" | "less" | "end") => void;
}) {
  const visible = useFieldFocus((element) => element.classList.contains("ProseMirror") && !!root.current?.contains(element));
  const [sheet, setSheet] = useState<"insert" | "style" | "link" | "embed" | null>(null);
  useEffect(() => {
    if (!openLink) return;
    const open = () => setSheet("link");
    openLink.current = open;
    return () => { if (openLink.current === open) openLink.current = null; };
  });
  const file = useRef<HTMLInputElement>(null);
  const icon = (name: IconName) => <Icon name={name} />;
  const markTool = (name: FormatMark, label: string, glyph: IconName): PhoneTool =>
    ({ id: name, name: label, label: icon(glyph), pressed: active.includes(name), run: () => mark(name) });
  const chosen: PhoneTool[][] = [[
    { id: "done", name: t("block.selectEnd", "End selection"), label: icon("x"), run: () => select("end") },
    { id: "less", name: t("block.selectLess", "Leave out the last block"), label: icon("minus"), disabled: selected < 2, run: () => select("less") },
    { id: "more", name: t("block.selectMore", "Take in the next block"), label: icon("plus"), run: () => select("more") },
    { id: "style", name: t("format.styleBlock", "Style and block"), label: "Aa", menu: true, run: () => setSheet("style") },
    { id: "up", name: t("block.moveUp", "Move up"), label: icon("arrowUp"), disabled: !canMove.up, run: () => blockAction("moveUp") },
    { id: "down", name: t("block.moveDown", "Move down"), label: icon("arrowDown"), disabled: !canMove.down, run: () => blockAction("moveDown") },
    { id: "delete", name: t("block.delete", "Delete block"), label: icon("trash"), run: () => blockAction("delete") },
    { id: "keyboard", name: t("tools.hideKeyboard", "Hide keyboard"), label: icon("keyboard"), run: hideKeyboard },
  ], [
    markTool("strong", t("format.bold", "Bold"), "bold"),
    markTool("em", t("format.italic", "Italic"), "italic"),
    { id: "outdent", name: t("format.outdent", "Outdent"), label: <Icon name="chevron" className="back-icon" />, run: () => indent(-1) },
    { id: "indent", name: t("format.indent", "Indent"), label: icon("chevron"), run: () => indent(1) },
    { id: "undo", name: t("format.undo", "Undo"), label: icon("undo"), disabled: !canUndo, run: undo },
    { id: "redo", name: t("format.redo", "Redo"), label: icon("redo"), disabled: !canRedo, run: redo },
  ]];
  const rows: PhoneTool[][] = selected ? chosen : [
    [
      { id: "insert", name: t("format.insert", "Insert"), label: icon("plus"), menu: true, run: () => setSheet("insert") },
      { id: "style", name: t("format.styleBlock", "Style and block"), label: "Aa", menu: true, run: () => setSheet("style") },
      markTool("strong", t("format.bold", "Bold"), "bold"),
      { id: "task", name: t("block.checkbox", "Checkbox"), label: icon("tasks"), pressed: current === "task", run: () => transform(current === "task" ? "paragraph" : "task") },
      { id: "list", name: t("block.bullets", "Bulleted list"), label: icon("list"), pressed: current === "bulletList", run: () => transform(current === "bulletList" ? "paragraph" : "bulletList") },
      { id: "link", name: t("format.link", "Link"), label: icon("link"), menu: true, run: () => setSheet("link") },
      { id: "undo", name: t("format.undo", "Undo"), label: icon("undo"), disabled: !canUndo, run: undo },
      { id: "keyboard", name: t("tools.hideKeyboard", "Hide keyboard"), label: icon("keyboard"), run: hideKeyboard },
    ],
    [
      markTool("em", t("format.italic", "Italic"), "italic"),
      markTool("del", t("format.strike", "Strikethrough"), "strike"),
      markTool("mark", t("format.highlight", "Highlight"), "highlighter"),
      markTool("code", t("format.inlineCode", "Inline code"), "code"),
      { id: "outdent", name: t("format.outdent", "Outdent"), label: <Icon name="chevron" className="back-icon" />, run: () => indent(-1) },
      { id: "indent", name: t("format.indent", "Indent"), label: icon("chevron"), run: () => indent(1) },
      ...(attach ? [{ id: "image", name: t("format.attachment", "Insert image or file"), label: icon("image"), run: () => file.current?.click() }] : []),
      ...(photo ? [{ id: "photo", name: t("format.photo", "Take a photo"), label: icon("camera"), run: photo }] : []),
      ...(comment ? [{ id: "comment", name: t("comments.onSelection", "Comment on selection"), label: icon("comment"), run: comment }] : []),
      ...(footnote ? [{ id: "footnote", name: t("footnotes.tool", "Footnote"), label: icon("footnote"), run: footnote }] : []),
      { id: "redo", name: t("format.redo", "Redo"), label: icon("redo"), disabled: !canRedo, run: redo },
    ],
  ];
  const close = () => setSheet(null);
  const inserts: SheetItem[] = [
    ...(photo ? [{ id: "photo", label: t("format.photo", "Take a photo"), icon: "camera" as const, onSelect: photo }] : []),
    ...(attach ? [{ id: "image", label: t("format.imageOrFile", "Image or file"), icon: "image" as const, onSelect: () => file.current?.click() }] : []),
    ...(record ? [{ id: "record", label: t("slash.record", "Record audio"), icon: "microphone" as const, onSelect: record }] : []),
    { id: "embed", label: t("format.embed", "Insert embed"), icon: "panel", onSelect: () => window.setTimeout(() => setSheet("embed"), 0) },
    ...INSERTS.flatMap((id): SheetItem[] => {
      const item = SLASH_ITEMS.find((each) => each.id === id);
      return item ? [{ id, label: item.label, icon: iconFor(item.icon), onSelect: () => insertBlock(item.insert) }] : [];
    }),
    { id: "today", label: t("format.today", "Today's date"), icon: "calendar", hint: today(), onSelect: () => insertText(today()) },
    { id: "blocks", label: t("format.allBlocks", "All blocks…"), icon: "dots", onSelect: openBlockMenu },
  ];
  return <>
    {visible && !sheet && <PhoneTools label={t("format.toolbar", "Formatting")} rows={rows} />}
    {attach && <input ref={file} type="file" multiple hidden onChange={(event) => {
      attach(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = "";
    }} />}
    {sheet === "insert" && <SheetMenu title={t("format.insert", "Insert")} items={inserts} onClose={() => setSheet((now) => now === "insert" ? null : now)} />}
    {sheet === "style" && <PhoneSheet title={t("format.styleBlock", "Style and block")} onClose={close}>
      <div className="sheet-chips" role="group" aria-label={t("format.blockStyle", "Block style")}>
        {STYLES.map(({ kind, label }) => <button key={label} type="button" className="sheet-chip" aria-pressed={key(kind) === key(current)}
          onClick={() => { transform(kind); close(); }}>{label}</button>)}
      </div>
      <div className="sheet-menu" role="group" aria-label={t("block.options", "Block options")}>
        {!selected && <button type="button" onClick={() => { select("start"); close(); }}>{icon("square")}<span>{t("block.select", "Select block")}</span></button>}
        <button type="button" onClick={() => { clearMarks(); close(); }}>{icon("x")}<span>{t("format.clear", "Clear formatting")}</span></button>
        <button type="button" disabled={!canMove.up} onClick={() => { blockAction("moveUp"); close(); }}>{icon("arrowUp")}<span>{t("block.moveUp", "Move up")}</span></button>
        <button type="button" disabled={!canMove.down} onClick={() => { blockAction("moveDown"); close(); }}><Icon name="arrowUp" className="flip-icon" /><span>{t("block.moveDown", "Move down")}</span></button>
        <button type="button" onClick={() => { blockAction("duplicate"); close(); }}>{icon("file")}<span>{t("block.duplicate", "Duplicate")}</span></button>
        <button type="button" className="danger" onClick={() => { blockAction("delete"); close(); }}>{icon("trash")}<span>{t("block.delete", "Delete block")}</span></button>
      </div>
    </PhoneSheet>}
    {(sheet === "link" || sheet === "embed") && <LinkSheet embed={sheet === "embed"} suggest={suggest} here={sheet === "link" ? linkHere?.() ?? undefined : undefined} onClose={close}
      onUrl={(url, name) => { applyLink(url, false, name); close(); }}
      onPath={(path) => { if (sheet === "embed") applyLink(path, true); else linkNote(path); close(); }} />}
  </>;
}

/** Link to a note by name, or to a web address; embeds take a file of the vault. */
function LinkSheet({ embed, suggest, here, onUrl, onPath, onClose }: {
  embed: boolean; suggest?: NoteHost; here?: { address: string; name: string; fixed?: boolean }; onUrl: (url: string, name: string) => void; onPath: (path: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState(here?.address ?? "");
  const [name, setName] = useState(here?.name ?? "");
  const wanted = text.trim();
  const paths = usePaths(suggest!, suggest ? { endings: embed ? EMBEDDED : [".md"] } : null, wanted).paths ?? [];
  const apart = useApart(paths);
  const url = !embed && /^([a-z][a-z0-9+.-]*:|\/\/|www\.)/i.test(wanted);
  const found = url ? [] : paths.filter((path) => (embed ? /\.(md|canvas|excalidraw|base|png|jpe?g|gif|webp|svg|pdf)$/i : /\.md$/i).test(path))
    .filter((path) => `${path} ${shownName(path)}`.toLowerCase().includes(wanted.toLowerCase())).slice(0, 8);
  const title = embed ? t("format.embed", "Insert embed") : t("format.link", "Link");
  return <PhoneSheet title={title} onClose={onClose}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (url) onUrl(webAddress(wanted), name);
      else if (found[0]) onPath(found[0]);
    }}>
      <input className="sheet-field" autoFocus value={text} onChange={(event) => setText(event.currentTarget.value)} spellCheck={false} autoCapitalize="off"
        aria-label={embed ? t("format.embedPath", "Vault path") : t("format.linkTarget", "Note name or web address")}
        placeholder={embed ? t("format.embedPath", "Vault path") : t("format.linkTarget", "Note name or web address")} />
      {url && !here?.fixed && <input className="sheet-field" value={name} onChange={(event) => setName(event.currentTarget.value)}
        aria-label={t("format.linkName", "Name")} placeholder={t("format.linkName", "Name")} />}
      <div className="sheet-menu">
        {url && <button type="submit"><Icon name="link" /><span>{t("format.linkTo", "Link to {address}", { address: wanted })}</span></button>}
        {found.map((path) => <button key={path} type="button" onClick={() => onPath(path)}>
          <FileIcon path={path} /><span>{shownName(path)}</span><small>{apart(path) ?? path.split("/").slice(0, -1).join("/")}</small></button>)}
        {!url && wanted && !found.length && <p className="instruction">{t("format.linkNone", "No note matches. Type a web address starting with https:// to link outside.")}</p>}
      </div>
    </form>
  </PhoneSheet>;
}
