import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, type BaseResult, type BaseViewEdit, type NoteHost } from "./host";
import { t } from "./i18n";

// A small form over the saved `.base` file. The core plans byte patches for
// the fields we change; every other key and every other view stays as it was.

function unquote(text: string): string {
  const value = text.trim();
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
  return value;
}

/** Reads the YAML `groupOrder` of one view for the form's initial value. */
function readGroupOrder(source: string, view: number): string[] {
  const lines = source.split(/\r?\n/);
  const views = lines.findIndex((line) => line.trim() === "views:");
  if (views < 0) return [];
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
      end = index;
      break;
    }
  }
  if (start < 0) return [];
  const key = lines.findIndex((line, index) =>
    index > start && index < end && line.startsWith("    groupOrder:"));
  if (key < 0) return [];
  const inline = /^    groupOrder:\s*\[(.*)\]\s*$/.exec(lines[key]);
  if (inline) return inline[1].split(",").map(unquote).filter(Boolean);
  const values: string[] = [];
  for (let index = key + 1; index < end; index += 1) {
    const item = /^      -\s+(.*)$/.exec(lines[index]);
    if (!item) break;
    values.push(unquote(item[1]));
  }
  return values;
}

export function BaseDefinitionEditor({ host, path, result, view, onSaved, onCancel }: {
  host: NoteHost;
  path: string | null;
  result: BaseResult;
  view: number;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const current = result.views[view];
  const [kind, setKind] = useState(current?.type ?? "table");
  const [name, setName] = useState(current?.name ?? "");
  const [filters, setFilters] = useState("");
  const [order, setOrder] = useState(result.columns.map((column) => column.id).join(", "));
  const [groupOrder, setGroupOrder] = useState("");
  const [initialGroupOrder, setInitialGroupOrder] = useState("");
  const [sortProperty, setSortProperty] = useState("");
  const [ascending, setAscending] = useState(true);
  const [limit, setLimit] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const groupTouched = useRef(false);

  // The evaluator reports groupOrder as unsupported, so it is not in the
  // query result. Read the saved source to show the value we will patch; a
  // value typed before the read resolves must not be overwritten.
  useEffect(() => {
    let live = true;
    groupTouched.current = false;
    if (!path) return;
    host.readNote(path).then(
      (note) => {
        if (live) {
          const value = readGroupOrder(note.source, view).join(", ");
          setInitialGroupOrder(value);
          if (!groupTouched.current) setGroupOrder(value);
        }
      },
      () => {},
    );
    return () => { live = false; };
  }, [host, path, view]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!path || !host.planBaseViewEdit) return;
    setSaving(true);
    setProblem("");
    try {
      // Only fields the user changed are sent: unrelated keys stay untouched.
      const edit: BaseViewEdit = { view };
      if (kind !== (current?.type ?? "table")) edit.kind = kind;
      if (name !== (current?.name ?? "")) edit.name = name;
      if (filters.trim()) edit.filters = filters.split("\n").map((line) => line.trim()).filter(Boolean);
      const initialOrder = result.columns.map((column) => column.id).join(", ");
      if (order !== initialOrder) edit.order = order.split(",").map((item) => item.trim()).filter(Boolean);
      if (groupOrder.trim() !== initialGroupOrder.trim()) {
        edit.groupOrder = groupOrder.split(",").map((item) => item.trim()).filter(Boolean);
      }
      if (sortProperty) edit.sort = [[sortProperty, ascending]];
      if (limit.trim()) edit.limit = Number(limit);
      if (Object.keys(edit).length === 1) { onSaved(); return; }
      const note = await host.readNote(path);
      const patches = await host.planBaseViewEdit(note.source, edit);
      await host.editNote({
        path: note.path,
        revision: note.revision,
        patches: patches.map((patch) => ({
          startByte: patch.startByte, endByte: patch.endByte, replacement: patch.replacement,
        })),
      });
      onSaved();
    } catch (error) {
      setProblem(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <form className="base-definition" aria-label={t("bases.definition", "View definition")} onSubmit={(event) => void save(event)}>
      <div className="base-definition-grid">
        <label>{t("bases.viewType", "View type")}
          <select value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
            {["table", "list", "cards"].map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label>{t("bases.viewName", "Name")}
          <input value={name} placeholder={kind} onChange={(event) => setName(event.currentTarget.value)} />
        </label>
        <label className="wide">{t("bases.viewFilters", "Filters (one expression per line)")}
          <textarea rows={2} value={filters} placeholder={'type == "Project"'}
            onChange={(event) => setFilters(event.currentTarget.value)} />
        </label>
        <label className="wide">{t("bases.viewColumns", "Columns (comma separated)")}
          <input value={order} onChange={(event) => setOrder(event.currentTarget.value)} />
        </label>
        <label className="wide">{t("bases.viewGroupOrder", "Group order (comma separated)")}
          <input value={groupOrder} placeholder={t("bases.defaultGroupOrder", "Default")}
            onChange={(event) => { groupTouched.current = true; setGroupOrder(event.currentTarget.value); }} />
        </label>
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
      {problem && <p className="obj-problem" role="alert">{problem}</p>}
      <div className="actions">
        <button type="submit" disabled={saving || !path || !host.planBaseViewEdit}>
          {t("common.save", "Save")}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>{t("common.cancel", "Cancel")}</button>
      </div>
      {!path && <p className="instruction">{t("bases.definitionNeedsFile", "Save the automatic base as a .base file before editing its definition.")}</p>}
    </form>
  );
}
