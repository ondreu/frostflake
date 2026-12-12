import { Icon, iconFor } from "./icons";
import { SLASH_GROUPS, filterItems, filterLanguages, type SlashItem } from "./slash-menu";

/** What the editor tells the card to draw. Positions are viewport pixels. */
export type SlashMenuState = {
  kind: "items" | "languages" | "templates" | "mentions";
  query: string;
  selected: number;
  x: number;
  y: number;
  /** Template choices for the templates picker (path + display name). */
  templates?: { path: string; name: string }[];
  /** Vault paths when kind is "mentions". */
  paths?: string[];
};

type Props = {
  state: SlashMenuState;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
};

/** Notes whose name or folder contains every word typed after `@`. */
export function filterMentions(paths: string[], query: string): string[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return paths.filter((path) => /\.md$/i.test(path) && words.every((word) => path.toLowerCase().includes(word))).slice(0, 30);
}

const WIDTH = 292;
const HEIGHT = 340;

/** Keeps the card on screen, above the caret when there is no room below. */
function place(x: number, y: number) {
  const left = Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8));
  const top = y + HEIGHT + 8 > window.innerHeight ? Math.max(8, y - HEIGHT - 16) : y + 4;
  return { left, top };
}

/** The floating card: grouped items or the code language picker. */
export default function SlashMenuView({ state, onHover, onPick }: Props) {
  const { left, top } = place(state.x, state.y);
  const items = state.kind === "items" ? filterItems(state.query) : [];
  const languages = state.kind === "languages" ? filterLanguages(state.query) : [];
  const mentions = state.kind === "mentions" ? filterMentions(state.paths ?? [], state.query) : [];
  const row = (index: number, icon: string, label: string, description: string, id: string) => (
    <button key={id} type="button" role="option" aria-selected={index === state.selected}
      className={`slash-item${index === state.selected ? " selected" : ""}`} data-slash-id={id}
      onPointerEnter={() => onHover(index)}
      onPointerDown={(event) => {
        // Pick on pointerdown for every pointer type: a touch tap must not
        // wait for a synthesized click, which mobile Chromium may never
        // deliver after the outside-click handler. preventDefault stops
        // the compatibility click, so this fires once per press.
        event.preventDefault();
        onPick(index);
      }}
      onClick={(event) => {
        if ((event.nativeEvent as PointerEvent).pointerType !== "mouse") onPick(index);
      }}>
      <span className="slash-icon"><Icon name={iconFor(icon)} /></span>
      <span className="slash-text"><strong>{label}</strong><small>{description}</small></span>
    </button>
  );
  const picker = state.kind === "languages";
  const templatePicker = state.kind === "templates";
  const mentionPicker = state.kind === "mentions";
  return (
    <div className="slash-menu" role="listbox" aria-label={picker ? "Code language" : templatePicker ? "Insert template" : mentionPicker ? "Link note" : "Insert block"}
      data-slash-kind={state.kind} style={{ left, top }}>
      {templatePicker
        ? (state.templates ?? []).map((template, index) => row(index, "file", template.name, template.path, template.path))
        : picker
        ? languages.map((language, index) => row(index, "file", language, "Code fence language", language))
        : mentionPicker
          ? mentions.map((path, index) => row(index, "file", path.split("/").pop()?.replace(/\.md$/i, "") ?? path,
            path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Vault", path))
        : SLASH_GROUPS.flatMap((group) => {
          const inGroup = items.filter((item: SlashItem) => item.group === group);
          if (inGroup.length === 0) return [];
          return [
            <div className="slash-group" key={`${group}-label`}>{group}</div>,
            ...inGroup.map((item) => row(items.indexOf(item), item.icon, item.label, item.description, item.id)),
          ];
        })}
      {picker && languages.length === 0 && <p className="slash-empty">No matching language.</p>}
      {templatePicker && (state.templates ?? []).length === 0 && <p className="slash-empty">No templates yet.</p>}
      {mentionPicker && mentions.length === 0 && <p className="slash-empty">No matching note.</p>}
      {!picker && !templatePicker && !mentionPicker && items.length === 0 && <p className="slash-empty">No matching block.</p>}
    </div>
  );
}
