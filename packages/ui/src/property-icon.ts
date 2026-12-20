// The type icon shown before a property key (editor polish, finding 10), as
// in Obsidian: the registered vault type when there is one, otherwise what the
// value looks like. Returns an icon token from icons.tsx. Self-contained.

type Value = string | number | boolean | null | Value[] | { [key: string]: Value };

const BY_KIND: Record<string, string> = {
  text: "type", number: "table", date: "calendar", datetime: "calendar", checkbox: "check",
  list: "list", tags: "list", aliases: "list", link: "link",
};

export function propertyIcon(key: string, value: Value | undefined, registered?: string, declared?: string): string {
  const kind = declared ?? registered;
  if (kind && BY_KIND[kind]) return BY_KIND[kind];
  if (key === "tags" || key === "aliases") return "list";
  if (Array.isArray(value)) return "list";
  if (typeof value === "boolean") return "check";
  if (typeof value === "number") return "table";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return "calendar";
  if (typeof value === "string" && /^\[\[.*\]\]$/.test(value.trim())) return "link";
  return "type";
}

/** The collapsed line: "Properties · N". */
export function propertiesSummary(count: number): string {
  return `Properties · ${count}`;
}
