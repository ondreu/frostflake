// A tiny registry: the desktop registers a host at startup, the welcome
// screen and Settings both find the same one. No host means the wizard says
// so plainly instead of pretending it can import.

import type { ImportHost } from "./import-model.ts";

export type { ImportHost } from "./import-model.ts";

let current: ImportHost | null = null;

export function setImportHost(host: ImportHost | null): void {
  current = host;
}

export function getImportHost(): ImportHost | null {
  return current;
}