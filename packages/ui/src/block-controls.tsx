import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from "react";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { anchorFloating } from "./menu-anchor";
import { EMBED_HEIGHTS, blockMenu, type BlockFacts, type EmbedHeight } from "./block-menu-model";
import type { BlockId, BlockKindTarget, BlockPlan } from "./host";

const transforms: { kind: BlockKindTarget; key: string; label: string; icon: IconName }[] = [
  { kind: "paragraph", key: "paragraph", label: t("block.paragraph", "Text"), icon: "type" },
  { kind: { heading: 1 }, key: "heading:1", label: t("block.heading1", "Heading 1"), icon: "type" },
  { kind: { heading: 2 }, key: "heading:2", label: t("block.heading2", "Heading 2"), icon: "type" },
  { kind: { heading: 3 }, key: "heading:3", label: t("block.heading3", "Heading 3"), icon: "type" },
  { kind: { heading: 4 }, key: "heading:4", label: t("block.heading4", "Heading 4"), icon: "type" },
  { kind: "bulletList", key: "bulletList", label: t("block.bullets", "Bulleted list"), icon: "list" },
  { kind: "numberedList", key: "numberedList", label: t("block.numbers", "Numbered list"), icon: "list" },
  { kind: "task", key: "task", label: t("block.checkbox", "Checkbox"), icon: "checkbox" },
  { kind: "quote", key: "quote", label: t("block.quote", "Quote"), icon: "panel" },
  { kind: "codeFence", key: "codeFence", label: t("block.code", "Code block"), icon: "code" },
];

type Props = {
  /** The block and its neighbours as the note has them when something is chosen; null when it is gone. */
  place: () => { unit: BlockId; up?: BlockId; down: BlockId | null } | null;
  facts: BlockFacts;
  /** The block's current kind key (see `transforms`), left out of "Turn into". */
  current?: string;
  onStep: (plan: BlockPlan) => void;
  /** Makes an empty line under the block, with the caret in it. */
  onAddLine: () => void;
  onSource?: () => void;
  onCopyLink?: () => void;
  /** An ordinary checkbox becomes a task. */
  onMakeTask?: () => void;
  onClearFormatting?: () => void;
  onHeight?: (height: EmbedHeight) => void;
  onDrag: (event: DragEvent) => void;
  /** A finger on the handle: held, it lifts the block. */
  onTouch: (event: PointerEvent) => void;
};

const toolsOf = (unit: Element): HTMLElement | null => unit.querySelector<HTMLElement>(":scope > .block-controls > .block-tools");
/** How far from the text, and how far above or under a line, a handle is still meant. */
const REACH = 64;

/** The handle meant by a pointer beside the blocks or between two of them. */
function besideNote(note: HTMLElement, x: number, y: number, now: HTMLElement | null): HTMLElement | null {
  const text = note.querySelector(".ProseMirror")?.getBoundingClientRect();
  if (!text || x < text.left - REACH || x > text.right) return null;
  for (const line of [y, y - 8, y + 8]) {
    const unit = document.elementFromPoint(text.left + 4, line)?.closest(".unit");
    const tools = unit && note.contains(unit) && toolsOf(unit);
    if (tools) return tools;
  }
  return now?.isConnected && note.contains(now) && Math.abs(now.getBoundingClientRect().top - y) < 40 ? now : null;
}

