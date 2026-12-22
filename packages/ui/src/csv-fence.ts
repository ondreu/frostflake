/** The line ending a note already uses; LF when there is no CRLF in it. */
export function noteEol(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

/**
 * The CSV body of a generated ```csv/tsv fence: no fence lines, no trailing
 * line ending, and the fence's own line ending between rows. Splitting on
 * `\\n` alone left a stray CR at the end of CRLF attachments.
 */
export function csvFromTableFence(fenced: string): string {
  const eol = noteEol(fenced);
  const lines = fenced.split(eol);
  const tail = lines[lines.length - 1] === "" ? 2 : 1;
  return lines.slice(1, lines.length - tail).join(eol);
}

/** Which `csv`/`tsv` fence contains `byte` in a note. */
export function csvFenceIndex(source: string, byte: number): number | undefined {
  const index = csvFences(source).findIndex((fence) => byte >= fence.byteStart && byte < fence.byteEnd);
  return index < 0 ? undefined : index;
}

/** Every `csv`/`tsv` fence of a note, in order: its text and its bytes. Mirrors pkm-core's block scan. */
export function csvFences(source: string): { text: string; byteStart: number; byteEnd: number }[] {
  const encoder = new TextEncoder();
  // `byte` comes from the core's block scan. Index lines by their UTF-8
  // byte offsets, not their JavaScript string indices: one emoji before a
  // fence moves the byte offset by four per character.
  const lines: { start: number; end: number; next: number; byteStart: number; byteNext: number }[] = [];
  let at = 0;
  let byteAt = 0;
  while (at < source.length) {
    let end = source.indexOf("\n", at);
    if (end < 0) end = source.length;
    const textEnd = end > at && source[end - 1] === "\r" ? end - 1 : end;
    const bytes = encoder.encode(source.slice(at, end)).length;
    const advance = bytes + (end < source.length ? 1 : 0);
    lines.push({ start: at, end: textEnd, next: Math.min(end + 1, source.length), byteStart: byteAt, byteNext: byteAt + advance });
    byteAt += advance;
    at = end + 1;
  }
  const found: { text: string; byteStart: number; byteEnd: number }[] = [];
  const sourceEnd = byteAt;
  let i = 0;
  while (i < lines.length) {
    const text = source.slice(lines[i].start, lines[i].end).replace(/[ \t]+$/, "");
    const indent = text.length - text.replace(/^ +/, "").length;
    const rest = indent <= 3 ? text.slice(indent) : "";
    const marker = rest[0];
    let length = 0;
    if (marker === "`" || marker === "~") {
      while (rest[length] === marker) length += 1;
    }
    const info = length >= 3 ? rest.slice(length).trim().toLowerCase() : "";
    if (info !== "csv" && info !== "tsv") { i += 1; continue; }
    let end = sourceEnd;
    let closeLine = lines.length - 1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const closer = source.slice(lines[j].start, lines[j].end).trim();
      if ([...closer].every((c) => c === marker) && closer.length >= length) {
        end = lines[j].byteNext;
        closeLine = j;
        break;
      }
    }
    found.push({ text: source.slice(lines[i].start, lines[closeLine].next), byteStart: lines[i].byteStart, byteEnd: end });
    i = closeLine + 1;
  }
  return found;
}
