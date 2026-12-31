import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  columnProperty, countFilters, filterValue, filterLabel, LAYOUTS, layoutDefaults, NO_VALUE, operatorLabel, operatorsFor, plainLink, propertyExpression, readFilter,
  relativeDays, relativeLabel, sameColumn, summariesFor, summaryLabel, writeFilter, cellText, fileColumn,
  type FilterGroup, type FilterNode, type FilterRow, type PropertyChoice, type ValueKind,
} from "./base-model.ts";
import { MenuItem } from "./base-popover";
import { KIND_ICONS, Pill } from "./base-values";
import type { BaseLayout, BaseResult, BaseViewEdit, Json } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";

// The settings of one view. Every panel shows what the file says and turns a
// click into one `BaseViewEdit`; the core writes only the bytes that change.

/** Applies one edit; gives back a sentence when it was refused. */
export type Change = (edit: Omit<BaseViewEdit, "view">) => Promise<string | null>;

export type PanelProps = { result: BaseResult; choices: PropertyChoice[]; change: Change };

const kindOf = (choices: PropertyChoice[], id: string): ValueKind => choices.find((choice) => sameColumn(choice.id, id))?.kind ?? "text";
const nameOf = (choices: PropertyChoice[], id: string): string =>
  choices.find((choice) => sameColumn(choice.id, id))?.name ?? columnProperty(id) ?? id;

