// The list of files opened last. Only opening a file puts it there: a move or
// a rename keeps the place of one that is in it, and adds nothing.

export const RECENT = 8;

export const openedRecent = (paths: string[], path: string): string[] =>
  [path, ...paths.filter((other) => other !== path)].slice(0, RECENT);

export const movedRecent = (paths: string[], from: string, to: string): string[] =>
  paths.includes(from) ? [...new Set(paths.map((path) => (path === from ? to : path)))] : paths;
