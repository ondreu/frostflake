import { Notice } from "./notice";
import { isBlank } from "./base-model.ts";
import { diskDates, FILE_DATES } from "./file-dates.ts";
import { withOwnDay } from "./object-props.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readProperties, type UndoStep, undoWrite, writeProperty } from "./base-write";
import { withDrawingSaved } from "./drawing-model";
import { errorMessage, type NoteHost, type ObjectType, type PathAsk, type Properties, type PropertyEdit } from "./host";
import { t } from "./i18n";
import { useNotebook } from "./notebook-kind";
import { ObjectProperties } from "./object-page";
import { fileKindOf } from "./object-shell-model.ts";
import { PropertiesCard } from "./properties";
import { Toast, type Said } from "./said";
import { useKindType } from "./use-kind-type.ts";
import { useSettings } from "./settings";
import { findPaths } from "./vault-paths";

/**
 * The properties of an open canvas, drawing or table, in the side panel: the
 * same card a note has. What is filled in is kept in the hidden note beside
 * the file, which is first made then; a drawing that is a note keeps its own.
 */
const DATES = FILE_DATES.map(({ key }) => key);

export default function FileProperties({ host, path, revision, refresh, canWrite, onOpen, onChanged, onImported }: {
  host: NoteHost;
  path: string;
  /** Of the file: a drawing's own text changes with its properties. */
  revision: string;
  refresh: number;
  canWrite: boolean;
  onOpen: (path: string) => void;
  /** Written: the lists and views that show the file read it again. */
  onChanged: () => void;
  onImported?: () => void;
}) {
  const { settings } = useSettings();
  const [properties, setProperties] = useState<Properties | null>(null);
  const [problem, setProblem] = useState("");
  const [types, setTypes] = useState<ObjectType[]>([]);
  const [registry, setRegistry] = useState<{ types: Record<string, string>; revision: string | null }>({ types: {}, revision: null });
  const [last, setLast] = useState<UndoStep | null>(null);
  const [written, setWritten] = useState(0);
  const [said, setSaid] = useState<Said | null>(null);
  const found = fileKindOf(path);
  const kind = found === "tables" || found === "drawings" || found === "canvases" ? found : null;
  const asObject = useKindType(host, kind, refresh + written);
  // A file made before its dates were kept shows what the disk knows, until it is edited.
  const [disk, setDisk] = useState<{ path: string; dates: Record<string, string | undefined> } | null>(null);
  const undated = !!asObject && !!properties && DATES.some((key) => !properties.properties?.some(([name, value]) => name === key && !isBlank(value)));
  useEffect(() => {
    if (!undated) return;
    let live = true;
    diskDates(host, path).then((dates) => { if (live) setDisk({ path, dates }); }, () => {});
    return () => { live = false; };
  }, [host, path, revision, undated]);
  const dated = (own: NonNullable<Properties["properties"]>) => [...own, ...DATES.flatMap((key): typeof own => {
    const known = disk?.path === path ? disk.dates[key] : undefined;
    return known && !own.some(([name]) => name === key) ? [[key, known]] : [];
  })];
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let live = true;
    readProperties(host, path).then((source) => host.properties(source)).then(
      (next) => { if (live) { setProperties(next); setProblem(""); } },
      (error) => { if (live) setProblem(errorMessage(error)); });
    return () => { live = false; };
  }, [host, path, revision, refresh, written]);
  useEffect(() => {
    let live = true;
    host.objectTypes?.().then((set) => { if (live) setTypes(set.types); }, () => {});
    host.listPropertyTypes?.().then((found) => { if (live) setRegistry({ types: found.types, revision: found.revision }); }, () => {});
    return () => { live = false; };
  }, [host, path, refresh]);
  const loadPaths = useCallback(async (asks: PathAsk[]) => (await findPaths(host, asks)).flatMap(({ paths }) => paths), [host]);
  const media = useMemo(() => ({ host, path, onImported }), [host, path, onImported]);

  /** One write after another: each is planned on what the one before it left. */
  const inOrder = (work: () => Promise<boolean>): Promise<boolean> => {
    const run = saving.current.then(work).catch((error) => { setProblem(errorMessage(error)); return false; });
    saving.current = run;
    return run;
  };
  /** What is drawn is saved first, and the drawing takes the text that was written. */
  const change = async (work: () => Promise<void>) => {
    if (/\.md$/i.test(path)) await withDrawingSaved(path, async () => { await work(); return host.readNote(path); });
    else await work();
    setWritten((count) => count + 1);
    onChanged();
  };
  const edit = (wanted: PropertyEdit) => inOrder(async () => {
    await change(async () => { const step = await writeProperty(host, path, wanted); if (step) setLast(step); });
    setProblem("");
    return true;
  });
  const undo = () => last && void inOrder(async () => {
    let done = false;
    await change(async () => { done = await undoWrite(host, last); });
    setLast(null);
    setProblem(done ? "" : t("panel.propertiesChanged", "Not undone: the properties changed in the meantime."));
    return done;
  });

  const own = properties?.properties?.filter(([key]) => !/^excalidraw-/.test(key));
  const typeName = own?.find(([key]) => key === "type")?.[1];
  const declared = typeof typeName === "string" ? types.find((type) => type.name === typeName) : undefined;
  const canEdit = canWrite && !host.cardOnly && !!(host.createCompanion || /\.md$/i.test(path));
  // In an object notebook a table or a canvas is an object like any other: the same rows, and the same window to change them.
  const objects = useNotebook() === "objects" && !declared && kind && !/^Templates\//.test(path) ? asObject : null;
  return <div className="properties-target file-properties">
    {problem && <p role="alert" className="notice">{problem}</p>}
    {properties && objects && <ObjectProperties key={path} host={objects.host} bare pictures={false} type={withOwnDay(objects.type)} types={[objects.type, ...types]} properties={{ ...properties, properties: dated(own ?? []) }} media={{ ...media, host: objects.host }} canWrite={canEdit}
      propertyTypes={registry.types} relativeDates={settings.relativeDates} onEdit={edit} onOpen={onOpen} onTypeChanged={(next) => { setSaid(next); setWritten((count) => count + 1); onChanged(); }} />}
    {said && <Toast said={said} onClose={() => setSaid(null)} onUndone={(next) => { setSaid(next); setWritten((count) => count + 1); onChanged(); }} />}
    {properties && !objects && <div className="unit k-frontmatter">
      <PropertiesCard key={path} free={!declared} pictures={false} host={host} properties={{ ...properties, properties: own ?? null }} stored={own} media={media} canWrite={canEdit}
        relativeDates={settings.relativeDates} declaredType={declared} types={types} loadPaths={loadPaths}
        unknownType={typeof typeName === "string" && types.length > 0 && !declared ? typeName : null}
        propertyTypes={registry.types} onOpen={onOpen} onUrl={(url) => void host.openUrl(url)} onEdit={edit}
        onSetPropertyType={async (property, kind) => {
          if (!host.setPropertyType) return false;
          try {
            const { revision: next } = await host.setPropertyType({ property, kind, expected_revision: registry.revision });
            setRegistry((now) => {
              const kinds = { ...now.types };
              if (kind === null) delete kinds[property]; else kinds[property] = kind;
              return { types: kinds, revision: next ?? now.revision };
            });
            return true;
          } catch { return false; }
        }} />
    </div>}
    {last && <Notice key={last.revision} text={t("panel.propertiesSaved", "The properties are changed.")} undo={undo} mark={{ "data-property-undo": "" }} onClose={() => setLast(null)} />}
  </div>;
}