function PropertySelect({ label, choices, value, none, onChange }: {
  label: string; choices: PropertyChoice[]; value: string | null; none?: string; onChange: (id: string | null) => void;
}) {
  const known = value === null || choices.some((choice) => sameColumn(choice.id, value));
  const current = choices.find((choice) => value !== null && sameColumn(choice.id, value))?.id ?? value ?? "";
  const own = choices.filter((choice) => !choice.id.startsWith("file."));
  const file = choices.filter((choice) => choice.id.startsWith("file."));
  return (
    <select aria-label={label} value={current} onChange={(event) => onChange(event.currentTarget.value || null)}>
      {none !== undefined && <option value="">{none}</option>}
      {!known && <option value={value!}>{nameOf(choices, value!)}</option>}
      {own.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
      {file.length > 0 && <optgroup label={t("bases.fileFacts", "File")}>
        {file.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
      </optgroup>}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Filter

export function FilterPanel({ result, choices, change, folders }: PanelProps & { folders: string[] }) {
  const own = result.definition.filters;
  const shared = result.definition.baseFilters;
  const [scope, setScope] = useState<"view" | "base">(own === null && shared !== null ? "base" : "view");
  const [group, setGroup] = useState<FilterGroup>(() => readFilter(scope === "view" ? own : shared));
  const [problem, setProblem] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<(() => void) | null>(null);
  const kind = (id: string) => kindOf(choices, id);
  useEffect(() => () => { clearTimeout(timer.current); pending.current?.(); }, []);

  function update(next: FilterGroup, typing = false) {
    setGroup(next);
    clearTimeout(timer.current);
    const filters = writeFilter(next, kind);
    const save = () => {
      pending.current = null;
      if (JSON.stringify(filters) === JSON.stringify(writeFilter(group, kind)) && !typing) return;
      void change(scope === "view" ? { filters } : { baseFilters: filters }).then((refused) => setProblem(refused ?? ""));
    };
    pending.current = save;
    if (typing) timer.current = setTimeout(save, 500); else save();
  }
  function show(next: "view" | "base") {
    clearTimeout(timer.current);
    pending.current?.();
    setScope(next);
    setProblem("");
    setGroup(readFilter(next === "view" ? own : shared));
  }
  const scopes = [["view", t("bases.thisView", "This view"), countFilters(own)], ["base", t("bases.allViews", "All views"), countFilters(shared)]] as const;
  return (
    <div className="bv-form" data-panel="filter">
      <div className="bv-line">
        <div className="seg" role="group" aria-label={t("bases.filterScope", "Where the filter applies")}>
          {scopes.map(([id, label, count]) => <button key={id} type="button" aria-pressed={scope === id} onClick={() => show(id)}>
            {label}{count > 0 && <span className="bv-count">{count}</span>}</button>)}
        </div>
        <span className="grow" />
        <span className="bv-faint" role="status">{result.total === 1 ? t("bases.oneMatch", "1 match") : t("bases.matches", "{count} match", { count: result.total })}</span>
      </div>
      <GroupEditor group={group} choices={choices} folders={folders} onChange={update} />
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
    </div>
  );
}

function GroupEditor({ group, choices, folders, onChange, onRemove }: {
  group: FilterGroup; choices: PropertyChoice[]; folders: string[]; onChange: (group: FilterGroup, typing?: boolean) => void; onRemove?: () => void;
}) {
  const set = (at: number, node: FilterNode | null, typing?: boolean) =>
    onChange({ ...group, items: node ? group.items.map((item, index) => index === at ? node : item) : group.items.filter((_, index) => index !== at) }, typing);
  const word = (at: number) => at === 0 ? t("bases.where", "Where")
    : group.match === "and" ? t("bases.and", "and") : t("bases.or", "or");
  const first = choices.find((choice) => choice.kind === "choice") ?? choices[0];
  return (
    <div className={onRemove ? "bv-filter-group bv-nested" : "bv-filter-group"}>
      {(group.items.length > 1 || onRemove || group.match === "not") && <div className="bv-line">
        <select className="bv-match" aria-label={t("bases.match", "Match")} value={group.match}
          onChange={(event) => onChange({ ...group, match: event.currentTarget.value as FilterGroup["match"] })}>
          <option value="and">{t("bases.matchAll", "Match all of these")}</option>
          <option value="or">{t("bases.matchAny", "Match any of these")}</option>
          <option value="not">{t("bases.matchNone", "Match none of these")}</option>
        </select>
        <span className="grow" />
        {onRemove && <button type="button" className="icobtn" aria-label={t("bases.removeGroup", "Remove group")} onClick={onRemove}><Icon name="x" /></button>}
      </div>}
      {!group.items.length && <p className="bv-faint">{t("bases.noFilters", "Every note is shown. Add a filter to narrow it down.")}</p>}
      {group.items.map((node, at) => node.type === "group"
        ? <GroupEditor key={at} group={node} choices={choices} folders={folders} onChange={(next, typing) => set(at, next, typing)} onRemove={() => set(at, null)} />
        : <div key={at} className="bv-filter-row">
            <span className="bv-word">{word(at)}</span>
            {node.type === "code"
              ? <CodeInput source={node.source} onChange={(source) => set(at, { type: "code", source })} />
              : <RowInputs row={node} choices={choices} folders={folders} onChange={(next, typing) => set(at, next, typing)} />}
            <button type="button" className="icobtn" aria-label={t("bases.removeFilter", "Remove filter")} onClick={() => set(at, null)}><Icon name="x" /></button>
          </div>)}
      <div className="bv-line">
        <button type="button" className="ghost" onClick={() => {
          if (!first) return;
          onChange({ ...group, items: [...group.items, { type: "row", property: first.id, op: operatorsFor(first.id, first.kind, first.many)[0], value: "" }] });
        }}><Icon name="plus" />{t("bases.addFilter", "Add filter")}</button>
        {!onRemove && <button type="button" className="ghost" onClick={() =>
          onChange({ ...group, items: [...group.items, { type: "group", match: group.match === "or" ? "and" : "or", items: [] }] })}>
          {t("bases.addGroup", "Add group")}</button>}
        <span className="grow" />
        <button type="button" className="ghost" onClick={() => onChange({ ...group, items: [...group.items, { type: "code", source: "" }] })}>
          <Icon name="code" />{t("bases.writeFormula", "Write a formula")}</button>
      </div>
    </div>
  );
}

/** A condition written by hand; it applies with Enter or when left. */
function CodeInput({ source, onChange }: { source: string; onChange: (source: string) => void }) {
  const [text, setText] = useState(source);
  const save = () => { if (text.trim() !== source.trim()) onChange(text.trim()); };
  return <input className="bv-code" aria-label={t("bases.condition", "Condition")} value={text} spellCheck={false} autoCapitalize="off"
    placeholder={'price * 2 > 100'} onChange={(event) => setText(event.currentTarget.value)} onBlur={save}
    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />;
}

function RowInputs({ row, choices, folders, onChange }: {
  row: FilterRow; choices: PropertyChoice[]; folders: string[]; onChange: (row: FilterRow, typing?: boolean) => void;
}) {
  const kind = kindOf(choices, row.property);
  const chosen = choices.find((choice) => sameColumn(choice.id, row.property));
  const ops = operatorsFor(row.property, kind, chosen?.many);
  const values = row.property === "file.folder" ? folders : chosen?.values ?? [];
  const change = (next: Partial<FilterRow>, typing?: boolean) => {
    const { source: _written, ...rest } = row;
    onChange({ ...rest, ...next }, typing);
  };
  const date = kind === "date" || kind === "datetime";
  const label = t("bases.value", "Value");
  const days = date ? relativeDays(row.value) : null;
  const presets = [0, 1, -1, 7, 30, -7, -30];
  return <>
    <PropertySelect label={t("bases.property", "Property")} choices={choices} value={row.property} onChange={(id) => {
      if (!id) return;
      const next = kindOf(choices, id);
      const offered = operatorsFor(id, next, choices.find((choice) => sameColumn(choice.id, id))?.many);
      change({ property: id, op: offered.includes(row.op) ? row.op : offered[0], value: next === kind && id !== "file.folder" ? row.value : "" });
    }} />
    <select aria-label={t("bases.operator", "Condition")} value={row.op} onChange={(event) => change({ op: event.currentTarget.value as FilterRow["op"] })}>
      {(ops.includes(row.op) ? ops : [row.op, ...ops]).map((op) => <option key={op} value={op}>{operatorLabel(op, kind)}</option>)}
    </select>
    {NO_VALUE.has(row.op) ? <span />
      : date ? <span className="bv-date-value">
          <select aria-label={label} value={days === null ? "exact" : String(days)} onChange={(event) =>
            change({ value: event.currentTarget.value === "exact" ? "" : `today${event.currentTarget.value === "0" ? "" : Number(event.currentTarget.value) > 0 ? `+${event.currentTarget.value}` : event.currentTarget.value}` })}>
            {(days === null || presets.includes(days) ? presets : [days, ...presets]).map((day) => <option key={day} value={day}>{relativeLabel(day)}</option>)}
            <option value="exact">{t("bases.exactDate", "a date…")}</option>
          </select>
          {days === null && <input type="date" aria-label={t("bases.date", "Date")} value={row.value.slice(0, 10)} onChange={(event) => change({ value: event.currentTarget.value })} />}
        </span>
      : (kind === "choice" && (row.op === "is" || row.op === "isNot")) || row.property === "file.folder"
        ? <select aria-label={label} value={row.value} onChange={(event) => change({ value: event.currentTarget.value })}>
            <option value="" disabled>{t("bases.choose", "Choose…")}</option>
            {(row.value && !values.includes(row.value) ? [row.value, ...values] : values).map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        : <Suggest label={label} value={row.value} values={values} number={kind === "number"}
            onChange={(value) => change({ value: filterValue(value, values, chosen?.many && (row.op === "contains" || row.op === "notContains")) }, true)} />}
  </>;
}

let listId = 0;
function Suggest({ label, value, values, number, onChange }: { label: string; value: string; values: string[]; number: boolean; onChange: (value: string) => void }) {
  const [id] = useState(() => `bv-values-${listId += 1}`);
  // A link is written as the name of its note; what is typed stays as typed.
  const [text, setText] = useState(plainLink(value));
  useEffect(() => { setText((now) => filterValue(now, values) === value || `[[${now.trim()}]]` === value ? now : plainLink(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <input aria-label={label} value={text} list={values.length ? id : undefined} inputMode={number ? "decimal" : undefined}
      placeholder={label} onChange={(event) => { setText(event.currentTarget.value); onChange(event.currentTarget.value); }} />
    {values.length > 0 && <datalist id={id}>{values.map((item) => <option key={item} value={plainLink(item)} />)}</datalist>}
  </>;
}

/** The conditions as chips; the ones of this view go with one click. */
export function FilterChips({ result, choices, change, plain = false, onOpen }: PanelProps & { /** The app's own list says in its title what is in it. */ plain?: boolean; onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void }) {
  const kind = (id: string) => kindOf(choices, id);
  const chips = (group: FilterGroup, remove?: (at: number) => void) => {
    const whole = group.match !== "and" && group.items.length > 0;
    return (whole ? [group as FilterNode] : group.items).map((node, at) => {
      // Only notes, no attachments, and no templates: true of nearly every base, so not worth a chip.
      if (node.type !== "group" && /^(file\.ext(\.lower\(\))?\s*==\s*["']md["']|!file\.inFolder\(["']Templates["']\))$/.test(node.source ?? "")) return null;
      const label = filterLabel(node, choices);
      return <span key={`${remove ? "v" : "b"}${at}`} className="bv-fchip" data-shared={!remove || undefined}>
        <button type="button" title={remove ? label : t("bases.sharedFilter", "{label} (all views)", { label })} onClick={onOpen}>{label}</button>
        {remove && <button type="button" className="bv-x" aria-label={t("bases.removeNamed", "Remove {name}", { name: label })}
          onClick={() => remove(whole ? -1 : at)}><Icon name="x" /></button>}
      </span>;
    });
  };
  const own = readFilter(result.definition.filters);
  return <>
    {!plain && chips(readFilter(result.definition.baseFilters))}
    {chips(own, (at) => void change({ filters: at < 0 ? null : writeFilter({ ...own, items: own.items.filter((_, index) => index !== at) }, kind) }))}
  </>;
}

// ---------------------------------------------------------------------------
// Sort and group

export function directionLabels(kind: ValueKind): [string, string] {
  switch (kind) {
    case "number": return [t("bases.sort.low", "Lowest first"), t("bases.sort.high", "Highest first")];
    case "date": case "datetime": return [t("bases.sort.early", "Earliest first"), t("bases.sort.late", "Latest first")];
    case "checkbox": return [t("bases.sort.unchecked", "Not checked first"), t("bases.sort.checked", "Checked first")];
    default: return [t("bases.sort.az", "A to Z"), t("bases.sort.za", "Z to A")];
  }
}

function Direction({ kind, ascending, onChange }: { kind: ValueKind; ascending: boolean; onChange: (ascending: boolean) => void }) {
  const [up, down] = directionLabels(kind);
  return <select aria-label={t("bases.direction", "Order")} value={ascending ? "up" : "down"} onChange={(event) => onChange(event.currentTarget.value === "up")}>
    <option value="up">{up}</option><option value="down">{down}</option>
  </select>;
}

export function SortPanel({ result, choices, change }: PanelProps) {
  const sort = result.definition.sort;
  const save = (next: [string, boolean][]) => void change({ sort: next.map(([id, up]) => [fileColumn(id), up]) });
  const free = choices.find((choice) => !sort.some(([id]) => sameColumn(id, choice.id)));
  return (
    <div className="bv-form" data-panel="sort">
      {!sort.length && <p className="bv-faint">{t("bases.noSort", "Notes are in the order of their names.")}</p>}
      {sort.map(([id, up], at) => <div key={at} className="bv-sort-row">
        <span className="bv-word">{at === 0 ? t("bases.sortBy", "By") : t("bases.thenBy", "then")}</span>
        <PropertySelect label={t("bases.sortProperty", "Sort by")} choices={choices} value={id}
          onChange={(next) => next && save(sort.map((entry, index) => index === at ? [next, entry[1]] : entry))} />
        <Direction kind={kindOf(choices, id)} ascending={up} onChange={(next) => save(sort.map((entry, index) => index === at ? [entry[0], next] : entry))} />
        <button type="button" className="icobtn" aria-label={t("bases.removeSort", "Remove sort")} onClick={() => save(sort.filter((_, index) => index !== at))}><Icon name="x" /></button>
      </div>)}
      <div className="bv-line"><button type="button" className="ghost" disabled={!free} onClick={() => free && save([...sort, [free.id, true]])}>
        <Icon name="plus" />{t("bases.addSort", "Add sort")}</button></div>
    </div>
  );
}

const keyText = (key: Json): string => key === null || key === "" ? t("bases.noValue", "No value") : cellText(key);

export function GroupPanel({ result, choices, change }: PanelProps) {
  const { groupBy, groupAscending, groupOrder } = result.definition;
  const kind = groupBy ? kindOf(choices, groupBy) : "text";
  const shown = groupOrder ?? result.groups.map((group) => group.key);
  const known: Json[] = groupBy && kind === "choice" ? choices.find((choice) => sameColumn(choice.id, groupBy))?.values ?? [] : [];
  const hidden = groupOrder ? known.filter((value) => !groupOrder.some((key) => JSON.stringify(key) === JSON.stringify(value))) : [];
  const board = result.views[result.view]?.layout === "board";
  return (
    <div className="bv-form" data-panel="group">
      <div className="bv-sort-row">
        <span className="bv-word">{t("bases.sortBy", "By")}</span>
        <PropertySelect label={t("bases.groupProperty", "Group by")} choices={choices} value={groupBy}
          none={board ? undefined : t("bases.noGroup", "No groups")} onChange={(next) => void change(next
            // The hidden and ordered groups belonged to the old property.
            ? { groupBy: { property: fileColumn(next), ascending: true }, ...(groupOrder ? { groupOrder: null } : {}) }
            : { groupBy: null, ...(groupOrder ? { groupOrder: null } : {}) })} />
        {groupBy && <Direction kind={kind} ascending={groupAscending}
          onChange={(ascending) => void change({ groupBy: { property: fileColumn(groupBy), ascending }, ...(groupOrder ? { groupOrder: null } : {}) })} />}
      </div>
      {groupBy && <>
        <Reorder label={t("bases.groups", "Groups")} items={shown.map((key) => ({ id: JSON.stringify(key), text: keyText(key), node: kind === "choice" && key ? <Pill value={String(key)} /> : <span>{keyText(key)}</span> }))}
          onMove={(ids) => void change({ groupOrder: ids.map((id) => JSON.parse(id) as Json) })}
          onHide={shown.length < 2 ? undefined : (id) => void change({ groupOrder: shown.filter((key) => JSON.stringify(key) !== id) })} />
        {hidden.length > 0 && <Hidden items={hidden.map((key) => ({ id: JSON.stringify(key), node: <span>{keyText(key)}</span>, text: keyText(key) }))}
          onShow={(id) => void change({ groupOrder: [...shown, JSON.parse(id) as Json] })} />}
        {groupOrder && <div className="bv-line"><button type="button" className="ghost" onClick={() => void change({ groupOrder: null })}>
          {t("bases.allGroups", "Show every group")}</button></div>}
      </>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lists that are reordered

type Item = { id: string; node: ReactNode; text: string };

/** Rows dragged by their grip, with a finger too; the arrow keys move a focused grip. */
function Reorder({ label, items, onMove, onHide, extra }: {
  label: string; items: Item[]; onMove: (ids: string[]) => void; onHide?: (id: string) => void; extra?: (id: string) => ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const ids = order ?? items.map((item) => item.id);
  const given = items.map((item) => item.id).join("\u0000");
  useEffect(() => { setOrder(null); }, [given]);
  const move = (id: string, to: number) => {
    const rest = ids.filter((item) => item !== id);
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
    return rest;
  };
  function drag(event: PointerEvent<HTMLButtonElement>) {
    if (held === null || !list.current) return;
    const rows = Array.from(list.current.children) as HTMLElement[];
    const at = rows.findIndex((row) => { const box = row.getBoundingClientRect(); return event.clientY < box.top + box.height / 2; });
    const from = ids.indexOf(held);
    const to = at < 0 ? rows.length : at;
    const next = move(held, to > from ? to - 1 : to);
    if (next.join() !== ids.join()) setOrder(next);
  }
  return (
    <ul className="bv-reorder" aria-label={label} ref={list}>
      {ids.map((id, at) => {
        const item = items.find((entry) => entry.id === id);
        if (!item) return null;
        return <li key={id} data-held={held === id || undefined} data-id={id}>
          <button type="button" className="bv-grip" aria-label={t("bases.moveNamed", "Move {name}", { name: item.text })}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); setHeld(id); setOrder(ids); }}
            onPointerMove={drag}
            onPointerUp={() => { setHeld(null); if (order && order.join("\u0000") !== given) onMove(order); }}
            onPointerCancel={() => { setHeld(null); setOrder(null); }}
            onKeyDown={(event) => {
              const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
              if (step && at + step >= 0 && at + step < ids.length) { event.preventDefault(); onMove(move(id, at + step)); }
            }}><Icon name="grip" /></button>
          <span className="bv-item-label">{item.node}</span>
          {extra?.(id)}
          {onHide && <button type="button" className="icobtn" aria-label={t("bases.hideNamed", "Hide {name}", { name: item.text })} onClick={() => onHide(id)}><Icon name="eye" /></button>}
        </li>;
      })}
    </ul>
  );
}

function Hidden({ items, onShow, extra }: { items: Item[]; onShow: (id: string) => void; extra?: (id: string) => ReactNode }) {
  return <>
    <h3 className="bv-sub">{t("bases.hidden", "Hidden")}</h3>
    <ul className="bv-reorder bv-hidden">
      {items.map((item) => <li key={item.id}>
        <span className="bv-item-label">{item.node}</span>
        {extra?.(item.id)}
        <button type="button" className="icobtn" aria-label={t("bases.showNamed", "Show {name}", { name: item.text })} onClick={() => onShow(item.id)}><Icon name="eyeOff" /></button>
      </li>)}
    </ul>
  </>;
}

// ---------------------------------------------------------------------------
// Properties

const NEW_KINDS: { kind: string; label: string; icon: ValueKind }[] = [
  { kind: "text", label: "Text", icon: "text" }, { kind: "number", label: "Number", icon: "number" }, { kind: "date", label: "Date", icon: "date" },
  { kind: "checkbox", label: "Checkbox", icon: "checkbox" }, { kind: "multitext", label: "List", icon: "list" }, { kind: "tags", label: "Tags", icon: "tags" },
];

export function PropertiesPanel({ result, choices, change, onType, onColumn }: PanelProps & {
  /** Remembers a new property's kind for the whole vault; absent on hosts that cannot. */
  onType?: (property: string, kind: string) => Promise<string | null>;
  onColumn: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const [adding, setAdding] = useState<"property" | "formula" | null>(null);
  const [query, setQuery] = useState("");
  const shown = result.columns.map((column) => column.id);
  const save = (order: string[]) => void change({ order: order.map(fileColumn) });
  const hidden = choices.filter((choice) => !shown.some((id) => sameColumn(id, choice.id)) && choice.name.toLowerCase().includes(query.trim().toLowerCase()));
  const node = (id: string, name: string) => <><Icon name={KIND_ICONS[kindOf(choices, id)]} /><span>{name}</span></>;
  const more = (id: string) => <button type="button" className="icobtn" aria-label={t("bases.settingsOf", "Settings of {name}", { name: nameOf(choices, id) })}
    onClick={(event) => onColumn(id, event)}><Icon name="dots" /></button>;
  if (adding) return <NewColumn formula={adding === "formula"} result={result} choices={choices} change={change} onType={onType} onDone={() => setAdding(null)} />;
  return (
    <div className="bv-form" data-panel="properties">
      <Reorder label={t("bases.shownProperties", "Shown properties")} items={result.columns.map((column) => ({ id: column.id, text: column.name, node: node(column.id, column.name) }))}
        onMove={save} onHide={shown.length > 1 ? (id) => save(shown.filter((item) => item !== id)) : undefined} extra={more} />
      {choices.length - shown.length > 8 && <input aria-label={t("bases.findProperty", "Find a property")} placeholder={t("bases.findProperty", "Find a property")}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} />}
      {hidden.length > 0 && <Hidden items={hidden.map((choice) => ({ id: choice.id, text: choice.name, node: node(choice.id, choice.name) }))}
        onShow={(id) => save([...shown, id])} />}
      <div className="bv-line">
        <button type="button" className="ghost" onClick={() => setAdding("property")}><Icon name="plus" />{t("bases.newProperty", "New property")}</button>
        <span className="grow" />
        <button type="button" className="ghost" onClick={() => setAdding("formula")}><Icon name="code" />{t("bases.formula", "Formula")}</button>
      </div>
    </div>
  );
}

function NewColumn({ formula, result, choices, change, onType, onDone }: PanelProps & {
  formula: boolean; onType?: (property: string, kind: string) => Promise<string | null>; onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("text");
  const [source, setSource] = useState("");
  const [problem, setProblem] = useState("");
  const clean = name.trim();
  const taken = choices.some((choice) => choice.id === (formula ? `formula.${clean}` : `note.${clean}`));
  async function add() {
    if (!clean || (formula && !source.trim())) return;
    if (taken && formula) { setProblem(t("bases.formulaTaken", "A formula with this name is already here.")); return; }
    const id = formula ? `formula.${clean}` : `note.${clean}`;
    if (!formula && !taken && kind !== "text" && onType) {
      const refused = await onType(clean, kind);
      if (refused) { setProblem(refused); return; }
    }
    const refused = await change({
      order: [...result.columns.map((column) => fileColumn(column.id)), fileColumn(id)],
      ...(formula ? { formulas: { [clean]: source.trim() } } : {}),
    });
    if (refused) setProblem(refused); else onDone();
  }
  return (
    <form className="bv-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <input autoFocus data-autofocus aria-label={t("common.name", "Name")} placeholder={formula ? t("bases.formulaName", "Name, like Days left") : t("bases.propertyName", "Name, like Status")} value={name} onChange={(event) => setName(event.currentTarget.value)} />
      {formula ? <>
        <textarea className="bv-code" rows={3} spellCheck={false} aria-label={t("bases.formula", "Formula")} placeholder={'if(due, (due - today()).days, "")'} value={source}
          onChange={(event) => setSource(event.currentTarget.value)} />
        <FormulaHelp choices={choices} onInsert={(text) => setSource((now) => `${now}${text}`)} />
      </> : onType && !taken && <div className="bv-kinds" role="group" aria-label={t("bases.propertyKind", "What it holds")}>
        {NEW_KINDS.map((item) => <button key={item.kind} type="button" className="secondary" aria-pressed={kind === item.kind} onClick={() => setKind(item.kind)}>
          <Icon name={KIND_ICONS[item.icon]} />{t(`bases.kind.${item.kind}`, item.label)}</button>)}
      </div>}
      {!formula && <p className="bv-faint">{t("bases.newPropertyHint", "Notes get the property once you fill it in. No note is changed now.")}</p>}
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <div className="bv-line"><span className="grow" />
        <button type="button" className="ghost" onClick={onDone}>{t("common.cancel", "Cancel")}</button>
        <button type="submit" className="primary" disabled={!clean || (formula && !source.trim())}>{t("bases.addColumn", "Add")}</button>
      </div>
    </form>
  );
}

function FormulaHelp({ choices, onInsert }: { choices: PropertyChoice[]; onInsert: (text: string) => void }) {
  return <details className="bv-help">
    <summary>{t("bases.formulaHelp", "Properties you can use")}</summary>
    <div className="bv-chips">{choices.map((choice) => <button key={choice.id} type="button" className="bv-chip" onClick={() => onInsert(propertyExpression(choice.id))}>{choice.name}</button>)}</div>
  </details>;
}

/** Everything about one column: sort, group, summary, name, formula, hide. */
export function ColumnPanel({ id, result, choices, change, onFilter, onAll, onRename, onDone }: PanelProps & {
  id: string; onFilter?: () => void;
  /** Changes the property in every note, not only what this view calls it. */
  onAll?: { rename: () => void; kind: () => void };
  /** Asks to rename the property itself; without it a name is only what this base calls the column. */
  onRename?: (to: string) => void; onDone: () => void;
}) {
  const kind = kindOf(choices, id);
  const formula = id.startsWith("formula.") ? id.slice(8) : null;
  const [name, setName] = useState(nameOf(choices, id));
  const [source, setSource] = useState(formula !== null ? result.definition.formulas[formula] ?? "" : "");
  const [problem, setProblem] = useState("");
  const shown = result.columns.some((column) => sameColumn(column.id, id));
  const [up, down] = directionLabels(kind);
  const summary = result.summaries.find((item) => sameColumn(item.column, id))?.name ?? "";
  const apply = async (edit: Parameters<Change>[0], done = true) => {
    const refused = await change(edit);
    setProblem(refused ?? "");
    if (!refused && done) onDone();
  };
  const rename = () => {
    const clean = name.trim();
    if (clean === nameOf(choices, id)) return;
    if (clean && onRename) { onRename(clean); return; }
    const plain = columnProperty(id) ?? formula;
    void apply({ displayNames: { [fileColumn(id)]: !clean || clean === plain ? null : clean } }, false);
  };
  const sorted = result.definition.sort[0];
  const isSorted = (ascending: boolean) => !!sorted && sameColumn(sorted[0], id) && sorted[1] === ascending;
  return (
    <div className="bv-menu" data-panel="column">
      <input aria-label={onRename ? t("bases.propertyName", "Name of the property") : t("bases.shownName", "Shown name")} value={name} onChange={(event) => setName(event.currentTarget.value)} onBlur={rename}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); rename(); } }} />
      {formula !== null && <textarea className="bv-code" rows={3} spellCheck={false} aria-label={t("bases.formula", "Formula")} value={source}
        onChange={(event) => setSource(event.currentTarget.value)}
        onBlur={() => { if (source.trim() && source.trim() !== result.definition.formulas[formula]) void apply({ formulas: { [formula]: source.trim() } }, false); }} />}
      {problem && <p className="bv-problem" role="alert">{problem}</p>}
      <MenuItem icon="sort" label={up} pressed={isSorted(true)} onClick={() => void apply({ sort: isSorted(true) ? [] : [[fileColumn(id), true]] })} />
      <MenuItem icon="sort" label={down} pressed={isSorted(false)} onClick={() => void apply({ sort: isSorted(false) ? [] : [[fileColumn(id), false]] })} />
      {onFilter && <MenuItem icon="filter" label={t("bases.filterBy", "Filter by this")} onClick={onFilter} />}
      <MenuItem icon="board" label={t("bases.groupBy", "Group by this")} pressed={!!result.definition.groupBy && sameColumn(result.definition.groupBy, id)}
        onClick={() => void apply({ groupBy: result.definition.groupBy && sameColumn(result.definition.groupBy, id) ? null : { property: fileColumn(id), ascending: true },
          ...(result.definition.groupOrder ? { groupOrder: null } : {}) })} />
      {shown && <label className="bv-field"><span>{t("bases.summary", "Summary")}</span>
        <SummarySelect kind={kind} custom={result.definition.customSummaries} value={summary} onChange={(next) => void apply({ summaries: { [fileColumn(id)]: next } })} /></label>}
      {shown && result.columns.length > 1 && <MenuItem icon="eyeOff" label={t("bases.hide", "Hide")}
        onClick={() => void apply({ order: result.columns.filter((column) => !sameColumn(column.id, id)).map((column) => fileColumn(column.id)) })} />}
      {onAll && <MenuItem icon="type" label={t("bases.renameAll", "Rename in all notes…")} onClick={onAll.rename} />}
      {onAll && <MenuItem icon={KIND_ICONS[kind]} label={t("bases.kindAll", "Change kind in all notes…")} onClick={onAll.kind} />}
      {formula !== null && <MenuItem icon="trash" danger label={t("bases.deleteFormula", "Delete formula")} onClick={() => void apply({
        formulas: { [formula]: null }, order: result.columns.filter((column) => column.id !== id).map((column) => fileColumn(column.id)),
      })} />}
    </div>
  );
}

export function SummarySelect({ kind, custom, value, onChange }: { kind: ValueKind; custom: string[]; value: string; onChange: (name: string | null) => void }) {
  const names = [...summariesFor(kind), ...custom];
  return <select aria-label={t("bases.summary", "Summary")} value={value} onChange={(event) => onChange(event.currentTarget.value || null)}>
    <option value="">{t("bases.noSummary", "None")}</option>
    {(value && !names.includes(value) ? [value, ...names] : names).map((name) => <option key={name} value={name}>{summaryLabel(name)}</option>)}
  </select>;
}

// ---------------------------------------------------------------------------
// Layout

/** What a new layout needs besides its name, from the notes themselves. */
export function layoutEdit(layout: BaseLayout, result: BaseResult, choices: PropertyChoice[]): Omit<BaseViewEdit, "view"> {
  const needs = layoutDefaults(layout, result.definition, choices);
  return { kind: layout, ...needs, ...(needs.groupBy ? { groupBy: { ...needs.groupBy, property: fileColumn(needs.groupBy.property) } } : {}) };
}

export function LayoutPicker({ current, onPick }: { current?: BaseLayout; onPick: (layout: BaseLayout) => void }) {
  return <div className="bv-layouts" role="group" aria-label={t("bases.layout", "Layout")}>
    {LAYOUTS.map(({ layout, label, icon }) => <button key={layout} type="button" className="secondary" data-layout={layout} aria-pressed={current === layout}
      onClick={() => onPick(layout)}><Icon name={icon} /><span>{t(`bases.layout.${layout}`, label)}</span></button>)}
  </div>;
}

export function LayoutPanel({ result, choices, change }: PanelProps) {
  const { layout } = result.views[result.view];
  const { definition } = result;
  const dates = choices.filter((choice) => choice.kind === "date" || choice.kind === "datetime");
  const images = choices.filter((choice) => columnProperty(choice.id) !== null && ["text", "link", "list", "choice"].includes(choice.kind));
  const field = (label: string, node: ReactNode) => <label className="bv-field"><span>{label}</span>{node}</label>;
  return (
    <div className="bv-form" data-panel="layout">
      <LayoutPicker current={layout} onPick={(next) => { if (next !== layout) void change(layoutEdit(next, result, choices)); }} />
      {(layout === "calendar" || layout === "timeline") && field(layout === "calendar" ? t("bases.dateField", "Date") : t("bases.startField", "Start"),
        <PropertySelect label={t("bases.dateField", "Date")} choices={dates} value={definition.dateField} none={t("bases.choose", "Choose…")}
          onChange={(id) => void change({ dateField: id && fileColumn(id) })} />)}
      {layout === "timeline" && field(t("bases.endField", "End"),
        <PropertySelect label={t("bases.endField", "End")} choices={dates} value={definition.endField} none={t("bases.none", "None")}
          onChange={(id) => void change({ endField: id && fileColumn(id) })} />)}
      {(layout === "cards" || layout === "gallery") && <>
        {field(t("bases.image", "Image"), <PropertySelect label={t("bases.image", "Image")} choices={images} value={definition.coverImage}
          none={layout === "gallery" ? t("bases.firstImage", "First image in the note") : t("bases.none", "None")}
          onChange={(id) => void change({ coverImage: id && fileColumn(id) })} />)}
        {(layout === "gallery" || definition.coverImage) && field(t("bases.imageFit", "Image fit"),
          <select aria-label={t("bases.imageFit", "Image fit")} value={definition.imageFit ?? "cover"} onChange={(event) => void change({ imageFit: event.currentTarget.value === "cover" ? null : event.currentTarget.value })}>
            <option value="cover">{t("bases.fitCover", "Fill the card")}</option><option value="contain">{t("bases.fitContain", "Whole image")}</option>
          </select>)}
      </>}
      {field(t("bases.limit", "Show at most"), <LimitInput value={definition.limit} onChange={(limit) => void change({ limit })} />)}
    </div>
  );
}

function LimitInput({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const save = () => {
    const number = Number(text.trim());
    const next = text.trim() && Number.isInteger(number) && number > 0 ? number : null;
    setText(next === null ? "" : String(next));
    if (next !== value) onChange(next);
  };
  return <input inputMode="numeric" aria-label={t("bases.limit", "Show at most")} placeholder={t("bases.noLimit", "All notes")} value={text}
    onChange={(event) => setText(event.currentTarget.value)} onBlur={save} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); save(); } }} />;
}

