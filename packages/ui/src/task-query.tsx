import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Popover, boxOf } from "./base-popover";
import { errorMessage, type NoteHost, type TasksQueryResult, type VaultTask } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import type { Box } from "./menu-anchor";
import { useIsMobile } from "./mobile";
import { StatusButton, TaskChips, TaskDetail, TaskMenuButton, useTaskStore, type TaskStore } from "./task-parts";
import {
  DATE_WORDS, DETAILS, NEW_RULE, PRIORITY_VALUES, QUERY_GROUPS, QUERY_SORTS, RULE_FIELDS, STATUS_VALUES, kindOf, needsValue, newLevels, opLabel, opsOf,
  parseQuery, queryText, queryTitle, ruleFor, saysSomething, type QueryDraft, type QueryItem, type Rule, type RuleField, type RuleOp,
} from "./task-query-model";
import { groupTitle, isCancelled, isDone, localDate, noteName, plainTitle, priorityLabel, taskKey, urgency } from "./tasks-model";
import { useFoundTasks } from "./use-found-tasks.ts";
import { shownPath } from "./note-names.ts";

// A `tasks` block in a note: a live list from the whole vault, and the window
// that sets it by clicking. The core reads the query and answers it.

export function TaskQueryBlock({ host, source, path, refresh, onEdit }: {
  host: NoteHost;
  source: string;
  /** The note the block stands in: a query may speak of it. */
  path: string;
  refresh?: number;
  /** Writes the block's words; absent where the note cannot be changed. */
  onEdit?: (query: string) => Promise<boolean>;
}) {
  const store = useTaskStore();
  const [result, setResult] = useState<TasksQueryResult | null>(null);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<{ at: Box; draft: QueryDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = edit ? queryText(edit.draft) : source;
  const today = store?.today ?? localDate(new Date());
  const tasks = store?.tasks;
  useEffect(() => {
    if (!host.queryTasks) return;
    let active = true;
    // Typing in the builder asks once it rests; the old list stays until the new one is here.
    const timer = window.setTimeout(() => void host.queryTasks!(shown, today, path).then(
      (value) => { if (active) { setResult(value); setError(""); } },
      (failure) => { if (active) { setResult(null); setError(errorMessage(failure)); } },
    ), edit ? 200 : 0);
    return () => { active = false; window.clearTimeout(timer); };
    // `tasks` stands for "the vault's tasks changed".
  }, [host, shown, path, today, refresh, tasks]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = edit ? edit.draft.title : queryTitle(source);
  const label = title || t("tasks.query", "Task overview");
  if (!host.queryTasks || !store) return <section className="task-query" aria-label={label}>
    <p role="status">{t("tasks.queryUnavailable", "Task queries are not available in this app.")}</p>
  </section>;

  async function finish(draft: QueryDraft) {
    const next = queryText(draft);
    if (next === queryText(parseQuery(source)) || !onEdit) { setEdit(null); return; }
    setSaving(true);
    const ok = await onEdit(next).catch(() => false);
    setSaving(false);
    if (ok) setEdit(null);
  }

  const groups = result?.groups?.length ? result.groups : [{ key: "", keys: [], tasks: result?.tasks ?? [] }];
  const total = result?.total ?? result?.tasks.length ?? 0;
  const count = result?.tasks.length ?? 0;
  return <section className="task-query" aria-label={label} data-short={result?.short || undefined} aria-busy={result === null && !error}>
    <header>
      <b>{label}</b>
      {onEdit && <button type="button" className="task-query-edit" aria-haspopup="dialog" disabled={saving}
        onClick={(event) => setEdit({ at: boxOf(event.currentTarget), draft: parseQuery(source) })}><Icon name="filter" />{t("query.edit", "Edit overview")}</button>}
    </header>
    {error && <p role="alert" className="tproblem">{error}</p>}
    {result?.explain && <pre className="task-query-explain">{result.explain.join("\n")}</pre>}
    {result && count === 0 && <p className="mut">{t("query.empty", "No task matches.")}</p>}
    {groups.map((group, index) => <div key={index} className="task-query-group">
      {newLevels(group.keys ?? [group.key], index ? groups[index - 1].keys ?? [groups[index - 1].key] : undefined)
        .filter(({ key }) => groupTitle(key)).map(({ level, key }) => <h4 key={level} data-level={level}>{groupTitle(key)}</h4>)}
      {result && <Rows tasks={group.tasks} result={result} store={store} canWrite={store.canWrite} />}
    </div>)}
    {result && count > 0 && !result.hide?.includes("task count") && <small className="mut">{count < total
      ? t("query.countOf", "{count} of {total} tasks", { count, total }) : count === 1 ? t("query.countOne", "1 task") : t("query.count", "{count} tasks", { count })}</small>}
    {edit && <QueryBuilder at={edit.at} draft={edit.draft} onChange={(draft) => setEdit({ ...edit, draft })}
      onClose={() => void finish(edit.draft)} onDismiss={() => setEdit(null)} />}
  </section>;
}

/** What stands under a task in its note, for `show tree`. */
function subtasks(task: VaultTask, all: VaultTask[]): VaultTask[] {
  if (task.object) return [];
  const own = all.filter((other) => !other.object && other.path === task.path && other.start_byte > task.start_byte).sort((a, b) => a.start_byte - b.start_byte);
  const end = own.findIndex((other) => (other.indent ?? 0) <= (task.indent ?? 0));
  return end < 0 ? own : own.slice(0, end);
}

function Rows({ tasks, result, store, canWrite }: { tasks: VaultTask[]; result: TasksQueryResult; store: TaskStore; canWrite: boolean }) {
  const hidden = useMemo(() => new Set(result.hide ?? []), [result]);
  const tree = !!result.show?.includes("tree");
  // Of very many tasks the list has only some: those of these notes are asked for.
  const beside = useFoundTasks(store.host, tree && store.cut ? { global_filter: store.filter || null, today: store.today, paths: [...new Set(tasks.map((task) => task.path))] } : null, store.tasks);
  const all = store.cut ? beside?.tasks ?? [] : store.tasks;
  const nested = useMemo(() => {
    const under = new Map<string, VaultTask[]>();
    if (tree) for (const task of tasks) under.set(taskKey(task), subtasks(task, all));
    return under;
  }, [tree, tasks, all]);
  const inside = new Set([...nested.values()].flat().map(taskKey));
  const { actions } = store;
  const row = (task: VaultTask, depth: number) => <li key={`${taskKey(task)}:${depth}`} className="trow" data-task={taskKey(task)}
    style={depth ? { paddingLeft: `calc(var(--space-6) * ${depth})` } : undefined}><div className="trow-in">
    <StatusButton task={task} canWrite={canWrite} onStatus={(status) => void actions.setStatus(task, status)} />
    <button type="button" className={isDone(task) || isCancelled(task) ? "ttl done" : "ttl"} onClick={() => (canWrite ? store.edit(task) : store.open(task))}>{plainTitle(task)}</button>
    <span className="tchips"><TaskChips task={task} hidden={hidden} created onChange={canWrite ? (change) => void actions.update(task, change) : undefined}
      onWait={(other) => void actions.waitFor(task, other, store.tasks)} />
      {result.show?.includes("urgency") && <span className="tchip">{urgency(task, store.today).toFixed(1)}</span>}</span>
    {!hidden.has("backlink") && !hidden.has("backlinks") && <button type="button" className="tsrc" data-note-path={task.path} title={shownPath(task.path)}
      onClick={() => store.open(task)}>{noteName(task.path)}</button>}
    {canWrite && !hidden.has("edit button") && <TaskMenuButton task={task} actions={actions} open />}
    {!result.short && <TaskDetail task={task} onOpen={() => (canWrite ? store.edit(task) : store.open(task))} />}
  </div></li>;
  return <ul className="task-query-rows">{tasks.filter((task) => !inside.has(taskKey(task))).flatMap((task) =>
    [row(task, 0), ...(nested.get(taskKey(task)) ?? []).map((child) => row(child, Math.max(1, (child.indent ?? 0) - (task.indent ?? 0))))])}</ul>;
}

/** The window that sets an overview: conditions, order, groups and details. The list behind it follows. */
function QueryBuilder({ at, draft, onChange, onClose, onDismiss }: {
  at: Box; draft: QueryDraft; onChange: (draft: QueryDraft) => void; onClose: () => void; onDismiss: () => void;
}) {
  const phone = useIsMobile();
  const dates = useId();
  const tags = useId();
  const store = useTaskStore();
  const known = [...new Set((store?.tasks ?? []).flatMap((task) => task.tags))].sort();
  const items = (next: QueryItem[]) => onChange({ ...draft, items: next });
  const put = (index: number, item: QueryItem | null) => items(draft.items.flatMap((old, at) => (at !== index ? [old] : item ? [item] : [])));
  const lists = { dates, tags };
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return createPortal(<div className="task-pop" onClick={stop} onPointerDown={stop} onMouseDown={stop} onKeyDown={stop}>
    <Popover label={t("query.which", "Which tasks to show")} title={t("query.which", "Which tasks to show")} anchor={at} sheet={phone} wide onClose={onClose} onDismiss={onDismiss}>
      <div className="query-builder">
        <label>{t("query.title", "Title")}<input value={draft.title} placeholder={t("tasks.query", "Task overview")}
          onChange={(event) => onChange({ ...draft, title: event.currentTarget.value })} /></label>
        {draft.items.map((item, index) => {
          if (item.kind === "other") return saysSomething(item.line) ? <div key={index} className="query-rule" data-kept="">
            <input aria-label={t("query.kept", "Condition in words")} value={item.line} spellCheck={false} readOnly={item.line.includes("\n")}
              onChange={(event) => put(index, { ...item, line: event.currentTarget.value })} />
            <Remove onClick={() => put(index, null)} /></div> : null;
          if (item.kind === "rule") return <RuleRow key={index} rule={item.rule} lists={lists} onChange={(rule) => put(index, { ...item, rule })}
            onRemove={() => put(index, null)} />;
          return <fieldset key={index} className="query-group">
            <legend><select aria-label={t("query.join", "How the group joins")} value={item.join}
              onChange={(event) => put(index, { ...item, join: event.currentTarget.value as "AND" | "OR" })}>
              <option value="OR">{t("query.any", "Any of these")}</option><option value="AND">{t("query.all", "All of these")}</option></select></legend>
            {item.rules.map((rule, at) => <RuleRow key={at} rule={rule} lists={lists}
              onChange={(next) => put(index, { ...item, rules: item.rules.map((old, own) => (own === at ? next : old)) })}
              onRemove={() => put(index, item.rules.length > 1 ? { ...item, rules: item.rules.filter((_, own) => own !== at) } : null)} />)}
            <button type="button" className="ghost" onClick={() => put(index, { ...item, rules: [...item.rules, ruleFor("due")] })}>
              <Icon name="plus" />{t("query.addRule", "Condition")}</button>
          </fieldset>;
        })}
        <div className="actions">
          <button type="button" className="secondary" onClick={() => items([...draft.items, { kind: "rule", rule: draft.items.length ? ruleFor("due") : NEW_RULE }])}>
            <Icon name="plus" />{t("query.addRule", "Condition")}</button>
          <button type="button" className="secondary" onClick={() => items([...draft.items, { kind: "group", join: "OR", rules: [ruleFor("due"), ruleFor("priority")] }])}>
            <Icon name="plus" />{t("query.addGroup", "And / or group")}</button>
        </div>
        <div className="task-form-grid">
          <label>{t("query.sortBy", "Sort by")}<span className="query-sort"><select value={draft.sort} onChange={(event) => onChange({ ...draft, sort: event.currentTarget.value })}>
            <option value="">{t("query.sortDefault", "Standard order")}</option>{QUERY_SORTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select>
            {draft.sort && <button type="button" className="icobtn" aria-pressed={draft.sortReverse} aria-label={t("query.reverse", "Reverse the order")}
              title={t("query.reverse", "Reverse the order")} onClick={() => onChange({ ...draft, sortReverse: !draft.sortReverse })}><Icon name="sort" /></button>}</span></label>
          <label>{t("query.groupBy", "Group by")}<select value={draft.group} onChange={(event) => onChange({ ...draft, group: event.currentTarget.value })}>
            <option value="">{t("query.noGroup", "No groups")}</option>{QUERY_GROUPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label>{t("query.limit", "At most")}<input inputMode="numeric" value={draft.limit} placeholder={t("query.noLimit", "No limit")}
            onChange={(event) => onChange({ ...draft, limit: event.currentTarget.value.replace(/\D/g, "").slice(0, 5) })} /></label>
          <details><summary>{t("query.details", "Shown details")}<span>{t("query.detailsOf", "{shown} of {all}", { shown: DETAILS.length - draft.hide.length, all: DETAILS.length })}<Icon name="chevron" /></span></summary>
            {DETAILS.map(({ id, label }) => <label key={id} className="tcheckline"><input type="checkbox" checked={!draft.hide.includes(id)}
              onChange={(event) => onChange({ ...draft, hide: event.currentTarget.checked ? draft.hide.filter((name) => name !== id) : [...draft.hide, id] })} />{label}</label>)}
          </details>
        </div>
        <datalist id={dates}>{DATE_WORDS.map((word) => <option key={word} value={word} />)}</datalist>
        <datalist id={tags}>{known.map((tag) => <option key={tag} value={tag} />)}</datalist>
        {!phone && <div className="actions end"><button type="button" className="ghost" onClick={onDismiss}>{t("common.cancel", "Cancel")}</button>
          <button type="button" onClick={onClose}>{t("common.save", "Save")}</button></div>}
      </div>
    </Popover>
  </div>, document.body);
}

function Remove({ onClick }: { onClick: () => void }) {
  return <button type="button" className="icobtn" aria-label={t("query.remove", "Remove condition")} onClick={onClick}><Icon name="x" /></button>;
}

function RuleRow({ rule, lists, onChange, onRemove }: {
  rule: Rule; lists: { dates: string; tags: string }; onChange: (rule: Rule) => void; onRemove: () => void;
}) {
  const kind = kindOf(rule.field);
  const label = t("query.value", "Value");
  const set = (value: string) => onChange({ ...rule, value });
  const choices = kind === "status" ? STATUS_VALUES : kind === "priority"
    ? PRIORITY_VALUES.map((id) => ({ id, label: id === "none" ? t("tasks.noPriority", "No priority") : priorityLabel(id) })) : null;
  return <div className="query-rule">
    <select aria-label={t("query.field", "Condition on")} value={rule.field} onChange={(event) => onChange(ruleFor(event.currentTarget.value as RuleField))}>
      {RULE_FIELDS.map(({ id, label: name }) => <option key={id} value={id}>{name}</option>)}</select>
    <select aria-label={t("query.op", "How")} value={rule.op} onChange={(event) => onChange({ ...rule, op: event.currentTarget.value as RuleOp })}>
      {opsOf(rule.field).map((op) => <option key={op} value={op}>{opLabel(rule.field, op)}</option>)}</select>
    {!needsValue(rule) ? <span /> : choices
      ? <select aria-label={label} value={rule.value} onChange={(event) => set(event.currentTarget.value)}>{choices.map(({ id, label: name }) => <option key={id} value={id}>{name}</option>)}</select>
      : <input aria-label={label} value={rule.value} list={kind === "date" ? lists.dates : kind === "tags" ? lists.tags : undefined} spellCheck={false} autoCapitalize="off"
        placeholder={kind === "date" ? t("query.dateHint", "today, 2026-12-31") : t("query.textHint", "words")} onChange={(event) => set(event.currentTarget.value)} />}
    <Remove onClick={onRemove} />
  </div>;
}
