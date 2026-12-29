import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { boxOf, Popover } from "./base-popover";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import {
  VARIABLES, exampleOf, piecesOf, tokensFor, variableLabel, variableOf, variablesFor, type Sample, type VariablePlace,
} from "./template-variables.ts";
import "./variable-field.css";

// Template variables for people: a coloured chip with a plain name, a list to
// pick from with an example of each, and a field that mixes both with text.
// The files keep `{{name}}`; nobody has to read or write it.

/** A text with its variables as chips, only to look at. */
export function VariableText({ text }: { text: string }): ReactNode {
  return <span>{piecesOf(text).map((piece, index) => "token" in piece
    ? <span key={index} className="var-chip">{variableLabel(piece.name, piece.format)}</span> : <span key={index}>{piece.text}</span>)}</span>;
}

/** Every variable of a place, each with what it gives now. */
export function VariablePicker({ at, place, sample, onPick, onClose }: {
  at?: Box; place: VariablePlace; sample: Sample; onPick: (token: string) => void; onClose: () => void;
}) {
  const phone = useIsMobile();
  const title = t("variables.insert", "Insert a variable");
  return <Popover label={title} title={title} anchor={at} sheet={phone} onClose={onClose}>
    <VariableRows place={place} sample={sample} onPick={onPick} />
  </Popover>;
}

export function VariableRows({ place, sample, onPick, value }: { place: VariablePlace; sample: Sample; onPick: (token: string) => void; value?: string }) {
  return <div className="bv-list var-list" role="group" aria-label={t("variables.all", "Variables")} onKeyDown={arrowKeys}>
    {variablesFor(place).map((variable, index) => {
      const token = tokensFor(variable, place)[0];
      return <button key={variable.id} type="button" className="bv-item" data-variable={variable.id} data-autofocus={index === 0 && !value || undefined} aria-pressed={value === undefined ? undefined : value === token} onClick={() => onPick(token)}>
        <Icon name={iconFor(variable.icon)} /><span className="bv-item-label"><span className="var-chip">{variable.label}</span></span><small>{exampleOf(token, sample)}</small></button>;
    })}
  </div>;
}

function arrowKeys(event: React.KeyboardEvent<HTMLElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const rows = Array.from(event.currentTarget.querySelectorAll("button"));
  rows[(rows.indexOf(document.activeElement as HTMLButtonElement) + step + rows.length) % rows.length]?.focus();
}

/** What a click on a chip opens: the other ways to write it, and the way out. */
export function VariableMenu({ at, token, place, sample, onChange, onRemove, onClose }: {
  at?: Box; token: string; place: VariablePlace; sample: Sample; onChange: (token: string) => void; onRemove: () => void; onClose: () => void;
}) {
  const phone = useIsMobile();
  const [piece] = piecesOf(token);
  if (!piece || !("token" in piece)) return null;
  const variable = VARIABLES.find(({ id }) => id === variableOf(piece.name, piece.format));
  const own = token.replace(/^\{\{\s*|\s*\}\}$/g, (edge) => edge.trim());
  const ways = variable && !/\|/.test(token) ? tokensFor(variable, place) : [];
  const rows = ways.includes(own) || !ways.length ? ways : [own, ...ways];
  const label = variableLabel(piece.name, piece.format);
  return <Popover label={label} title={label} anchor={at} sheet={phone} onClose={onClose}>
    {rows.length > 1 && <div className="bv-list var-list" role="group" aria-label={t("variables.format", "How it is written")} onKeyDown={arrowKeys}>
      {rows.map((way) => <button key={way} type="button" className="bv-item" data-format={way} aria-pressed={way === own} data-autofocus={way === own || undefined} onClick={() => onChange(way)}>
        <span className="bv-item-label">{exampleOf(way, sample)}</span>{way === own && <Icon name="check" className="bv-item-check" />}</button>)}
    </div>}
    {rows.length < 2 && <p className="bv-faint">{variable ? variable.id === "cursor" ? t("variables.cursorHint", "The cursor waits here in the new note.") : t("variables.gives", "For example: {example}", { example: exampleOf(own, sample) })
      : t("variables.property", "What the property {name} says.", { name: label })}</p>}
    <button type="button" className="bv-item var-remove" data-variable-remove onClick={onRemove}><Icon name="trash" /><span className="bv-item-label">{t("common.remove", "Remove")}</span></button>
  </Popover>;
}

/** Text and variables always take turns: a place to type stands before, between and after the chips. */
function parts(value: string): string[] {
  const all: string[] = [""];
  for (const piece of piecesOf(value)) {
    if ("token" in piece) all.push(piece.token, "");
    else all[all.length - 1] += piece.text;
  }
  return all;
}

