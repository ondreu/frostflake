// A `$$` block as its two marks and the formula between them, so that a person
// edits only the formula. Pure, so `node --test` runs it.

/** The formula of a `$$ ... $$` block, or null for anything else. */
export function mathBody(raw: string): string | null {
  const parts = split(raw);
  return parts && parts.body;
}

/** The block with another formula. Its marks stay as written; blank lines go, for one would end the block. */
export function withMathBody(raw: string, body: string): string {
  const parts = split(raw);
  if (!parts) return raw;
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r\n|\r|\n/).filter((line) => line.trim());
  const text = lines.join(eol);
  // One line stays one line; nothing, or several lines, put each mark on its own.
  const inline = lines.length === 1 && !/[\r\n]$/.test(parts.open);
  const open = inline || /[\r\n]$/.test(parts.open) ? parts.open : parts.open + eol;
  const close = inline || !text ? parts.close.replace(/^\r?\n/, "") : /^[\r\n]/.test(parts.close) ? parts.close : eol + parts.close;
  return open + text + close;
}

function split(raw: string): { open: string; body: string; close: string } | null {
  const found = /^(\s*\$\$[ \t]*(?:\r?\n)?)([\s\S]*?)((?:\r?\n)?[ \t]*\$\$\s*)$/.exec(raw);
  return found && { open: found[1], body: found[2], close: found[3] };
}
