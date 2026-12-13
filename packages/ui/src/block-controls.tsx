import { useRef, useState, type DragEvent } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";
import type { BlockId, BlockKindTarget, BlockPlan } from "./host";

const transforms: { kind: BlockKindTarget; label: string }[] = [
  { kind: "paragraph", label: t("block.paragraph", "Text") },
  { kind: { heading: 1 }, label: t("block.heading1", "Heading 1") },
  { kind: { heading: 2 }, label: t("block.heading2", "Heading 2") },
  { kind: { heading: 3 }, label: t("block.heading3", "Heading 3") },
  { kind: "bulletList", label: t("block.bullets", "Bulleted list") },
  { kind: "numberedList", label: t("block.numbers", "Numbered list") },
  { kind: "task", label: t("block.task", "Task") },
  { kind: "quote", label: t("block.quote", "Quote") },
  { kind: "codeFence", label: t("block.code", "Code block") },
];

type Props = {
  unit: BlockId;
  up?: BlockId;
  down?: BlockId | null;
  canTransform: boolean;
  onStep: (plan: BlockPlan) => void;
  onSource?: () => void;
  onDrag: (event: DragEvent) => void;
  onDragEnd: () => void;
};

/** The block handle also provides the full keyboard path for a move. */
export function BlockControls({ unit, up, down, canTransform, onStep, onSource, onDrag, onDragEnd }: Props) {
  const menu = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const editSource = t("block.editSource", "Edit source");
  function apply(plan: BlockPlan) {
    if (menu.current) menu.current.open = false;
    summary.current?.focus();
    onStep(plan);
  }
  return (
    <div className="block-tools" contentEditable={false}>
      <details ref={menu} onToggle={(event) => setOpen(event.currentTarget.open)} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && menu.current) menu.current.open = false;
      }} onKeyDown={(event) => {
        if (event.key !== "Escape" || !menu.current?.open) return;
        event.preventDefault();
        event.stopPropagation();
        menu.current.open = false;
        summary.current?.focus();
      }}>
        <summary ref={summary} className="icobtn" aria-label={t("block.options", "Block options")}
          draggable="true" onDragStart={onDrag} onDragEnd={onDragEnd}><Icon name="dots" /></summary>
        {open && <div className="block-menu">
          <button type="button" className="secondary" disabled={!up} onClick={() => up && apply({ op: "move", units: [unit], before: up })}>
            {t("block.moveUp", "Move up")}
          </button>
          <button type="button" className="secondary" disabled={down === undefined}
            onClick={() => down !== undefined && apply({ op: "move", units: [unit], before: down })}>
            {t("block.moveDown", "Move down")}
          </button>
          <button type="button" className="secondary" onClick={() => apply({ op: "duplicate", units: [unit] })}>
            {t("block.duplicate", "Duplicate")}
          </button>
          <button type="button" className="secondary" onClick={() => apply({ op: "delete", units: [unit] })}>
            {t("block.delete", "Delete block")}
          </button>
          {canTransform && <label>{t("block.turnInto", "Turn into")}
            <select aria-label={t("block.turnInto", "Turn into")} value="" onChange={(event) => {
              const transform = transforms[Number(event.currentTarget.value)];
              if (transform) apply({ op: "transform", unit, kind: transform.kind });
            }}>
              <option value="" disabled>{t("block.chooseKind", "Choose a block kind")}</option>
              {transforms.map(({ label }, index) => <option key={label} value={index}>{label}</option>)}
            </select>
          </label>}
          {onSource && <button type="button" className="secondary" onClick={() => {
            if (menu.current) menu.current.open = false;
            onSource();
          }}>{editSource}</button>}
        </div>}
      </details>
      {onSource && <button type="button" className="icobtn block-source-open"
        aria-label={editSource} title={editSource} onClick={onSource}><Icon name="code" /></button>}
    </div>
  );
}
