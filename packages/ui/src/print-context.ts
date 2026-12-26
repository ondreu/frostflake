import { createContext, type ReactNode } from "react";
import type { Unit } from "./host";
import type { PartsContext } from "./preview-parts";

/**
 * Set where a note is drawn for paper: nothing waits to be scrolled to, folded
 * or asked for, and the blocks of notes and callouts inside it are drawn by this.
 */
export const PrintContext = createContext<((shown: { units: Unit[]; source: string; ctx: PartsContext }) => ReactNode) | null>(null);
