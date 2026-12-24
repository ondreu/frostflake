import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { NoteHost, ObjectType } from "./host";
import { Icon, iconFor, type IconName } from "./icons";
import { linkTypes, objectTypeOf } from "./object-shell-model.ts";
import { typeColor } from "./type-color.ts";

type Known = { types: readonly ObjectType[]; /** The type of the object a link names, by what is written in the link. */ linked: (target: string) => ObjectType | undefined };
const NONE: Known = { types: [], linked: () => undefined };

/** The types of an object notebook and what its links lead to; empty in a plain one. */
export const KnownObjects = createContext<Known>(NONE);

/** Reads the names once and after files changed, so that a link shows its icon without asking for each. */
export function useKnownObjects(host: Pick<NoteHost, "listPaths">, types: readonly ObjectType[] | null, refresh: number): Known {
  const [names, setNames] = useState("");
  const on = !!types?.length;
  useEffect(() => {
    if (!on) return;
    let live = true;
    // One text: when no name changed, nothing is drawn again.
    host.listPaths().then((paths) => { if (live) setNames(paths.filter((path) => /\.md$/i.test(path)).join("\n")); }, () => {});
    return () => { live = false; };
  }, [host, on, refresh]);
  return useMemo(() => types?.length ? { types, linked: linkTypes(names ? names.split("\n") : [], types) } : NONE, [names, types]);
}

/** The icon beside the name of a note or a file: an object has its type's, in the type's colour. */
export function FileIcon({ path, name = "file" }: { path?: string; name?: IconName }) {
  const { types } = useContext(KnownObjects);
  const type = path && (name === "file" || name === "table") ? objectTypeOf(path, types) : undefined;
  return <Icon name={type ? iconFor(type.icon) : name} color={type && typeColor(type)} />;
}

/** The type's icon before the words of a link to an object; nothing for any other link. */
export function LinkIcon({ target }: { target: string }) {
  const type = useContext(KnownObjects).linked(target);
  return type ? <Icon name={iconFor(type.icon)} color={typeColor(type)} className="link-icon" /> : null;
}
