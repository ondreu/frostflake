import { lazy, Suspense, useRef } from "react";
import { FullScreen } from "./fullscreen";
import { t } from "./i18n";
import type { MermaidOperation, NoteHost } from "./host";

/** What a write came to: null when it is saved; `changed` when the diagram is not the one the edit started from. */
export type MermaidResult = { message: string; changed: boolean } | null;

/** What the note view gives the diagram editor. Every write goes through the note host. */
export type MermaidEditorApi = {
  host: NoteHost;
  source: string;
  index: number;
  canWrite: boolean;
  apply: (operations: MermaidOperation[]) => Promise<MermaidResult | undefined>;
  /** `from` is the body the edit started from. */
  applySource: (body: string, from: string) => Promise<MermaidResult | undefined>;
  openSource: () => void;
  reload: () => Promise<void>;
  undo: () => void;
  redo?: () => void;
  status: (message: string) => void;
};

/** The note view also knows which fence a block is: count mermaid fences before it. */
export type MermaidParts = Omit<MermaidEditorApi, "index" | "apply" | "applySource" | "openSource"> & {
  indexAt: (start: number) => number;
  apply: (index: number, operations: MermaidOperation[]) => Promise<MermaidResult | undefined>;
  applySource: (index: number, body: string, from: string) => Promise<MermaidResult | undefined>;
  openSource: (start: number) => void;
  /** One-shot signal from the Insert block: open the visual editor right away. */
  visualRequest?: number;
  clearVisualRequest?: () => void;
};

const MermaidBuilder = lazy(() => import("./mermaid-builder").then((module) => ({ default: module.MermaidBuilder })));

/**
 * The editor in its full-screen dialog, for every kind of diagram. Every way
 * out goes through the editor, which saves typed source first. `start` shows
 * the kinds of diagram to choose from: the diagram was just inserted.
 */
export function MermaidDialog({ api, onClose, start = false }: { api: MermaidEditorApi; onClose: () => void; start?: boolean }) {
  const leave = useRef(onClose);
  return <FullScreen title={t("mermaid.dialog", "Diagram")} onClose={() => leave.current()}>
    <Suspense fallback={<p role="status" className="diagram-note">{t("mermaid.opening", "Opening the editor…")}</p>}>
      <MermaidBuilder api={api} onClose={onClose} leave={leave} start={start} />
    </Suspense>
  </FullScreen>;
}
