// Pure property-type rules, shared by the properties card and the UI checks.
// Kept in a .ts module (not the .tsx card) so node's type stripper can import
// it directly in tests; the card module owns rendering only.
import type { Json, ObjectType } from "./host";

export const PROPERTY_TYPE_CHOICES = [
  { value: "text", label: "Text" },
  { value: "list", label: "List" },
  { value: "number", label: "Number" },
  { value: "checkbox", label: "Checkbox" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date & time" },
  { value: "tags", label: "Tags" },
  { value: "aliases", label: "Aliases" },
] as const;

export type PropertyTypeKind = (typeof PROPERTY_TYPE_CHOICES)[number]["value"];

/** Declared-vs-registry conflicts for one object type, as sentences. */
export function conflictLines(type: ObjectType, registry: Record<string, string>): string[] {
  const word: Record<string, string> = { text: "text", number: "number", date: "date", checkbox: "checkbox", list: "list" };
  const out: string[] = [];
  for (const property of type.properties) {
    if (property.kind === "link" || property.own) continue;
    const registered = registry[property.key];
    // The app writes its own dates to the second: either word for a date is right.
    if (property.auto && (registered === "date" || registered === "datetime")) continue;
    if (registered && registered !== word[property.kind]) {
      out.push(`${property.key}: declared as ${word[property.kind]} but the vault registry says ${registered}`);
    }
  }
  return out;
}

/** Whether a stored value fits a registry kind (the core checks the same). */
export function valueFitsKind(value: Json, kind: string): boolean {
  switch (kind) {
    case "text": return typeof value === "string";
    case "number": return typeof value === "number";
    case "checkbox": return typeof value === "boolean";
    // A day and a moment stand for each other: both are dates to a reader.
    case "date": case "datetime": return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}|$)/.test(value);
    case "list": case "tags": case "aliases": return Array.isArray(value);
    default: return true;
  }
}
