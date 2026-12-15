import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, type BaseResult, type BaseViewEdit, type NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";

// A small form over the saved `.base` file. The core plans byte patches for
// the fields we change; every other key and every other view stays as it was.
// Beginners never type filter expressions or comma lists: filters are rows
// (property, operator, value), columns and group values are chips.

function unquote(text: string): string {
  const value = text.trim();
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

function viewSpan(source: string, view: number): { start: number; end: number; lines: string[] } | null {
  const lines = source.split(/\r?\n/);
  const views = lines.findIndex((line) => line.trim() === "views:");
  if (views < 0) return null;
  let seen = -1;
  let start = -1;
  let end = lines.length;
  for (let index = views + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^  - \S/.test(line)) {
      seen += 1;
      if (seen === view) start = index;
      else if (start >= 0) { end = index; break; }
    } else if (start >= 0 && line.trim() && !line.startsWith("    ")) {
      end = index; break;
    }
  }
  return start >= 0 ? { start, end, lines } : null;
}

/** Reads one list-valued key (`groupOrder`, `order`) of a view. */
function readListKey(source: string, view: number, key: string): string[] {
  const span = viewSpan(source, view);
  if (!span) return [];
  const { start, end, lines } = span;
  const found = lines.findIndex((line, index) => index > start && index < end
    && line.startsWith(`    ${key}:`));
  if (found < 0) return [];
  const inline = new RegExp(`^    ${key}:\\s*\\[(.*)\\]\\s*$`).exec(lines[found]);
  if (inline) return inline[1].split(",").map(unquote).filter(Boolean);
  const values: string[] = [];
  for (let index = found + 1; index < end; index += 1) {
    const item = /^      -\s+(.*)$/.exec(lines[index]);
    if (!item) break;
    values.push(unquote(item[1]));
  }
  return values;
}

/** Reads the current view's raw filter expressions from the saved source. */
function readFilters(source: string, view: number): string[] {
  const span = viewSpan(source, view);
  if (!span) return [];
  const { start, end, lines } = span;
  const line = lines.findIndex((item, index) => index > start && index < end
    && item.startsWith("    filters:"));
  if (line < 0) return [];
  const scalar = /^    filters:\s*(.+)$/.exec(lines[line]);
  if (scalar) return [unquote(scalar[1])];
  const expressions: string[] = [];
  for (let index = line + 1; index < end; index += 1) {
    const item = /^(\s*)-\s+(.+)$/.exec(lines[index]);
    if (!item) {
      if (lines[index].trim() && !lines[index].startsWith("      ")) break;
      continue;
    }
    if (item[1].length >= 8) expressions.push(unquote(item[2]));
  }
  return expressions;
}

/** Reads the current view's `limit`, if any. */
function readLimit(source: string, view: number): string {
  const span = viewSpan(source, view);
  if (!span) return "";
  const line = span.lines.find((item, index) => index > span.start && index < span.end
    && item.startsWith("    limit:"));
  const match = line ? /^    limit:\s*(\d+)\s*$/.exec(line) : null;
  return match ? match[1] : "";
}

const OPERATORS = [
  { id: "eq", label: "is", op: "==" },
  { id: "ne", label: "is not", op: "!=" },
  { id: "contains", label: "contains", op: "contains" },
  { id: "notContains", label: "does not contain", op: "notContains" },
  { id: "gt", label: "is after", op: ">" },
  { id: "lt", label: "is before", op: "<" },
  { id: "gte", label: "is at least", op: ">=" },
  { id: "lte", label: "is at most", op: "<=" },
  { id: "has", label: "is set", op: "has" },
  { id: "missing", label: "is not set", op: "missing" },
] as const;
type OperatorId = typeof OPERATORS[number]["id"];

type FilterRow = { property: string; operator: OperatorId; value: string; raw?: string };

function parseFilter(expression: string): FilterRow {
  const text = expression.trim();
  const named = /^([\w.]+)\s*(==|!=|<=|>=|>|<)\s*(.*)$/.exec(text);
  if (named) {
    const [, property, symbol, rest] = named;
    const operator = OPERATORS.find((entry) => entry.op === symbol)?.id ?? "eq";
    return { property, operator, value: unquote(rest) };
  }
  const contains = /^(.+?)\.(contains|startsWith|endsWith)\((.*)\)$/.exec(text);
  if (contains) {
    const [, property, method, arg] = contains;
    const operator = method === "contains" ? "contains" : "contains";
    return { property: property.replace(/^!/, ""), operator, value: unquote(arg) };
  }
  return { property: "", operator: "eq", value: "", raw: expression };
}

