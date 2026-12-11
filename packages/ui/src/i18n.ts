/** Stable message identifiers with English defaults for the shared UI. */
export function t(_key: string, english: string, values: Record<string, string | number> = {}): string {
  return english.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder);
}
