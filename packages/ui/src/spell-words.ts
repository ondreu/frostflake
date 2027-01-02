// Which words of a text are checked for their spelling. No document here, so
// node --test covers it.

export type Word = { from: number; to: number; text: string };

/** Letters, with an apostrophe or a hyphen only between them. */
const WORD = /[\p{L}\p{M}]+(?:['’ʼ-][\p{L}\p{M}]+)*/gu;
/** Addresses, mail addresses, paths and names with a dot in them: none of their parts is a word. */
const NO_WORDS = /(?:\b[a-z][a-z+.-]*:\/\/|www\.)\S+|\S+@\S+\.\S+|(?:[\w.-]+\/)+[\w.-]*|[\p{L}\d_]+(?:[._][\p{L}\d_]+)+/giu;

/** A word that is none of a language: a shortcut, a name in the style of code, a lone letter. */
function isPlain(text: string): boolean {
  const letters = [...text];
  if (letters.length < 2) return false;
  if (text === text.toUpperCase() && text !== text.toLowerCase()) return false;
  // camelCase and the like.
  return !/\p{Ll}\p{Lu}/u.test(text);
}

export function wordsIn(text: string): Word[] {
  const left = text.replace(NO_WORDS, (found) => " ".repeat(found.length));
  const words: Word[] = [];
  for (const found of left.matchAll(WORD)) {
    const from = found.index; const to = from + found[0].length;
    const before = left[from - 1] ?? " "; const after = left[to] ?? " ";
    // A tag, a mention, a part of something with digits or an underscore.
    if (/[#@\\\d_]/.test(before) || /[\d_]/.test(after) || !isPlain(found[0])) continue;
    words.push({ from, to, text: found[0] });
  }
  return words;
}

const SCRIPTS = { Cyrl: /\p{Script=Cyrl}/u, Hebr: /\p{Script=Hebr}/u } as const;
/** Whether a language has anything to say about a word. One for another script takes every other word for right. */
export const speaksOf = (script: keyof typeof SCRIPTS | undefined, word: string): boolean =>
  script ? SCRIPTS[script].test(word) : !SCRIPTS.Cyrl.test(word) && !SCRIPTS.Hebr.test(word);

/** What the vault keeps of its spelling, the same on every device. */
export type SpellSettings = { languages: string[]; words: string[] };
export const SPELLING_PATH = ".frostflake/spelling.json";

const texts = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && !!item.trim()))] : [];
export function readSpelling(text: string | null): SpellSettings {
  try {
    const { languages, words } = JSON.parse(text ?? "{}") as Record<string, unknown>;
    return { languages: texts(languages), words: texts(words) };
  } catch { return { languages: [], words: [] }; }
}
/** The file after a change; what a newer version keeps there stays. One that is no JSON throws, so nothing is saved over it. */
export function spellingText(before: string | null, change: Partial<SpellSettings>): string {
  const stored = before === null ? {} : JSON.parse(before) as Record<string, unknown>;
  const now = readSpelling(before);
  const words = [...new Set(change.words ?? now.words)].sort((a, b) => a.localeCompare(b));
  return `${JSON.stringify({ version: 1, ...stored, languages: change.languages ?? now.languages, words }, null, 2)}\n`;
}
/** A word the user taught the app is right at the start of a sentence too. */
export const isTaught = (words: ReadonlySet<string>, word: string): boolean => words.has(word) || words.has(word.toLowerCase());
