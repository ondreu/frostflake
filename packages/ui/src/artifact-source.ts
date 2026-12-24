// An artifact's page without the data it saved, for using the page again elsewhere.
const STATE_RE = /<script\b(?=[^>]*\bdata-frostflake-state\s*=\s*["']ndjson["'])[^>]*>[\s\S]*?<\/script\s*>/i;

export function cleanArtifactSource(source: string): string {
  return source.replace(STATE_RE, (section) => section.replace(/>([\s\S]*?)(<\/script\s*>)$/i, ">$2"));
}
