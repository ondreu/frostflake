/** An artifact as a fenced block of a note. The fence is longer than any run of backticks inside. */
export function artifactMarkdown(title: string, source: string, profile?: string): string {
  let width = 3;
  for (const run of source.matchAll(/`{3,}/g)) width = Math.max(width, run[0].length + 1);
  const marker = "`".repeat(width);
  const safeTitle = title.replace(/["\\\r\n]/g, " ");
  return `\n\n${marker}artifact html title="${safeTitle}"${profile === "preact-htm" ? " profile=preact-htm" : ""}\n${source}${source.endsWith("\n") ? "" : "\n"}${marker}\n`;
}
