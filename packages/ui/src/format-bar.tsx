import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import type { BlockKindTarget } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { SLASH_ITEMS } from "./slash-menu";

export type FormatMark = "strong" | "em" | "del" | "code";

const marks: { name: FormatMark; icon: IconName; label: string }[] = [
  { name: "strong", icon: "bold", label: t("format.bold", "Bold") },
  { name: "em", icon: "italic", label: t("format.italic", "Italic") },
  { name: "del", icon: "strike", label: t("format.strike", "Strikethrough") },
  { name: "code", icon: "code", label: t("format.inlineCode", "Inline code") },
];

const blocks: { kind: BlockKindTarget; label: string; icon: IconName }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text"), icon: "type" },
  { kind: { heading: 1 }, label: t("block.heading1", "Heading 1"), icon: "type" },
  { kind: { heading: 2 }, label: t("block.heading2", "Heading 2"), icon: "type" },
  { kind: { heading: 3 }, label: t("block.heading3", "Heading 3"), icon: "type" },
  { kind: "bulletList", label: t("block.bullets", "Bulleted list"), icon: "list" },
  { kind: "numberedList", label: t("block.numbers", "Numbered list"), icon: "list" },
  { kind: "task", label: t("block.task", "Task"), icon: "check" },
  { kind: "quote", label: t("block.quote", "Quote"), icon: "panel" },
];

const headings: BlockKindTarget[] = [1, 2, 3, 4, 5, 6].map((heading) => ({ heading }));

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
  if (typeof current === "object" && "heading" in current) {
    return t("block.headingN", "Heading {level}", { level: current.heading });
  }
  return blocks.find(({ kind }) => blockKey(kind) === blockKey(current))?.label ?? t("block.paragraph", "Text");
}

type Menu = "block" | "heading" | "more" | null;

