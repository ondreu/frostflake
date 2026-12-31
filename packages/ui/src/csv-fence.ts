import { sliceBytes, type Unit } from "./units.ts";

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
export function csvFenceIndex(source: string, units: readonly Unit[], byte: number): number | undefined {
  const index = csvFences(source, units).findIndex((fence) => byte >= fence.byteStart && byte < fence.byteEnd);
  return index < 0 ? undefined : index;
}

/** The language a fence's first line names. */
const LANGUAGE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*([^\r\n]*)/;

/** Every `csv`/`tsv` fence among a note's blocks, in order: its text and its bytes. The core numbers its CSV blocks the same way. */
export function csvFences(source: string, units: readonly Unit[]): { text: string; byteStart: number; byteEnd: number }[] {
  return units.filter(({ kind }) => kind === "fence").map((unit) => ({ text: sliceBytes(source, unit.start, unit.end), byteStart: unit.start, byteEnd: unit.end }))
    .filter(({ text }) => /^[ct]sv$/i.test(LANGUAGE.exec(text)?.[1].trim() ?? ""));
}
