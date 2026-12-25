import { useCallback } from "react";
import { glideList } from "./motion";

/** What moves in the left panel, and in the same lists on the phone. */
export const SIDE_ITEMS = ".side-pinned, .side-scroll, .side-scroll > section, .row, .tree-note, .explorer-empty";

/** `glideList` as a ref for the element around the items. */
export function useGlideList(selector: string, placed = false) {
  return useCallback((root: HTMLElement | null) => root ? glideList(root, selector, placed) : undefined, [selector, placed]);
}