export function FormatBar({ mark, transform, insertBlock, applyLink, attach, comment, clearMarks,
  undo, redo, canUndo, canRedo, openBlockMenu, current, active }: {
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
}) {
  const [dialog, setDialog] = useState<"link" | "embed" | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState(false);
  const labelId = useId();
  const file = useRef<HTMLInputElement>(null);
  const linkTrigger = useRef<HTMLButtonElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (!bar.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);

  const showLink = (mode: "link" | "embed", trigger: HTMLButtonElement) => {
    linkTrigger.current = trigger;
    setAddress("");
    setInvalid(false);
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
  const more = comment || clearMarks;
  return <div className="format-stack" contentEditable={false}>
    <div className="format-bar" role="toolbar" aria-label={t("format.toolbar", "Formatting")} ref={bar}>
      <div className="toolgroup">
        <button type="button" className="format-trigger" aria-haspopup="menu" aria-expanded={menu === "block"}
          title={t("format.blockStyle", "Block style")} onMouseDown={keepSelection}
          onClick={() => setMenu(menu === "block" ? null : "block")}>
          <Icon name="type" /><span>{blockLabel(current)}</span><Icon name="chevron" className="down-icon" />
        </button>
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        {marks.map(({ name, icon, label }) => <button key={name} type="button" className="icobtn" aria-label={label} title={label}
          aria-pressed={active?.includes(name) ?? false}
          onMouseDown={keepSelection} onClick={() => mark(name)}><Icon name={icon} /></button>)}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        <button type="button" className="icobtn format-trigger" aria-label={t("format.heading", "Heading")}
          title={t("format.heading", "Heading")} aria-haspopup="menu" aria-expanded={menu === "heading"}
          onMouseDown={keepSelection} onClick={() => setMenu(menu === "heading" ? null : "heading")}>
          <Icon name="type" /><Icon name="chevron" className="down-icon" />
        </button>
        <button type="button" className="icobtn" aria-label={t("block.bullets", "Bulleted list")}
          title={t("block.bullets", "Bulleted list")} onMouseDown={keepSelection}
          onClick={() => transform("bulletList")}><Icon name="list" /></button>
        <button type="button" className="icobtn" aria-label={t("block.task", "Task")}
          title={t("block.task", "Task")} onMouseDown={keepSelection}
          onClick={() => transform("task")}><Icon name="check" /></button>
        <button type="button" className="icobtn" aria-label={t("block.quote", "Quote")}
          title={t("block.quote", "Quote")} onMouseDown={keepSelection}
          onClick={() => transform("quote")}><Icon name="panel" /></button>
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        <button type="button" className="icobtn" aria-label={t("format.link", "Link")} title={t("format.link", "Link")}
          onMouseDown={keepSelection} onClick={(event) => showLink("link", event.currentTarget)}><Icon name="link" /></button>
        {table && <button type="button" className="icobtn" aria-label={t("format.table", "Insert table")} title={t("format.table", "Insert table")}
          onMouseDown={keepSelection} onClick={() => insertBlock(table.insert)}><Icon name="table" /></button>}
        <button type="button" className="icobtn" aria-label={t("format.embed", "Insert embed")} title={t("format.embed", "Insert embed")}
          onMouseDown={keepSelection} onClick={(event) => showLink("embed", event.currentTarget)}><Icon name="panel" /></button>
        {attach && <>
          <button type="button" className="icobtn" aria-label={t("format.attachment", "Insert image or file")}
            title={t("format.attachment", "Insert image or file")} onMouseDown={keepSelection} onClick={() => file.current?.click()}><Icon name="image" /></button>
          <input ref={file} type="file" multiple hidden onChange={(event) => {
            attach(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }} />
        </>}
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        <button type="button" className="icobtn" aria-label={t("format.undo", "Undo")} title={t("format.undo", "Undo")}
          disabled={!canUndo || !undo} onMouseDown={keepSelection} onClick={undo}><Icon name="undo" /></button>
        <button type="button" className="icobtn" aria-label={t("format.redo", "Redo")} title={t("format.redo", "Redo")}
          disabled={!canRedo || !redo} onMouseDown={keepSelection} onClick={redo}><Icon name="redo" /></button>
      </div>
      <span className="tool-divider" aria-hidden="true" />
      <div className="toolgroup">
        <button type="button" className="icobtn" aria-label={t("format.insertBlock", "Insert block")}
          title={t("format.insertBlock", "Insert block")} aria-haspopup="menu" disabled={!openBlockMenu}
          onMouseDown={keepSelection} onClick={() => openBlockMenu?.()}><Icon name="plus" /></button>
        {more && <button type="button" className="icobtn" aria-label={t("format.more", "More")} title={t("format.more", "More")}
          aria-haspopup="menu" aria-expanded={menu === "more"} onMouseDown={keepSelection}
          onClick={() => setMenu(menu === "more" ? null : "more")}><Icon name="dots" /></button>}
      </div>
      {menu === "block" && <div className="format-menu" role="menu" aria-label={t("format.blockStyle", "Block style")}>
        {blocks.map(({ kind, label, icon }) => <button key={label} type="button" role="menuitem" className="secondary"
          onMouseDown={keepSelection} onClick={() => choose(kind)}><Icon name={icon} /><span>{label}</span></button>)}
      </div>}
      {menu === "heading" && <div className="format-menu" role="menu" aria-label={t("format.heading", "Heading")}>
        {headings.map((kind) => {
          const level = (kind as { heading: number }).heading;
          return <button key={level} type="button" role="menuitem" className="secondary"
            onMouseDown={keepSelection} onClick={() => choose(kind)}>
            <span className={`heading-sample h${level}`}>H{level}</span>
            <span>{t("block.headingN", "Heading {level}", { level })}</span>
          </button>;
        })}
      </div>}
      {menu === "more" && <div className="format-menu" role="menu" aria-label={t("format.more", "More")}>
        {comment && <button type="button" role="menuitem" className="secondary" onMouseDown={keepSelection}
          onClick={() => { setMenu(null); comment(); }}><Icon name="comment" /><span>{t("comments.onSelection", "Comment on selection")}</span></button>}
        {clearMarks && <button type="button" role="menuitem" className="secondary" onMouseDown={keepSelection}
          onClick={() => { setMenu(null); clearMarks(); }}><Icon name="x" /><span>{t("format.clear", "Clear formatting")}</span></button>}
      </div>}
    </div>
    {dialog && <form className="format-link" aria-labelledby={labelId}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeLink(); } }}
      onSubmit={(event) => {
        event.preventDefault();
        const url = address.trim();
        if (!url || (dialog === "embed" && /[\[\]\r\n]/.test(url))) {
          setInvalid(true);
          return;
        }
        applyLink(url, dialog === "embed");
        setDialog(null);
      }}>
      <label id={labelId}>{dialog === "embed" ? t("format.embedPath", "Vault path") : t("format.linkUrl", "Link address")}
        <input autoFocus value={address} onChange={(event) => { setAddress(event.currentTarget.value); setInvalid(false); }} />
      </label>
      {invalid && <p role="alert">{t("format.invalidAddress", "Enter an address.")}</p>}
      <div className="actions">
        <button type="submit">{t("format.insert", "Insert")}</button>
        <button type="button" className="secondary" onClick={closeLink}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>}
  </div>;
}
