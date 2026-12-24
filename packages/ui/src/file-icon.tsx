import { createContext, useContext } from "react";
import type { ObjectType } from "./host";
import { Icon, iconFor, type IconName } from "./icons";
import { objectTypeOf } from "./object-shell-model.ts";
import { typeColor } from "./type-color.ts";

/** The types of an object notebook; empty in a plain one. */
export const ObjectTypes = createContext<readonly ObjectType[]>([]);

/** The icon beside the name of a note or a file: an object has its type's, in the type's colour. */
export function FileIcon({ path, name = "file" }: { path?: string; name?: IconName }) {
  const types = useContext(ObjectTypes);
  const type = path && (name === "file" || name === "table") ? objectTypeOf(path, types) : undefined;
  return <Icon name={type ? iconFor(type.icon) : name} color={type && typeColor(type)} />;
}
