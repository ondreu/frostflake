/**
 * The device's choice of side-panel sections (docs/design/side-panel.md):
 * one store every panel, sheet and Settings page follows, and the list that
 * shows, hides and reorders them.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t } from "./i18n";
import { Icon } from "./icons";
import { Grip } from "./grip";
import { reordered, useReorder } from "./reorder.ts";
import {
  ALL_SECTIONS, LAYOUT_KEY, loadSections, moveSection, resolveSections, saveSections, withHidden,
  type SectionId, type SectionState,
} from "./panel-layout";

function deviceStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

// Every open panel, sheet and Settings page follows one saved choice.
const SECTIONS_EVENT = "pkm-panel-sections";
function subscribeSections(changed: () => void) {
  window.addEventListener(SECTIONS_EVENT, changed);
  window.addEventListener("storage", changed);
  return () => { window.removeEventListener(SECTIONS_EVENT, changed); window.removeEventListener("storage", changed); };
}
function storedLayout(): string {
  try { return window.localStorage.getItem(LAYOUT_KEY) ?? ""; } catch { return ""; }
}

/** The sections saved on this device, kept current across the page. */
export function usePanelSections(): SectionState[] {
  const raw = useSyncExternalStore(subscribeSections, storedLayout, () => "");
  return useMemo(() => loadSections({ getItem: () => raw, setItem: () => undefined }), [raw]);
}

/** Saves the sections and tells every panel on the page. */
export function storeSections(sections: readonly SectionState[]) {
  const store = deviceStorage();
  if (store) saveSections(store, sections);
  window.dispatchEvent(new Event(SECTIONS_EVENT));
}

/** Section names, for the panel and the customise list. */
export function sectionName(id: SectionId): string {
  switch (id) {
    case "properties": return t("panel.properties", "Properties");
    case "outline": return t("panel.outline", "Outline");
    case "backlinks": return t("panel.backlinks", "Backlinks");
    case "outgoing": return t("panel.outgoing", "Links from this note");
    case "similar": return t("panel.similar", "Similar");
    case "info": return t("panel.info", "Info");
  }
}

/** Show, hide and reorder the note's sections: a list with a checkbox and Up/Down buttons per section. */
export function CustomiseSections() {
  const saved = usePanelSections();
  const order = resolveSections(saved, ALL_SECTIONS);
  const [moved, setMoved] = useState<{ id: SectionId; by: -1 | 1 } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const drag = useReorder(order.length, (from, to) => storeSections(reordered(order, from, to)));
  // Keep the focus on the moved section's button, or on its other button at an end.
  useEffect(() => {
    if (!moved) return;
    const row = list.current?.querySelector(`[data-section-row="${moved.id}"]`);
    const buttons = row ? Array.from(row.querySelectorAll<HTMLButtonElement>("button")) : [];
    const same = buttons[moved.by < 0 ? 0 : 1];
    (same && !same.disabled ? same : buttons.find((button) => !button.disabled))?.focus();
    setMoved(null);
  }, [moved]);
  return (
    <ol ref={list} className="panel-customise" aria-label={t("panel.customiseList", "Side panel sections")}>
      {order.map((entry, index) => {
        const name = sectionName(entry.id);
        return (
          <li key={entry.id} data-section-row={entry.id} {...drag(index)}>
            <Grip />
            <label>
              <input type="checkbox" checked={!entry.hidden}
                onChange={(event) => storeSections(withHidden(saved, entry.id, !event.currentTarget.checked))} />
              <span>{name}</span>
            </label>
            <button type="button" className="icobtn" disabled={index === 0}
              aria-label={t("panel.moveUp", "Move {name} up", { name })} title={t("panel.up", "Up")}
              onClick={() => { storeSections(moveSection(saved, entry.id, -1)); setMoved({ id: entry.id, by: -1 }); }}>
              <Icon name="chevron" className="panel-customise-up" />
            </button>
            <button type="button" className="icobtn" disabled={index === order.length - 1}
              aria-label={t("panel.moveDown", "Move {name} down", { name })} title={t("panel.down", "Down")}
              onClick={() => { storeSections(moveSection(saved, entry.id, 1)); setMoved({ id: entry.id, by: 1 }); }}>
              <Icon name="chevron" className="panel-customise-down" />
            </button>
          </li>
        );
      })}
    </ol>
  );
}

