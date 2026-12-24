// Finds a symbol by an everyday word: for the text of a note, and as LaTeX for
// a formula, where whole pieces (a fraction, a root) come first.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { t } from "./i18n";
import { MathSpan } from "./math";
import { findSymbols, nameOf, SYMBOL_GROUPS, SYMBOLS, TEX_PIECES } from "./symbols.ts";

type Entry = { key: string; label: string; show: React.ReactNode; value: string; wide?: boolean };
type Section = { title: string; entries: Entry[] };

const TEX_SYMBOLS = SYMBOLS.filter((item) => item.tex);

export function SymbolPicker({ tex = false, onPick }: {
  /** Gives LaTeX for a formula. */
  tex?: boolean;
  onPick: (value: string) => void;
}) {
  const [words, setWords] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const sections = useMemo<Section[]>(() => {
    const piece = (item: (typeof TEX_PIECES)[number]): Entry => ({ key: item.tex, label: nameOf(item), show: <MathSpan tex={item.show} />, value: item.tex, wide: true });
    const symbol = (item: (typeof SYMBOLS)[number]): Entry => ({ key: `${item.group}${item.char}`, label: nameOf(item), show: item.char, value: tex ? item.tex : item.char });
    const from = tex ? TEX_SYMBOLS : SYMBOLS;
    if (words.trim()) {
      return [{ title: "", entries: [...(tex ? findSymbols(TEX_PIECES, words).map(piece) : []), ...findSymbols(from, words).map(symbol)] }];
    }
    return [...(tex ? [{ title: t("symbols.pieces", "Building blocks"), entries: TEX_PIECES.map(piece) }] : []),
      ...SYMBOL_GROUPS.map((group) => ({ title: t(`symbols.group.${group}`, group), entries: from.filter((item) => item.group === group).map(symbol) }))];
  }, [words, tex]);
  const first = sections.flatMap((section) => section.entries)[0];

  function move(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    const all = Array.from(grid.current?.querySelectorAll("button") ?? []);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) {
      if (event.key === "ArrowDown" && all[0]) { event.preventDefault(); all[0].focus(); }
      return;
    }
    event.preventDefault();
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") { all[at + (event.key === "ArrowRight" ? 1 : -1)]?.focus(); return; }
    // The nearest one in the row above or below.
    const own = all[at].getBoundingClientRect();
    const down = event.key === "ArrowDown";
    const rows = all.map((button) => ({ button, box: button.getBoundingClientRect() })).filter(({ box }) => down ? box.top > own.top + 4 : box.top < own.top - 4);
    const near = rows.reduce<number | null>((top, { box }) => top === null || (down ? box.top < top : box.top > top) ? box.top : top, null);
    const target = rows.filter(({ box }) => Math.abs(box.top - near!) < 4).sort((a, b) => Math.abs(a.box.left - own.left) - Math.abs(b.box.left - own.left))[0];
    if (target) target.button.focus(); else if (!down) event.currentTarget.querySelector("input")?.focus();
  }

  return <div className="symbol-picker" onKeyDown={move}>
    <input type="search" data-autofocus={tex ? undefined : ""} aria-label={t("symbols.find", "Find a symbol")} value={words}
      placeholder={tex ? t("symbols.texHint", "fraction, root, not equal…") : t("symbols.hint", "arrow, degree, about…")}
      onChange={(event) => setWords(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        // It stands in the formula's form, which Enter would close.
        event.preventDefault();
        if (first && words.trim()) { onPick(first.value); setWords(""); }
      }} />
    <div className="symbol-groups" ref={grid}>
      {sections.map((section) => <div key={section.title} role="group" aria-label={section.title || t("symbols.found", "Found symbols")}>
        {section.title && <h4>{section.title}</h4>}
        <div className="symbol-grid">{section.entries.map((entry) => <button key={entry.key} type="button" className={entry.wide ? "wide" : undefined}
          title={entry.label} aria-label={entry.label} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(entry.value)}>{entry.show}</button>)}</div>
      </div>)}
      {!first && <p role="status">{t("symbols.none", "No symbol has that name.")}</p>}
    </div>
  </div>;
}
