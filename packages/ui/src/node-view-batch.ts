// Tiptap copies its whole list of React node views each time one is added or
// removed. A note with thousands of links adds thousands at once, so opening it
// took time that grew with the square of their number. This list is copied once
// per redraw instead.

import type { ReactNode, ReactPortal } from "react";

type Renderer = { reactElement: ReactNode; element: Element };
/** React's `createPortal`, handed in so this file needs no DOM. */
type Portal = (children: ReactNode, element: Element, key: string) => ReactPortal;
type Portals = Record<string, ReactPortal>;

/** What Tiptap's `EditorContent` reads its node views from (`contentComponent`). */
export function nodeViewList(portal: Portal) {
  const subscribers = new Set<() => void>();
  const held = new Map<string, ReactPortal>();
  let shown: Portals = {};
  let stale = false;
  let queued = false;
  const changed = () => {
    stale = true;
    if (queued || !subscribers.size) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const subscriber of subscribers) subscriber();
    });
  };
  const snapshot = () => {
    if (stale) {
      shown = Object.fromEntries(held);
      stale = false;
    }
    return shown;
  };
  return {
    subscribe(callback: () => void) {
      subscribers.add(callback);
      return () => { subscribers.delete(callback); };
    },
    getSnapshot: snapshot,
    getServerSnapshot: snapshot,
    setRenderer(id: string, renderer: Renderer) { held.set(id, portal(renderer.reactElement, renderer.element, id)); changed(); },
    removeRenderer(id: string) { if (held.delete(id)) changed(); },
  };
}

/** Makes `editor` keep its React node views in `nodeViewList`; Tiptap sets `contentComponent` when it mounts and clears it when it leaves. */
export function batchNodeViews(editor: object, portal: Portal): void {
  let list: unknown = null;
  Object.defineProperty(editor, "contentComponent", {
    configurable: true,
    enumerable: true,
    get: () => list,
    set: (next: unknown) => { list = next ? nodeViewList(portal) : null; },
  });
}

/**
 * React remembers the selection around every redraw of the page while an
 * editable element has the focus. For that it walks all of the element's text,
 * which in a note of thousands of lines took longer than the redraw itself, and
 * the editor looks after its selection anyway. React asks the property; the
 * browser, the editor and the style sheets go by the attribute, which stays.
 */
export function hideFromReactSelection(dom: HTMLElement): void {
  Object.defineProperty(dom, "contentEditable", {
    configurable: true,
    get: () => dom.getAttribute("contenteditable") === "true" ? "" : "false",
    set: (value: string) => { dom.setAttribute("contenteditable", value); },
  });
}
