import { useEffect, useImperativeHandle, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type Ref, type RefObject } from "react";
import { acceptSuggestion, columnName, type GridSuggestion } from "./grid";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";

export type GridPosition = { row: number; column: number };

export function gridAddress(at: GridPosition): string {
  return `${columnName(at.column)}${at.row + 1}`;
}

export function closeMenu(control: HTMLElement) {
  const menu = control.closest<HTMLDetailsElement>(".workbook-menu");
  if (!menu) return;
  menu.open = false;
  menu.querySelector("summary")?.focus();
}

export function GridMenuItem({ icon, children, ...props }: ComponentPropsWithoutRef<"button"> & { icon: IconName }) {
  return <button type="button" {...props}><Icon name={icon} /><span>{children}</span></button>;
}

export function GridMenu({ label, icon, wideOnly, alignEnd, menuRef, children }: {
  label: string;
  icon: IconName;
  wideOnly?: boolean;
  alignEnd?: boolean;
  menuRef?: RefObject<HTMLDetailsElement | null>;
  children: ReactNode;
}) {
  const localRef = useRef<HTMLDetailsElement>(null);
  const ref = menuRef ?? localRef;
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      const menu = ref.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [ref]);
  return <details ref={ref} className={`grid-actions workbook-menu${wideOnly ? " grid-wide-only" : ""}${alignEnd ? " grid-menu-end" : ""}`}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(event.currentTarget);
    }}>
    <summary className="icobtn grid-labelled-tool" aria-label={label} title={label}>
      <Icon name={icon} /><span>{label}</span><Icon name="chevron" className="grid-menu-caret" />
    </summary>
    <div className="grid-action-menu">{children}</div>
  </details>;
}

export function csvText(rows: string[][]): string {
  return rows.map((row) => row.map((field) => /[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field).join(",")).join("\r\n") + "\r\n";
}

export function downloadGrid(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  // Firefox needs the anchor in the document before a programmatic click.
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadBytes(name: string, bytes: Uint8Array, type: string) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const url = URL.createObjectURL(new Blob([buffer], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type CellBarHandle = { commit: () => void };

export function CellBar({ at, value, canWrite, formula, onCommit, onDraftChange, onFill, initialDraft, initialCaret, suggest, onPopout, onNavigate, handle }: {
  at: GridPosition; value: string; canWrite: boolean; formula?: boolean;
  onCommit: (value: string) => void;
  onDraftChange?: (value: string) => void;
  onFill?: (value: string) => void;
  initialDraft?: string;
  initialCaret?: number;
  suggest?: (value: string, caret: number, forced: boolean) => GridSuggestion[];
  onPopout?: () => void;
  onNavigate?: (key: "Enter" | "Tab", shift: boolean) => boolean;
  handle?: Ref<CellBarHandle>;
}) {
  const [draft, setDraft] = useState<string | null>(initialDraft ?? null);
  const pending = useRef<string | null>(initialCaret === undefined ? initialDraft ?? null : null);
  const [picker, setPicker] = useState<{ items: GridSuggestion[]; index: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = formula ? t("grid.formula", "Formula bar") : t("grid.contents", "Cell contents");
  function setValue(next: string | null) {
    pending.current = next;
    setDraft(next);
    onDraftChange?.(next ?? "");
  }
  function refresh(forced = false) {
    const field = input.current;
    if (!field || !suggest || !canWrite) { setPicker(null); return; }
    const items = suggest(field.value, field.selectionStart ?? field.value.length, forced);
    setPicker(items.length ? { items, index: 0 } : null);
  }
  useEffect(() => {
    if (initialCaret !== undefined) input.current?.setSelectionRange(initialCaret, initialCaret);
    if (initialDraft !== undefined) refresh();
    // The initial draft is set when typing starts in a selected cell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDraft, initialCaret]);
  function commit() {
    const changed = pending.current;
    pending.current = null;
    setPicker(null);
    if (changed !== null && changed !== value && canWrite) onCommit(changed);
    setDraft(null);
  }
  useImperativeHandle(handle, () => ({ commit }));
  function pick(item: GridSuggestion) {
    const field = input.current;
    const current = draft ?? value;
    const next = acceptSuggestion(current, item);
    setPicker(null);
    if (item.commits) {
      setValue(next);
      commit();
      return;
    }
    setValue(next);
    const caret = item.from + item.insert.length;
    requestAnimationFrame(() => {
      if (!field) return;
      field.focus();
      field.setSelectionRange(caret, caret);
    });
  }
  return <div className="cell-bar-wrap">
    <form className="cell-bar" aria-label={label} onSubmit={(event) => {
      event.preventDefault();
      commit();
    }}>
      <output aria-label={t("grid.reference", "Cell reference")}>{gridAddress(at)}</output>
      <input ref={input} aria-label={label} value={draft ?? value} readOnly={!canWrite} autoFocus={initialDraft !== undefined}
        placeholder={formula ? t("grid.formulaPlaceholder", "Type a value or =formula") : t("grid.valuePlaceholder", "Type a value")}
        aria-autocomplete={suggest ? "list" : undefined} aria-expanded={picker ? true : undefined}
        onChange={(event) => {
          setValue(event.currentTarget.value);
          refresh();
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && event.altKey && suggest && canWrite) {
            event.preventDefault();
            event.stopPropagation();
            refresh(true);
            return;
          }
          if (picker) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setPicker({ ...picker, index: (picker.index + step + picker.items.length) % picker.items.length });
              return;
            }
            if ((event.key === "Enter" || event.key === "Tab") && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              event.stopPropagation();
              const item = picker.items[picker.index];
              if (item) pick(item);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setPicker(null);
              return;
            }
          }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && canWrite && onFill) {
            event.preventDefault();
            event.stopPropagation();
            onFill(draft ?? value);
            setValue(null);
            setPicker(null);
            return;
          }
          if (onNavigate && canWrite && (event.key === "Enter" || event.key === "Tab") && !event.nativeEvent.isComposing) {
            commit();
            const moved = onNavigate(event.key, event.shiftKey);
            if (moved) { event.preventDefault(); event.stopPropagation(); }
            return;
          }
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          setValue(null);
          setPicker(null);
        }} />
      {canWrite && onPopout && <button type="button" className="icobtn grid-popout-open"
        aria-label={t("grid.popoutOpen", "Open in pop-out editor")} title={t("grid.popoutOpen", "Open in pop-out editor")}
        onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.preventDefault(); onPopout(); }}>
        <Icon name="table" />
      </button>}
    </form>
    {picker && <div className="grid-suggest" role="listbox" aria-label={t("grid.suggestions", "Suggestions")}>
      {picker.items.map((item, index) => <div key={`${item.label}:${item.from}:${index}`} role="option"
        aria-selected={index === picker.index} className={`grid-suggest-item${index === picker.index ? " is-selected" : ""}`}
        onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); pick(item); }}>
        <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
      </div>)}
    </div>}
  </div>;
}