// The handles are hidden until they are needed (workspace.css), and a hidden one cannot take the focus:
// Tab brings them back before the focus moves, the pointer puts them away again.
if (typeof document !== "undefined") {
  const root = document.documentElement;
  // A handle is there only while its block is pointed at, and a drag whose handle goes ends at once:
  // it stays from the press on, since a quick hand has left the block before the drag begins.
  let held: HTMLElement | null = null;
  let table: HTMLElement | null = null;
  const letGo = () => { for (const pressed of [held, table]) delete pressed?.dataset.pressed; held = table = null; };
  document.addEventListener("pointerdown", (event) => {
    letGo();
    held = event.target instanceof Element ? event.target.closest<HTMLElement>(".block-grip, .table-handle-trigger") : null;
    // The table says it too: a style that asked what is in a table (`:has`) cost every new block a walk over the note.
    table = held?.closest<HTMLElement>(".note-table") ?? null;
    for (const pressed of [held, table]) if (pressed) pressed.dataset.pressed = "";
  }, true);
  for (const end of ["pointerup", "dragend", "drop"]) document.addEventListener(end, letGo, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Tab") root.dataset.tabbing = ""; }, true);
  // A hand on its way to a handle crosses the gap beside the block, the space between two blocks or the
  // margin of the page. The handle of the line it is on is there all that time, and comes from the left too.
  let near: HTMLElement | null = null;
  let asked = 0;
  const show = (tools: HTMLElement | null) => {
    if (tools === near) return;
    delete near?.dataset.near;
    near = tools;
    if (near) near.dataset.near = "";
  };
  document.addEventListener("pointermove", (event) => {
    if (root.dataset.tabbing !== undefined) delete root.dataset.tabbing;
    if (event.pointerType !== "mouse" || event.buttons || asked) return;
    const { target, clientX, clientY } = event;
    asked = requestAnimationFrame(() => {
      asked = 0;
      const at = target instanceof Element ? target : null;
      if (at?.closest(".block-tools")) return;
      if (!at?.closest(".preview, .doc-scroll")) { show(null); return; }
      // The margin of the page is beside the note, not in it.
      const note = [0, REACH / 2, REACH].map((step) => document.elementFromPoint(clientX + step, clientY)?.closest<HTMLElement>(".preview")).find(Boolean);
      if (!note) { show(null); return; }
      const unit = at.closest(".unit");
      const own = unit && toolsOf(unit);
      if (own) { show(own); return; }
      show(besideNote(note, clientX, clientY, near));
    });
  }, { capture: true, passive: true });
}

/**
 * The block handle: a quiet grip in the left gutter (shown on hover or focus,
 * always reachable by keyboard) that drags the block and opens a short menu.
 * The menu also provides the full keyboard path for a move.
 */
export function BlockControls({ place, facts, current, onStep, onAddLine, onSource, onCopyLink, onClearFormatting, onMakeTask, onHeight, onDrag, onTouch }: Props) {
  const grip = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [turning, setTurning] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const entries = blockMenu(facts);

  function close(refocus = true) {
    setOpen(false);
    setTurning(false);
    if (refocus) grip.current?.focus();
  }
  function apply(plan: (at: NonNullable<ReturnType<Props["place"]>>) => BlockPlan | null) {
    close();
    const at = place(), next = at && plan(at);
    if (next) onStep(next);
  }

  // The menu is fixed to the viewport under the grip, flipped above near the bottom.
  useLayoutEffect(() => {
    if (!open || !grip.current || !menu.current) return;
    const rect = grip.current.getBoundingClientRect();
    const placed = anchorFloating(
      { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      { width: menu.current.offsetWidth, height: menu.current.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setAt({ left: placed.left, top: placed.top });
  }, [open, turning]);
  // Focus the first item once the menu is placed: it is hidden until then,
  // and a hidden element cannot take focus (keyboard users were left on the grip).
  useEffect(() => {
    if (!open || !at || !menu.current) return;
    if (menu.current.contains(document.activeElement)) return;
    menu.current.querySelector<HTMLElement>("[role=menuitem]:not([disabled])")?.focus();
  }, [open, at, turning]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !menu.current?.contains(target) && !grip.current?.contains(target)) close(false);
    };
    // The note went from under the menu. A menu longer than its window is scrolled itself.
    const away = (event: Event) => { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) close(false); };
    // Escape closes the menu wherever focus is (the grip included).
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || menu.current?.contains(event.target as Node)) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", away, { capture: true, passive: true });
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", away, { capture: true });
      window.removeEventListener("resize", away);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A swipe from the handle scrolls the note, until the block is lifted: then the finger moves the block.
  // The listener has to be there before the touch, or the browser does not wait for its answer.
  useEffect(() => {
    const node = grip.current;
    const hold = (event: TouchEvent) => { if (event.cancelable && document.querySelector(".block-lifted")) event.preventDefault(); };
    node?.addEventListener("touchmove", hold, { passive: false });
    return () => node?.removeEventListener("touchmove", hold);
  }, []);

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (turning) setTurning(false);
      else close();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([disabled])") ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }

  const item = (id: string, icon: IconName, label: string, run: () => void, disabled = false, danger = false, more = false) => (
    <button key={id} type="button" role="menuitem" className={danger ? "block-menu-item danger" : "block-menu-item"}
      disabled={disabled} onClick={run}><Icon name={icon} className={id === "back" ? "block-menu-back" : ""} /><span>{label}</span>{more && <Icon name="chevron" />}</button>
  );

  return (
    <div className="block-tools" contentEditable={false} data-open={open || undefined}>
      <button ref={grip} type="button" className="block-grip" data-box={current === "task" || undefined} aria-label={t("block.options", "Block options")}
        title={t("block.handle", "Drag to move, click for options")}
        aria-haspopup="menu" aria-expanded={open} draggable="true" onDragStart={onDrag}
        onPointerDown={(event) => {
          // The browser's own drag is for a mouse: from a finger it would take the press away from us.
          const finger = event.pointerType === "touch";
          event.currentTarget.draggable = !finger;
          if (finger && !open) onTouch(event);
        }}
        onClick={() => (open ? close() : setOpen(true))}><Icon name="grip" /></button>
      {open && <div ref={menu} className="block-menu" role="menu" aria-label={t("block.options", "Block options")}
        style={at ? { left: at.left, top: at.top } : { visibility: "hidden" }} onKeyDown={keys}>
        {turning ? <>
          {item("back", "chevron", t("block.turnInto", "Turn into"), () => setTurning(false))}
          {transforms.filter(({ key }) => key !== current).map(({ kind, key, label, icon }) =>
            item(`turn-${key}`, icon, label, () => apply(({ unit }) => ({ op: "transform", unit, kind }))))}
        </> : entries.map((entry, index) => {
          switch (entry.id) {
            case "turnInto": return item("turnInto", "type", t("block.turnInto", "Turn into"), () => setTurning(true), false, false, true);
            case "makeTask": return item("makeTask", "tasks", t("block.makeTask", "Make it a task"), () => { close(false); onMakeTask?.(); }, !onMakeTask);
            case "addLine": return item("addLine", "plus", t("block.addLine", "Add an empty line below"), () => { close(false); onAddLine(); });
            case "duplicate": return item("duplicate", "copy", t("block.duplicate", "Duplicate"), () => apply(({ unit }) => ({ op: "duplicate", units: [unit] })));
            case "moveUp": return item("moveUp", "arrowUp", t("block.moveUp", "Move up"), () => apply(({ unit, up }) => up ? { op: "move", units: [unit], before: up } : null), !facts.hasUp);
            case "moveDown": return item("moveDown", "arrowDown", t("block.moveDown", "Move down"),
              () => apply(({ unit, down }) => ({ op: "move", units: [unit], before: down })), !facts.hasDown);
            case "copyLink": return item("copyLink", "link", t("block.copyLink", "Copy link"), () => { close(); onCopyLink?.(); }, !onCopyLink);
            case "clearFormatting": return item("clearFormatting", "eraser", t("format.clear", "Clear formatting"),
              () => { close(false); onClearFormatting?.(); }, !onClearFormatting);
            case "editSource": return item("editSource", "code", t("block.editSource", "Edit source"), () => { close(false); onSource?.(); }, !onSource);
            case "height": {
              const label = EMBED_HEIGHTS.find(({ value }) => value === entry.value)?.label ?? String(entry.value);
              return item(`height-${index}`, "resize", t("block.height", "Height: {size}", { size: t(`block.height${label}`, label) }),
                () => { close(); onHeight?.(entry.value); }, !onHeight);
            }
            case "delete": return item("delete", "trash", t("block.delete", "Delete block"), () => apply(({ unit }) => ({ op: "delete", units: [unit] })), false, true);
          }
        })}
      </div>}
    </div>
  );
}
