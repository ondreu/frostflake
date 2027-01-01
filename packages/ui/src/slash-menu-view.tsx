import { useLayoutEffect, useRef, type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { shortDate, weekday } from "./date-format.ts";
import { FileIcon, useApart } from "./file-icon";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { placeCard } from "./menu-anchor";
import { keyboardHeight } from "./phone-insets.ts";
import { CODE_LANGUAGES, SLASH_GROUPS, filterItems, filterLanguages, itemDay, mentionRows, type BaseChoice, type MentionRow, type SlashItem } from "./slash-menu";
import { shownName } from "./note-names.ts";
import { PhoneSheet, SheetMenu, type SheetItem } from "./phone-sheet";
import type { Sample } from "./template-variables.ts";
import { Tap } from "./tap.ts";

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
  /** Opened from the phone's insert sheet: a sheet like that one, not a card. */
  sheet?: boolean;
  /** The note is a template: its variables are offered, with these examples. */
  variables?: Sample;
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
  onPick: (index: number, typed?: string) => void;
  /** Closes the menu without a choice. */
  onClose: () => void;
  /** An open window the card has to lie above: it is drawn in there. */
  into?: Element | null;
};

const WIDTH = 292;
const HEIGHT = 340;

/** Keeps the card on screen, clear of the status bar, the phone's toolbar and the keyboard. */
function place(x: number, y: number, lineTop: number) {
  const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-top")) || 0;
  const tools = document.querySelector<HTMLElement>(".phone-tools")?.offsetHeight ?? 0;
  return placeCard({ x, top: lineTop, bottom: y }, { width: WIDTH, height: HEIGHT },
    { width: window.innerWidth, top, bottom: window.innerHeight - keyboardHeight() - tools });
}

