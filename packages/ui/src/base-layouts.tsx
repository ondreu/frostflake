import { reordered, useReorder } from "./reorder.ts";
import { hasProperties } from "./companion.ts";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { isImageName } from "./attachment-paths.ts";
import {
  addDays, addMonths, movedValue, columnProperty, dateLabel, dayOf, daysBetween, isBlank, longDay, monthDays, monthLabel, readFilter, sameColumn,
  summaryLabel, todayIso, weekdayLabel, weekStart, cellOf, cellText, type PropertyChoice, type ValueKind,
} from "./base-model.ts";
import { KIND_ICONS, Value, editable } from "./base-values";
import { cellValue, copyText, keepsValue, type CellEdit } from "./base-cells.ts";
import { canDragRow } from "./base-write.ts";
import { escapeCell, unescapeCell } from "./grid-parity.ts";
import { PopMenu, pointBox, type MenuPoint, type PopItem } from "./pop-menu";
import { cardTitle, opensHere } from "./display-copy.ts";
import { errorMessage, type BaseResult, type BaseRow, type Json, type NoteHost } from "./host";
import { isStopped, MOST_CELL_ROWS, type BaseRows, type RowList } from "./base-rows.ts";
import { NOT_HERE, useCellSelection } from "./cell-selection";
import { ALL, StretchBar, stretchOf, useRowWindow, useStretch } from "./row-window";
import { useNoteWords } from "./task-parts";
import { t } from "./i18n";
import { carryCard } from "./drag-picture.ts";
import { FileIcon } from "./file-icon";
import { Icon, iconFor } from "./icons";
import { isTagsKey } from "./open-tag";
import { MediaValue, MediaView, useNear } from "./media-view";
import { beginningOf, firstPicture, partsOf } from "./note-parts.ts";
import { mediaOf, mediaRole, ownPicture, type Media } from "./object-media.ts";

const CanvasPicture = lazy(() => import("./canvas-picture").then((module) => ({ default: module.CanvasPicture })));
const NoteBeginning = lazy(() => import("./note-beginning-view").then((module) => ({ default: module.NoteBeginning })));
const DrawingPicture = lazy(() => import("./drawing-embed").then((module) => ({ default: module.DrawingPicture })));

const isPdf = (name: string) => /\.pdf$/i.test(name);

// The seven layouts. They draw the rows near the screen and say what was
// clicked; saving, menus and settings belong to BaseView.

export type Row = BaseRow;
export type LayoutProps = {
  host: NoteHost;
  /** What the view is; its rows are in `rows`. */
  result: BaseResult;
  rows: BaseRows;
  /** On paper everything is drawn, as far as it was read. */
  print: boolean;
  choices: PropertyChoice[];
  canWrite: boolean;
  /** Settings can be changed (kept for the session when they cannot be saved). */
  canArrange: boolean;
  mobile: boolean;
  relative: boolean;
  loadRemote: boolean;
  selected: ReadonlySet<string> | null;
  onSelect: (path: string, on: boolean) => void;
  /** Follows a link in a value. */
  onOpen: (path: string) => void;
  /** Opens the file of a row: here, or in the system's app. */
  onOpenRow: (path: string) => void;
  /** What a row's own menu has besides the cells'. */
  rowItems?: (path: string) => PopItem[];
  /** Opens the value editor of one property, at the element that shows it. */
  onEdit: (row: Row, column: string, at: Element) => void;
  onSet: (row: Row, column: string, value: Json) => void;
  onColumn: (column: string, event: MouseEvent<HTMLButtonElement>) => void;
  onResize: (column: string, width: number) => void;
  /** Every shown column, in its new order. */
  onColumns: (columns: string[]) => void;
  /** Every shown group, in its new order. */
  onGroups: (groups: Json[]) => void;
  onSummary: (column: string, event: MouseEvent<HTMLButtonElement>) => void;
  onNew?: (preset: Record<string, Json>, event: MouseEvent<HTMLButtonElement>) => void;
  onSettings: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Writes several cells as one change with one Undo; `left` says what was not written and why. Says whether anything was saved. */
  onCells?: (cells: CellEdit[], left: string) => Promise<boolean>;
};

const NAME_COLUMNS = new Set(["file.name", "file.basename", "file.file"]);
const isName = (id: string) => NAME_COLUMNS.has(id);
export const rowTitle = (row: Row): string => cardTitle(row.path);
const starsOf = (choices: PropertyChoice[], id: string): number | undefined => choices.find((choice) => sameColumn(choice.id, id))?.stars;
const iconOf = (choices: PropertyChoice[], id: string, kind: ValueKind) => {
  const icon = choices.find((choice) => sameColumn(choice.id, id))?.icon;
  return icon ? iconFor(icon) : KIND_ICONS[kind];
};
const kindOf = (choices: PropertyChoice[], id: string): ValueKind => choices.find((choice) => sameColumn(choice.id, id))?.kind ?? "text";
export const canEdit = (row: Row, column: string, value: Json | undefined): boolean =>
  hasProperties(row.path) && columnProperty(column) !== null && editable(value);
const keyOf = (key: Json): string => key === null || key === "" ? "" : JSON.stringify(key);

function Title({ row, onOpen }: { row: Row; onOpen: (path: string) => void }) {
  // A file of another app says with its ending what it is.
  return <button type="button" className="bv-title base-open" data-note-path={row.path} title={row.path} onClick={() => onOpen(row.path)}>{opensHere(row.path) ? rowTitle(row) : row.path.split("/").pop()}</button>;
}

function Checkbox({ row, column, name, value, disabled, onSet }: { row: Row; column: string; name: string; value: Json; disabled: boolean; onSet: LayoutProps["onSet"] }) {
  return <input type="checkbox" className="prop-check" checked={value === true} disabled={disabled} aria-label={`${name}: ${rowTitle(row)}`}
    onChange={(event) => onSet(row, column, event.currentTarget.checked)} />;
}

/** A cover or a picture shows itself beside its words. */
function MediaCell({ row, column, value, props, children }: { row: Row; column: string; value: Json; props: LayoutProps; children: ReactNode }) {
  const media = mediaRole(column) ? mediaOf(value) : null;
  return media ? <MediaValue host={props.host} from={row.path} media={media} loadRemote={props.loadRemote}>{children}</MediaValue> : <>{children}</>;
}

