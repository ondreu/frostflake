// The browser leaves out the blocks of a long note that are out of sight.
//
// With every letter and click a browser goes through all of the text that can
// be edited: in a note of 6,000 lines that alone takes 40 ms a letter on a fast
// computer, with none of our code. It goes past blocks with `content-visibility:
// auto` that are out of sight. Only the ones well outside the window are marked
// (`far`), each with the height it had, so nothing one sees is drawn another
// way and the note stays as tall as it is. A block that comes into sight before
// its mark is off is drawn by the browser itself.
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { blocksWithin } from "./blocks-within.ts";

/** A note with fewer blocks is quick as it is. */
const MANY = 150;
/** How long after the last change the blocks without a mark get theirs. */
const REST = 400;

class FarBlocks {
  private near = new Set<HTMLElement>();
  private frame = 0;
  private rest = 0;
  private width = 0;
  private readonly root: HTMLElement;
  private readonly size: ResizeObserver;
  private readonly look: MutationObserver;

  constructor(view: EditorView) {
    this.root = view.dom;
    // Another width or another look gives every block another height: all are laid out once, as without marks.
    this.size = new ResizeObserver(() => { if (this.root.clientWidth !== this.width) this.anew(); });
    this.size.observe(this.root);
    this.look = new MutationObserver(() => this.anew());
    this.look.observe(document.documentElement, { attributes: true });
    document.addEventListener("scroll", this.soon, { capture: true, passive: true });
    document.fonts?.addEventListener?.("loadingdone", this.anew);
    this.later();
  }

  private blocks = () => this.root.children as HTMLCollectionOf<HTMLElement>;

  /** Blocks were added, changed or taken away. */
  changed(): void { if (this.blocks().length >= MANY || this.near.size) { this.soon(); this.later(); } }

  private later(): void {
    window.clearTimeout(this.rest);
    this.rest = window.setTimeout(() => { this.update(true); }, REST);
  }

  /** In the next picture at the latest, before it is drawn. */
  private soon = (): void => { if (this.near.size && !this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.update(false); }); };

  private anew = (): void => {
    this.width = this.root.clientWidth;
    this.near.clear();
    for (const block of this.root.querySelectorAll<HTMLElement>(":scope > .far")) bring(block);
    this.later();
  };

  /** Marks what left the surroundings of the window and takes the mark off what came near; with `all`, blocks that never had one are looked at, too. */
  private update(all: boolean): void {
    const blocks = this.blocks(), count = blocks.length;
    if (count < MANY || !this.root.isConnected || !this.root.clientWidth) { if (this.near.size) this.anew(); return; }
    const edge = window.innerHeight;
    const [from, to] = blocksWithin({ length: count, top: (at) => blocks[at]!.getBoundingClientRect().top, bottom: (at) => blocks[at]!.getBoundingClientRect().bottom }, -edge, 2 * edge);
    const near = new Set<HTMLElement>();
    // The first and the last one are where Ctrl+Home and Ctrl+End go.
    for (const at of [0, count - 1]) near.add(blocks[at]!);
    for (let at = from; at < to; at += 1) near.add(blocks[at]!);
    const leave: HTMLElement[] = [];
    for (const block of all ? Array.from(blocks) : this.near) if (!near.has(block) && block.isConnected && !block.classList.contains("far")) leave.push(block);
    const heights = leave.map((block) => block.getBoundingClientRect().height);
    leave.forEach((block, at) => { block.style.containIntrinsicBlockSize = `${heights[at]}px`; block.classList.add("far"); });
    for (const block of near) if (block.classList.contains("far")) bring(block);
    this.near = near;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    window.clearTimeout(this.rest);
    this.size.disconnect();
    this.look.disconnect();
    document.removeEventListener("scroll", this.soon, { capture: true });
    document.fonts?.removeEventListener?.("loadingdone", this.anew);
  }
}

function bring(block: HTMLElement): void {
  block.classList.remove("far");
  block.style.containIntrinsicBlockSize = "";
}

export const farBlocks = () => new Plugin({
  view: (view) => {
    if (!globalThis.CSS?.supports?.("content-visibility", "auto")) return {};
    const far = new FarBlocks(view);
    return { update: (_view, before) => { if (before.doc !== view.state.doc) far.changed(); }, destroy: () => far.destroy() };
  },
});