/** A line of text whose variables are chips, with the button that adds one. */
export function VariableField({ label, value, place, sample, disabled, autoFocus, onChange, onEnter, onBlur }: {
  label: string; value: string; place: VariablePlace; sample: Sample; disabled?: boolean; autoFocus?: boolean;
  onChange: (value: string) => void; onEnter?: () => void;
  /** The focus left the field and its menus. */
  onBlur?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** Where the caret was last: the part, and the place in it. */
  const caret = useRef<{ part: number; at: number } | null>(null);
  const next = useRef<{ part: number; at: number } | null>(null);
  const [picking, setPicking] = useState<Box | null>(null);
  const [chip, setChip] = useState<{ part: number; at: Box } | null>(null);
  const all = parts(value);
  const input = (part: number) => box.current?.querySelector<HTMLInputElement>(`input[data-part="${part}"]`);
  useLayoutEffect(() => {
    if (!next.current) return;
    const { part, at } = next.current;
    next.current = null;
    const field = input(part);
    field?.focus();
    field?.setSelectionRange(at, at);
  });
  const go = (part: number, at: number) => { const field = input(part); field?.focus(); field?.setSelectionRange(at, at); };
  const write = (to: string[], focus: { part: number; at: number }) => { next.current = focus; onChange(to.join("")); };
  const drop = (part: number) => write([...all.slice(0, part - 1), all[part - 1] + (all[part + 1] ?? ""), ...all.slice(part + 2)], { part: part - 1, at: all[part - 1].length });
  const insert = (token: string) => {
    const { part, at } = caret.current && caret.current.part < all.length ? caret.current : { part: all.length - 1, at: all[all.length - 1].length };
    write([...all.slice(0, part), all[part].slice(0, at), token, all[part].slice(at), ...all.slice(part + 1)], { part: part + 2, at: 0 });
  };
  return <div className="var-field" ref={box} role="group" aria-label={label} data-disabled={disabled || undefined}
    onBlur={(event) => { if (!picking && !chip && !event.currentTarget.contains(event.relatedTarget as Node | null)) onBlur?.(); }}
    onPointerDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); go(all.length - 1, all[all.length - 1].length); } }}>
    {all.map((text, part) => part % 2
      ? <button key={part} type="button" className="var-chip" disabled={disabled} aria-haspopup="dialog" data-chip={text}
          title={exampleOf(text, sample)} onClick={(event) => setChip({ part, at: boxOf(event.currentTarget) })}>{piecesOf(text).map((piece) => "token" in piece ? variableLabel(piece.name, piece.format) : piece.text)}</button>
      : <input key={part} data-part={part} value={text} disabled={disabled} autoFocus={autoFocus && part === all.length - 1} aria-label={all.length === 1 ? label : t("variables.textPart", "{label}, text", { label })}
          style={{ width: `${Math.max(text.length, part === all.length - 1 ? 2 : 0) + 1}ch` }}
          onSelect={(event) => { caret.current = { part, at: event.currentTarget.selectionStart ?? text.length }; }}
          onChange={(event) => {
            const typed = event.currentTarget.value;
            const at = event.currentTarget.selectionStart ?? typed.length;
            const more = parts(typed).length - 1;
            const to = [...all.slice(0, part), typed, ...all.slice(part + 1)];
            if (more) write(to, { part: part + more, at: 0 });
            else { caret.current = { part, at }; onChange(to.join("")); }
          }}
          onKeyDown={(event) => {
            const { selectionStart, selectionEnd } = event.currentTarget;
            const none = selectionStart === selectionEnd;
            if (event.key === "Enter" && onEnter) { event.preventDefault(); onEnter(); }
            else if (event.key === "Backspace" && none && selectionStart === 0 && part > 0) { event.preventDefault(); drop(part - 1); }
            else if (event.key === "Delete" && none && selectionStart === text.length && part < all.length - 1) { event.preventDefault(); drop(part + 1); }
            else if (event.key === "ArrowLeft" && none && selectionStart === 0 && part > 0) { event.preventDefault(); go(part - 2, all[part - 2].length); }
            else if (event.key === "ArrowRight" && none && selectionStart === text.length && part < all.length - 1) { event.preventDefault(); go(part + 2, 0); }
          }} />)}
    <button type="button" className="ghost var-add" data-variable-add disabled={disabled} aria-haspopup="dialog" aria-label={t("variables.insert", "Insert a variable")} title={t("variables.insert", "Insert a variable")}
      onClick={(event) => setPicking(boxOf(event.currentTarget))}><Icon name="plus" />{t("variables.one", "Variable")}</button>
    {picking && <VariablePicker at={picking} place={place} sample={sample} onClose={() => setPicking(null)} onPick={(token) => { setPicking(null); insert(token); }} />}
    {chip && all[chip.part] !== undefined && <VariableMenu at={chip.at} token={all[chip.part]} place={place} sample={sample} onClose={() => setChip(null)}
      onChange={(token) => { setChip(null); write(all.map((text, index) => index === chip.part ? token : text), { part: chip.part + 1, at: 0 }); }}
      onRemove={() => { setChip(null); drop(chip.part); }} />}
  </div>;
}