/** A property in a card or list row: shown when it has a value, edited by a click on it. */
function Prop({ row, index, named = false, props }: { row: Row; index: number; named?: boolean; props: LayoutProps }) {
  const column = props.result.columns[index];
  const value = row.cells[index];
  const kind = kindOf(props.choices, column.id);
  const edits = props.canWrite && canEdit(row, column.id, value);
  if (isBlank(value) && kind !== "checkbox") return null;
  if (kind === "checkbox" && (value === null || typeof value === "boolean")) {
    return <label className="bv-prop bv-check"><Checkbox row={row} column={column.id} name={column.name} value={value} disabled={!edits} onSet={props.onSet} /><span>{column.name}</span></label>;
  }
  const stars = starsOf(props.choices, column.id);
  const shown = <MediaCell row={row} column={column.id} value={value} props={props}><Value value={value} kind={kind} tags={isTagsKey(column.id)} stars={stars} relative={props.relative} onOpen={props.onOpen} onUrl={(url) => void props.host.openUrl(url)} /></MediaCell>;
  return <span className="bv-prop" title={column.name}>
    {(named || (kind === "number" && !stars)) && <span className="bv-prop-name">{column.name}</span>}
    {edits ? <span role="button" tabIndex={0} className="bv-edit" aria-label={t("bases.editCell", "Edit {column} of {row}", { column: column.name, row: rowTitle(row) })}
      onClick={(event) => props.onEdit(row, column.id, event.currentTarget)}
      onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); props.onEdit(row, column.id, event.currentTarget); } }}>{shown}</span> : shown}
  </span>;
}

const shownProps = (result: BaseResult, except?: string | null) => result.columns
  .map((column, index) => ({ id: column.id, index }))
  .filter(({ id }) => !isName(id) && !(except && sameColumn(id, except)));

function GroupKey({ value, props }: { value: Json; props: LayoutProps }) {
  const kind = props.result.groupBy ? kindOf(props.choices, props.result.groupBy) : "text";
  if (isBlank(value)) return <span className="bv-faint">{t("bases.noValueOf", "No {name}", { name: (props.choices.find((choice) => props.result.groupBy && sameColumn(choice.id, props.result.groupBy))?.name ?? t("bases.valueWord", "value")).toLowerCase() })}</span>;
  return <Value value={value} kind={kind} relative={props.relative} onOpen={props.onOpen} />;
}

/** The value a new note needs to land in a group; null when it cannot be given. */
function presetFor({ result, choices }: LayoutProps, key: Json): Record<string, Json> | null {
  if (!result.groupBy) return {};
  if (columnProperty(result.groupBy) === null) return null;
  const several = !Array.isArray(key) && choices.some((choice) => sameColumn(choice.id, result.groupBy!) && (choice.many || choice.kind === "list"));
  return isBlank(key) ? {} : { [result.groupBy]: several ? [key] : key };
}

function useFolded(result: BaseResult) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const grouped = result.groupBy !== null && result.groupBy !== undefined;
  return {
    grouped,
    isFolded: (key: Json) => grouped && folded.has(keyOf(key)),
    toggle: (key: Json) => setFolded((now) => {
      const next = new Set(now);
      if (!next.delete(keyOf(key))) next.add(keyOf(key));
      return next;
    }),
  };
}

type Group = BaseRows["groups"][number];
type Drawn = { ref: RefObject<never>; items: { at: number; row: Row | undefined }[]; before: number; after: number; /** Which part of a very long list this is. */ bar: ReactNode };
/** Brings a row of a list onto the screen, by list. */
type Reach = RefObject<Map<RowList, (at: number) => void>>;

/** Draws the rows of one list that are near the screen, and has them read. */
function Rows({ props, list, open = true, height, grid = false, lists = 1, reach, children }: {
  props: LayoutProps; list: RowList; open?: boolean;
  /** About how high a line is. */
  height: number;
  grid?: boolean; lists?: number; reach?: Reach; children: (drawn: Drawn) => ReactNode;
}) {
  const { rows, print } = props;
  const plain = print || rows.result.shown <= ALL;
  const count = !open ? 0 : print ? rows.given(list) : rows.count(list);
  const stretch = useStretch(count, stretchOf(height, lists, rows.result.shown), plain);
  const shown = useRowWindow(stretch.to - stretch.from, height, { off: plain, grid });
  const [from, to] = [stretch.from + shown.from, stretch.from + shown.to];
  useEffect(() => { rows.need(list, from, to); return () => rows.leave(list); }, [rows, list, from, to]);
  useEffect(() => {
    const all = reach?.current;
    if (!all) return;
    all.set(list, (at) => { if (at < stretch.from || at >= stretch.to) stretch.show(at); else shown.reveal(at - stretch.from); });
    return () => { all.delete(list); };
  });
  return <>{children({ ref: shown.box, before: shown.before, after: shown.after, items: Array.from({ length: to - from }, (_, index) => ({ at: from + index, row: rows.row(list, from + index) })),
    bar: stretch.split && <StretchBar from={stretch.from} to={stretch.to} count={count} size={stretch.size} show={stretch.show} /> })}</>;
}
const Space = ({ of: height }: { of: number }) => height > 0 ? <div data-space="" style={{ height }} aria-hidden="true" /> : null;

function GroupHead({ group, folded, toggle, props }: { group: Group; folded: boolean; toggle: () => void; props: LayoutProps }) {
  const preset = presetFor(props, group.key);
  return <span className="bv-group-head">
    <button type="button" className="icobtn bv-fold" aria-expanded={!folded} aria-label={folded ? t("bases.expand", "Show group") : t("bases.collapse", "Fold group")} onClick={toggle}><Icon name="chevron" /></button>
    <GroupKey value={group.key} props={props} /><span className="bv-count">{group.count}</span>
    {props.onNew && preset && <button type="button" className="icobtn" aria-label={t("bases.newInGroup", "New note in this group")}
      onClick={(event) => props.onNew!(preset, event)}><Icon name="plus" /></button>}
  </span>;
}

// ---------------------------------------------------------------------------
// Table

/** A column's width never depends on what is in it, so editing a cell moves nothing. */
const WIDTHS: Record<ValueKind, number> = {
  file: 260, text: 200, choice: 150, date: 130, datetime: 170, number: 120, checkbox: 110, list: 200, tags: 200, link: 180,
};
const NARROW: Partial<Record<ValueKind, number>> = { file: 170, text: 160, choice: 130, date: 110, list: 160, tags: 160, link: 140, checkbox: 90, number: 100 };

