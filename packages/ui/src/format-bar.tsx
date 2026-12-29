import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { EMBEDDED } from "./vault-paths.ts";
import { usePaths } from "./use-paths.ts";
import { focusLater } from "./focus-later";
import type { BlockKindTarget, NoteHost } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { anchorFloating } from "./menu-anchor";
import { SLASH_ITEMS } from "./slash-menu";

export type FormatMark = "strong" | "em" | "del" | "mark" | "code";

const marks: { name: FormatMark; icon: IconName; label: string }[] = [
  { name: "strong", icon: "bold", label: t("format.bold", "Bold") },
  { name: "em", icon: "italic", label: t("format.italic", "Italic") },
  { name: "del", icon: "strike", label: t("format.strike", "Strikethrough") },
  { name: "mark", icon: "highlighter", label: t("format.highlight", "Highlight") },
  { name: "code", icon: "code", label: t("format.inlineCode", "Inline code") },
];

const blocks: { kind: BlockKindTarget; label: string; icon: IconName }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text"), icon: "type" },
  ...[1, 2, 3, 4, 5, 6].map((heading) => ({ kind: { heading }, label: t("block.headingN", "Heading {level}", { level: heading }), icon: "type" as const })),
  { kind: "bulletList", label: t("block.bullets", "Bulleted list"), icon: "list" },
  { kind: "numberedList", label: t("block.numbers", "Numbered list"), icon: "list" },
  { kind: "task", label: t("block.checkbox", "Checkbox"), icon: "tasks" },
  { kind: "quote", label: t("block.quote", "Quote"), icon: "panel" },
];

/** Keeps the rich editor's selection when a mouse user activates a tool. */
function keepSelection(event: MouseEvent<HTMLButtonElement>) {
  if (event.button === 0) event.preventDefault();
}

/** The name of the block under the caret, for the block menu trigger. */
function blockKey(kind: BlockKindTarget): string {
  return typeof kind === "string" ? kind : `heading:${kind.heading}`;
}

function blockLabel(current: BlockKindTarget | null | undefined): string {
  if (!current) return t("block.paragraph", "Text");
  return blocks.find(({ kind }) => blockKey(kind) === blockKey(current))?.label ?? t("block.paragraph", "Text");
}

type Tool = { id: string; icon: IconName; label: string; run: (trigger: HTMLButtonElement) => void; pressed?: boolean; disabled?: boolean };

/** Which tools go into More first when the bar is too narrow for all of them. */
const GOES_FIRST = ["clear", "footnote", "comment", "code", "mark", "del", "redo", "link", "em", "undo", "strong"];

/** The tools in More, so that the bar is one row in `width`; `rest` is the bar without any tool, `step` one tool. */
export function overflow(ids: string[], width: number, rest: number, step: number): Set<string> {
  const over = rest + ids.length * step - width;
  if (over <= 0) return new Set();
  // More itself takes the room of one tool.
  const count = Math.ceil(over / step) + 1;
  return new Set(GOES_FIRST.filter((id) => ids.includes(id)).slice(0, count));
}

type Menu = "block" | "insert" | "more" | null;

/** An address as people type it. */
export const webAddress = (typed: string): string => /^www\./i.test(typed) ? `https://${typed}` : typed;

