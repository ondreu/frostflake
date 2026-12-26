import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type RefObject } from "react";
import { columnName, type GridSuggestion } from "./grid";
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

export function downloadGrid(name: string, type: string, text: string | string[]) {
  const url = URL.createObjectURL(new Blob(typeof text === "string" ? [text] : text, { type }));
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

/** The bar above the cells: the active cell's address and its text, the same draft as in the cell. */
export function CellBar({ at, canWrite, formula, field, inputRef, open, onCommit, onFormula, onPopout }: {
  at: GridPosition; canWrite: boolean; formula?: boolean;
  field: ComponentPropsWithoutRef<"input">;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Its suggestions are shown. */
  open: boolean;
  onCommit: () => void;
  /** Opens the formula helper. */
  onFormula?: () => void;
  onPopout: () => void;
}) {
  const label = formula ? t("grid.formula", "Formula bar") : t("grid.contents", "Cell contents");
  return <form className="cell-bar" aria-label={label} onSubmit={(event) => { event.preventDefault(); onCommit(); }}>
    <output aria-label={t("grid.reference", "Cell reference")}>{gridAddress(at)}</output>
    <input ref={inputRef} aria-label={label} readOnly={!canWrite} autoComplete="off" spellCheck={false}
      placeholder={formula ? t("grid.formulaPlaceholder", "Type a value or =formula") : t("grid.valuePlaceholder", "Type a value")}
      aria-autocomplete="list" aria-expanded={open || undefined} {...field} />
    {onFormula && <button type="button" className="icobtn grid-formula-open"
      aria-label={t("grid.insertFormula", "Insert formula…")} title={t("grid.insertFormula", "Insert formula…")}
      onClick={onFormula}><Icon name="formula" /></button>}
    {canWrite && <button type="button" className="icobtn grid-popout-open"
      aria-label={t("grid.popoutOpen", "Open in pop-out editor")} title={t("grid.popoutOpen", "Open in pop-out editor")}
      onMouseDown={(event) => event.preventDefault()} onClick={onPopout}>
      <Icon name="table" />
    </button>}
  </form>;
}

/** Under the field being typed in: what could go here, or the arguments of the function around the caret. */
export function FieldHelp({ anchor, picker, hint, onPick }: {
  anchor: RefObject<HTMLElement | null>;
  picker: { items: GridSuggestion[]; index: number } | null;
  hint: { name: string; args: string[]; active: number } | null;
  onPick: (item: GridSuggestion) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const put = () => {
      const field = anchor.current?.getBoundingClientRect();
      const frame = box.current?.offsetParent?.getBoundingClientRect();
      const size = box.current?.getBoundingClientRect();
      if (!field || !frame || !size) return;
      // Above the field when the window, or the keyboard over it, ends first.
      const end = Math.min(frame.bottom, window.visualViewport?.height ?? window.innerHeight);
      const top = field.bottom + 4 + size.height > end && field.top - 4 - size.height > frame.top ? field.top - 4 - size.height : field.bottom + 4;
      const next = { left: Math.max(4, Math.min(field.left - frame.left, frame.width - size.width - 4)), top: top - frame.top };
      setPlace((current) => current?.left === next.left && current.top === next.top ? current : next);
    };
    put();
    window.addEventListener("scroll", put, true);
    window.addEventListener("resize", put);
    return () => { window.removeEventListener("scroll", put, true); window.removeEventListener("resize", put); };
  });
  useEffect(() => { box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [picker?.index]);
  if (!picker && !hint) return null;
  return <div ref={box} className="grid-field-help" style={place ?? { left: 0, top: 0, visibility: "hidden" }}
    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.preventDefault()}>
    {hint && <p className="grid-function-hint" role="note">{hint.name}({hint.args.map((name, index) => <Fragment key={index}>
      {index > 0 && ", "}{index === hint.active ? <b>{name}</b> : name}</Fragment>)})</p>}
    {picker && <div className="grid-suggest" role="listbox" aria-label={t("grid.suggestions", "Suggestions")}>
      {picker.items.map((item, index) => <div key={`${item.label}:${item.from}:${index}`} role="option"
        aria-selected={index === picker.index} className={`grid-suggest-item${index === picker.index ? " is-selected" : ""}`}
        onClick={() => onPick(item)}>
        <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
      </div>)}
    </div>}
  </div>;
}
