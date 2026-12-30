// The values of a new object's properties: what the reading of a capture says
// as text, and the text a template is given. No React: node --test covers it.

import type { Json, ObjectProperty } from "./host";

/** The value a property of this kind keeps for what was read as text. */
export function valueFromText({ kind, many }: Pick<ObjectProperty, "kind" | "many">, text: string): Json {
  const value = text.trim();
  if (kind === "checkbox") return value === "true";
  if (kind === "number") return value !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
  // A name may have a comma in it: links end where their brackets do.
  if (many) return value.match(/\[\[[^\]]+\]\]/g) ?? items(value);
  return kind === "list" ? items(value) : value;
}

const items = (text: string): string[] => text.split(",").map((item) => item.trim()).filter(Boolean);

/** A value as text; empty for one that says nothing. */
export function textOfValue(value: Json | undefined): string {
  if (value == null) return "";
  return Array.isArray(value) ? value.map((item) => textOfValue(item)).filter(Boolean).join(", ") : typeof value === "object" ? JSON.stringify(value) : String(value).trim();
}