export function TableLayout(props: LayoutProps) {
  const { result, rows, choices, canWrite, canArrange, mobile } = props;
  const { grouped, isFolded, toggle } = useFolded(result);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const start = useRef({ x: 0, width: 0 });
  const dragging = useRef(false);
  // The dragged width stays until the saved one arrives, so the edge does not jump back.
  useEffect(() => { if (!dragging.current) setResizing(null); }, [result]);
  const kinds = result.columns.map((column) => kindOf(choices, column.id));
  const width = (id: string, kind: ValueKind) => resizing?.id === id ? resizing.width
    : Object.entries(result.definition.columnSize).find(([key]) => sameColumn(key, id))?.[1] ?? (mobile ? NARROW[kind] : undefined) ?? WIDTHS[kind];
  const widths = result.columns.map((column, index) => width(column.id, kinds[index]));
  const nameAt = result.columns.findIndex((column) => isName(column.id));
  const reorder = useReorder(result.columns.length, (from, to) => props.onColumns(reordered(result.columns.map((column) => column.id), from, to)), "across");
  const summary = (id: string) => result.summaries.find((item) => sameColumn(item.column, id));
  // The rows as they stand on the screen, one under another over all open groups:
  // `starts` is the line each group begins on.
  const open = rows.groups.map((group) => !isFolded(group.key));
  const starts: number[] = [];
  let lineCount = 0;
  rows.groups.forEach((group, at) => { starts.push(lineCount); if (open[at]) lineCount += group.count; });
  const placeOf = (line: number): { group: number; at: number } | null => {
    for (let group = starts.length - 1; group >= 0; group -= 1) if (open[group] && line >= starts[group]) return line - starts[group] < rows.groups[group].count ? { group, at: line - starts[group] } : null;
    return null;
  };
  const rowAt = (line: number): Row | undefined => { const place = placeOf(line); return place ? rows.row(place.group, place.at) : undefined; };
  const written = useMemo(() => new WeakMap<Row, string[]>(), [nameAt, choices, result]);
  const textOf = (row: Row) => {
    let text = written.get(row);
    if (!text) written.set(row, text = row.cells.map((value, index) => index === nameAt ? rowTitle(row) : escapeCell(copyText(value, kinds[index]))));
    return text;
  };
  const textsNow = () => {
    const all = new Array<string[]>(lineCount).fill(NOT_HERE);
    for (const [group, at, row] of rows.here()) if (open[group]) all[starts[group] + at] = textOf(row);
    return all;
  };
  const reach = useRef(new Map<RowList, (at: number) => void>());
  /** What was copied here, by its text: it goes back as the value it was, not read from text again. */
  const kept = useRef(new Map<string, { value: Json; from: ValueKind }>());
  const table = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ place: { row: number; column: number }; at: MenuPoint } | null>(null);
  const keep = (range: { top: number; bottom: number; left: number; right: number }) => {
    kept.current = new Map();
    for (let row = range.top; row <= range.bottom; row += 1) for (let column = range.left; column <= range.right; column += 1) {
      const value = rowAt(row)?.cells[column];
      if (column !== nameAt && !isBlank(value)) kept.current.set(copyText(value, kinds[column]), { value: value!, from: kinds[column] });
    }
  };
  const picked = useCellSelection({ rows: textsNow(), columns: result.columns.length, canWrite: canWrite && !!props.onCells, tells: true, empties: true,
    order: `${result.order} ${open.map(Number).join("")} ${result.columns.map((column) => column.id).join("\n")}`,
    load: async (blocks) => {
      const wanted = blocks.reduce((sum, { top, bottom }) => sum + bottom - top + 1, 0);
      if (wanted > MOST_CELL_ROWS) return t("bases.cellsTooMany", "That is {count} rows. Select at most {most} at once, or select the notes and set a property.", { count: wanted, most: MOST_CELL_ROWS });
      try {
        await rows.load(blocks.flatMap(({ top, bottom }) => rows.groups.flatMap((group, at) => {
          const [from, to] = [Math.max(top - starts[at], 0), Math.min(bottom + 1 - starts[at], group.count)];
          return open[at] && from < to ? [{ list: at, from, to }] : [];
        })));
        return textsNow();
      } catch (problem) { return isStopped(problem) ? t("grid.changed", "The table changed. Review the current cells and try again.") : errorMessage(problem); }
    },
    reveal: (line) => { const place = placeOf(line); if (place) reach.current.get(place.group)?.(place.at); },
    // A base has the rows its filters choose: a paste adds none.
    room: { rows: lineCount, columns: result.columns.length },
    onCopy: keep,
    write: (cells, act, from) => {
      if (act === "fill") keep(from);
      const edits: CellEdit[] = [];
      const [fixed, unread]: [string[], string[]] = [[], []];
      for (const { at, value: stored } of cells) {
        const [row, column] = [rowAt(at.row), result.columns[at.column]];
        const key = column && columnProperty(column.id);
        const now = row?.cells[at.column];
        if (!row || !column) continue;
        const text = unescapeCell(stored);
        if (!key || !canEdit(row, column.id, now)) { if (text || !isBlank(now)) fixed.push(column.name); continue; }
        const own = kept.current.get(text);
        let value = own && act !== "clear" && keepsValue(own.value, kinds[at.column], own.from) ? own.value : cellValue(kinds[at.column], text);
        // Several links are a list, also when only one is pasted.
        if (typeof value === "string" && choices.some((choice) => choice.many && sameColumn(choice.id, column.id))) value = [value];
        if (value === undefined) { unread.push(column.name); continue; }
        if (JSON.stringify(isBlank(value) ? null : value) !== JSON.stringify(isBlank(now) ? null : now)) edits.push({ path: row.path, key, value });
      }
      const names = (all: string[]) => [...new Set(all)].join(", ");
      return props.onCells!(edits, [
        fixed.length ? t("bases.cellsFixed", "{names} cannot be changed here.", { names: names(fixed) }) : "",
        unread.length ? t("bases.cellsUnread", "{count} values do not fit {names}.", { count: unread.length, names: names(unread) }) : "",
      ].filter(Boolean).join(" "));
    },
    open: ({ row, column }) => {
      const cell = table.current?.querySelector<HTMLElement>(`[data-at="${row}:${column}"]`);
      const box = cell?.querySelector<HTMLInputElement>("input.prop-check:not(.bv-select)");
      if (box) box.click();
      else if (column === nameAt) cell?.querySelector("button")?.click();
      else {
        const here = rowAt(row);
        if (cell && here && canEdit(here, result.columns[column].id, here.cells[column])) props.onEdit(here, result.columns[column].id, cell);
      }
    } });
  const menuItems = (place: { row: number; column: number }): PopItem[] => {
    const row = rowAt(place.row);
    const more = row && props.rowItems?.(row.path);
    return more?.length ? [...picked.items(place), "-", ...more] : picked.items(place);
  };
  return (
    <div className="bv-scroll" ref={table}>
      <table className="bv-table" {...picked.table} onContextMenu={(event) => {
        const place = (event.target as Element).closest<HTMLElement>("[data-at]")?.dataset.at?.split(":").map(Number);
        if (!place || (event.target as Element).closest("a, button, input")) return;
        event.preventDefault();
        event.stopPropagation();
        setMenu({ place: { row: place[0], column: place[1] }, at: pointBox(event.clientX, event.clientY) });
      }} style={{ minWidth: widths.reduce((sum, item) => sum + item, 0) }}>
        <colgroup>{result.columns.map((column, index) => <col key={column.id} style={{ width: widths[index] }} />)}<col /></colgroup>
        <thead><tr>{result.columns.map((column, index) => (
          <th key={column.id} {...(canArrange && !mobile ? reorder(index) : {})} onDragStart={canArrange && !mobile ? (event) => { if (dragging.current) event.preventDefault(); else reorder(index).onDragStart(event); } : undefined} scope="col" data-column={column.id} className={kinds[index] === "number" && !starsOf(choices, column.id) ? "bv-right" : undefined}>
            <button type="button" className="bv-head" disabled={!canArrange} title={column.name} onClick={(event) => props.onColumn(column.id, event)}>
              <Icon name={isName(column.id) ? "file" : iconOf(choices, column.id, kinds[index])} /><span>{column.name}</span></button>
            {canArrange && !mobile && <span className="bv-resize" aria-hidden="true"
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                const now = event.currentTarget.parentElement!.offsetWidth;
                start.current = { x: event.clientX, width: now };
                dragging.current = true;
                setResizing({ id: column.id, width: now });
              }}
              onPointerMove={(event) => { if (dragging.current && resizing?.id === column.id) setResizing({ id: column.id, width: Math.max(60, Math.round(start.current.width + event.clientX - start.current.x)) }); }}
              onPointerUp={() => { dragging.current = false; if (resizing && resizing.width !== start.current.width) props.onResize(column.id, resizing.width); else setResizing(null); }}
              onPointerCancel={() => { dragging.current = false; setResizing(null); }} />}
          </th>))}<td className="bv-fill" /></tr></thead>
        {rows.groups.map((group, at) => <Rows key={at} props={props} list={at} open={open[at]} height={40} lists={rows.groups.length} reach={reach}>{(drawn) => {
          const space = (height: number) => height > 0 && <tr data-space="" aria-hidden="true"><td colSpan={result.columns.length + 1} style={{ height, padding: 0, border: 0 }} /></tr>;
          return <tbody ref={drawn.ref}>
            {(grouped || drawn.bar) && <tr className="bv-group" data-head=""><th scope="rowgroup" colSpan={result.columns.length + 1}>
              {grouped && <GroupHead group={group} folded={!open[at]} toggle={() => toggle(group.key)} props={props} />}{drawn.bar}</th></tr>}
            {space(drawn.before)}
            {drawn.items.map(({ at: line, row }) => !row ? <tr key={line} className="bv-wait" aria-busy="true"><td colSpan={result.columns.length + 1} /></tr> : <tr key={row.path} data-path={row.path}>
              {result.columns.map((column, index) => {
                const place = { row: starts[at] + line, column: index };
                const value = row.cells[index];
                if (index === nameAt) return <th key={column.id} data-column-cell={columnProperty(column.id) ?? column.id} scope="row" tabIndex={-1} {...picked.cell(place)}><span className="bv-name">
                  {props.selected && <input type="checkbox" className="prop-check bv-select" data-on={props.selected.size > 0 || undefined} checked={props.selected.has(row.path)}
                    aria-label={t("bases.select", "Select {name}", { name: rowTitle(row) })} onChange={(event) => props.onSelect(row.path, event.currentTarget.checked)} />}
                  <Title row={row} onOpen={props.onOpenRow} /></span>{picked.grip(place)}</th>;
                const edits = canWrite && canEdit(row, column.id, value);
                const kind = kinds[index];
                const label = t("bases.editCell", "Edit {column} of {row}", { column: column.name, row: rowTitle(row) });
                if (columnProperty(column.id) !== null && (typeof value === "boolean" || (kind === "checkbox" && value === null))) {
                  return <td key={column.id} data-column-cell={columnProperty(column.id) ?? column.id} tabIndex={-1} {...picked.cell(place)}><Checkbox row={row} column={column.id} name={column.name} value={value} disabled={!edits} onSet={props.onSet} />{picked.grip(place)}</td>;
                }
                return <td key={column.id} data-column-cell={columnProperty(column.id) ?? column.id} {...picked.cell(place)} className={typeof value === "number" && !starsOf(choices, column.id) ? "bv-right" : undefined} data-edit={edits || undefined}
                  tabIndex={edits ? 0 : -1} aria-label={edits ? isBlank(value) ? label : `${label}: ${cellText(value)}` : undefined}
                  onClick={edits ? (event) => props.onEdit(row, column.id, event.currentTarget) : undefined}
                  onKeyDown={edits ? (event) => {
                    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === "F2")) { event.preventDefault(); props.onEdit(row, column.id, event.currentTarget); }
                  } : undefined}>
                  <div className="bv-cell">{isBlank(value) ? edits && <span className="bv-add">{t("bases.addValue", "Add")}</span>
                    : <MediaCell row={row} column={column.id} value={value} props={props}><Value value={value} kind={kind} tags={isTagsKey(column.id)} stars={starsOf(choices, column.id)} relative={props.relative} onOpen={props.onOpen} onUrl={(url) => void props.host.openUrl(url)} /></MediaCell>}</div>{picked.grip(place)}</td>;
              })}<td className="bv-fill" />
            </tr>)}
            {space(drawn.after)}
            {drawn.bar && <tr className="bv-group" data-tail=""><th colSpan={result.columns.length + 1}>{drawn.bar}</th></tr>}
          </tbody>;
        }}</Rows>)}
        {result.total > 0 && (result.summaries.length > 0 || (canArrange && !mobile)) && <tfoot><tr>{result.columns.map((column, index) => {
          const found = summary(column.id);
          const text = found && <>{summaryLabel(found.name)} <strong>{typeof found.value === "string" && dayOf(found.value) ? dateLabel(found.value)
            : typeof found.value === "number" ? <Value value={found.value} kind="number" relative={false} onOpen={props.onOpen} /> : cellText(found.value) || "–"}</strong></>;
          return <td key={column.id} className={kinds[index] === "number" ? "bv-right" : undefined}>{canArrange
            ? <button type="button" className="bv-summary" data-empty={!found || undefined} onClick={(event) => props.onSummary(column.id, event)}>{text ?? t("bases.addSummary", "+ Summary")}</button>
            : text}</td>;
        })}<td className="bv-fill" /></tr></tfoot>}
      </table>
      {menu && <PopMenu at={menu.at} label={t("grid.actions", "Cell actions")} items={menuItems(menu.place)} onClose={() => setMenu(null)} />}
      {picked.bar}
    </div>
  );
}

