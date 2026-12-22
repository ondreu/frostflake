// The person's answer while they go through the suggested types: what is on,
// renamed, merged, split or left out. Pure, so `node --test` loads it; the
// core checks and plans whatever comes out of `toChoices`.

import type { Choices, From, PropertyMap, Suggestion, Suggestions, TypeChoice } from "./import-model.ts";
import { pluralOf } from "./objects-model.ts";

export type DraftType = {
  /** Stable while names change. */
  key: string;
  on: boolean;
  name: string;
  plural: string;
  icon: string;
  from: From[];
  /** Properties as edited; `from` is the name in the notes. */
  properties: PropertyMap[];
};

export type Draft = {
  types: DraftType[];
  /** Notes decided one by one: a draft type's key, or null for a plain note. */
  notes: Record<string, string | null>;
};

export function draftOf(found: Suggestions): Draft {
  return {
    types: found.types.map((kind) => ({
      key: kind.id, on: kind.recommended, name: kind.name, plural: kind.plural, icon: kind.icon,
      // Switching on a type with only doubtful notes means those notes.
      from: [{ suggestion: kind.id, ...(kind.sure.length ? {} : { include_unsure: true }) }], properties: kind.properties.map((map) => ({ ...map })),
    })),
    notes: {},
  };
}

export function patchType(draft: Draft, key: string, change: Partial<DraftType>): Draft {
  return { ...draft, types: draft.types.map((type) => type.key === key ? { ...type, ...change } : type) };
}

/** A new name brings its plural along until the person wrote one. */
export function renameType(draft: Draft, key: string, name: string): Draft {
  const type = draft.types.find((item) => item.key === key);
  if (!type) return draft;
  const follows = type.plural === pluralOf(type.name) || type.plural === "";
  return patchType(draft, key, { name, ...(follows ? { plural: name.trim() ? pluralOf(name) : "" } : {}) });
}

/** Everything of `key` becomes part of `into`, and its card goes. */
export function mergeTypes(draft: Draft, key: string, into: string): Draft {
  const gone = draft.types.find((type) => type.key === key);
  const target = draft.types.find((type) => type.key === into);
  if (!gone || !target || key === into) return draft;
  const known = new Set(target.properties.map((map) => map.from));
  return {
    types: draft.types.filter((type) => type.key !== key).map((type) => type.key !== into ? type : {
      ...type, on: true, from: [...type.from, ...gone.from],
      properties: [...type.properties, ...gone.properties.filter((map) => !known.has(map.from))],
    }),
    notes: Object.fromEntries(Object.entries(draft.notes).map(([path, type]) => [path, type === key ? into : type])),
  };
}

/** The splits a card can still offer: only one that holds a whole suggestion. */
export function splitsOf(type: DraftType, found: Suggestions) {
  const only = type.from.length === 1 && !type.from[0].part ? type.from[0].suggestion : null;
  return found.types.find((kind) => kind.id === only)?.splits ?? [];
}

/** One card per part. What is in no part stays on the first card. */
export function splitType(draft: Draft, key: string, index: number, found: Suggestions): Draft {
  const type = draft.types.find((item) => item.key === key);
  const split = type && splitsOf(type, found)[index];
  if (!type || !split) return draft;
  const suggestion = type.from[0].suggestion;
  const parts: DraftType[] = split.parts.map((part) => ({
    key: `${key}/${part.id}`, on: true, name: part.name, plural: part.plural, icon: type.icon,
    from: [{ suggestion, part: part.id }], properties: type.properties.map((map) => ({ ...map })),
  }));
  const at = draft.types.indexOf(type);
  const rest = countOf({ ...draft, types: [...draft.types, ...parts] }, type, found) > 0 ? [type] : [];
  return { ...draft, types: [...draft.types.slice(0, at), ...rest, ...parts, ...draft.types.slice(at + 1)] };
}

const find = (found: Suggestions, id: string): Suggestion | undefined => found.types.find((kind) => kind.id === id);

/** How many notes a card has. The preview counts again, note by note. */
export function countOf(draft: Draft, type: DraftType, found: Suggestions): number {
  let count = 0;
  const whole = new Set<string>();
  for (const from of type.from) {
    const kind = find(found, from.suggestion);
    if (!kind) continue;
    const parts = (kind.splits ?? []).flatMap((split) => split.parts);
    if (from.part) { count += parts.find((part) => part.id === from.part)?.notes ?? 0; continue; }
    for (const path of kind.sure) whole.add(path);
    if (from.include_unsure) for (const path of kind.unsure) whole.add(path);
    const elsewhere = new Set(draft.types.flatMap((other) => other.from)
      .filter((other) => other.suggestion === from.suggestion && other.part).map((other) => other.part));
    count -= parts.filter((part) => elsewhere.has(part.id)).reduce((sum, part) => sum + part.notes, 0);
  }
  count += whole.size;
  for (const [path, to] of Object.entries(draft.notes)) {
    if (to === type.key && !whole.has(path)) count += 1;
    if (to !== type.key && whole.has(path)) count -= 1;
  }
  return Math.max(0, count);
}

/** The notes a card can list by name; a part has only its count. */
export function membersOf(type: DraftType, found: Suggestions): { sure: string[]; unsure: string[] } {
  const wholes = type.from.filter((from) => !from.part).flatMap((from) => find(found, from.suggestion) ?? []);
  return { sure: wholes.flatMap((kind) => kind.sure), unsure: wholes.flatMap((kind) => kind.unsure) };
}

export function includeUnsure(draft: Draft, key: string, include: boolean): Draft {
  const type = draft.types.find((item) => item.key === key);
  return type ? patchType(draft, key, { from: type.from.map((from) => ({ ...from, include_unsure: include })) }) : draft;
}

/** Cards that would end up as one type, because they have one name. */
export function sameName(draft: Draft, type: DraftType): boolean {
  const name = type.name.trim().toLowerCase();
  return type.on && draft.types.some((other) => other.key !== type.key && other.on && other.name.trim().toLowerCase() === name);
}

/** The answer as the core takes it. A part that is off is still named, as a
 *  plain note's type, or its notes would fall back to the whole. */
export function toChoices(draft: Draft, found: Suggestions): Choices {
  const on = draft.types.filter((type) => type.on);
  const names = new Map(on.map((type) => [type.key, type.name.trim()]));
  const types: TypeChoice[] = on.map((type) => {
    const suggested = new Map<string, PropertyMap>();
    for (const from of type.from) {
      for (const map of find(found, from.suggestion)?.properties ?? []) {
        if (!suggested.has(map.from)) suggested.set(map.from, map);
      }
    }
    return {
      name: type.name.trim(),
      ...(type.plural.trim() ? { plural: type.plural.trim() } : {}),
      icon: type.icon,
      from: type.from,
      properties: type.properties.flatMap((map) => {
        const was = suggested.get(map.from);
        const to = map.to?.trim() || null;
        const kind = was?.kind !== map.kind ? { kind: map.kind } : {};
        return was && was.to === to && was.kind === map.kind ? [] : [{ from: map.from, to, ...kind }];
      }),
    };
  });
  const off = draft.types.filter((type) => !type.on).flatMap((type) => type.from.filter((from) => from.part));
  if (off.length) types.push({ name: "Note", from: off });
  return {
    types,
    notes: Object.fromEntries(Object.entries(draft.notes).map(([path, key]) => [path, key ? names.get(key) ?? null : null])),
  };
}
