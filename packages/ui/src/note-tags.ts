/** The property a note keeps its tags in (`tags`, or `tag` where only that is there) and every tag of it, as written but for a `#`. */
export function tagProperty(properties: readonly (readonly [string, unknown])[]): { key: string; tags: string[] } {
  const named = (name: string) => properties.find(([key]) => key.toLowerCase() === name);
  const [key, value] = named("tags") ?? named("tag") ?? ["tags", null];
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,\s]+/) : value === null || value === undefined ? [] : [value];
  return { key, tags: raw.filter((item) => item !== null && typeof item !== "object").map((item) => String(item).trim().replace(/^#/, "")).filter(Boolean) };
}

/** The tags in typed words: a comma ends one, and a space inside one becomes a dash, as a tag has none. */
export function typedTags(text: string): string[] {
  return text.split(",").map((tag) => tag.trim().replace(/^#+/, "").trim().replace(/\s+/g, "-")).filter(Boolean);
}
