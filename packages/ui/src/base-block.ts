// A ```base block of a note: the name of a `.base` file, or a base itself.

import { codeOf, unitsOf, type Reader } from "./note-parts.ts";

/** The file a block names. Null when it is a base written in the note. */
export function namedBase(code: string): string | null {
  const text = code.trim();
  return /[\r\n]/.test(text) || (/[:{[\]}]/.test(text) && !/\.base(#.*)?$/i.test(text)) ? null : text;
}

/** The text of every ```base block of a note. */
export async function baseBlocks(host: Reader, source: string): Promise<string[]> {
  return (await unitsOf(host, source)).filter(({ kind }) => kind === "fence").map((unit) => codeOf(unit, source))
    .filter(({ info }) => info === "base").map(({ code }) => code);
}
