import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteHost, ObjectType, ObjectTypesFile } from "./host";
import { t } from "./i18n";
import { objectErrorMessage } from "./objects-model";

// The vault's object types as the app reads them. An object notebook edits them
// in Settings → Objects (type-editor.tsx); a folder vault has no such page.

export type ObjectTypesState = {
  /** The host has object types at all; without them every part below is hidden. */
  available: boolean;
  /** Whether the host can also save them (Settings can edit). */
  editable: boolean;
  types: ObjectType[];
  /** The raw file and its revision as read with the types; null when the host cannot read it. */
  file: ObjectTypesFile | null;
  /** A readable message when `.frostflake/types.json` could not be read (hand-edited and broken). */
  error: string;
  loaded: boolean;
  reload: () => Promise<void>;
};

/** Loads the vault's object types; `refresh` reloads them (files may have changed). */
export function useObjectTypes(host: NoteHost, refresh: number): ObjectTypesState {
  const available = typeof host.objectTypes === "function";
  const editable = available && typeof host.createObjectType === "function" && typeof host.updateObjectType === "function";
  const [data, setData] = useState<{ types: ObjectType[]; file: ObjectTypesFile | null; error: string; loaded: boolean }>(
    { types: [], file: null, error: "", loaded: false });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const reload = useCallback(async () => {
    if (!host.objectTypes) return;
    try {
      const [set, file] = await Promise.all([
        host.objectTypes(),
        host.objectTypesFile ? host.objectTypesFile().catch(() => null) : Promise.resolve(null),
      ]);
      // Stamp each type's template revision for revision-checked edits.
      if (host.objectTemplateFile) {
        await Promise.all(set.types.map(async (type) => {
          try {
            const file = await host.objectTemplateFile!(type.template);
            type.template_revision = file.revision;
            type.template_path = type.template;
          } catch { /* template missing: the settings list says so */ }
        }));
      }
      // The same types stay the same object: every link in the open note looks here for its icon.
      if (alive.current) setData((before) => {
        const types = JSON.stringify(before.types) === JSON.stringify(set.types) ? before.types : set.types;
        return { types, file, error: "", loaded: true };
      });
    } catch (error) {
      if (alive.current) setData({ types: [], file: null, error: objectErrorMessage(error), loaded: true });
    }
  }, [host]);

  useEffect(() => { void reload(); }, [reload, refresh]);
  return { available, editable, ...data, reload };
}

/** In place of the types' settings when a type's template cannot be read. */
export function BrokenTypes({ state }: { state: ObjectTypesState }) {
  return <>
    <p className="obj-problem" role="alert">{state.error}</p>
    <p className="instruction">
      {t("objects.brokenHelp", "A type definition could not be read, so Frostflake does not change it. Fix the template file by hand, then reload.")}
    </p>
    <div className="set-actions"><button type="button" className="secondary" onClick={() => void state.reload()}>{t("objects.reload", "Reload")}</button></div>
  </>;
}
