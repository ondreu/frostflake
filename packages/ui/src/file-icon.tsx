import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { NoteHost, ObjectType } from "./host";
import { Icon, iconFor, type IconName } from "./icons";
import { fileKindLabel, fileKindOf, type FileKind, linkKey, linkTypes, objectTypeOf } from "./object-shell-model.ts";
import { findPaths, listAt, MOST } from "./vault-paths.ts";
import { fileLook, kindLook } from "./object-look.ts";
import type { Arranging } from "./use-arrangement.ts";
import { typeColor } from "./type-color.ts";
import { isShared, sharedNames } from "./link-name.ts";
import { t } from "./i18n";

type Known = Partial<Arranging> & { types: readonly ObjectType[]; /** The type of the object a link names, by what is written in the link. */ linked: (target: string) => ObjectType | undefined };
const NONE: Known = { types: [], linked: () => undefined };

/** The types of an object notebook and what its links lead to; empty in a plain one. */
export const KnownObjects = createContext<Known>(NONE);

/**
 * Knows the types of the objects that links on the screen lead to. A link asks
 * when it is drawn; all that ask together get one answer. After files changed
 * the known ones are asked again, and only another type draws anything again.
 */
export function useKnownObjects(host: Pick<NoteHost, "listPaths" | "findPaths" | "pathsThere">, types: readonly ObjectType[] | null, refresh: number, arranging: Arranging): Known {
  const [known, setKnown] = useState<ReadonlyMap<string, ObjectType | undefined>>(new Map());
  const wanted = useRef(new Set<string>());
  const timer = useRef(0);
  const again = useRef(0);
  const asking = useRef(async (_keys: string[], _tries?: number) => {});
  asking.current = async (keys, tries = 3) => {
    if (!types?.length || !keys.length) return;
    const answer = await findPaths(host, [{ names: keys, endings: [".md"], limit: MOST }], listAt(host, refresh)).catch(() => null);
    if (!answer) {
      // Nothing draws again on its own: without this the icons stay away until the app starts anew.
      if (tries > 0) again.current = window.setTimeout(() => void asking.current([...new Set([...known.keys(), ...keys])], tries - 1), 1_500);
      return;
    }
    const [{ paths }] = answer;
    const of = linkTypes(paths, types);
    setKnown((now) => keys.every((key) => now.has(key) && now.get(key) === of(key)) ? now : new Map([...now, ...keys.map((key) => [key, of(key)] as const)]));
  };
  const on = !!types?.length;
  useEffect(() => {
    if (on) void asking.current([...known.keys()]);
  }, [host, on, types, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { window.clearTimeout(timer.current); window.clearTimeout(again.current); }, []);
  return useMemo(() => {
    if (!types?.length) return NONE;
    const linked = (target: string) => {
      const key = linkKey(target);
      if (key && !known.has(key) && !wanted.current.has(key)) {
        wanted.current.add(key);
        if (wanted.current.size === 1) timer.current = window.setTimeout(() => {
          const keys = [...wanted.current];
          void asking.current(keys).finally(() => { for (const one of keys) wanted.current.delete(one); });
        }, 0);
      }
      return known.get(key);
    };
    return { types, linked, ...arranging };
  }, [known, types, arranging]);
}

/** The icon beside the name of a note or a file: an object has its type's, in the type's colour. */
export function FileIcon({ path, name = "file", files }: { path?: string; name?: IconName; /** A list of this kind of file. */ files?: FileKind }) {
  const { types, arrangement } = useContext(KnownObjects);
  // Another icon says something else than what the file is: that it is chosen, for one.
  if (files) { const { icon, color } = kindLook(files, arrangement?.looks ?? {}); return <Icon name={iconFor(icon)} color={color} />; }
  const own = !!path && ["file", "table", "drawing", "canvas", "artifact", "objects"].includes(name);
  const type = own ? objectTypeOf(path, types) : undefined;
  if (type) return <Icon name={iconFor(type.icon)} color={typeColor(type)} />;
  const look = own && arrangement ? fileLook(path, arrangement.looks) : null;
  if (look) return <Icon name={iconFor(look.icon)} color={look.color} />;
  const kind = own && name === "file" ? fileKindOf(path) : null;
  return <Icon name={kind === "canvases" || kind === "drawings" || kind === "artifacts" ? iconFor(fileKindLabel(kind).icon) : name} />;
}

/** The type's icon before the words of a link to an object; nothing for any other link. */
export function LinkIcon({ target }: { target: string }) {
  const type = useContext(KnownObjects).linked(target);
  return type ? <Icon name={iconFor(type.icon)} color={typeColor(type)} className="link-icon" /> : null;
}

/**
 * Says of a file what tells it apart from another of the same name: its type
 * and its folder. Null for a name that only one of `paths` has.
 */
export function useApart(paths: readonly string[] | null | undefined): (path: string) => string | null {
  const { types } = useContext(KnownObjects);
  const shared = useMemo(() => sharedNames(paths ?? []), [paths]);
  return (path) => isShared(path, shared) ? placeOf(path, types) : null;
}

/** "Person · People": the type a file has, and the folder it is in. */
export function placeOf(path: string, types: readonly ObjectType[]): string {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : t("note.vaultRoot", "Main notebook");
  return [objectTypeOf(path, types)?.name, folder].filter(Boolean).join(" · ");
}