// ---------------------------------------------------------------------------
// List

export function ListLayout(props: LayoutProps) {
  const { result, rows } = props;
  const { grouped, isFolded, toggle } = useFolded(result);
  const shown = shownProps(result, result.groupBy);
  return <div className="bv-groups">{rows.groups.map((group, at) => <Rows key={at} props={props} list={at} open={!isFolded(group.key)} height={props.mobile ? 72 : 44} lists={rows.groups.length}>{(drawn) => <section>
    {grouped && <GroupHead group={group} folded={isFolded(group.key)} toggle={() => toggle(group.key)} props={props} />}{drawn.bar}
    {!isFolded(group.key) && <ul className="bv-rows" ref={drawn.ref}>
      {drawn.before > 0 && <li data-space="" style={{ height: drawn.before }} aria-hidden="true" />}
      {drawn.items.map(({ at: line, row }) => !row ? <li key={line} className="bv-wait" aria-busy="true" /> : <li key={row.path} data-path={row.path}>
      {props.selected && props.selected.size > 0 && <input type="checkbox" className="prop-check" checked={props.selected.has(row.path)}
        aria-label={t("bases.select", "Select {name}", { name: rowTitle(row) })} onChange={(event) => props.onSelect(row.path, event.currentTarget.checked)} />}
      <Title row={row} onOpen={props.onOpenRow} />
      <span className="bv-props">{shown.map(({ index }) => <Prop key={index} row={row} index={index} props={props} />)}</span>
    </li>)}
      {drawn.after > 0 && <li data-space="" style={{ height: drawn.after }} aria-hidden="true" />}</ul>}{drawn.bar}
  </section>}</Rows>)}</div>;
}