function filterExpression(row: FilterRow): string | null {
  const property = row.property.trim();
  if (!property) return row.raw?.trim() ? row.raw.trim() : null;
  const op = OPERATORS.find((entry) => entry.id === row.operator)?.op ?? "==";
  const value = row.value.trim();
  const quoted = JSON.stringify(value);
  switch (op) {
    case "has": return `${property} != null`;
    case "missing": return `${property} == null`;
    case "contains": return `${property}.contains(${quoted})`;
    case "notContains": return `!${property}.contains(${quoted})`;
    default: return `${property} ${op} ${quoted}`;
  }
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function BaseDefinitionEditor({ host, path, result, view, onSaved, onCancel }: {
  host: NoteHost;
  path: string | null;
  result: BaseResult;
  view: number;
  onSaved: (savedPath?: string) => void;
  onCancel: () => void;
}) {
  const current = result.views[view];
  const [kind, setKind] = useState(result.render ?? current?.type ?? "table");
  const [name, setName] = useState(current?.name ?? "");
  const [rows, setRows] = useState<FilterRow[]>([]);
  const [initialFilters, setInitialFilters] = useState<string[]>([]);
  const [order, setOrder] = useState(result.columns.map((column) => column.id));
  const [initialOrder, setInitialOrder] = useState(result.columns.map((column) => column.id));
  const [groupOrder, setGroupOrder] = useState<string[]>([]);
  const [initialGroupOrder, setInitialGroupOrder] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<string>(result.groupBy ?? "");
  const [initialGroupBy] = useState<string>(result.groupBy ?? "");
  const [dateField, setDateField] = useState<string>(result.dateField ?? "");
  const [initialDateField] = useState<string>(result.dateField ?? "");
  const [endField, setEndField] = useState<string>(result.endField ?? "");
  const [initialEndField] = useState<string>(result.endField ?? "");
  const [coverImage, setCoverImage] = useState<string>(result.coverImage ?? "");
  const [initialCoverImage] = useState<string>(result.coverImage ?? "");
  const [sortProperty, setSortProperty] = useState("");
  const [ascending, setAscending] = useState(true);
  const [limit, setLimit] = useState("");
  const [initialLimit, setInitialLimit] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const [groupDraft, setGroupDraft] = useState("");
  const [dragChip, setDragChip] = useState<{ list: "order" | "groups"; index: number } | null>(null);
  const [dragOver, setDragOver] = useState<{ list: "order" | "groups"; index: number } | null>(null);
  const filtersTouched = useRef(false);
  const groupTouched = useRef(false);
  const orderTouched = useRef(false);

  // The evaluator reports groupOrder as unsupported, so it is not in the
  // query result. Read the saved source to show the values we will patch; a
  // value typed before the read resolves must not be overwritten.
  useEffect(() => {
    let live = true;
    groupTouched.current = false;
    filtersTouched.current = false;
    orderTouched.current = false;
    if (!path) return;
    host.readNote(path).then(
      (note) => {
        if (!live) return;
        const groups = readListKey(note.source, view, "groupOrder");
        setInitialGroupOrder(groups);
        if (!groupTouched.current) setGroupOrder(groups);
        const expressions = readFilters(note.source, view);
        setInitialFilters(expressions);
        if (!filtersTouched.current) setRows(expressions.map(parseFilter));
        const savedLimit = readLimit(note.source, view);
        setInitialLimit(savedLimit);
        setLimit(savedLimit);
        const savedOrder = readListKey(note.source, view, "order");
        if (savedOrder.length && !orderTouched.current) {
          setOrder(savedOrder);
          setInitialOrder(savedOrder);
        }
      },
      () => {},
    );
    return () => { live = false; };
  }, [host, path, view]);

  function updateRow(index: number, patch: Partial<FilterRow>) {
    filtersTouched.current = true;
    setRows((currentRows) => currentRows.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch, raw: undefined } : row));
  }

  function addColumn(id: string) {
    const value = id.trim();
    if (!value) return;
    orderTouched.current = true;
    setOrder((currentOrder) => currentOrder.includes(value) ? currentOrder : [...currentOrder, value]);
  }

  function reorder(list: "order" | "groups", from: number, to: number) {
    if (from === to) return;
    if (list === "order") {
      orderTouched.current = true;
      setOrder((currentOrder) => moveItem(currentOrder, from, to));
    } else {
      groupTouched.current = true;
      setGroupOrder((currentGroups) => moveItem(currentGroups, from, to));
    }
  }

  function chipDragProps(list: "order" | "groups", index: number) {
    return {
      draggable: true,
      onDragStart: (event: React.DragEvent) => {
        setDragChip({ list, index });
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(index));
      },
      onDragOver: (event: React.DragEvent) => {
        if (!dragChip || dragChip.list !== list) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragOver({ list, index });
      },
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        if (dragChip && dragChip.list === list) reorder(list, dragChip.index, index);
        setDragChip(null);
        setDragOver(null);
      },
      onDragEnd: () => { setDragChip(null); setDragOver(null); },
    };
  }

  function addGroupValue(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return;
    groupTouched.current = true;
    setGroupOrder((currentGroups) => currentGroups.includes(trimmed) ? currentGroups : [...currentGroups, trimmed]);
    setGroupDraft("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!host.planBaseViewEdit) return;
    setSaving(true);
    setProblem("");
    try {
      // The automatic base has no file yet: saving first materialises this
      // view as a `.base` file, then the same edit applies to it. The
      // caller switches the tab to the new file afterwards.
      let filePath = path;
      if (!filePath) {
        if (!host.createBaseFile) throw { message: "This app cannot save the automatic base as a file yet." };
        const suggested = `${(name || kind || "Base").replace(/[^\w-]+/g, " ").trim() || "Base"}.base`;
        const made = await host.createBaseFile({ path: suggested, view });
        filePath = made.path;
      }
      // Only fields the user changed are sent: unrelated keys stay untouched.
      const edit: BaseViewEdit = { view };
      if (kind !== (current?.type ?? "table")) edit.kind = kind;
      if ((result.render ?? null) && kind === (result.render ?? current?.type)) edit.kind = current?.type;
      if (name !== (current?.name ?? "")) edit.name = name;
      const expressions = rows.map(filterExpression).filter((entry): entry is string => entry !== null);
      if (JSON.stringify(expressions) !== JSON.stringify(initialFilters)) {
        edit.filters = expressions.length ? expressions : [];
      }
      if (orderTouched.current && JSON.stringify(order) !== JSON.stringify(initialOrder)) {
        edit.order = order.filter(Boolean);
      }
      if (groupTouched.current && JSON.stringify(groupOrder) !== JSON.stringify(initialGroupOrder)) {
        edit.groupOrder = groupOrder;
      }
      if (groupBy !== initialGroupBy) edit.groupBy = groupBy || null;
      const initialRender = (result as { render?: string | null }).render ?? null;
      if (kind !== (result.render ?? current?.type ?? "table")) {
        if (kind === "table" || kind === "list" || kind === "cards") {
          edit.render = null;
        } else if (kind === "gallery") {
          edit.kind = "cards";
          edit.render = null;
        } else {
          edit.render = kind;
        }
      }
      if (dateField !== initialDateField) edit.dateField = dateField || null;
      if (endField !== initialEndField) edit.endField = endField || null;
      if (coverImage !== initialCoverImage) edit.coverImage = coverImage || null;
      if (sortProperty) edit.sort = [[sortProperty, ascending]];
      if (limit.trim() !== initialLimit.trim()) {
        edit.limit = limit.trim() ? Number(limit) : null;
      }
      if (Object.keys(edit).length === 1) { onSaved(filePath ?? undefined); return; }
      const note = await host.readNote(filePath);
      const patches = await host.planBaseViewEdit(note.source, edit);
      await host.editNote({
        path: note.path,
        revision: note.revision,
        patches: patches.map((patch) => ({
          startByte: patch.startByte, endByte: patch.endByte, replacement: patch.replacement,
        })),
      });
      onSaved(filePath ?? undefined);
    } catch (error) {
      setProblem(errorMessage(error));
      setSaving(false);
    }
  }

  const columnName = (id: string) => result.columns.find((column) => column.id === id)?.name ?? id;

  return (
    <form className="base-definition" aria-label={t("bases.definition", "View definition")} onSubmit={(event) => void save(event)}>
      <div className="base-definition-head">
        <h3>{t("bases.definition", "View definition")}</h3>
        <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onCancel}><Icon name="x" /></button>
      </div>
      {!path && <p className="instruction">{t("bases.definitionNeedsFile", "This is the automatic base. Saving creates a .base file for this view.")}</p>}
      <div className="base-definition-grid">
        <label>{t("bases.viewType", "View type")}
          <select value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
            {["table", "list", "cards", "board", "calendar", "timeline", "pinboard", "gallery"].map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label>{t("bases.viewName", "Name")}
          <input value={name} placeholder={current?.name ?? kind} onChange={(event) => setName(event.currentTarget.value)} />
        </label>
      </div>

      <fieldset className="base-definition-filters">
        <legend>{t("bases.viewFilters", "Show only notes where")}</legend>
        {rows.map((row, index) => (
          <div className="base-filter-row" key={index}>
            <select aria-label={t("bases.filterProperty", "Property")} value={row.property}
              onChange={(event) => updateRow(index, { property: event.currentTarget.value })}>
              <option value="">{t("bases.chooseProperty", "Choose a property…")}</option>
              {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
            </select>
            <select aria-label={t("bases.filterOperator", "Condition")} value={row.operator}
              onChange={(event) => updateRow(index, { operator: event.currentTarget.value as OperatorId })}>
              {OPERATORS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>
            {row.operator !== "has" && row.operator !== "missing"
              ? <input aria-label={t("bases.filterValue", "Value")} value={row.value} placeholder={t("bases.filterValueHint", "Value")}
                  onChange={(event) => updateRow(index, { value: event.currentTarget.value })} />
              : <span className="base-filter-row-note">{t("bases.filterAnyValue", "any value")}</span>}
            <button type="button" className="icobtn" aria-label={t("bases.removeFilter", "Remove filter")}
              onClick={() => { filtersTouched.current = true; setRows((currentRows) => currentRows.filter((_, rowIndex) => rowIndex !== index)); }}>
              <Icon name="x" />
            </button>
          </div>
        ))}
        {rows.some((row) => row.raw) && <p className="instruction">{t("bases.filterAdvanced", "Some saved filters are advanced expressions. They are kept as written until you edit that row.")}</p>}
        <button type="button" className="secondary" disabled={saving}
          onClick={() => { filtersTouched.current = true; setRows((currentRows) => [...currentRows, { property: "", operator: "eq", value: "" }]); }}>
          <Icon name="plus" />{t("bases.addFilter", "Add a filter")}
        </button>
      </fieldset>

      <fieldset className="base-definition-columns">
        <legend>{t("bases.viewColumns", "Columns")}</legend>
        <div className="base-chip-list">
          {order.map((id, index) => (
            <span className={`base-chip${dragOver?.list === "order" && dragOver.index === index ? " drag-over" : ""}${dragChip?.list === "order" && dragChip.index === index ? " dragging" : ""}`}
              key={`${id}-${index}`} data-chip={id} {...chipDragProps("order", index)}>
              <span className="base-chip-grip" aria-hidden="true"><Icon name="grip" /></span>
              {columnName(id)}
              <button type="button" className="icobtn" aria-label={t("bases.removeColumn", "Remove column")}
                onClick={() => { orderTouched.current = true; setOrder((currentOrder) => currentOrder.filter((_, columnIndex) => columnIndex !== index)); }}>
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
        <div className="base-chip-add">
          <select aria-label={t("bases.addColumn", "Add a column")} value=""
            onChange={(event) => { if (event.currentTarget.value) addColumn(event.currentTarget.value); }}>
            <option value="">{t("bases.addColumn", "Add a column…")}</option>
            {result.columns.filter((column) => !order.includes(column.id)).map((column) => (
              <option key={column.id} value={column.id}>{column.name}</option>
            ))}
          </select>
        </div>
        <p className="instruction">{t("bases.columnsHint", "Columns appear left to right in this order.")}</p>
      </fieldset>

      <div className="base-definition-grid">
        <label>{t("bases.viewGroupBy", "Group by")}
          <select value={groupBy} onChange={(event) => setGroupBy(event.currentTarget.value)}>
            <option value="">{t("bases.noGrouping", "No grouping")}</option>
            {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
          </select>
        </label>
        {["calendar", "timeline"].includes(kind) && (
          <label>{t("bases.viewDateField", "Date field")}
            <select aria-label={t("bases.viewDateField", "Date field")} value={dateField} onChange={(event) => setDateField(event.currentTarget.value)}>
              <option value="">{t("bases.chooseProperty", "Choose a property…")}</option>
              {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
            </select>
          </label>
        )}
        {kind === "timeline" && (
          <label>{t("bases.viewEndField", "End date")}
            <select aria-label={t("bases.viewEndField", "End date")} value={endField} onChange={(event) => setEndField(event.currentTarget.value)}>
              <option value="">{t("bases.noEndDate", "None")}</option>
              {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
            </select>
          </label>
        )}
        {kind === "gallery" && (
          <label>{t("bases.viewCoverImage", "Cover image")}
            <select aria-label={t("bases.viewCoverImage", "Cover image")} value={coverImage} onChange={(event) => setCoverImage(event.currentTarget.value)}>
              <option value="">{t("bases.noCover", "None")}</option>
              {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
            </select>
          </label>
        )}
        <label>{t("bases.viewSort", "Sort by")}
          <select value={sortProperty} onChange={(event) => setSortProperty(event.currentTarget.value)}>
            <option value="">{t("bases.noSort", "None")}</option>
            {result.columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
          </select>
        </label>
        <label>{t("bases.viewDirection", "Direction")}
          <select value={ascending ? "asc" : "desc"} disabled={!sortProperty}
            onChange={(event) => setAscending(event.currentTarget.value === "asc")}>
            <option value="asc">{t("bases.ascending", "Ascending")}</option>
            <option value="desc">{t("bases.descending", "Descending")}</option>
          </select>
        </label>
        <label>{t("bases.viewLimit", "Row limit")}
          <input type="number" min={1} value={limit} placeholder={t("bases.noLimit", "No limit")}
            onChange={(event) => setLimit(event.currentTarget.value)} />
        </label>
      </div>

      <fieldset className="base-definition-groups">
        <legend>{t("bases.viewGroupOrder", "Group order")}</legend>
        <div className="base-chip-list">
          {groupOrder.map((value, index) => (
            <span className={`base-chip${dragOver?.list === "groups" && dragOver.index === index ? " drag-over" : ""}${dragChip?.list === "groups" && dragChip.index === index ? " dragging" : ""}`}
              key={`${value}-${index}`} data-chip={value} {...chipDragProps("groups", index)}>
              <span className="base-chip-grip" aria-hidden="true"><Icon name="grip" /></span>
              {value}
              <button type="button" className="icobtn" aria-label={t("bases.removeGroupValue", "Remove group value")}
                onClick={() => { groupTouched.current = true; setGroupOrder((currentGroups) => currentGroups.filter((_, groupIndex) => groupIndex !== index)); }}>
                <Icon name="x" />
              </button>
            </span>
          ))}
          {groupOrder.length === 0 && <span className="instruction">{t("bases.groupOrderDefault", "Default order")}</span>}
        </div>
        <div className="base-chip-add">
          <input aria-label={t("bases.addGroupValue", "Add a group value")} value={groupDraft} placeholder={t("bases.groupValueHint", "e.g. Todo")}
            onChange={(event) => setGroupDraft(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addGroupValue(groupDraft); } }} />
          <button type="button" className="secondary" onClick={() => addGroupValue(groupDraft)}>{t("common.add", "Add")}</button>
        </div>
      </fieldset>

      {problem && <p className="obj-problem" role="alert">{problem}</p>}
      <div className="actions">
        <button type="submit" disabled={saving || !host.planBaseViewEdit || (!path && !host.createBaseFile)}>
          {t("common.save", "Save")}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>
  );
}
