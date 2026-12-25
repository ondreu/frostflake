import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { shortDate, weekday } from "./date-format.ts";
import { FileIcon } from "./file-icon";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { anchorFloating } from "./menu-anchor";
import { SLASH_GROUPS, filterItems, filterLanguages, itemDay, mentionRows, type BaseChoice, type SlashItem } from "./slash-menu";
import { shownName } from "./note-names.ts";

/** What the editor tells the card to draw. Positions are viewport pixels. */
export type SlashMenuState = {
  kind: "items" | "languages" | "templates" | "mentions" | "bases";
  query: string;
  selected: number;
  /** Canvas cards only show entries that cannot write outside the card. */
  cardOnly?: boolean;
  x: number;
  y: number;
  /** Where the line with the caret starts, for a card that opens above it. */
  lineTop?: number;
  /** Template choices for the templates picker (path + display name). */
  templates?: { path: string; name: string }[];
  /** Base choices when kind is "bases" ("New base" first). */
  bases?: BaseChoice[];
  /** Vault paths when kind is "mentions". */
  paths?: string[];
  /** `@` also offers to make a new object. */
  canCreate?: boolean;
};

type Props = {
  state: SlashMenuState;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
};

const WIDTH = 292;
const HEIGHT = 340;

/** Keeps the card on screen. Without room below, its lower edge stands on the caret's line, however few rows it has. */
function place(x: number, y: number, lineTop: number) {
  const { left, top, placement } = anchorFloating(
    { left: x, top: lineTop, right: x, bottom: y, width: 0, height: y - lineTop },
    { width: WIDTH, height: HEIGHT },
    { width: window.innerWidth, height: window.innerHeight },
  );
  return placement === "above" && lineTop - HEIGHT > 12 ? { left, top: lineTop - 4, transform: "translateY(-100%)" } : { left, top };
}

/** Drops the click that ends the press going on now; the next press is a new one. */
function swallowClick() {
  const drop = (event: Event) => { event.preventDefault(); event.stopPropagation(); stop(); };
  const stop = () => {
    window.removeEventListener("click", drop, true);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("keydown", stop, true);
  };
  window.addEventListener("click", drop, true);
  // The press that is going on has already passed the window.
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("keydown", stop, true);
}

/** The floating card: grouped items or the code language picker. */
export default function SlashMenuView({ state, onHover, onPick }: Props) {
  const at = place(state.x, state.y, state.lineTop ?? state.y);
  const items = state.kind === "items" ? filterItems(state.query, !state.cardOnly) : [];
  const languages = state.kind === "languages" ? filterLanguages(state.query) : [];
  const mentions = state.kind === "mentions" ? mentionRows(state.paths ?? [], state.query, !!state.canCreate) : [];
  const card = useRef<HTMLDivElement>(null);
  const pointer = useRef<string | null>(null);
  // The arrow keys may choose a row outside the card's window: bring it in.
  useLayoutEffect(() => {
    if (state.selected === 0) card.current?.scrollTo({ top: 0 });
    else card.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [state.kind, state.query, state.selected]);
  const row = (index: number, icon: string | ReactNode, label: string, description: string, id: string, hint?: string) => (
    <button key={id} type="button" role="option" aria-selected={index === state.selected}
      className={`slash-item${index === state.selected ? " selected" : ""}`} data-slash-id={id}
      title={description} aria-label={`${label} — ${description}`}
      onPointerMove={(event) => {
        // Rows that scroll under a resting pointer are not chosen by it.
        const at = `${event.clientX}:${event.clientY}`;
        if (pointer.current !== null && pointer.current !== at) onHover(index);
        pointer.current = at;
      }}
      onPointerDown={(event) => {
        // Pick on pointerdown for every pointer type: a touch tap must not
        // wait for a synthesized click, which mobile Chromium may never
        // deliver after the outside-click handler. The press still ends in a
        // click on whatever lies there by then (the task window, a language
        // of the next picker), so that one click goes nowhere.
        event.preventDefault();
        swallowClick();
        onPick(index);
      }}
      onClick={(event) => {
        if ((event.nativeEvent as PointerEvent).pointerType !== "mouse") onPick(index);
      }}>
      <span className="slash-icon">{typeof icon === "string" ? <Icon name={iconFor(icon)} /> : icon}</span>
      <span className="slash-text"><strong>{label}</strong></span>
      {hint && <span className="slash-hint">{hint}</span>}
    </button>
  );
  const dayHint = (id: string) => {
    const day = itemDay(id, new Date());
    if (day === null) return undefined;
    const iso = new Date(day).toISOString().slice(0, 10);
    return id === "today" || id === "tomorrow" ? `${weekday(iso, "short")}, ${shortDate(iso, false)}` : shortDate(iso, false);
  };
  const picker = state.kind === "languages";
  const templatePicker = state.kind === "templates";
  const mentionPicker = state.kind === "mentions";
  const basePicker = state.kind === "bases";
  const menu = (
    <div className="slash-menu" ref={card} role="listbox" aria-label={picker ? "Code language" : templatePicker ? "Insert template" : mentionPicker ? "Link note" : basePicker ? "Embed base" : "Insert block"}
      data-slash-kind={state.kind} style={at}>
      {basePicker
        ? (state.bases ?? []).map((choice, index) => row(index, choice.path ? "table" : "plus", choice.name,
          choice.path ?? "Create a base next to this note", choice.path ?? "new-base"))
        : templatePicker
        ? (state.templates ?? []).map((template, index) => row(index, "file", template.name, template.path, template.path))
        : picker
        ? languages.map((language, index) => row(index, "file", language, "Code fence language", language))
        : mentionPicker
          ? mentions.map((each, index) => each.path === null
            ? row(index, "plus", each.name ? t("mention.newNamed", "New object “{name}”…", { name: each.name }) : t("mention.new", "New object…"),
              t("mention.newHint", "Choose a type and a name; the link is inserted here"), "new-object")
            : row(index, <FileIcon path={each.path} />, shownName(each.path),
              each.path.includes("/") ? each.path.slice(0, each.path.lastIndexOf("/")) : "Vault", each.path))
        : SLASH_GROUPS.flatMap((group) => {
          const inGroup = items.filter((item: SlashItem) => item.group === group);
          if (inGroup.length === 0) return [];
          return [
            <div className="slash-group" key={`${group}-label`}>{group}</div>,
            ...inGroup.map((item) => row(items.indexOf(item), item.icon, item.label, item.description, item.id, dayHint(item.id))),
          ];
        })}
      {picker && languages.length === 0 && <p className="slash-empty">No matching language.</p>}
      {templatePicker && (state.templates ?? []).length === 0 && <p className="slash-empty">No templates yet.</p>}
      {mentionPicker && !mentions.some((each) => each.path !== null) && !state.query.startsWith("+") && <p className="slash-empty">No matching note.</p>}
      {!picker && !templatePicker && !mentionPicker && !basePicker && items.length === 0 && <p className="slash-empty">No matching block.</p>}
    </div>
  );
  // A canvas card lives inside a scaled plane: a transformed ancestor becomes
  // the containing block for fixed children, so viewport coordinates would
  // land off screen. Draw the menu at the document root instead.
  return createPortal(menu, document.body);
}