/** Drops the click that ends the press going on now; the next press is a new one. */
function swallowClick() {
  const drop = (event: Event) => {
    // The file picker dispatches its own click before the pointer is released.
    if (event.target instanceof HTMLInputElement && event.target.type === "file") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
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

const dayHint = (id: string) => {
  const day = itemDay(id, new Date());
  if (day === null) return undefined;
  const iso = new Date(day).toISOString().slice(0, 10);
  return id === "today" || id === "tomorrow" ? `${weekday(iso, "short")}, ${shortDate(iso, false)}` : shortDate(iso, false);
};

/** "All blocks" of the phone's insert sheet, and what some of them ask next: the same rows, in a sheet of the same kind. */
function BlockSheet({ state, onPick, onClose }: Omit<Props, "onHover" | "into">) {
  // The editor closes the menu, or goes on to the next list; the sheet does not.
  const picked = useRef(false);
  const [typed, setTyped] = useState("");
  const row = (index: number, item: Omit<SheetItem, "onSelect">): SheetItem =>
    ({ ...item, onSelect: () => { picked.current = true; onPick(index, typed); } });
  const close = () => { if (picked.current) picked.current = false; else onClose(); };
  const items = filterItems("", !state.cardOnly, state.variables);
  const [title, rows, none] = state.kind === "languages"
    ? [t("insert.language", "Code language"), filterLanguages(typed).map((language, index) => row(index, { id: language, label: language, icon: "code" })), ""] as const
    : state.kind === "templates"
      ? [t("insert.template", "Insert template"), (state.templates ?? []).map(({ path, name }, index) => row(index, { id: path, label: name, icon: "file" })), t("insert.noTemplates", "No templates yet.")] as const
      : state.kind === "bases"
        ? [t("insert.base", "Embed base"), (state.bases ?? []).map(({ path, name }, index) => row(index, { id: path ?? "new-base", label: name, icon: path ? "table" : "plus" })), ""] as const
        : [t("insert.allBlocks", "All blocks"), SLASH_GROUPS.flatMap((group) => items.filter((item) => item.group === group)
          .map((item) => row(items.indexOf(item), { id: item.id, label: item.label, icon: iconFor(item.icon), group, hint: item.example ?? dayHint(item.id) }))), ""] as const;
  if (!rows.length) return <PhoneSheet title={title} onClose={onClose}><p className="instruction">{none}</p></PhoneSheet>;
  return <SheetMenu title={title} items={rows} onClose={close} head={state.kind === "languages" && <input type="text" className="sheet-field" value={typed} autoCapitalize="none" autoCorrect="off" spellCheck={false}
    aria-label={t("insert.languageName", "Find or type a language")} placeholder={t("insert.languageName", "Find or type a language")} onChange={(event) => setTyped(event.currentTarget.value)} />} />;
}

/** The floating card: grouped items or the code language picker. */
export default function SlashMenuView({ state, onHover, onPick, onClose, into }: Props) {
  if (state.sheet) return <BlockSheet key={state.kind} state={state} onPick={onPick} onClose={onClose} />;
  return <SlashCard state={state} onHover={onHover} onPick={onPick} into={into} />;
}

/** The rows of the menu, and how a pointer or a finger chooses one. */
function useRows(selected: number, onHover: (index: number) => void, onPick: (index: number) => void) {
  const pointer = useRef<string | null>(null);
  const tap = useRef(new Tap());
  // Not on the click, which mobile Chromium may never deliver after the
  // outside-click handler. The press still ends in a click on whatever lies
  // there by then (the task window, a language of the next picker), so that
  // one click goes nowhere.
  const pick = (index: number) => { swallowClick(); onPick(index); };
  return (index: number, icon: string | ReactNode, label: string, description: string, id: string, hint?: string) => (
    <button key={id} type="button" role="option" aria-selected={index === selected}
      className={`slash-item${index === selected ? " selected" : ""}`} data-slash-id={id}
      title={description} aria-label={`${label} — ${description}`}
      onPointerMove={(event) => {
        if (event.pointerType !== "mouse") { tap.current.move(event); return; }
        // Rows that scroll under a resting pointer are not chosen by it.
        const at = `${event.clientX}:${event.clientY}`;
        if (pointer.current !== null && pointer.current !== at) onHover(index);
        pointer.current = at;
      }}
      onPointerDown={(event) => {
        // The caret stays where it is, and with it the keyboard.
        event.preventDefault();
        // A finger may be about to scroll the list: it chooses when it goes up.
        if (event.pointerType !== "mouse") { tap.current.down(event); return; }
        pick(index);
      }}
      onPointerUp={(event) => { if (event.pointerType !== "mouse" && tap.current.up(event)) pick(index); }}
      onPointerCancel={() => tap.current.cancel()}
      onClick={(event) => {
        // Only a screen reader's click comes here on its own; a press has chosen by now, or was no choice.
        if (!(event.nativeEvent as PointerEvent).pointerType) onPick(index);
      }}>
      <span className="slash-icon">{typeof icon === "string" ? <Icon name={iconFor(icon)} /> : icon}</span>
      <span className="slash-text"><strong className={id.startsWith("variable:") ? "var-chip" : undefined}>{label}</strong></span>
      {hint && <span className="slash-hint">{hint}</span>}
    </button>
  );
}

/** What can be linked, with each object's own icon and colour: the one list of "@", in a note, in a property and in a link's window. */
export function MentionRows({ rows, paths, selected, type, onHover, onPick }: {
  rows: readonly MentionRow[]; /** Names that look alike among these are told apart. */ paths?: readonly string[];
  selected: number; /** Only objects of this type are asked for. */ type?: string;
  onHover: (index: number) => void; onPick: (index: number) => void;
}) {
  const row = useRows(selected, onHover, onPick);
  const apart = useApart(paths);
  return <>{rows.map((each, index) => each.path === null
    ? row(index, "plus", type ? t("objects.createNamed", "New {type} “{name}”", { type: type.toLowerCase(), name: each.name })
      : each.name ? t("mention.newNamed", "New object “{name}”…", { name: each.name }) : t("mention.new", "New object…"),
      type ? t("mention.newTyped", "Makes it and links to it") : t("mention.newHint", "Choose a type and a name; the link is inserted here"), "new-object")
    : row(index, <FileIcon path={each.path} />, shownName(each.path),
      apart(each.path) ?? (each.path.includes("/") ? each.path.slice(0, each.path.lastIndexOf("/")) : "Vault"), each.path, apart(each.path) ?? undefined))}</>;
}

function SlashCard({ state, onHover, onPick, into }: Omit<Props, "onClose">) {
  const at = place(state.x, state.y, state.lineTop ?? state.y);
  const items = state.kind === "items" ? filterItems(state.query, !state.cardOnly, state.variables) : [];
  const languages = state.kind === "languages" ? filterLanguages(state.query) : [];
  const mentions = state.kind === "mentions" ? mentionRows(state.paths ?? [], state.query, !!state.canCreate) : [];
  const card = useRef<HTMLDivElement>(null);
  // The arrow keys may choose a row outside the card's window: bring it in.
  useLayoutEffect(() => {
    if (state.selected === 0) card.current?.scrollTo({ top: 0 });
    else card.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [state.kind, state.query, state.selected]);
  const row = useRows(state.selected, onHover, onPick);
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
        ? <>
          <div className="slash-group">{t("insert.language", "Code language")}</div>
          {languages.map((language, index) => row(index, "code", language, CODE_LANGUAGES.includes(language) ? "" : t("insert.ownLanguage", "A name of your own"), language))}
          {!state.query && <p className="slash-empty">{t("insert.languageHint", "Type to find one, or any name of your own.")}</p>}</>
        : mentionPicker
          ? <MentionRows rows={mentions} paths={state.paths} selected={state.selected} onHover={onHover} onPick={onPick} />
        : SLASH_GROUPS.flatMap((group) => {
          const inGroup = items.filter((item: SlashItem) => item.group === group);
          if (inGroup.length === 0) return [];
          return [
            <div className="slash-group" key={`${group}-label`}>{group}</div>,
            ...inGroup.map((item) => row(items.indexOf(item), item.icon, item.label, item.description, item.id, item.example ?? dayHint(item.id))),
          ];
        })}
      {templatePicker && (state.templates ?? []).length === 0 && <p className="slash-empty">No templates yet.</p>}
      {mentionPicker && !mentions.some((each) => each.path !== null) && !state.query.startsWith("+") && <p className="slash-empty">No matching note.</p>}
      {!picker && !templatePicker && !mentionPicker && !basePicker && items.length === 0 && <p className="slash-empty">No matching block.</p>}
    </div>
  );
  // A canvas card lives inside a scaled plane: a transformed ancestor becomes
  // the containing block for fixed children, so viewport coordinates would
  // land off screen. Draw the menu at the document root instead.
  return createPortal(menu, into ?? document.body);
}