// ---------------------------------------------------------------------------
// Cards and gallery

type Preview = { text: string; image: Media | null; own: { key: string; media: Media | null } | null };

/** The note's own words and first image, read only when its card comes near the screen. */
function usePreview(host: NoteHost, path: string, wanted: boolean, stamp: unknown) {
  const { ref, near } = useNear<HTMLElement>("600px");
  const [preview, setPreview] = useState<Preview | null>(null);
  const words = useNoteWords();
  const read = useRef<unknown>(null);
  useEffect(() => {
    // Scrolled away and back, it is not read again.
    if (!near || !wanted || read.current === stamp || !/\.md$/i.test(path)) return;
    let live = true;
    host.readNote(path).then(async ({ source }) => {
      const [parts, { properties }] = await Promise.all([partsOf(host, source), host.properties(source)]);
      if (!live) return;
      read.current = stamp;
      const own = ownPicture(properties ?? []);
      setPreview({ image: mediaOf(firstPicture(parts, source)), own: own && { key: own.key, media: mediaOf(own.value) },
        // The title is already on the card.
        text: words(beginningOf(parts, source)) });
    }, () => {});
    return () => { live = false; };
  }, [host, path, near, wanted, stamp]);
  return { ref, near, preview };
}

/** The column a card's picture is in, when the view names none: a cover, a picture, or the file a File object is about. */
function pictureColumn(result: BaseResult, row: Row): string | null {
  let best: { id: string; rank: number } | null = null;
  result.columns.forEach(({ id }, index) => {
    const key = columnProperty(id);
    const role = key && mediaRole(key);
    const rank = role === "cover" ? 0 : role ? 1 : key === "file" ? 2 : 3;
    const value = row.cells[index];
    if (rank < (best?.rank ?? 3) && (rank === 2 ? /^!?\[\[.+\]\]$/.test(String(value ?? "").trim()) : mediaOf(value))) best = { id, rank };
  });
  return (best as { id: string } | null)?.id ?? null;
}

/** A card of Cards, Gallery or a board. The first two have one face: the cover, a picture, or the note as it begins; a board has the words alone. */
function Card({ row, props, drag, tools }: {
  row: Row; props: LayoutProps; drag?: (event: DragEvent) => void; tools?: ReactNode;
}) {
  const { result, host } = props;
  const board = result.views[result.view]?.layout === "board";
  const named = result.definition.coverImage;
  const cover = named ?? (board ? null : pictureColumn(result, row));
  const { ref, near, preview } = usePreview(host, row.path, !board, result);
  const from = cover ? cellOf(result, row, cover) : null;
  const chosen = useMemo(() => mediaOf(from), [JSON.stringify(from)]);
  const own = !board && !chosen;
  // A canvas, a drawing and a picture show themselves, unless the view has a cover for them.
  const picture = own && /\.(canvas|excalidraw|excalidraw\.md)$/i.test(row.path);
  const ownImage = own && (isImageName(row.path) || isPdf(row.path));
  const covers = !board && !picture && !ownImage;
  const media = !covers ? null : chosen ?? preview?.own?.media ?? preview?.image ?? null;
  const whole = useMemo((): Media => ({ kind: "file", target: `/${row.path.split("/").map(encodeURIComponent).join("/")}` }), [row.path]);
  const none = (about: string | undefined, state?: string) => <span className="bv-cover bv-nocover" data-state={state}><FileIcon path={about ?? row.path} name={about && (isImageName(about) || isPdf(about)) ? "image" : "file"} /></span>;
  const about = media?.kind === "file" ? media.target : undefined;
  return <article ref={ref} className="bv-card base-card" data-path={row.path} draggable={!!drag} onDragStart={drag}>
    {covers && (media ? <MediaView host={host} from={row.path} media={media} loadRemote={props.loadRemote} on={near} className="bv-cover" contain={result.definition.imageFit === "contain"} fallback={(state) => none(about, state)} />
      : preview?.text ? <div className="bv-cover bv-page" aria-hidden="true" onClick={() => props.onOpenRow(row.path)}><Suspense fallback={null}><NoteBeginning host={host} path={row.path} text={preview.text} /></Suspense></div>
        : none(undefined))}
    {picture && <div className="bv-cover bv-picture" onClick={() => props.onOpenRow(row.path)}>{near && <Suspense fallback={null}>
      {/\.canvas$/i.test(row.path) ? <CanvasPicture host={host} path={row.path} /> : <DrawingPicture host={host} path={row.path} />}</Suspense>}</div>}
    {ownImage && <MediaView host={host} from={row.path} media={whole} loadRemote={false} on={near} className="bv-cover" contain fallback={(state) => none(row.path, state)} />}
    <div className="bv-card-in">
      <span className="bv-name">
        {props.selected && props.selected.size > 0 && <input type="checkbox" className="prop-check" checked={props.selected.has(row.path)}
          aria-label={t("bases.select", "Select {name}", { name: rowTitle(row) })} onChange={(event) => props.onSelect(row.path, event.currentTarget.checked)} />}
        <Title row={row} onOpen={props.onOpenRow} />{tools}</span>
      {/* What the picture shows is not said again under it. */}
      <div className="bv-props">{shownProps(result, board ? result.groupBy : cover).map((item) => <Prop key={item.index} row={row} index={item.index} props={props} />)}</div>
    </div>
  </article>;
}

