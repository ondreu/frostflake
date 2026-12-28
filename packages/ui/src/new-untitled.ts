// A new object is made at once, under a name that says it has none yet. No
// React: node --test covers it.

import type { CreateObjectRequest, NoteHost, ObjectReceipt, ObjectType } from "./host";
import { t } from "./i18n.ts";
import { DEFAULT_FILE_NAME } from "./objects-model.ts";
import { typeWord } from "./object-props.ts";
import { nameFrom, sampleNow } from "./template-variables.ts";
import { pathsOf } from "./vault-paths.ts";

/** "Untitled recipe", then "Untitled recipe 2". */
export const placeholderTitle = (type: ObjectType, number = 1): string => {
  const name = t("objects.untitled", "Untitled {type}", { type: typeWord(type) });
  return number < 2 ? name : `${name} ${number}`;
};

/** The type names its objects itself, without a title: by the day, for example. */
export const namesItself = (type: ObjectType): boolean => {
  const pattern = type.file_name?.trim() || DEFAULT_FILE_NAME;
  return !/\{\{\s*title\s*(?:\|[^{}]*)?\}\}/.test(pattern) && nameFrom(pattern, sampleNow(type.name, "")) !== null;
};

/** The title a new object gets as number `number`, and the name of its file. */
export function untitled(type: ObjectType, number: number): { title: string; file: string } {
  const pattern = type.file_name?.trim() || DEFAULT_FILE_NAME;
  if (namesItself(type)) {
    const name = nameFrom(pattern, sampleNow(type.name, ""))!;
    const title = number < 2 ? name : `${name} ${number}`;
    return { title, file: title };
  }
  const title = placeholderTitle(type, number);
  return { title, file: nameFrom(pattern, sampleNow(type.name, title)) ?? title };
}

type Host = Pick<NoteHost, "listPaths" | "findPaths" | "pathsThere" | "createObject">;
const lower = (text: string) => text.normalize("NFC").toLowerCase();

/** The first number whose name the type's folder does not have yet. */
async function freeNumber(host: Host, type: ObjectType): Promise<number> {
  const folder = (type.folder ?? "").replace(/^\/+|\/+$/g, "");
  for (let from = 1; from < 10_000; from += 100) {
    const numbers = Array.from({ length: 100 }, (_, at) => from + at);
    const names = numbers.map((number) => untitled(type, number).file);
    const taken = new Set((await pathsOf(host, { names: names.map((name) => `${name}.md`) }))
      .filter((path) => folder.includes("{{") || lower(path.slice(0, Math.max(0, path.lastIndexOf("/")))) === lower(folder))
      .map((path) => lower(path.slice(path.lastIndexOf("/") + 1))));
    const free = names.findIndex((name) => !taken.has(lower(`${name}.md`)));
    if (free >= 0) return numbers[free];
  }
  return 10_000;
}

/** Makes the object without asking anything. Another window may take the name first: then the next one is tried. */
export async function createUntitled(host: Host, type: ObjectType, more: Omit<CreateObjectRequest, "type" | "title"> = {}): Promise<{ receipt: ObjectReceipt; title: string; named: boolean }> {
  const first = await freeNumber(host, type);
  for (let number = first; ; number += 1) {
    const { title } = untitled(type, number);
    try {
      return { receipt: await host.createObject!({ type: type.name, title, ...more }), title, named: namesItself(type) };
    } catch (error) {
      const code = (error as { code?: string } | null)?.code ?? "";
      if (number >= first + 20 || !["exists", "case_collision"].includes(code)) throw error;
    }
  }
}

/** Makes a note called `name`, or `name 2` and so on while that name is taken. */
export async function createNumbered<Made>(name: string, create: (title: string) => Promise<Made>): Promise<Made> {
  for (let number = 1; ; number += 1) {
    try { return await create(number < 2 ? name : `${name} ${number}`); } catch (error) {
      const code = (error as { code?: string } | null)?.code ?? "";
      if (number >= 500 || !["exists", "case_collision"].includes(code)) throw error;
    }
  }
}
