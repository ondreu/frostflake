// The dates the app keeps for objects: `created` and `updated` of a new one,
// and `updated` with the first save of an editing session. The same rules as
// the native vault's (crates/pkm-vault-fs/src/edit_sessions.rs). Only edits
// made by the user, or for them, come here: sync, imports, link updates and
// schema changes write through the store and leave the time alone.

import type { Core } from "./core.ts";

type NotePatch = Parameters<Core["applyPatches"]>[2][number];

/** A pause this long ends an editing session. */
const QUIET = 30 * 60 * 1000;

/** What decides which dates a note has. */
export type DateRules = {
  templates: [string, string][]; registry: string | null;
  /** The texts that say which notes are daily notes: the vault's rules, then Obsidian's settings. */
  rules?: string | null; daily_notes?: string | null; periodic_notes?: string | null;
};
export type StampedEdit = {
  patches: NotePatch[];
  /** The time to report with `saved`; null when the save wrote none. */
  time: string | null;
  /** Where a byte of the text as the edit left it is in the saved note. */
  at(byte: number): number;
};

/** A local time as notes hold it: seconds and an offset. */
export function noteTime(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offset = -now.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    + `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    + `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** Whether a text can have a type at all; spares plain notes the check. */
const typed = (source: string) => /^\uFEFF?---[ \t]*\r?\n/.test(source) && /^["']?type["']?\s*:/m.test(source);

/** Whether the note may be a day's page: every name of one says a number. */
const mayBeDay = (path: string) => /\d/.test(path);

export class EditSessions {
  #open = new Map<string, { last: number; stamped: string | null }>();
  #core: Pick<Core, "notebook">;
  #rules: () => Promise<DateRules>;

  constructor(core: Pick<Core, "notebook">, rules: () => Promise<DateRules>) {
    this.#core = core;
    this.#rules = rules;
  }

  #session(path: string) {
    const session = this.#open.get(path);
    if (session && Date.now() - session.last >= QUIET) {
      this.#open.delete(path);
      return undefined;
    }
    return session;
  }

  /**
   * The edit as it is written. A time that cannot be planned never stops a
   * save: the edit then goes out as it is.
   */
  async stamp(path: string, source: string, patches: NotePatch[], rules?: DateRules): Promise<StampedEdit> {
    const plain: StampedEdit = { patches, time: null, at: (byte) => byte };
    const session = this.#session(path);
    if (!/\.md$/i.test(path) || session?.stamped === null) return plain;
    // Almost every later save: the time this session wrote is still there.
    if (session?.stamped && source.includes(`\nupdated: ${session.stamped}`)) return plain;
    if (!mayBeDay(path) && !typed(source) && !patches.some(({ replacement }) => replacement.includes("type"))) return plain;
    try {
      const now = noteTime();
      const stamped = await this.#core.notebook<{ at: number; by: number; timed: boolean; patches: { start_byte: number; end_byte: number; replacement: string }[] } | null>({
        op: "stamp", path, source, now, stamped: session?.stamped ?? null, ...(rules ?? await this.#rules()),
        patches: patches.map(({ startByte, endByte, replacement }) => ({ start_byte: startByte, end_byte: endByte, replacement })),
      });
      if (!stamped) return plain;
      return {
        time: stamped.timed ? now : null,
        at: (byte) => byte >= stamped.at ? byte + stamped.by : byte,
        patches: stamped.patches.map(({ start_byte, end_byte, replacement }) => ({ startByte: start_byte, endByte: end_byte, replacement })),
      };
    } catch {
      return plain;
    }
  }

  /** The text of a note being made, with the dates its type keeps. */
  async fill(source: string, rules?: DateRules): Promise<string> {
    if (!typed(source)) return source;
    return this.#core.notebook<string>({ op: "fill", source, now: noteTime(), ...(rules ?? await this.#rules()) });
  }

  /** A save landed: the session goes on, with the time it wrote. */
  saved(path: string, time: string | null) {
    this.#open.set(path, { last: Date.now(), stamped: time ?? this.#session(path)?.stamped ?? null });
  }

  /** A note or a folder of notes has another path now. */
  moved(from: string, to: string) {
    for (const [path, session] of [...this.#open]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      this.#open.delete(path);
      this.#open.set(to + path.slice(from.length), session);
    }
  }

  /** Ends every session, as closing the window does. */
  clear() {
    this.#open.clear();
  }
}
