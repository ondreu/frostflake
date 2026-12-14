// Pure display helpers. Definitions land in the next commit; the stub keeps
// the public API so the RED tests fail on assertions, not on imports.
import type { t } from "./i18n.ts";

export function cellParts(_text: string): { kind: "text" | "link"; text: string; path?: string }[] { return []; }
export function cardTitle(_path: string, _name?: unknown): string { return ""; }
export function plainSnippet(_source: string, _limit = 140): string { return ""; }
export function formatTimestamp(_ms: number, _locale = "en", _timeZone?: string): string { return ""; }
export function planNewFolder(_parent: string, _name: string, _taken: string[]): { folder: string; note: string } | { error: string } { return { error: "" }; }
export function movedToTrashUndo(_t: typeof t): string { return ""; }
export function phoneSetupHint(_t: typeof t): string { return ""; }
export function lostPhoneGuidance(_t: typeof t): string { return ""; }
