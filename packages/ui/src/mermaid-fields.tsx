import { useEffect, useId, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";
import { list, nameOf, ruleOf, text, title, type Doc, type Field, type Part } from "./mermaid-parts";

/** The names of parts and fields are data; each has its own message id. */
export const word = (english: string): string => t(`mermaid.word.${english.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, english);

/** A text field that writes once, when typing ends (Enter or leaving it). Escape puts the old text back. */
function CommitField({ value, disabled, problem, onCommit, ...rest }: {
  value: string; disabled: boolean; problem: (text: string) => string | null; onCommit: (text: string) => void;
  id?: string; type?: string; inputMode?: "decimal"; placeholder?: string; "aria-label"?: string; "data-mermaid-field"?: string;
}) {
  const [typed, setTyped] = useState(value);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => { setTyped(value); setRefused(null); }, [value]);
  function commit() {
    const next = typed.trim();
    const reason = next === value ? null : problem(next);
    setRefused(reason);
    if (!reason && next !== value) onCommit(next);
  }
  // A text of several lines keeps them.
  const Tag = (value.includes("\n") ? "textarea" : "input") as "input";
  return <>
    <Tag {...rest} {...(value.includes("\n") ? { rows: typed.split("\n").length } : {})} className="field" value={typed} disabled={disabled} aria-invalid={refused !== null} autoComplete="off"
      onChange={(event) => { setTyped(event.target.value); setRefused(null); }} onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !(event.shiftKey && value.includes("\n"))) { event.preventDefault(); commit(); }
        if (event.key === "Escape" && typed !== value) {
          event.preventDefault();
          event.stopPropagation();
          setTyped(value);
          setRefused(null);
        }
      }} />
    {refused && <small className="field-problem" role="alert">{refused}</small>}
  </>;
}

export const SHAPE_ICONS: Record<string, string> = {
  rect: "M2 5H22V19H2Z", round: "M6 5H18Q22 5 22 9V15Q22 19 18 19H6Q2 19 2 15V9Q2 5 6 5Z", stadium: "M8 5H16A7 7 0 0 1 16 19H8A7 7 0 0 1 8 5Z",
  decision: "M12 2L22 12 12 22 2 12Z", circle: "M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2Z", cylinder: "M4 6V18C4 21 20 21 20 18V6C20 3 4 3 4 6C4 9 20 9 20 6",
  hexagon: "M7 4H17L22 12 17 20H7L2 12Z", "lean-right": "M7 5H22L17 19H2Z",
};

/** One field of a part, in the form its type calls for. */
export function FieldInput({ doc, part, field, value, disabled, problem, onCommit }: {
  doc: Doc; part: Part | null; field: Field; value: string | string[]; disabled: boolean;
  problem: (value: string) => string | null; onCommit: (value: string | string[]) => void;
}) {
  const id = useId();
  const own = text(value);
  const row = (input: ReactNode) => <div className="mermaid-field"><label htmlFor={id}>{word(field.label)}</label>{input}{field.hint && <small>{word(field.hint)}</small>}</div>;
  const name = { id, disabled, "data-mermaid-field": field.name };
  switch (field.type) {
    case "toggle":
      return <label className="mermaid-toggle"><input type="checkbox" {...name} checked={own !== ""} onChange={(event) => onCommit(event.target.checked ? "yes" : "")} /> {word(field.label)}</label>;
    case "range":
      return row(<Range {...name} value={own} onCommit={onCommit} />);
    case "choice": {
      const options = field.options ?? [];
      const icons = options.filter(([option]) => SHAPE_ICONS[option]);
      const select = <select {...name} className="field" value={own} onChange={(event) => onCommit(event.target.value)}>
        {!options.some(([option]) => option === own) && <option value={own}>{own || "–"}</option>}
        {options.map(([option, label]) => <option key={option} value={option}>{word(label)}</option>)}
      </select>;
      if (field.name !== "shape" || icons.length < 4) return row(select);
      return row(<><div className="mermaid-shapes" role="group" aria-label={word(field.label)}>{icons.map(([option, label]) =>
        <button type="button" key={option} data-mermaid-shape={option} aria-pressed={own === option} aria-label={word(label)} title={word(label)} disabled={disabled} onClick={() => onCommit(option)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={SHAPE_ICONS[option]} /></svg></button>)}</div>{select}</>);
    }
    case "ref": {
      const targets = doc.parts.filter((item) => field.refs!.includes(item.kind) && item !== part && (item.id || ruleOf(doc, item.kind)?.id));
      const self = part && field.refs!.includes(part.kind) ? [] : targets;
      const all = (self.length ? self : targets).filter((item) => item.id);
      const extra = (field.options ?? []).filter(([option]) => !all.some((item) => item.id === option));
      return row(<select {...name} className="field" value={own} onChange={(event) => onCommit(event.target.value)}>
        {field.optional && <option value="">–</option>}
        {own && !all.some((item) => item.id === own) && !extra.some(([option]) => option === own) && <option value={own}>{own}</option>}
        {extra.map(([option, label]) => <option key={option} value={option}>{word(label)}</option>)}
        {all.map((item) => <option key={item.key} value={item.id}>{nameOf(doc, item.id!)}</option>)}
      </select>);
    }
    case "list": {
      const items = list(value);
      if (field.refs) return <fieldset className="mermaid-field"><legend>{word(field.label)}</legend>{doc.parts.filter((item) => field.refs!.includes(item.kind) && item.id).map((item) =>
        <label className="mermaid-toggle" key={item.key}><input type="checkbox" disabled={disabled || (items.includes(item.id!) && items.length <= (field.max ?? 0) + 1)} checked={items.includes(item.id!)}
          onChange={(event) => onCommit(event.target.checked ? [...items, item.id!] : items.filter((other) => other !== item.id))} /> {title(doc, item)}</label>)}</fieldset>;
      const captions = field.captions?.(doc) ?? [];
      return <fieldset className="mermaid-field"><legend>{word(field.label)}</legend>
        {items.map((item, index) => <div className="mermaid-item" key={index}>
          {captions[index] && <span>{captions[index]}</span>}
          <CommitField value={item} disabled={disabled} inputMode={field.numeric ? "decimal" : undefined} data-mermaid-field={`${field.name}.${index}`}
            aria-label={captions[index] ?? `${word(field.label)} ${index + 1}`} problem={problem} onCommit={(next) => onCommit(items.map((other, at) => (at === index ? next : other)))} />
          {!captions.length && <button type="button" className="icobtn" disabled={disabled} aria-label={t("mermaid.removeItem", "Remove {item}", { item })}
            onClick={() => onCommit(items.filter((_, at) => at !== index))}><Icon name="x" /></button>}
        </div>)}
        {!captions.length && <button type="button" className="btn" data-mermaid-add-item={field.name} disabled={disabled}
          onClick={() => onCommit([...items, field.numeric ? "10" : unused(items, t("mermaid.newItem", "New"))])}><Icon name="plus" /> {t("mermaid.addItem", "Add")}</button>}
      </fieldset>;
    }
    default:
      return row(<CommitField {...name} value={own} type={field.type === "date" && (!own || /^\d{4}-\d\d-\d\d$/.test(own)) ? "date" : "text"}
        inputMode={field.type === "number" ? "decimal" : undefined} problem={problem} onCommit={onCommit} />);
  }
}

const unused = (items: string[], base: string) => { let name = base; for (let number = 2; items.includes(name); number += 1) name = `${base} ${number}`; return name; };

function Range({ value, onCommit, ...rest }: { value: string; onCommit: (value: string) => void; id: string; disabled: boolean }) {
  const [at, setAt] = useState(value);
  useEffect(() => setAt(value), [value]);
  const done = () => { if (at !== value) onCommit(at); };
  return <input {...rest} type="range" min="0" max="1" step="0.01" value={at} onChange={(event) => setAt(event.target.value)} onPointerUp={done} onKeyUp={done} onBlur={done} />;
}