export function CardsLayout({ gallery, ...props }: LayoutProps & { gallery: boolean }) {
  const { result, rows } = props;
  const { grouped, isFolded, toggle } = useFolded(result);
  return <div className="bv-groups">{rows.groups.map((group, at) => <Rows key={at} props={props} list={at} open={!isFolded(group.key)} grid height={gallery ? 250 : 280} lists={rows.groups.length}>{(drawn) => <section>
    {grouped && <GroupHead group={group} folded={isFolded(group.key)} toggle={() => toggle(group.key)} props={props} />}{drawn.bar}
    {!isFolded(group.key) && <div className={gallery ? "bv-cards bv-gallery" : "bv-cards"} ref={drawn.ref}>
      <Space of={drawn.before} />
      {drawn.items.map(({ at: line, row }) => row ? <Card key={row.path} row={row} props={props} /> : <div key={line} className="bv-card bv-wait" aria-busy="true" />)}
      <Space of={drawn.after} /></div>}{drawn.bar}
  </section>}</Rows>)}</div>;
}

// ---------------------------------------------------------------------------
// Board

const ROW_DRAG = "application/x-frostflake-base-row";

function useDrop(onDrop: (path: string, group: number | null) => void, enabled: boolean) {
  const [over, setOver] = useState(false);
  return enabled ? {
    "data-over": over || undefined,
    onDragOver: (event: DragEvent) => { if (event.dataTransfer.types.includes(ROW_DRAG)) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setOver(true); } },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); },
    onDrop: (event: DragEvent) => { setOver(false); const path = event.dataTransfer.getData(ROW_DRAG); const group = event.dataTransfer.getData(ROW_GROUP); if (path) { event.preventDefault(); onDrop(path, group ? Number(group) : null); } },
  } : {};
}

/** A dropped row, which may have been scrolled away since. */
/** The group a dragged card was in: a note with several links stands in more than one. */
const ROW_GROUP = "application/x-frostflake-base-group";
const rowOf = async ({ rows }: LayoutProps, path: string) => rows.find(path) ?? await rows.fetch(path).catch(() => null);

const dragRow = (row: Row, group?: number) => (event: DragEvent) => { event.dataTransfer.effectAllowed = "move"; if (group !== undefined) event.dataTransfer.setData(ROW_GROUP, String(group)); event.dataTransfer.setData(ROW_DRAG, row.path); carryCard(event); };

export function BoardLayout(props: LayoutProps) {
  const { result, rows, choices } = props;
  const by = result.groupBy;
  const shown = useRef<Json[]>([]);
  const reorder = useReorder(rows.groups.length, (from, to) => props.onGroups(reordered(shown.current, from, to)), "across");
  if (!by) return <NeedsSetting text={t("bases.boardNeedsGroup", "A board needs a property for its columns, like Status.")} action={t("bases.chooseColumns", "Choose the columns")} props={props} />;
  const choice = choices.find((item) => sameColumn(item.id, by));
  const groups: Group[] = [...rows.groups];
  if (choice?.kind === "choice" && groups.length === result.groupCount && !result.definition.groupOrder && result.definition.limit === null) {
    // An option no shown note has is still a place to drop one, unless the view leaves it out.
    const refused = new Set([result.definition.filters, result.definition.baseFilters].flatMap((filter) => readFilter(filter).items)
      .flatMap((node) => node.type === "row" && node.op === "isNot" && sameColumn(node.property, by) ? [node.value] : []));
    const only = [result.definition.filters, result.definition.baseFilters].flatMap((filter) => readFilter(filter).items)
      .some((node) => node.type === "row" && sameColumn(node.property, by) && node.op !== "isNot");
    if (!only) for (const value of choice.values) {
      if (!refused.has(value) && !groups.some((group) => group.key === value)) groups.push({ key: value, count: 0 });
    }
  }
  const writable = props.canWrite && columnProperty(by) !== null;
  shown.current = groups.map((group) => group.key);
  // An order names every column it shows: one made of a part would hide the rest.
  const arranges = props.canArrange && !props.mobile && groups.length >= result.groupCount;
  return <div className="bv-board">{groups.map((group, at) => <BoardColumn key={keyOf(group.key)} group={group} at={at} columns={groups.length} by={by} writable={writable} props={props} order={arranges ? reorder(at) : undefined} />)}</div>;
}

function BoardColumn({ group, at, columns, by, writable, props, order }: { order?: ReturnType<ReturnType<typeof useReorder>>; group: Group; at: number; columns: number; by: string; writable: boolean; props: LayoutProps }) {
  const drop = useDrop((path, dragged) => void rowOf(props, path).then((found) => {
    const from = dragged ?? found?.group;
    if (!found || from === undefined || from === at) return;
    const many = props.choices.find((choice) => sameColumn(choice.id, by))?.many;
    props.onSet(found.row, by, movedValue(cellOf(props.result, found.row, by), props.rows.groups[from]?.key ?? null, group.key, many));
  }), writable);
  const preset = presetFor(props, group.key);
  return <section className="bv-col" aria-label={cellText(group.key) || t("bases.noValue", "No value")} data-key={cellText(group.key)} {...drop} data-over={order?.["data-over"] ?? drop["data-over"]}
    onDragOver={(event) => { drop.onDragOver?.(event); order?.onDragOver(event); }} onDrop={(event) => { drop.onDrop?.(event); order?.onDrop(event); }}>
    <h3 draggable={!!order} onDragStart={order?.onDragStart} onDragEnd={order?.onDragEnd}><GroupKey value={group.key} props={props} /><span className="bv-count">{group.count}</span></h3>
    {group.count > 0 && <Rows props={props} list={at} height={110} lists={columns}>{(drawn) => <>{drawn.bar}<div className="bv-col-cards" ref={drawn.ref}><Space of={drawn.before} />
    {drawn.items.map(({ at: line, row }) => !row ? <div key={line} className="bv-card bv-wait" aria-busy="true" /> : <Card key={row.path} row={row} props={props} drag={canDragRow(row, writable, props.mobile) ? dragRow(row, at) : undefined}
      tools={writable && /\.md$/i.test(row.path) ? <button type="button" className="icobtn bv-move" aria-label={t("bases.moveCard", "Move {name} to another column", { name: rowTitle(row) })}
        onClick={(event) => props.onEdit(row, by, event.currentTarget)}><Icon name="board" /></button> : undefined} />)}
    <Space of={drawn.after} /></div>{drawn.bar}</>}</Rows>}
    {props.onNew && preset && <button type="button" className="ghost bv-col-new" onClick={(event) => props.onNew!(preset, event)}><Icon name="plus" />{t("bases.newHere", "New")}</button>}
  </section>;
}

