import { useCallback } from "react";
import { glideList } from "./motion";

/** `glideList` as a ref for the element around the items. */
export function useGlideList(selector: string) {
  return useCallback((root: HTMLElement | null) => root ? glideList(root, selector) : undefined, [selector]);
}
