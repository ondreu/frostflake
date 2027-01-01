import { useContext, useEffect, useMemo, useState } from "react";
import { readProperties } from "./base-write.ts";
import { KnownObjects } from "./file-icon";
import { kindHost, kindType, propertiesOfTemplate, type KindType } from "./file-kind-type.ts";
import { createFileTemplate, FILE_TEMPLATES, templatesOfKind, type TemplatedKind } from "./file-templates.ts";
import type { NoteHost, ObjectProperty } from "./host";
import { PLAIN } from "./object-look.ts";
import { useFound } from "./use-paths.ts";

const NO_EXTRA: ObjectProperty[] = [];

/** A kind of file as a type of object, and the host that changes its properties; null until its templates were looked up, and for no kind. */
export function useKindType(host: NoteHost, kind: TemplatedKind | null, refresh: number): { type: KindType; host: NoteHost; templates: string[] } | null {
  const { arrangement = PLAIN, arrange } = useContext(KnownObjects);
  const { found } = useFound(host, kind ? [FILE_TEMPLATES] : [], refresh);
  const paths = kind && found ? templatesOfKind(kind, found(FILE_TEMPLATES).paths, arrangement.looks[kind]?.template).join("\n") : null;
  const first = paths?.split("\n")[0] ?? "";
  // A template written before the kind had properties of its own holds them as plain values.
  const [extra, setExtra] = useState<{ of: string; properties: ObjectProperty[] } | null>(null);
  useEffect(() => {
    if (!first) return;
    let live = true;
    void Promise.all([readProperties(host, first).then((source) => host.properties(source)), Promise.resolve(host.listPropertyTypes?.()).catch(() => undefined)]).then(
      ([{ properties }, registry]) => { if (live) setExtra({ of: first, properties: propertiesOfTemplate(properties ?? [], registry?.types ?? {}) }); },
      () => { if (live) setExtra({ of: first, properties: NO_EXTRA }); });
    return () => { live = false; };
  }, [host, first, refresh]);
  return useMemo(() => {
    if (!kind || paths === null || (first && extra?.of !== first)) return null;
    const templates = paths ? paths.split("\n") : [];
    const type = kindType(kind, arrangement, templates, first ? extra!.properties : NO_EXTRA);
    return { type, templates, host: kindHost(host, type, arrange, () => createFileTemplate(host, kind)) };
  }, [host, kind, paths, first, extra, arrangement, arrange]);
}