function NeedsSetting({ text, action, props }: { text: string; action: string; props: LayoutProps }) {
  return <div className="bv-empty"><p>{text}</p>{props.canArrange && <button type="button" className="secondary" onClick={props.onSettings}>{action}</button>}</div>;
}

// ---------------------------------------------------------------------------
// Calendar

/** Notes of one day that are read at once. */
const DAY = 100;
const NO_NOTES = { count: 0, rows: [] as Row[] };

export function CalendarLayout(props: LayoutProps) {
  const { result } = props;
  const field = result.definition.dateField;
  if (!field) return <NeedsSetting text={t("bases.calendarNeedsDate", "A calendar needs a property that holds a date, like Due.")} action={t("bases.chooseDate", "Choose the date")} props={props} />;
  return <Calendar key={field} props={props} field={field} />;
}

function Calendar({ props, field }: { props: LayoutProps; field: string }) {
  const { result, mobile } = props;
  const today = todayIso();
  const [span, setSpan] = useState<"month" | "week" | "day">("month");
  // Where a view with dates opens: today, or the nearest day that has a note.
  const [anchor, setAnchor] = useState(result.dates?.nearest ?? today);
  const [most, setMost] = useState(DAY);
  useEffect(() => setMost(DAY), [anchor, span]);
  const writable = props.canWrite && columnProperty(field) !== null;
  const step = (by: number) => setAnchor(span === "month" ? addMonths(anchor, by) : addDays(anchor, by * (span === "week" ? 7 : 1)));
  const days = span === "month" ? monthDays(anchor) : span === "week" ? Array.from({ length: 7 }, (_, at) => addDays(weekStart(anchor), at)) : [anchor];
  const limit = span === "month" ? 3 : span === "week" ? DAY : most;
  const byDay = new Map(props.rows.days(days[0], days[days.length - 1], limit).map((item) => [item.day, item]));
  const agenda = mobile ? props.rows.days(anchor, anchor, most)[0] ?? NO_NOTES : NO_NOTES;
  const more = (day: string) => { if (span === "day") setMost(most + DAY); else { setAnchor(day); setSpan("day"); } };
  const put = async (path: string, day: string | null) => {
    const row = (await rowOf(props, path))?.row;
    if (!row || dayOf(cellOf(result, row, field)) === day) return;
    // A time of day stays when the day changes.
    const before = cellOf(result, row, field);
    props.onSet(row, field, day === null ? null : day + (typeof before === "string" && before.length > 10 ? before.slice(10) : ""));
  };
  const spans = [["month", t("bases.month", "Month")], ["week", t("bases.week", "Week")], ["day", t("bases.day", "Day")]] as const;
  const newOn = props.onNew && writable ? (day: string) => (event: MouseEvent<HTMLButtonElement>) => props.onNew!({ [field]: day }, event) : undefined;
  return <div className="bv-calendar" data-span={span}>
    <div className="bv-cal-head">
      <button type="button" className="icobtn bv-prev" aria-label={t("bases.prevPeriod", "Previous")} onClick={() => step(-1)}><Icon name="chevron" /></button>
      <h3 aria-live="polite">{span === "day" ? longDay(anchor) : monthLabel(span === "week" ? days[3] : anchor)}</h3>
      <button type="button" className="icobtn" aria-label={t("bases.nextPeriod", "Next")} onClick={() => step(1)}><Icon name="chevron" /></button>
      <button type="button" className="ghost" onClick={() => setAnchor(today)}>{t("bases.pickToday", "Today")}</button>
      <span className="grow" />
      {!mobile && <div className="seg" role="group" aria-label={t("bases.calendarSpan", "Calendar span")}>{spans.map(([id, label]) =>
        <button key={id} type="button" aria-pressed={span === id} onClick={() => setSpan(id)}>{label}</button>)}</div>}
    </div>
    {span !== "day" && <div className="bv-cal-grid bv-dows">{days.slice(0, 7).map((day) => <span key={day}>{weekdayLabel(day)}</span>)}</div>}
    <div className={span === "day" ? "bv-cal-day" : "bv-cal-grid"}>{days.map((day) => <CalendarDay key={day} day={day} today={today}
      out={span === "month" && day.slice(0, 7) !== anchor.slice(0, 7)} of={byDay.get(day) ?? NO_NOTES} writable={writable} props={props}
      field={field} limit={limit} onDrop={(path) => void put(path, day)} onNew={newOn?.(day)} onMore={() => more(day)}
      phone={mobile} picked={mobile && day === anchor} onPick={() => setAnchor(day)} />)}</div>
    {mobile && <section className="bv-agenda">
      <h3>{longDay(anchor)}{newOn && <button type="button" className="icobtn" aria-label={t("bases.newOnDay", "New note on {day}", { day: longDay(anchor) })} onClick={newOn(anchor)}><Icon name="plus" /></button>}</h3>
      {!agenda.count && <p className="bv-faint">{t("bases.nothingHere", "Nothing on this day.")}</p>}
      <ul className="bv-rows">{agenda.rows.map((row) => <li key={row.path} data-path={row.path}><Title row={row} onOpen={props.onOpenRow} />
        <span className="bv-props">{shownProps(result).map((item) => <Prop key={item.index} row={row} index={item.index} props={props} />)}</span></li>)}</ul>
      {agenda.count > agenda.rows.length && <button type="button" className="ghost bv-show-more" onClick={() => setMost(most + DAY)}>{t("bases.showMore", "Show more notes")}</button>}
    </section>}
    <Undated writable={writable} field={field} props={props} onDrop={(path) => void put(path, null)} />
  </div>;
}

