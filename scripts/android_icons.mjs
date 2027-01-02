// The app's icons (icons.tsx) as a file the phone's widgets draw theirs from.
// Run it after changing an icon: node scripts/android_icons.mjs
// packages/ui/tests/widget-words.test.ts fails while the two differ.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
export const target = new URL("apps/desktop/src-tauri/android/res/raw/frostflake_icons.json", root);

export function icons() {
  const source = readFileSync(new URL("packages/ui/src/icons.tsx", root), "utf8");
  const body = source.slice(source.indexOf("const paths = {"), source.indexOf("} as const;"));
  const found = Object.fromEntries([...body.matchAll(/^ {2}(\w+): "([^"]+)",$/gm)].map(([, name, path]) => [name, path]));
  return `${JSON.stringify(found, null, 1)}\n`;
}

if (process.argv[1] === new URL(import.meta.url).pathname) writeFileSync(target, icons());
