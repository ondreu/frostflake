import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DrawingView, drawingLabel } from "./excalidraw-view";
import { parseDrawing } from "./excalidraw";
import { drawingName, drawingSaves, loadExcalidrawFonts, parseScene } from "./drawing-model";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";

// A drawing embedded in a note (`![[Name.excalidraw]]`). A plain picture of
// it shows at once; Excalidraw's own hand-drawn one takes its place when it
// has loaded. The whole picture opens the drawing. When the drawing cannot be
// read, the link shows as text.

const isEmpty = (scene: string) => {
  try { return !(parseScene(scene).elements as { isDeleted?: boolean }[]).some((element) => !element.isDeleted); } catch { return false; }
};

/** Excalidraw's picture; until it is there, or when it fails, the plain one. */
export function Picture({ scene }: { scene: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"plain" | "drawn" | "failed">("plain");
  useEffect(() => {
    let live = true;
    // A changed drawing keeps its last picture until the new one is there.
    loadExcalidrawFonts();
    import("./drawing-picture").then(({ drawingPicture }) => drawingPicture(parseScene(scene))).then((svg) => {
      if (!live || !box.current) return;
      svg.removeAttribute("height");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", drawingLabel(parseDrawing(scene).elements));
      box.current.replaceChildren(svg);
      setState("drawn");
    }).catch(() => { if (live) setState("failed"); });
    return () => { live = false; };
  }, [scene]);
  return <>
    {state !== "drawn" && <DrawingView scene={scene} simplified={state === "failed"} />}
    <div className="drawing-picture" ref={box} hidden={state !== "drawn"} />
  </>;
}

export function DrawingEmbed({ host, path, label, onOpen }: {
  host: NoteHost;
  /** The drawing's vault path. */
  path: string;
  /** The embed as written, shown when the drawing cannot be read. */
  label: string;
  onOpen: () => void;
}) {
  const [state, setState] = useState<{ scene: string } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const read = () => {
      const turn = ++latest;
      host.readNote(path)
        .then((note) => host.readDrawing(note.path, note.source))
        .then(
          (data) => { if (live && turn === latest) setState({ scene: data.scene }); },
          (error) => { if (live && turn === latest) setState({ error: errorMessage(error) }); },
        );
    };
    const saved = (event: Event) => { if ((event as CustomEvent<string>).detail === path) read(); };
    setState(null);
    read();
    drawingSaves.addEventListener("saved", saved);
    return () => { live = false; drawingSaves.removeEventListener("saved", saved); };
  }, [host, path]);
  if (state === null) return <span className="att-pending">{label}</span>;
  if ("error" in state) return <span className="att-missing" title={state.error}>{label}</span>;
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
    }
  };
  const empty = isEmpty(state.scene);
  return (
    <div className={empty ? "drawing-embed empty" : "drawing-embed"} role="button" tabIndex={0}
      aria-label={t("drawing.open", "Open drawing {name}", { name: drawingName(path) })} onClick={onOpen} onKeyDown={onKey}>
      {empty ? <p><Icon name="drawing" /> {t("drawing.empty", "Empty drawing – click to draw")}</p> : <>
        <Picture scene={state.scene} />
        <span className="drawing-edit" aria-hidden="true"><Icon name="drawing" /> {t("drawing.edit", "Edit")}</span>
      </>}
    </div>
  );
}

/** A drawing as a picture only, as a card of a list shows it. */
export function DrawingPicture({ host, path }: { host: NoteHost; path: string }) {
  const [scene, setScene] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    host.readNote(path).then((note) => host.readDrawing(note.path, note.source)).then((data) => { if (live) setScene(data.scene); }, () => {});
    return () => { live = false; };
  }, [host, path]);
  return scene === null ? null : isEmpty(scene) ? <Icon name="drawing" /> : <Picture scene={scene} />;
}
