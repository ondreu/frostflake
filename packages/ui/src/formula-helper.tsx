import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { addMore, chooseFunction, goTo, helperFormula, repeats, searchFunctions, typeValue, type HelperState, type Slot } from "./formula-args";
import { FORMULA_ERRORS } from "./formula-functions";
import { argumentHint } from "./formula-hints";
import { gridAddress, type GridPosition } from "./grid-controls";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import "./formula-helper.css";

type Result = { formula: string; value?: string; error?: string };
const fine = () => window.matchMedia("(pointer: fine)").matches;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the formula comes to, a moment after it last changed. */
function useResult(formula: string | null, at: GridPosition, preview: (at: GridPosition, formula: string) => Promise<string>): Result | null {
  const [result, setResult] = useState<Result | null>(null);
  const work = useRef(preview);
  work.current = preview;
  const { row, column } = at;
  useEffect(() => {
    if (formula === null) return;
    let live = true;
    const timer = window.setTimeout(() => {
      work.current({ row, column }, formula).then((value) => { if (live) setResult({ formula, value }); },
        (error: unknown) => { if (live) setResult({ formula, error: errorMessage(error) }); });
    }, 120);
    return () => { live = false; window.clearTimeout(timer); };
  }, [formula, row, column]);
  return formula !== null && result ? result : null;
}

/**
 * Writes a formula with the user: first a function, then its arguments one after another. It stands beside the cells,
 * never over them, because a click on them fills in the open box.
 */
