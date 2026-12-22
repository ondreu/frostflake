/** A rendered diagram as a file of its own. No React, no DOM. */

// Glacier Light, on white.
const COLOURS: Record<string, string> = {
  "--pele-bg": "#FFFFFF", "--pele-fg": "#101820", "--pele-muted": "#496071", "--pele-line": "#496071",
  "--pele-surface": "#F7FBFD", "--pele-surface-alt": "#DFEBF1", "--pele-border": "#607E91", "--pele-accent": "#2B6276",
  "--pele-radius": "6px", "--pele-font": "Arial, Helvetica, sans-serif",
};
const MARGIN = 16;

/** Many programs that open SVG do not know CSS variables, so each is replaced by its value. */
export function plainSvg(svg: string): { text: string; width: number; height: number } {
  const values = new Map(Object.entries(COLOURS));
  const known = (text: string): string => {
    for (let before = ""; before !== text;) {
      before = text;
      text = text.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/g, (_, name: string, other?: string) => values.get(name) ?? other ?? "");
    }
    return text;
  };
  const end = svg.indexOf(">");
  let root = svg.slice(0, end);
  for (const [, name, value] of root.matchAll(/(--_\w+):([^;"]*)/g)) values.set(name, known(value));
  const [x, y, width, height] = /viewBox="([^"]*)"/.exec(root)![1].split(/[\s,]+/).map(Number);
  const box = { x: x - MARGIN, y: y - MARGIN, width: width + 2 * MARGIN, height: height + 2 * MARGIN };
  root = root.replace(/--_\w+:[^;"]*;?/g, "").replace(/max-width:[^;"]*;?|height:auto;?/g, "").replace(/viewBox="[^"]*"/, `viewBox="${box.x} ${box.y} ${box.width} ${box.height}"`)
    .replace(/ width="[^"]*"/, ` width="${box.width}"`).replace(/ height="[^"]*"/, ` height="${box.height}"`);
  // `rx` as a style is a browser habit; the attribute is understood everywhere.
  const inner = known(svg.slice(end)).replace(/ style="rx:([\d.]+)(?:px)?"/g, ' rx="$1"');
  return { text: `${known(root)}><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="#FFFFFF" stroke="none"/>${inner.slice(1)}`, width: box.width, height: box.height };
}

/** The file is named after the diagram's title. */
export function pictureName(code: string): string {
  const title = /^\s*title:?\s+"?(.+?)"?\s*$/m.exec(code)?.[1] ?? "";
  return title.replace(/[\\/:*?"<>|\p{Cc}]/gu, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80) || "diagram";
}
