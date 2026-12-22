import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import type { BlockKindTarget } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { anchorFloating } from "./menu-anchor";
import { SLASH_ITEMS } from "./slash-menu";

export type FormatMark = "strong" | "em" | "del" | "code";

const marks: { name: FormatMark; icon: IconName; label: string }[] = [
  { name: "strong", icon: "bold", label: t("format.bold", "Bold") },
  { name: "em", icon: "italic", label: t("format.italic", "Italic") },
  { name: "del", icon: "strike", label: t("format.strike", "Strikethrough") },
  { name: "code", icon: "code", label: t("format.inlineCode", "Inline code") },
];

/** The two marks every note uses stay in the bar; the others are one press further. */
const nearMarks = marks.slice(0, 2);
const moreMarks = marks.slice(2);

const blocks: { kind: BlockKindTarget; label: string; icon: IconName }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text"), icon: "type" },
  ...[1, 2, 3, 4, 5, 6].map((heading) => ({ kind: { heading }, label: t("block.headingN", "Heading {level}", { level: heading }), icon: "type" as const })),
  { kind: "bulletList", label: t("block.bullets", "Bulleted list"), icon: "list" },
  { kind: "numberedList", label: t("block.numbers", "Numbered list"), icon: "list" },
  { kind: "task", label: t("block.task", "Task"), icon: "check" },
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

type Menu = "block" | "insert" | "more" | null;

export function FormatBar({ mark, transform, insertBlock, applyLink, attach, comment, clearMarks,
  undo, redo, canUndo, canRedo, openBlockMenu, current, active, suggest }: {
  mark: (name: FormatMark) => void;
  transform: (target: BlockKindTarget) => void;
  insertBlock: (source: string) => void;
  applyLink: (url: string, embed: boolean) => void;
  attach?: (files: File[]) => void;
  comment?: () => void;
  clearMarks?: () => void;
  undo?: () => void;
  redo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  openBlockMenu?: () => void;
  current?: BlockKindTarget | null;
  active?: FormatMark[];
  /** Vault paths for the embed picker; absent hides the suggestions. */
  suggest?: () => Promise<string[]>;
}) {
  const [dialog, setDialog] = useState<"link" | "embed" | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [address, setAddress] = useState("");
  const [paths, setPaths] = useState<string[] | null>(null);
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

  useEffect(() => {
    if (dialog !== "embed" || !suggest) return;
    let live = true;
    void suggest().then((next) => { if (live) setPaths(next); }, () => { if (live) setPaths([]); });
    return () => { live = false; };
  }, [dialog, suggest]);

  const showLink = (mode: "link" | "embed", trigger: HTMLButtonElement) => {
    linkTrigger.current = trigger;
    setAddress("");
    setDialog(mode);
  };
  function closeLink() {
    setDialog(null);
    requestAnimationFrame(() => linkTrigger.current?.focus());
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
  const item = (icon: IconName, label: string, run: () => void, pressed?: boolean) => <button key={label} type="button"
    role={pressed === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={pressed} className="secondary"
    onMouseDown={keepSelection} onClick={() => { setMenu(null); run(); }}><Icon name={icon} /><span>{label}</span></button>;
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
      {nearMarks.map(({ name, icon, label }) => <button key={name} type="button" className="icobtn" aria-label={label} title={label}
        aria-pressed={active?.includes(name) ?? false}
        onMouseDown={keepSelection} onClick={() => mark(name)}><Icon name={icon} /></button>)}
      <button type="button" className="icobtn" aria-label={t("format.link", "Link")} title={t("format.link", "Link")}
        onMouseDown={keepSelection} onClick={(event) => showLink("link", event.currentTarget)}><Icon name="link" /></button>
      <button {...opens("more")} className="icobtn" aria-label={t("format.more", "More")} title={t("format.more", "More")}
        data-on={moreMarks.some(({ name }) => active?.includes(name)) ? "" : undefined}><Icon name="dots" /></button>
      <button {...opens("insert")} ref={insertTrigger} className="icobtn" aria-label={t("format.insert", "Insert")} title={t("format.insert", "Insert")}><Icon name="plus" /></button>
      <span className="format-history">
        <button type="button" className="icobtn" aria-label={t("format.undo", "Undo")} title={t("format.undo", "Undo")}
          disabled={!canUndo || !undo} onMouseDown={keepSelection} onClick={undo}><Icon name="undo" /></button>
        <button type="button" className="icobtn" aria-label={t("format.redo", "Redo")} title={t("format.redo", "Redo")}
          disabled={!canRedo || !redo} onMouseDown={keepSelection} onClick={redo}><Icon name="redo" /></button>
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
      {menu === "more" && <div className="format-menu" role="menu" aria-label={t("format.more", "More")}>
        {moreMarks.map(({ name, icon, label }) => item(icon, label, () => mark(name), active?.includes(name) ?? false))}
        {clearMarks && item("x", t("format.clear", "Clear formatting"), clearMarks)}
        {comment && item("comment", t("comments.onSelection", "Comment on selection"), comment)}
      </div>}
    </div>
    {dialog && <form className="format-link" aria-labelledby={labelId}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeLink(); } }}
      onSubmit={(event) => {
        event.preventDefault();
        const url = address.trim();
        if (!url) return;
        applyLink(url, dialog === "embed");
        setDialog(null);
      }}>
      <label id={labelId}>{dialog === "embed" ? t("format.embedPath", "Vault path") : t("format.linkUrl", "Link address")}
        <input autoFocus value={address} onChange={(event) => setAddress(event.currentTarget.value)} />
      </label>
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
