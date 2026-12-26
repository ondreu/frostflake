// What was copied or cut in a grid, from the key press until the clipboard has
// it. A paste may come before the clipboard answers, the clipboard may refuse,
// and it may never answer. Nothing here draws, so it is tested alone.

type Position = { row: number; column: number };
/** The block copied last, so that its formulas shift when it is pasted here. */
export type CopiedBlock = { text: string } & Position;
export type Held = {
  lines: string[][];
  /** None for a cut: what is moved keeps its formulas. */
  from: CopiedBlock | null;
  /** The cells of a cut that still have to be emptied. A paste that moves them empties this. */
  cut: Position[];
  state: "waiting" | "there" | "late";
};

/** Long for a clipboard, short for who waits for it. */
const PATIENCE = 5_000;

export class CopiedCells {
  /** The newest is last. What a refused one had replaced is still before it. */
  private held: Held[] = [];
  private readonly patience: number;
  constructor(patience = PATIENCE) { this.patience = patience; }

  /** The one a paste is about: the newest that was not refused and is not overdue. */
  private newest(): Held | undefined { return this.held.filter((one) => one.state !== "late").at(-1); }

  from(): CopiedBlock | null { return this.newest()?.from ?? null; }

  /** Cells on their way to the clipboard: a paste takes these, not what was there before. */
  waiting(): Held | null {
    const newest = this.newest();
    return newest?.state === "waiting" ? newest : null;
  }

  /**
   * Gives cells to the clipboard. The answer is the cells of a cut that are
   * still to be emptied. Fails when the clipboard refuses or does not answer in
   * time; then no cell of a cut may be emptied, whatever it says later.
   */
  async put(cells: Omit<Held, "state">, write: () => Promise<void>): Promise<Position[]> {
    const held: Held = { ...cells, state: "waiting" };
    this.held.push(held);
    const written = (async () => write())().then(() => {
      const at = this.held.indexOf(held);
      // A newer one is overdue: which of the two the clipboard has now, nobody
      // knows, so this answer changes nothing.
      if (this.held.slice(at + 1).some((one) => one.state === "late")) { held.state = "late"; return; }
      held.state = "there";
      // The clipboard holds this now, so what came before is gone.
      if (at > 0) this.held.splice(0, at);
    }, (problem) => {
      this.held = this.held.filter((one) => one !== held);
      throw problem;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([written, new Promise<never>((_, refuse) => {
        timer = setTimeout(() => { held.state = "late"; refuse(new Error("The clipboard does not answer.")); }, this.patience);
      })]);
    } finally { clearTimeout(timer); }
    return held.cut;
  }
}
