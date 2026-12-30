import type { BaseLayout, BaseViewEdit } from "./host";

type View = { name: string; layout: BaseLayout };
type Kind = { name: string; properties: { key: string; kind: string }[] };

/** The names the app gives the views of a type. */
const GIVEN = /^(All .+|Gallery|Calendar|By .+)$/;
const COVERS = ["cover", "poster", "picture"];

/**
 * What puts first the view a type opens with since 30 December 2026: people,
 * gifts and cars are looked for by their photo, days in a table. Only for
 * views that still stand as the app once made them; null when a person
 * arranged them, or when there is nothing to change.
 */
export function firstViewEdit(kind: Kind, views: readonly View[]): BaseViewEdit | null {
  const first = views[0];
  if (!first || !/^All /.test(first.name) || !views.every((view) => GIVEN.test(view.name))) return null;
  if (kind.name === "Daily") return first.layout === "cards" ? { view: 0, kind: "table" } : null;
  const texts = kind.properties.filter((property) => property.kind === "text").map((property) => property.key);
  if (first.layout !== "table" || !texts.includes("photo") || COVERS.some((key) => texts.includes(key))) return null;
  const gallery = views.findIndex((view) => view.name === "Gallery" && view.layout === "gallery");
  return gallery > 0 ? { view: gallery, op: "move", to: 0 } : null;
}

const doneKey = (vault: string) => `frostflake.first-views.${vault}`;
const done = (vault: string): string[] => {
  try { const kept: unknown = JSON.parse(localStorage.getItem(doneKey(vault)) ?? "[]"); return Array.isArray(kept) ? kept.map(String) : []; } catch { return []; }
};

/** Once for each type in each vault: true the first time, so an order that a person puts back stays. */
export function firstTimeHere(vault: string, base: string): boolean {
  const before = done(vault);
  if (before.includes(base)) return false;
  // Where nothing can be kept, nothing is changed: it would come again and again.
  try { localStorage.setItem(doneKey(vault), JSON.stringify([...before, base])); } catch { return false; }
  return true;
}
