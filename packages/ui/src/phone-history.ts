// The phone's history entries, in one place. Android's back gesture and the
// browser's Back are the same event (popstate), and three things need it: the
// screens, an open bottom sheet, and going Home from another dock tab.
//
// `history.go()` finishes later, on popstate. A push made in between would
// be the entry that gets popped, so writes wait until a pending step is done.

export type HistoryLike = Pick<History, "pushState" | "replaceState" | "go">;
/** Closes the layer. Returning false keeps it open (a sheet that is saving). */
export type CloseLayer = () => void | boolean;
type Defer = (run: () => void) => void;

export class PhoneHistory {
  private layers: { close: CloseLayer }[] = [];
  /** The top entry belongs to the open sheets, not to a screen. */
  private layerEntry = false;
  /** A back step this module started itself; its popstate is not the user's. */
  private stepping = false;
  private waiting: (() => void)[] = [];
  private state: unknown = null;
  /** How many screens lie under this one; 0 is Home. */
  private depth = 0;
  private attached = 0;
  private history: HistoryLike;
  private defer: Defer;

  constructor(history: HistoryLike, defer: Defer) {
    this.history = history;
    this.defer = defer;
  }

  /** The phone shell is on screen; without it sheets leave history alone. */
  attach(state: unknown): () => void {
    this.attached += 1;
    this.depth = 0;
    this.replace(state);
    return () => { this.attached -= 1; };
  }

  push(state: unknown): void {
    this.write(() => {
      this.state = state;
      this.depth += 1;
      // A sheet that just closed left its entry: the new screen takes it.
      if (this.layerEntry) { this.layerEntry = false; this.history.replaceState(state, ""); }
      else this.history.pushState(state, "");
    });
  }

  replace(state: unknown): void {
    this.write(() => {
      this.state = state;
      if (!this.layerEntry) this.history.replaceState(state, "");
      else {
        // Drop the sheet's entry first, then change the screen under it.
        this.layerEntry = false;
        this.step(1);
        this.waiting.push(() => this.history.replaceState(state, ""));
      }
    });
  }

  /** One step back that changes no screen: the caller already shows the target. */
  drop(state: unknown): void {
    this.write(() => {
      this.state = state;
      if (this.depth) { this.depth -= 1; this.step(1 + this.leaveLayer()); }
    });
  }

  /** All the way back to Home, which the caller already shows. */
  home(state: unknown): void {
    this.write(() => {
      this.state = state;
      const steps = this.depth + this.leaveLayer();
      this.depth = 0;
      if (steps) this.step(steps);
    });
  }

  /** The browser went to another screen's entry, `depth` screens above Home. */
  arrived(state: unknown, depth: number): void {
    this.state = state;
    this.depth = depth;
  }

  /** How many screens lie under the one shown. */
  screens(): number { return this.depth; }

  /** Something is open over the screen, and Back closes that. */
  layered(): boolean { return this.layers.length > 0; }

  /** Whether Back still has somewhere to go inside the app. */
  canStep(): boolean { return this.attached > 0 && (this.depth > 0 || this.layerEntry); }

  /** Opens a sheet's layer; call the result when the sheet is gone. */
  open(close: CloseLayer): () => void {
    const layer = { close };
    this.layers.push(layer);
    // Its entry is there at once: a quick back must close the sheet, not the note.
    this.enter();
    this.settle();
    return () => {
      this.layers = this.layers.filter((each) => each !== layer);
      this.settle();
    };
  }

  /** True when this popstate was a sheet's or our own: the screens stay. */
  handled(): boolean {
    if (this.stepping) {
      this.stepping = false;
      const waiting = this.waiting;
      this.waiting = [];
      for (const run of waiting) this.write(run);
      this.settle();
      return true;
    }
    if (!this.layerEntry) return false;
    this.layerEntry = false;
    const top = this.layers[this.layers.length - 1];
    if (top) {
      if (top.close() !== false) this.layers = this.layers.filter((each) => each !== top);
      this.settle();
    }
    return true;
  }

  private write(run: () => void): void {
    if (this.stepping) this.waiting.push(run);
    else run();
  }

  private step(steps: number): void {
    this.stepping = true;
    this.history.go(-steps);
  }

  /** A closed sheet's entry that is still there is stepped over as well. */
  private leaveLayer(): number {
    if (!this.layerEntry) return 0;
    this.layerEntry = false;
    return 1;
  }

  private enter(): void {
    if (!this.attached || this.stepping || !this.layers.length || this.layerEntry) return;
    this.layerEntry = true;
    this.history.pushState(this.state, "");
  }

  /** Later, so a sheet replaced by another sheet or a screen costs no step. */
  private settle(): void {
    this.defer(() => {
      if (!this.attached || this.stepping) return;
      this.enter();
      if (!this.layers.length && this.layerEntry) {
        this.layerEntry = false;
        this.step(1);
      }
    });
  }
}

/** The browser's history without what the screens say: it gets a number, and the page keeps the rest. */
export class QuietHistory implements HistoryLike {
  private states: unknown[] = [];
  private history: HistoryLike;
  constructor(history: HistoryLike) { this.history = history; }
  pushState(state: unknown): void { this.history.pushState({ quiet: this.states.push(state) - 1 }, ""); }
  replaceState(state: unknown): void { this.history.replaceState({ quiet: this.states.push(state) - 1 }, ""); }
  go(steps?: number): void { this.history.go(steps); }
  read(entry: unknown): unknown {
    const at = (entry as { quiet?: number } | null)?.quiet;
    return at === undefined ? null : this.states[at] ?? null;
  }
  forget(): void { this.states = []; }
}

let quiet: QuietHistory | null = null;
/** For a private session: no path of a note in the browser's own history. Call it before the app is drawn. */
export function keepScreensInPage(): QuietHistory {
  return quiet ??= new QuietHistory(window.history);
}
/** What an entry of the history says about its screen. */
export const screenOf = (entry: unknown): unknown => quiet ? quiet.read(entry) : entry;

let shared: PhoneHistory | null = null;
export function phoneHistory(): PhoneHistory {
  shared ??= new PhoneHistory(quiet ?? window.history, (run) => { window.setTimeout(run, 0); });
  return shared;
}