function CalendarDay({ day, today, out, of: { count, rows }, writable, props, field, limit, onDrop, onNew, onMore, phone, picked, onPick }: {
  day: string; today: string; out: boolean; of: { count: number; rows: Row[] }; writable: boolean; props: LayoutProps; field: string; limit: number;
  onDrop: (path: string) => void; onNew?: (event: MouseEvent<HTMLButtonElement>) => void; onMore: () => void; phone: boolean; picked: boolean; onPick: () => void;
}) {
  const drop = useDrop(onDrop, writable && !phone);
  if (phone) return <button type="button" className="bv-day" data-day={day} data-out={out || undefined} data-today={day === today || undefined} aria-pressed={picked}
    aria-label={count ? t("bases.dayWithNotes", "{day}, notes: {count}", { day: longDay(day), count }) : longDay(day)} onClick={onPick}>
    <span className="bv-day-num">{Number(day.slice(8))}</span><span className="bv-dots">{rows.slice(0, 3).map((row) => <i key={row.path} />)}</span></button>;
  return <div className="bv-day" data-day={day} data-out={out || undefined} data-today={day === today || undefined} {...drop}>
    <span className="bv-day-top"><span className="bv-day-num">{Number(day.slice(8))}</span>
      {onNew && <button type="button" className="icobtn bv-day-new" aria-label={t("bases.newOnDay", "New note on {day}", { day: longDay(day) })} onClick={onNew}><Icon name="plus" /></button>}</span>
    {rows.slice(0, count > limit ? limit - 1 : limit).map((row) => {
      const value = cellOf(props.result, row, field);
      const drag = canDragRow(row, writable, phone) ? dragRow(row) : undefined;
      return <button key={row.path} type="button" className="bv-event" data-path={row.path} data-note-path={row.path} title={rowTitle(row)} draggable={!!drag} onDragStart={drag}
        onClick={() => props.onOpenRow(row.path)}>{typeof value === "string" && value.length > 10 && <time>{value.slice(11, 16)}</time>}{rowTitle(row)}</button>;
    })}
    {count > limit && <button type="button" className="bv-more" onClick={onMore}>{t("bases.moreCount", "{count} more", { count: count - limit + 1 })}</button>}
  </div>;
}

function Undated({ writable, field, props, onDrop }: { writable: boolean; field: string; props: LayoutProps; onDrop: (path: string) => void }) {
  const drop = useDrop(onDrop, writable && !props.mobile);
  const count = props.rows.count("undated");
  const [most, setMost] = useState(ALL);
  const shown = Math.min(count, props.print ? props.rows.given("undated") : most);
  useEffect(() => { props.rows.need("undated", 0, shown); return () => props.rows.leave("undated"); }, [props.rows, shown]);
  if (!count) return null;
  return <section className="bv-undated" {...drop}>
    <h3>{t("bases.noDate", "No date")}<span className="bv-count">{count}</span></h3>
    <div className="bv-chips">{Array.from({ length: shown }, (_, at) => props.rows.row("undated", at)).map((row, at) => {
      if (!row) return <span key={at} className="bv-undated-item bv-wait" aria-busy="true" />;
      const drag = canDragRow(row, writable, props.mobile) ? dragRow(row) : undefined;
      return <span key={row.path} className="bv-undated-item" data-path={row.path} draggable={!!drag} onDragStart={drag}>
        <Title row={row} onOpen={props.onOpenRow} />{writable && <button type="button" className="icobtn" aria-label={t("bases.setDate", "Set the date of {name}", { name: rowTitle(row) })}
          onClick={(event) => props.onEdit(row, field, event.currentTarget)}><Icon name="calendar" /></button>}</span>;
    })}</div>
    {shown < count && !props.print && <button type="button" className="ghost bv-show-more" onClick={() => setMost(most + ALL)}>{t("bases.showMore", "Show more notes")}</button>}
  </section>;
}

// ---------------------------------------------------------------------------
// Timeline

export function TimelineLayout(props: LayoutProps) {
  const { result } = props;
  const { dateField, endField } = result.definition;
  const scroller = useRef<HTMLDivElement>(null);
  const today = todayIso();
  const { first, last } = result.dates ?? { first: null, last: null };
  const daysOf = (row: Row) => {
    const end = endField ? dayOf(cellOf(result, row, endField)) : null;
    const start = dayOf(cellOf(result, row, dateField!)) ?? end!;
    return { begins: start, end: end && end > start ? end : start };
  };
  const start = first && weekStart(first);
  // Long spans get narrower days, so a whole year stays readable.
  const total = start && last ? daysBetween(start, last) + 8 : 0;
  const scale = total > 370 ? 3 : total > 120 ? 8 : 20;
  useEffect(() => {
    if (!scroller.current || !start) return;
    const now = daysBetween(start, today);
    if (now > 0 && now < total) scroller.current.scrollLeft = Math.max(0, now * scale - 160);
  }, [start, total]);
  if (!dateField) return <NeedsSetting text={t("bases.timelineNeedsDate", "A timeline needs a property that holds a start date.")} action={t("bases.chooseDate", "Choose the date")} props={props} />;
  const months: string[] = [];
  // Over centuries only each January is named: one mistyped year must not draw a hundred thousand months.
  const every = total > 36_525 ? 12 : 1;
  if (start) for (let day = every === 1 ? `${start.slice(0, 7)}-01` : `${start.slice(0, 4)}-01-01`; daysBetween(start, day) < total; day = addMonths(day, every)) months.push(day);
  const style = (day: string, length: number): CSSProperties => ({ left: daysBetween(start!, day) * scale, width: Math.max(length * scale, 8) });
  return <div className="bv-timeline">
    {start && <Rows props={props} list="dated" height={40}>{(drawn) => <>{drawn.bar}<div className="bv-tl-scroll" ref={scroller}><div className="bv-tl" ref={drawn.ref} style={{ width: total * scale + (props.mobile ? 130 : 220) }}>
      <div className="bv-tl-row bv-tl-axis" data-head=""><span className="bv-tl-name" /><span className="bv-tl-track">{months.map((month) => {
        const begins = month < start! ? start! : month;
        const ends = addMonths(month, every);
        return <span key={month} className="bv-tl-month" style={style(begins, Math.min(daysBetween(begins, ends), total - daysBetween(start!, begins)))}><span>{monthLabel(month)}</span></span>;
      })}</span></div>
      <Space of={drawn.before} />
      {drawn.items.map(({ at, row }) => {
        if (!row) return <div key={at} className="bv-tl-row bv-wait" aria-busy="true" />;
        const { begins, end } = daysOf(row);
        return <div key={row.path} className="bv-tl-row" data-path={row.path}>
        <span className="bv-tl-name"><Title row={row} onOpen={props.onOpenRow} /></span>
        <span className="bv-tl-track">
          {start! <= today && daysBetween(start!, today) < total && <i className="bv-tl-today" style={{ left: daysBetween(start!, today) * scale }} />}
          <button type="button" className="bv-tl-bar" style={style(begins, daysBetween(begins, end) + 1)} title={begins === end ? dateLabel(begins) : `${dateLabel(begins)} – ${dateLabel(end)}`}
            aria-label={`${rowTitle(row)}, ${begins === end ? dateLabel(begins) : `${dateLabel(begins)} – ${dateLabel(end)}`}`}
            onClick={(event) => props.canWrite && canEdit(row, dateField, cellOf(result, row, dateField)) ? props.onEdit(row, dateField, event.currentTarget) : props.onOpenRow(row.path)} /></span>
      </div>;
      })}
      <Space of={drawn.after} />
    </div></div>{drawn.bar}</>}</Rows>}
    <Undated writable={props.canWrite && columnProperty(dateField) !== null} field={dateField} props={props} onDrop={() => {}} />
  </div>;
}
