import { useEffect, useState, type KeyboardEvent } from "react";
import { DrawingView } from "./excalidraw-view";
import { drawingName } from "./drawing-model";
import { errorMessage, type NoteHost } from "./host";

// A drawing embedded in a note (`![[Name.excalidraw]]`): its static SVG, read
// from the shared core. The whole preview opens the drawing. When the drawing
// cannot be read, the link shows as text.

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
    setState(null);
    host.readNote(path)
      .then((note) => host.readDrawing(note.path, note.source))
      .then(
        (data) => { if (live) setState({ scene: data.scene }); },
        (error) => { if (live) setState({ error: errorMessage(error) }); },
      );
    return () => { live = false; };
  }, [host, path]);
  if (state === null) return <span className="att-pending">{label}</span>;
  if ("error" in state) return <span className="att-missing" title={state.error}>{label}</span>;
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
    }
  };
  return (
    <div className="drawing-embed" role="button" tabIndex={0} aria-label={`Open drawing ${drawingName(path)}`}
      onClick={onOpen} onKeyDown={onKey}>
      <DrawingView scene={state.scene} />
    </div>
  );
}
