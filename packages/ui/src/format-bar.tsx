import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import type { BlockKindTarget } from "./host";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { anchorFloating } from "./menu-anchor";
import { SLASH_ITEMS } from "./slash-menu";
import { safeHref } from "./units";

export type FormatMark = "strong" | "em" | "del" | "code";

const marks: { name: FormatMark; icon: IconName; label: string }[] = [
  { name: "strong", icon: "bold", label: t("format.bold", "Bold") },
  { name: "em", icon: "italic", label: t("format.italic", "Italic") },
  { name: "del", icon: "strike", label: t("format.strike", "Strikethrough") },
  { name: "code", icon: "code", label: t("format.inlineCode", "Inline code") },
];

const paragraphs: { kind: BlockKindTarget; label: string }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text") },
  { kind: { heading: 1 }, label: t("block.heading1", "Heading 1") },
  { kind: { heading: 2 }, label: t("block.heading2", "Heading 2") },
  { kind: { heading: 3 }, label: t("block.heading3", "Heading 3") },
  { kind: "bulletList", label: t("block.bullets", "Bulleted list") },
  { kind: "numberedList", label: t("block.numbers", "Numbered list") },
  { kind: "task", label: t("block.task", "Task") },
  { kind: "quote", label: t("block.quote", "Quote") },
];

/** Keeps the rich editor's selection when a mouse user activates a tool. */
function keepSelection(event: MouseEvent<HTMLButtonElement>) {
  if (event.button === 0) event.preventDefault();
}

export function FormatBar({ mark, transform, insertBlock, applyLink, attach, comment }: {
  mark: (name: FormatMark) => void;
  transform: (target: BlockKindTarget) => void;
  insertBlock: (source: string) => void;
  applyLink: (url: string, embed: boolean) => void;
  attach?: (files: File[]) => void;
  comment?: () => void;
}) {
  const [dialog, setDialog] = useState<"link" | "embed" | null>(null);
  const [address, setAddress] = useState("");
  const [invalid, setInvalid] = useState(false);
  const labelId = useId();
  const file = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const linkTrigger = useRef<HTMLButtonElement | null>(null);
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
  const table = SLASH_ITEMS.find(({ id }) => id === "table");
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
    <div className="format-bar" role="group" aria-label={t("format.toolbar", "Formatting")} ref={bar}>
      <select aria-label={t("format.blockStyle", "Block style")} value="" onChange={(event) => {
        const block = paragraphs[Number(event.currentTarget.value)];
        if (block) transform(block.kind);
      }}>
        <option value="" disabled>{t("format.blockStyle", "Block style")}</option>
        {paragraphs.map(({ label }, index) => <option key={label} value={index}>{label}</option>)}
      </select>
      {marks.map(({ name, icon, label }) => <button key={name} type="button" className="icobtn" aria-label={label} title={label}
        onMouseDown={keepSelection} onClick={() => mark(name)}><Icon name={icon} /></button>)}
      <button type="button" className="icobtn" aria-label={t("format.link", "Link")} title={t("format.link", "Link")}
        onMouseDown={keepSelection} onClick={(event) => showLink("link", event.currentTarget)}><Icon name="link" /></button>
      {table && <button type="button" className="icobtn" aria-label={t("format.table", "Insert table")} title={t("format.table", "Insert table")}
        onMouseDown={keepSelection} onClick={() => insertBlock(table.insert)}><Icon name="table" /></button>}
      {attach && <>
        <button type="button" className="icobtn" aria-label={t("format.attachment", "Insert image or file")}
          title={t("format.attachment", "Insert image or file")} onMouseDown={keepSelection} onClick={() => file.current?.click()}><Icon name="image" /></button>
        <input ref={file} type="file" multiple hidden onChange={(event) => {
          attach(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }} />
      </>}
      <button type="button" className="icobtn" aria-label={t("format.embed", "Insert embed")} title={t("format.embed", "Insert embed")}
        onMouseDown={keepSelection} onClick={(event) => showLink("embed", event.currentTarget)}><Icon name="panel" /></button>
      {comment && <button type="button" className="icobtn" aria-label={t("comments.onSelection", "Comment on selection")}
        title={t("comments.onSelection", "Comment on selection")} onMouseDown={keepSelection} onClick={comment}><Icon name="comment" /></button>}
    </div>
    {dialog && <form className="format-link" aria-labelledby={labelId}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeLink(); } }}
      onSubmit={(event) => {
        event.preventDefault();
        const url = address.trim();
        if (!url || (dialog === "link" ? !safeHref(url) || /[\s()]/.test(url) : /[\[\]\r\n]/.test(url))) {
          setInvalid(true);
          return;
        }
        applyLink(url, dialog === "embed");
        setDialog(null);
      }}>
      <label id={labelId}>{dialog === "embed" ? t("format.embedPath", "Vault path") : t("format.linkUrl", "Link address")}
        <input autoFocus value={address} required onChange={(event) => { setAddress(event.currentTarget.value); setInvalid(false); }} />
      </label>
      {invalid && <p role="alert">{t("format.invalidAddress", "Enter a valid address.")}</p>}
      <div className="actions">
        <button type="submit">{t("format.insert", "Insert")}</button>
        <button type="button" className="secondary" onClick={closeLink}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>}
  </div>;
}
