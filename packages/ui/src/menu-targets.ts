// What stands where in the app, for the right-click menu. The menu knows only
// the element under the pointer; the part that drew it says here what can be
// done with it. Weak: an element that is gone takes its entries with it.

import type { SelectedBytes } from "./ai-selection";
import type { FormatMark } from "./format-bar";
import type { PopItem } from "./pop-menu";

/** What a drawn wiki link can become. */
export const linkShapes = new WeakMap<Element, () => Exclude<PopItem, "-">[]>();

/** Sent to a web link in a note's text that is to be changed. */
export const EDIT_LINK_EVENT = "frostflake:edit-link";

/** An embed (an image, a file, a table) and everything its own bar offers. */
export const embedMenus = new WeakMap<Element, () => PopItem[]>();

/** Any other thing with a menu of its own: what it is called and what can be done with it. */
export const thingMenus = new WeakMap<Element, () => { title: string; items: PopItem[] }>();

/** Rows that stand for files, by the part that lists them: what else can be done with the file of the row under the pointer. */
export const rowMenus = new WeakMap<Element, (path: string) => PopItem[]>();

/** A note's text: only what can be done at this moment is there. */
export type TextMenu = {
  canWrite: boolean;
  undo?: () => void;
  redo?: () => void;
  selectAll: () => void;
  mark: (name: FormatMark) => void;
  active: readonly FormatMark[];
  comment?: () => void;
  /** Whole blocks that are selected, which the browser does not count as a selection. */
  blocks?: string;
  /** Saves what was typed and says which bytes of the note are selected. */
  selectedBytes: () => Promise<SelectedBytes | null>;
};
export const textMenus = new WeakMap<Element, () => TextMenu>();

/** Lets the app's menu open from a surface that keeps its events to itself (the viewer over a note's table). */
export const openMenu: { current: ((event: MouseEvent) => void) | null } = { current: null };
export function showMenuFor(event: { stopPropagation(): void; nativeEvent: MouseEvent }): void {
  event.stopPropagation();
  openMenu.current?.(event.nativeEvent);
}

export type TabRef = { id: string; path: string };

/** The open vault's own part; null on the welcome screen. */
export type AppMenu = {
  /** An empty place of the app. */
  empty: () => PopItem[];
  /** Opens the settings of an object type. */
  typeSettings?: (type: string) => void;
  /** Only there when a second page fits beside the first. */
  openBeside?: (path: string) => void;
  /** Opens a file in a tab behind the one that is shown; `link` when it is named as a link names it. */
  openBehind?: (target: string, link?: boolean, from?: string) => void;
  /** Moves the note of a tab there. */
  moveBeside?: (id: string) => void;
  /** Shows a file or a folder in the system's file manager; left out where there is none. */
  showInFolder?: (path: string) => void;
  openLinkBeside?: (target: string, from?: string) => void;
  tab: (tab: TabRef) => { rename?: () => void; remove?: () => void };
  /** Asks how a note is to be shared; left out where no link can be made. */
  share?: (path: string) => void;
  say: (message: string) => void;
};
export const appMenu: { current: AppMenu | null } = { current: null };

/** The first element upwards from `from` that a part has spoken for. */
export function spokenFor<T>(parts: WeakMap<Element, T>, from: Element | null): T | undefined {
  for (let at = from; at; at = at.parentElement) {
    const found = parts.get(at);
    if (found) return found;
  }
  return undefined;
}
