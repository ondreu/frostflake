import type { PopItem } from "./pop-menu";

/** What a drawn wiki link can become, for the app's link menu, which knows only the element that was pressed. */
export const linkShapes = new WeakMap<Element, () => Exclude<PopItem, "-">[]>();