export default function FormulaHelper({ state, field, holds, onChange, onInsert, onClose, preview }: {
  state: HelperState;
  /** The open box, for the grid to put the caret in. */
  field: RefObject<HTMLInputElement | null>;
  /** What the cell holds now. */
  holds: string;
  onChange: (next: HelperState) => void;
  onInsert: (formula: string) => void;
  onClose: () => void;
  preview: (at: GridPosition, formula: string) => Promise<string>;
}) {
  const panel = useRef<HTMLElement>(null);
  const { fn, at } = state;
  const made = helperFormula(state);
  const ready = made !== null && !made.missing.length;
  const result = useResult(ready ? made.formula : null, at, preview);
  const title = t("formula.insertInto", "Insert formula into {cell}", { cell: gridAddress(at) });
  const name = fn?.name;
  const bare = fn !== null && !fn.args.length;
  // Nothing to fill in: Enter inserts it, and Escape still finds the helper.
  useEffect(() => { if (bare) panel.current?.querySelector<HTMLElement>("button.primary")?.focus({ preventScroll: true }); }, [bare]);

  return <section ref={panel} className="formula-helper" aria-label={title} data-step={fn ? "arguments" : "function"}
    onKeyDown={(event) => {
      // The grid's and the dialog's own keys are for the cells.
      event.stopPropagation();
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    }}>
    <header className="formula-head">
      {fn && <button type="button" className="icobtn" aria-label={t("formula.otherFunction", "Choose another function")}
        title={t("formula.otherFunction", "Choose another function")} onClick={() => onChange(chooseFunction(state, null))}><Icon name="arrowLeft" /></button>}
      <h2>{title}</h2>
      <button type="button" className="icobtn" aria-label={t("common.close", "Close")} title={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
    </header>
    {at.row === 0 ? <p className="formula-note" role="status">{t("formula.headerRow", "Row 1 holds the names of the columns. Choose a cell below it.")}</p>
      : !fn ? <FunctionList onChoose={(next) => onChange(chooseFunction(state, next))} />
      : <>
        <div className="formula-body">
          <p className="formula-about"><b>{name}</b> {fn.about}</p>
          {made!.slots.length ? <Arguments key={name} state={state} slots={made!.slots} field={field} ready={ready} onChange={onChange}
            onInsert={() => onInsert(made!.formula)} />
            : <p className="formula-note">{t("formula.noArguments", "It needs nothing more.")}</p>}
        </div>
        <footer className="formula-foot">
          <code className="formula-text" aria-label={t("formula.formula", "Formula")}>{made!.formula}</code>
          <Outcome result={result} missing={made!.missing.map((index) => label(made!.slots[index]))} />
          {holds.trim() && <p className="formula-note">{t("formula.replaces", "{cell} holds “{value}”. The formula takes its place.",
            { cell: gridAddress(at), value: holds.length > 40 ? `${holds.slice(0, 40)}…` : holds })}</p>}
          <Steps state={state} slots={made!.slots} ready={ready} onChange={onChange} onInsert={() => onInsert(made!.formula)} />
        </footer>
      </>}
  </section>;
}

function label({ id, number }: Slot): string {
  const name = capital(t(`formula.arg.${id}`, id));
  return number ? `${name} ${number}` : name;
}

function FunctionList({ onChoose }: { onChoose: (fn: HelperState["fn"]) => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const found = searchFunctions(query);
  // On a phone the keyboard would take the room of the list.
  useEffect(() => { if (fine()) search.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [at, query]);
  function key(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt(Math.max(0, Math.min(found.length - 1, at + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (found[at]) onChoose(found[at]);
    }
  }
  return <>
    <input ref={search} type="search" className="formula-search" value={query} autoComplete="off" autoCapitalize="off" spellCheck={false}
      role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={found[at] && `${id}-${found[at].name}`}
      aria-label={t("formula.search", "Search functions")} placeholder={t("formula.searchHint", "What should it do? Try total or date")}
      onChange={(event) => { setQuery(event.currentTarget.value); setAt(0); }} onKeyDown={key} />
    <div ref={list} id={id} className="formula-list" role="listbox" aria-label={t("formula.functions", "Functions")}>
      {found.map((fn, index) => <div key={fn.name} id={`${id}-${fn.name}`} role="option" aria-selected={index === at} className="formula-function"
        onMouseDown={(event) => event.preventDefault()} onClick={() => onChoose(fn)}>
        <b>{fn.name}</b><span>{fn.about}</span>
      </div>)}
    </div>
    {!found.length && <p className="formula-note" role="status">{t("formula.noneFound", "No function found. Try another word.")}</p>}
  </>;
}

function Arguments({ state, slots, field, ready, onChange, onInsert }: {
  state: HelperState; slots: Slot[]; field: RefObject<HTMLInputElement | null>; ready: boolean;
  onChange: (next: HelperState) => void; onInsert: () => void;
}) {
  const id = useId();
  const { active, caret, values } = state;
  const box = useRef<HTMLDivElement>(null);
  // The caret goes along with a box that was opened and with a reference that was picked.
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const inside = box.current?.contains(document.activeElement);
    if (document.activeElement !== input && (inside || fine())) input.focus({ preventScroll: true });
    if (document.activeElement === input && input.selectionStart !== caret) input.setSelectionRange(caret, caret);
    input.scrollIntoView({ block: "nearest" });
    // Not while the user types: the caret is where they put it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, state.picked]);
  const fn = state.fn!;
  return <div ref={box} className="formula-args">
    {slots.map((slot, index) => {
      const open = index === active;
      return <div key={index} className="formula-arg" data-active={open ? "" : undefined}>
        <label htmlFor={`${id}-${index}`}>{label(slot)}
          {slot.optional && <small>{t("formula.optional", "optional")}</small>}</label>
        <input id={`${id}-${index}`} ref={open ? field : undefined} value={values[index] ?? ""} autoComplete="off" autoCapitalize="off" spellCheck={false}
          aria-describedby={open ? `${id}-hint` : undefined}
          placeholder={open ? t("formula.pick", "Choose cells or type") : undefined}
          onFocus={() => { if (!open) onChange(goTo(state, index)); }}
          onChange={(event) => onChange(typeValue(state, index, event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length))}
          onSelect={(event) => {
            const at = event.currentTarget.selectionStart ?? 0;
            if (open && at !== caret) onChange({ ...state, caret: at });
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if ((event.ctrlKey || event.metaKey || index === slots.length - 1) && ready) onInsert();
            else if (index < slots.length - 1) onChange(goTo(state, index + 1));
          }} />
        {open && <p id={`${id}-hint`} className="formula-hint">{argumentHint(fn.name, slot.id)}</p>}
      </div>;
    })}
    {repeats(fn) && <button type="button" className="ghost formula-more" onClick={() => onChange(addMore(state))}><Icon name="plus" />
      {t("formula.addMore", "Add another")}</button>}
  </div>;
}

/** The result as it will stand in the cell, or what is still in its way. */
function Outcome({ result, missing }: { result: Result | null; missing: string[] }) {
  const why = result?.value ? FORMULA_ERRORS[result.value] : undefined;
  return <p className="formula-result" role="status" data-error={result?.error || why ? "" : undefined}>
    {missing.length ? t("formula.missing", "Still to fill in: {names}", { names: missing.join(", ") })
      : !result ? t("formula.working", "Working it out…")
      : result.error ? result.error
      : <><span>{t("formula.result", "Result")}</span> <output>{result.value || t("formula.empty", "empty")}</output>
        {why && <small>{capital(t(`formula.error.${result.value}`, why))}.</small>}</>}
  </p>;
}

function Steps({ state, slots, ready, onChange, onInsert }: {
  state: HelperState; slots: Slot[]; ready: boolean; onChange: (next: HelperState) => void; onInsert: () => void;
}) {
  const { active } = state;
  const more = active < slots.length - 1;
  return <div className="formula-steps">
    {slots.length > 1 && <span className="formula-count">{t("formula.step", "{step} of {steps}", { step: active + 1, steps: slots.length })}</span>}
    {slots.length > 1 && <button type="button" className="ghost" disabled={active === 0} onClick={() => onChange(goTo(state, active - 1))}>{t("formula.back", "Back")}</button>}
    {more && <button type="button" className={ready ? "secondary" : "primary"} onClick={() => onChange(goTo(state, active + 1))}>{t("formula.next", "Next")}</button>}
    {(ready || !more) && <button type="button" className="primary" disabled={!ready} onClick={onInsert}>{t("formula.insert", "Insert")}</button>}
  </div>;
}
