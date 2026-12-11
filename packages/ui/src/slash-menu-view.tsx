import { Icon, iconFor } from "./icons";
import { SLASH_GROUPS, filterItems, filterLanguages, type SlashItem } from "./slash-menu";

/** What the editor tells the card to draw. Positions are viewport pixels. */
export type SlashMenuState = {
  kind: "items" | "languages";
  query: string;
  selected: number;
  x: number;
  y: number;
};

type Props = {
  state: SlashMenuState;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
};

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
  const row = (index: number, icon: string, label: string, description: string, id: string) => (
    <button key={id} type="button" role="option" aria-selected={index === state.selected}
      className={`slash-item${index === state.selected ? " selected" : ""}`} data-slash-id={id}
      onPointerEnter={() => onHover(index)}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse") { event.preventDefault(); onPick(index); }
      }}
      onClick={(event) => {
        // Touch taps synthesize a click with pointerType "mouse" in some
        // engines (Chromium mobile emulation); the pointerdown above already
        // handled a real mouse press, so a non-mouse pointerdown is the
        // touch path. A synthesized click after a touch pointerdown must
        // still pick, or the tap does nothing and the query stays literal.
        if ((event.nativeEvent as PointerEvent).pointerType !== "mouse") onPick(index);
        else if (event.detail === 0) onPick(index);
      }}>
      <span className="slash-icon"><Icon name={iconFor(icon)} /></span>
      <span className="slash-text"><strong>{label}</strong><small>{description}</small></span>
    </button>
  );
  const picker = state.kind === "languages";
  return (
    <div className="slash-menu" role="listbox" aria-label={picker ? "Code language" : "Insert block"}
      data-slash-kind={state.kind} style={{ left, top }}>
      {picker
        ? languages.map((language, index) => row(index, "file", language, "Code fence language", language))
        : SLASH_GROUPS.flatMap((group) => {
          const inGroup = items.filter((item: SlashItem) => item.group === group);
          if (inGroup.length === 0) return [];
          return [
            <div className="slash-group" key={`${group}-label`}>{group}</div>,
            ...inGroup.map((item) => row(items.indexOf(item), item.icon, item.label, item.description, item.id)),
          ];
        })}
      {picker && languages.length === 0 && <p className="slash-empty">No matching language.</p>}
      {!picker && items.length === 0 && <p className="slash-empty">No matching block.</p>}
    </div>
  );
}