export function FormatBar({ mark, transform, insertBlock, applyLink, linkHere, openLink, attach, comment, footnote, clearMarks,
  undo, redo, canUndo, canRedo, openBlockMenu, current, active, suggest }: {
  mark: (name: FormatMark) => void;
  transform: (target: BlockKindTarget) => void;
  insertBlock: (source: string) => void;
  applyLink: (url: string, embed: boolean, name?: string) => void;
  /** The link the caret is in, or the selected words. */
  linkHere?: () => { address: string; name: string; fixed?: boolean } | null;
  /** Set here: opens the link window from elsewhere. */
  openLink?: { current: (() => void) | null };
  attach?: (files: File[]) => void;
  comment?: () => void;
  /** Adds a footnote at the caret, or goes between one and its text. */
  footnote?: () => void;
  clearMarks?: () => void;
  undo?: () => void;
  redo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  openBlockMenu?: () => void;
  current?: BlockKindTarget | null;
  active?: FormatMark[];
  /** Whose files the embed picker offers; absent hides the suggestions. */
  suggest?: NoteHost;
}) {
  const [dialog, setDialog] = useState<"link" | "embed" | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [fixedName, setFixedName] = useState(false);
  const labelId = useId();
  const file = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const linkTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (!bar.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", outside);
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
    };
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menu]);

  const { paths } = usePaths(suggest!, dialog === "embed" && suggest ? { endings: EMBEDDED } : null, address);

  const showLink = (mode: "link" | "embed", trigger: HTMLButtonElement | null) => {
    linkTrigger.current = trigger;
    const here = mode === "link" ? linkHere?.() : null;
    setAddress(here?.address ?? "");
    setName(here?.name ?? "");
    setFixedName(!!here?.fixed);
    setDialog(mode);
  };
  useEffect(() => {
    if (!openLink) return;
    const open = () => showLink("link", linkTrigger.current);
    openLink.current = open;
    return () => { if (openLink.current === open) openLink.current = null; };
  });
  function closeLink() {
    setDialog(null);
    focusLater(() => linkTrigger.current);
  }
  function choose(kind: BlockKindTarget) {
    setMenu(null);
    transform(kind);
  }
  const table = SLASH_ITEMS.find(({ id }) => id === "table");
  /** A tool that opens one of the bar's menus. */
  const opens = (name: Exclude<Menu, null>) => ({
    type: "button" as const, "aria-haspopup": "menu" as const, "aria-expanded": menu === name, onMouseDown: keepSelection,
    onClick: () => setMenu(menu === name ? null : name),
  });
  const item = (icon: IconName, label: string, run: () => void) => <button key={label} type="button" role="menuitem" className="secondary"
    onMouseDown={keepSelection} onClick={() => { setMenu(null); run(); }}><Icon name={icon} /><span>{label}</span></button>;
  // Everything that dresses words is in sight; blocks are in the two menus.
  const groups: Tool[][] = [
    [
      ...marks.map(({ name, icon, label }): Tool => ({ id: name, icon, label, run: () => mark(name), pressed: active?.includes(name) ?? false })),
      { id: "link", icon: "link", label: t("format.link", "Link"), run: (trigger) => showLink("link", trigger) },
      ...(clearMarks ? [{ id: "clear", icon: "eraser" as const, label: t("format.clear", "Clear formatting"), run: clearMarks }] : []),
      ...(comment ? [{ id: "comment", icon: "comment" as const, label: t("comments.onSelection", "Comment on selection"), run: comment }] : []),
      ...(footnote ? [{ id: "footnote", icon: "footnote" as const, label: t("footnotes.tool", "Footnote"), run: footnote }] : []),
    ],
    [
      { id: "undo", icon: "undo", label: t("format.undo", "Undo"), run: () => undo?.(), disabled: !canUndo || !undo },
      { id: "redo", icon: "redo", label: t("format.redo", "Redo"), run: () => redo?.(), disabled: !canRedo || !redo },
    ],
  ];
  const tools = groups.flat();
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return;
    const measure = () => setRoom(node.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  // The block style, Insert and the gaps between the groups; a tool is 28px and its gap.
  const inMore = overflow(tools.map(({ id }) => id), room, 184, 30);
  const shown = (group: Tool[]) => group.filter(({ id }) => !inMore.has(id)).map(({ id, icon, label, run, pressed, disabled }) =>
    <button key={id} type="button" className="icobtn" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled}
      onMouseDown={keepSelection} onClick={(event) => run(event.currentTarget)}><Icon name={icon} /></button>);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const insertTrigger = useRef<HTMLButtonElement>(null);
  // A floating menu belongs under the button that opened it on both desktop
  // and phone. The menu itself is rendered by the host's format bar; this
  // effect only supplies viewport-clamped coordinates, so it is inert when no
  // menu is open.
  useEffect(() => {
    const node = bar.current;
    const menu = node?.querySelector<HTMLElement>(".format-menu");
    if (!node || !menu) return;
    const position = () => {
      const trigger = node.querySelector<HTMLElement>('[aria-haspopup="menu"][aria-expanded="true"]');
      const rect = (trigger ?? menu).getBoundingClientRect();
      const at = anchorFloating(
        { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
        { width: menu.offsetWidth, height: menu.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        8,
      );
      menu.style.setProperty("--menu-left", `${at.left}px`);
      menu.style.setProperty("--menu-top", `${at.top}px`);
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  });
  return <div className="format-stack" contentEditable={false}>
    <div className="format-bar" role="toolbar" aria-label={t("format.toolbar", "Formatting")} ref={bar}>
      <button {...opens("block")} className="format-trigger" title={t("format.blockStyle", "Block style")}>
        <span>{blockLabel(current)}</span><Icon name="chevron" className="down-icon" />
      </button>
      <span className="format-group">
        {shown(groups[0])}
        {inMore.size > 0 && <button {...opens("more")} ref={moreTrigger} className="icobtn" aria-label={t("format.more", "More")} title={t("format.more", "More")}><Icon name="dots" /></button>}
      </span>
      <span className="format-group">
        <button {...opens("insert")} ref={insertTrigger} className="icobtn" aria-label={t("format.insert", "Insert")} title={t("format.insert", "Insert")}><Icon name="plus" /></button>
        {shown(groups[1])}
      </span>
      {attach && <input ref={file} type="file" multiple hidden onChange={(event) => {
        attach(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = "";
      }} />}
      {menu === "block" && <div className="format-menu" role="menu" aria-label={t("format.blockStyle", "Block style")}>
        {blocks.map(({ kind, label, icon }) => {
          const level = typeof kind === "object" && "heading" in kind ? kind.heading : 0;
          return <button key={label} type="button" role="menuitemradio" aria-checked={blockKey(kind) === blockKey(current ?? "paragraph")} className="secondary"
            onMouseDown={keepSelection} onClick={() => choose(kind)}>
            {level ? <span className={`heading-sample h${level}`}>H{level}</span> : <Icon name={icon} />}<span>{label}</span></button>;
        })}
      </div>}
      {menu === "insert" && <div className="format-menu" role="menu" aria-label={t("format.insert", "Insert")}>
        {table && item("table", t("format.table", "Insert table"), () => insertBlock(table.insert))}
        {attach && item("image", t("format.attachment", "Insert image or file"), () => file.current?.click())}
        {item("panel", t("format.embed", "Insert embed"), () => showLink("embed", insertTrigger.current!))}
        {openBlockMenu && item("dots", t("format.allBlocks", "All blocks…"), openBlockMenu)}
      </div>}
      {menu === "more" && inMore.size > 0 && <div className="format-menu" role="menu" aria-label={t("format.more", "More")}>
        {tools.filter(({ id }) => inMore.has(id)).map(({ id, icon, label, run, pressed, disabled }) => <button key={id} type="button" className="secondary"
          role={pressed === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={pressed} disabled={disabled} onMouseDown={keepSelection}
          onClick={() => { setMenu(null); run(moreTrigger.current!); }}><Icon name={icon} /><span>{label}</span></button>)}
      </div>}
    </div>
    {dialog && <form className="format-link" aria-labelledby={labelId}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeLink(); } }}
      onSubmit={(event) => {
        event.preventDefault();
        const url = address.trim();
        if (!url) return;
        applyLink(dialog === "link" ? webAddress(url) : url, dialog === "embed", dialog === "link" ? name : undefined);
        setDialog(null);
      }}>
      <label id={labelId}>{dialog === "embed" ? t("format.embedPath", "Vault path") : t("format.linkUrl", "Link address")}
        <input autoFocus value={address} onChange={(event) => setAddress(event.currentTarget.value)} />
      </label>
      {dialog === "link" && !fixedName && <label>{t("format.linkName", "Name")}
        <input value={name} placeholder={t("format.linkNameHint", "The address itself")} onChange={(event) => setName(event.currentTarget.value)} />
      </label>}
      {dialog === "embed" && paths && paths.length > 0 && <div className="format-link-paths" role="listbox" aria-label={t("format.embedSuggestions", "Notes to embed")}>
        {paths.filter((path) => /\.(md|canvas|excalidraw|base|png|jpe?g|gif|webp|svg|pdf)$/i.test(path))
          .filter((path) => path.toLowerCase().includes(address.trim().toLowerCase())).slice(0, 8)
          .map((path) => <button key={path} type="button" role="option" aria-selected={path === address}
            onMouseDown={keepSelection} onClick={() => setAddress(path)}>{path}</button>)}
      </div>}
      <div className="actions">
        <button type="submit">{t("format.insert", "Insert")}</button>
        <button type="button" className="secondary" onClick={closeLink}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>}
  </div>;
}
