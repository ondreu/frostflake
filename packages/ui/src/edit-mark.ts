/**
 * When the open cell was opened: what is typed there is checked against that
 * moment. The mark outlasts the end of an edit by one microtask, because the
 * write that ends it follows at once, and it stays when the cell moves on to
 * the larger editor (closed and opened again in one step).
 */
export class EditMark<T> {
  current: T | null = null;
  private open = false;

  editing(open: boolean, take: () => T) {
    this.open = open;
    if (open) this.current ??= take();
    else queueMicrotask(() => { if (!this.open) this.current = null; });
  }
}
