import { useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useApart } from "./file-icon";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { typedLink, withLink } from "./link-typing.ts";
import { shownName, shownPath } from "./note-names.ts";
import { usePaths } from "./use-paths.ts";
import { noteLink } from "./vault-paths.ts";

/** The notes that fit a link being typed in a text field, and the keys that go through them. */
export function useLinkOffers(host: NoteHost | undefined, field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>, text: string, onText: (text: string) => void) {
  const [caret, setCaret] = useState<number | null>(null);
  const [row, setRow] = useState(0);
  const typed = host && caret !== null && caret <= text.length ? typedLink(text, caret) : null;
  const query = typed?.query.trim() ?? "";
  const paths = usePaths(host!, typed ? { endings: [".md"] } : null, query).paths ?? [];
  const apart = useApart(paths);
  const low = query.toLowerCase();
  const starts = (path: string) => Number(!shownName(path).toLowerCase().startsWith(low));
  const found = !typed ? [] : paths.filter((path) => shownName(path).toLowerCase().includes(low) || path.toLowerCase().includes(low))
    .sort((a, b) => starts(a) - starts(b) || shownName(a).localeCompare(shownName(b))).slice(0, 8);
  const fresh = !!typed && !!query && !found.some((path) => shownName(path).toLowerCase() === low);
  const count = found.length + Number(fresh);
  const at = Math.min(row, count - 1);
  const now = useRef({ text, caret });
  now.current = { text, caret };
  const put = (link: string) => {
    const next = withLink(now.current.text, now.current.caret ?? now.current.text.length, link);
    onText(next.text);
    setCaret(null);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(next.caret, next.caret); });
  };
  const pick = (index: number) => {
    const path = found[index];
    if (path) void noteLink(host!, path).then(put); else put(`[[${query}]]`);
  };
  return {
    /** Tells where the caret is, after what was typed. */
    typed: (element: HTMLInputElement | HTMLTextAreaElement) => { setCaret(element.selectionStart); setRow(0); },
    close: () => setCaret(null),
    /** Whether the key was for the notes offered. */
    key: (event: KeyboardEvent): boolean => {
      if (!count) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") setRow((at + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
      else if (event.key === "Enter" || event.key === "Tab") pick(at);
      else if (event.key === "Escape") setCaret(null);
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    list: count > 0 && <div className="bv-list link-offers" data-link-offers role="listbox" aria-label={t("objects.linkOffers", "Notes to link to")} onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>
      {found.map((path, index) => <button key={path} type="button" role="option" tabIndex={-1} aria-selected={index === at} className="bv-item" data-active={index === at || undefined} title={shownPath(path)} onClick={() => pick(index)}>
        <Icon name="link" /><span className="bv-item-label">{shownName(path)}</span>{apart(path) && <span className="bv-item-detail">{apart(path)}</span>}</button>)}
      {fresh && <button type="button" role="option" tabIndex={-1} aria-selected={at === found.length} className="bv-item" data-active={at === found.length || undefined} onClick={() => pick(found.length)}>
        <Icon name="plus" /><span className="bv-item-label">{t("objects.linkNamed", "Link to “{name}”", { name: query })}</span></button>}
    </div>,
  };
}
