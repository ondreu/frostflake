// Where the pages of an exported PDF end. The note is laid out once, as one
// long column; a page is a window onto it, and a cut is a place where no line,
// picture or row is cut through. Nothing here touches the note or the screen.

/** A place the column can be cut at. */
export type Cut = {
  /** Where the page above ends, and where the next one starts, down the column. */
  y: number; next: number;
  /** The block it is before (`inside` false) or in. */
  block: number; inside: boolean;
  /** How bad it looks: 0 is between two blocks, 4 is right under a heading. */
  cost: number;
  /** The heading row that is shown again above the rest of a table. */
  head?: { top: number; bottom: number };
  /** Room the frame around the cut text keeps on both pages. */
  pad?: number;
};

export type Page = { start: Cut; end: Cut; /** How the page came to end. */ by: "full" | "break" | "end" };

const SLACK = .6;
const above = (cut: Cut) => (cut.head ? cut.head.bottom - cut.head.top : 0) + (cut.pad ?? 0);

/** The tallest end a page starting at `start` can have. */
export const limitOf = (start: Cut, height: number) => start.next + height - above(start);

/**
 * Fills pages of `height` from the top. `cuts` are in order, the first is the
 * top of the text and the last its end; `breaks` are those the user chose.
 */
export function planPages(cuts: Cut[], height: number, breaks: ReadonlySet<Cut>): Page[] {
  const pages: Page[] = [];
  const last = cuts[cuts.length - 1];
  let start = cuts[0];
  for (let from = 1; start !== last;) {
    const limit = limitOf(start, height) + SLACK;
    while (from < cuts.length && cuts[from].y <= start.next + SLACK && cuts[from] !== last) from++;
    let best: Cut | null = null, score = Infinity, by: Page["by"] = "full";
    for (let at = from; at < cuts.length; at++) {
      const cut = cuts[at];
      if (cut.y + (cut.pad ?? 0) > limit) {
        // A frame needs a little more than its text; a cut further on may still fit.
        if (cut.y > limit) break;
        continue;
      }
      if (cut === last || breaks.has(cut)) { best = cut; by = cut === last ? "end" : "break"; break; }
      // A nearly empty page looks worse than a table cut in two, and better than a heading left alone.
      const empty = (limit - cut.y) / height, now = cut.cost + 2.5 * empty;
      if (now <= score) { best = cut; score = now; }
    }
    // Something taller than a page that cannot be cut anywhere: it goes on where the page ends.
    best ??= { y: limit - SLACK, next: limit - SLACK, block: cuts[from].block - (cuts[from].inside ? 0 : 1), inside: true, cost: 9 };
    pages.push({ start, end: best, by });
    start = best;
  }
  return pages;
}

export type Atom = { top: number; bottom: number; /** The paragraph, row or picture it belongs to. */ owner: object; kind: "line" | "row" | "whole" | "heading" };

/** Lines beside each other (cells, a raised number) as one, top to bottom. */
export function mergeAtoms(atoms: Atom[]): Atom[] {
  const out: Atom[] = [];
  for (const atom of [...atoms].sort((a, b) => a.top - b.top || b.bottom - a.bottom)) {
    const last = out[out.length - 1];
    if (last && atom.top < last.bottom - SLACK) {
      last.bottom = Math.max(last.bottom, atom.bottom);
      if (atom.kind === "heading") last.kind = "heading";
    } else out.push({ ...atom });
  }
  return out;
}

/** What each gap between the parts of one block costs. `tall`: how much of a page the block takes. */
export function gapCosts(atoms: Atom[], tall: number): number[] {
  const count = new Map<object, number>(), place: number[] = [];
  for (const { owner } of atoms) { place.push(count.get(owner) ?? 0); count.set(owner, place[place.length - 1] + 1); }
  // A block that fits on a page is rather kept whole than cut.
  const whole = tall <= 1 ? .35 : 0;
  return atoms.slice(1).map((below, index) => {
    const over = atoms[index];
    if (over.kind === "heading") return 4;
    if (over.owner === below.owner && over.kind !== "whole") {
      const lines = count.get(over.owner)!, before = place[index] + 1, after = lines - before;
      if (over.kind === "row") return after < 2 || before < 2 ? 1.2 : whole;
      return before < 2 || after < 2 ? 1.5 : .1;
    }
    return over.kind === "row" || below.kind === "row" ? 1 : .05;
  });
}
