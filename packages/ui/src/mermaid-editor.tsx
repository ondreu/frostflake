import { useEffect, useMemo, useRef, useState } from "react";
import { FullScreen } from "./fullscreen";
import { Icon } from "./icons";
import { t } from "./i18n";
import type { MermaidFence, MermaidOperation, NoteHost } from "./host";
import { editorModel, flowchartLayout, nodeNameProblem, sameText } from "./mermaid-editor-model";

/** What a write came to: null when it is saved; `changed` when the diagram is not the one the edit started from. */
export type MermaidResult = { message: string; changed: boolean } | null;

/** What the note view gives the visual editor. Every write goes through the note host. */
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

type Selection = { kind: "node"; id: string } | { kind: "edge"; index: number; from: string; to: string } | null;

/** A text field that writes once, when typing ends (Enter or leaving it). Escape puts the old text back. */
function CommitField({ value, disabled, problem, onCommit, ...rest }: {
  value: string; disabled: boolean; problem: (text: string) => string | null; onCommit: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => { setText(value); setRefused(null); }, [value]);
  function commit() {
    const next = text.trim();
    const reason = next === value ? null : problem(next);
    setRefused(reason);
    if (!reason && next !== value) onCommit(next);
  }
  return <>
    <input {...rest} className="field" value={text} disabled={disabled} aria-invalid={refused !== null}
      onChange={(event) => { setText(event.target.value); setRefused(null); }} onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        if (event.key === "Escape" && text !== value) {
          event.preventDefault();
          event.stopPropagation();
          setText(value);
          setRefused(null);
        }
      }} />
    {refused && <small className="field-problem" role="alert">{refused}</small>}
  </>;
}

/** The editor in its full-screen dialog. Every way out goes through the editor, which saves typed source first. */
export function MermaidDialog({ api, onClose }: { api: MermaidEditorApi; onClose: () => void }) {
  const leave = useRef(onClose);
  return <FullScreen title={t("mermaid.visualEditor", "Visual diagram editor")} onClose={() => leave.current()}>
    <MermaidEditor api={api} onClose={onClose} leave={leave} />
  </FullScreen>;
}

/** The visual flowchart editor from the approved design example, backed by the core model. */
function MermaidEditor({ api, onClose, leave }: {
  api: MermaidEditorApi; onClose: () => void; leave: { current: () => void };
}) {
  const [fence, setFence] = useState<MermaidFence | null>(null);
  /** The note source `fence` was read from; an arrow's index only counts in that one. */
  const [readFrom, setReadFrom] = useState<string | null>(null);
  const [mode, setMode] = useState<"visual" | "source">("visual");
  /** The diagram's text in the note. */
  const [saved, setSaved] = useState("");
  /** Source typed here and not written yet, and the text it started from. */
  const [draft, setDraft] = useState<{ body: string; from: string } | null>(null);
  const unsaved = useRef(draft);
  unsaved.current = draft && !sameText(draft.body, draft.from) ? draft : null;
  const [selected, setSelected] = useState<Selection>(null);
  const [connect, setConnect] = useState(false);
  const [running, setRunning] = useState(0);
  const [problem, setProblem] = useState<MermaidResult>(null);
  const [revision, setRevision] = useState(0);
  const marker = useRef(`mermaid-editor-${Math.random().toString(36).slice(2, 9)}`);
  const latest = useRef(api);
  latest.current = api;
  const setError = (message: string | null) => setProblem(message === null ? null : { message, changed: false });

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const result = await api.host.mermaidModel?.(api.source, api.index);
        const found = result?.fences.find((item) => item.index === api.index) ?? null;
        if (!current) return;
        setFence(found);
        setReadFrom(api.source);
        if (!found) setError(t("mermaid.editorMissing", "The diagram could not be read."));
        else {
          const bytes = new TextEncoder().encode(api.source);
          setSaved(new TextDecoder().decode(bytes.subarray(found.body_start_byte, found.body_end_byte)));
        }
      } catch {
        if (current) setError(t("mermaid.editorMissing", "The diagram could not be read."));
      }
    })();
    return () => { current = false; };
  }, [api.host, api.source, api.index, revision]);

  // The view can go away without its Close (another note opens): typed source is saved, not dropped.
  useEffect(() => () => {
    if (unsaved.current) void latest.current.applySource(unsaved.current.body, unsaved.current.from);
  }, []);

  const model = useMemo(() => (fence ? editorModel(fence.model) : null), [fence]);
  const nodes = model?.nodes ?? [];
  const edges = model?.edges ?? [];
  const direction = model?.direction ?? "TD";
  const positions = useMemo(() => flowchartLayout(nodes.map((node) => node.id), direction), [nodes, direction]);
  const chosen = selected?.kind === "node" ? nodes.find((node) => node.id === selected.id) : null;
  const chosenEdge = selected?.kind === "edge"
    ? edges.find((edge) => edge.index === selected.index && edge.from === selected.from && edge.to === selected.to) : undefined;

  /** Runs one write; the note's own queue keeps them in order. True when it is saved. */
  async function write(work: () => Promise<MermaidResult | undefined>): Promise<boolean> {
    if (!api.canWrite) return false;
    setRunning((count) => count + 1);
    setProblem(null);
    try {
      const result = await work();
      if (result !== null) setProblem(result ?? { message: t("mermaid.editorFailed", "The change could not be saved."), changed: false });
      return result === null;
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? t("mermaid.editorFailed", "The change could not be saved."));
      return false;
    } finally {
      setRunning((count) => count - 1);
      setRevision((value) => value + 1);
    }
  }
  const run = (operations: MermaidOperation[]) => write(() => api.apply(operations));

  /** Writes the typed source. `over` replaces a diagram that changed elsewhere meanwhile. */
  async function saveSource(over = false): Promise<boolean> {
    const typed = unsaved.current;
    if (!typed) { setDraft(null); return true; }
    const done = await write(() => api.applySource(typed.body, over ? saved : typed.from));
    if (done) {
      // What was typed while the write ran stays a draft over the text just written.
      setDraft((current) => current && current.body !== typed.body ? { body: current.body, from: typed.body } : null);
      if (unsaved.current?.body === typed.body) unsaved.current = null;
    }
    return done;
  }
  function discardSource() {
    unsaved.current = null;
    setDraft(null);
    setProblem(null);
  }
  leave.current = () => { void saveSource().then((done) => { if (done || !api.canWrite) onClose(); else setMode("source"); }); };

  function nameProblem(name: string): string | null {
    switch (nodeNameProblem(name, nodes.map((node) => node.id))) {
      case "empty": return t("mermaid.nameEmpty", "Type a name.");
      case "syntax": return t("mermaid.nameSyntax", "Use letters, numbers, - and _ without spaces. The label can hold any text.");
      case "taken": return t("mermaid.nameTaken", "Another node has this name.");
      default: return null;
    }
  }

  function selectNode(id: string) {
    if (connect && selected?.kind === "node" && selected.id !== id) {
      void run([{ op: "add_edge", from: selected.id, to: id }]);
      setConnect(false);
      setSelected(null);
      return;
    }
    setSelected({ kind: "node", id });
  }

  return (
    <div className="mermaid-editor">
      <div className="mermaid-toolbar row wrap">
        <button type="button" className="btn primary" data-mermaid-add disabled={!api.canWrite || !fence}
          onClick={() => void run([{ op: "add_node", label: t("mermaid.newNode", "New node") }])}>
          <Icon name="plus" /> {t("mermaid.addNode", "Add node")}
        </button>
        <button type="button" className={connect ? "btn selected" : "btn"} data-mermaid-connect
          aria-pressed={connect} disabled={!api.canWrite} onClick={() => setConnect(!connect)}>
          <Icon name="link" /> {t("mermaid.connect", "Connect")}
        </button>
        <div className="seg" data-segment="mermaid-mode" role="group" aria-label={t("mermaid.editorMode", "Editor mode")}>
          <button type="button" data-mermaid-mode="visual" aria-pressed={mode === "visual"}
            onClick={() => void saveSource().then((done) => { if (done) setMode("visual"); })}>{t("mermaid.visual", "Visual")}</button>
          <button type="button" data-mermaid-mode="source" aria-pressed={mode === "source"}
            onClick={() => setMode("source")}>{t("mermaid.source", "Source")}</button>
        </div>
        {mode === "visual" && <div className="seg" data-segment="mermaid-dir" role="group"
          aria-label={t("mermaid.direction", "Direction")}>
          <button type="button" data-mermaid-direction="LR" aria-pressed={direction === "LR"}
            disabled={!api.canWrite} onClick={() => void run([{ op: "set_direction", direction: "LR" }])}>
            {t("mermaid.leftRight", "Left → right")}
          </button>
          <button type="button" data-mermaid-direction="TD" aria-pressed={direction === "TD"}
            disabled={!api.canWrite} onClick={() => void run([{ op: "set_direction", direction: "TD" }])}>
            {t("mermaid.topBottom", "Top → bottom")}
          </button>
        </div>}
        <span className="grow" />
        <button type="button" className="btn ghost" data-mermaid-undo disabled={!api.canWrite}
          onClick={() => api.undo()}>{t("mermaid.undo", "Undo")}</button>
        <button type="button" className="btn ghost" data-mermaid-reload disabled={running > 0}
          onClick={() => void api.reload().then(() => setRevision((value) => value + 1)).catch((cause: unknown) =>
            setError((cause as { message?: string })?.message ?? t("mermaid.reloadFailed", "The note could not be reloaded.")))}>
          <Icon name="sync" /> {t("mermaid.reload", "Reload")}
        </button>
        <span className="tag">{t("mermaid.flowchart", "Flowchart")}</span>
        <button type="button" className="icobtn" aria-label={t("mermaid.closeEditor", "Close editor")} onClick={() => leave.current()}>
          <Icon name="x" />
        </button>
      </div>

      {mode === "visual" ? <div className="mermaid-workspace">
        <div className="mermaid-stage">
          <svg className="mermaid-diagram" viewBox="0 0 560 460" role="group"
            aria-label={t("mermaid.editableDiagram", "Editable Mermaid flowchart")}>
            <defs><marker id={marker.current} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
              <path d="M0 0L7 3.5 0 7Z" fill="var(--color-text-muted)" />
            </marker></defs>
            {edges.map((edge) => {
              const from = positions[edge.from];
              const to = positions[edge.to];
              if (!from || !to) return null;
              const dx = to.x - from.x;
              const dy = to.y - from.y;
              const length = Math.hypot(dx, dy) || 1;
              const active = chosenEdge === edge;
              const choose = () => setSelected({ kind: "edge", index: edge.index, from: edge.from, to: edge.to });
              return <path key={edge.index} data-mermaid-edge={`${edge.from}-${edge.to}`}
                d={`M${from.x + dx / length * 56} ${from.y + dy / length * 27}L${to.x - dx / length * 60} ${to.y - dy / length * 31}`}
                fill="none" stroke={active ? "var(--color-accent-ink)" : "var(--color-text-muted)"}
                strokeWidth={active ? 2.5 : 1.7} markerEnd={`url(#${marker.current})`}
                role="button" tabIndex={0}
                aria-label={t("mermaid.selectEdge", "Select connection: {from} to {to}", { from: edge.from, to: edge.to })}
                onClick={choose}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault(); choose(); } }} />;
            })}
            {nodes.map((node) => {
              const pos = positions[node.id];
              if (!pos) return null;
              const active = selected?.kind === "node" && selected.id === node.id;
              const fill = active ? "var(--color-accent-soft)" : "var(--color-surface-2)";
              const stroke = active ? "var(--color-accent-ink)" : "var(--color-border-strong)";
              const label = node.label.length > 17 ? `${node.label.slice(0, 16)}…` : node.label;
              return <g key={node.id} transform={`translate(${pos.x} ${pos.y})`}
                data-mermaid-node={node.id} role="button" tabIndex={0}
                aria-label={t("mermaid.selectNode", "Select node: {label}", { label: node.label })}
                onClick={() => selectNode(node.id)}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault(); selectNode(node.id); } }}>
                <title>{node.label}</title>
                {node.shape === "diamond" || node.shape === "rhombus"
                  ? <path d="M0 -34L64 0 0 34 -64 0Z" fill={fill} stroke={stroke} />
                  : <rect x="-61" y="-26" width="122" height="52"
                      rx={node.shape === "round" || node.shape === "stadium" ? 26 : 8} fill={fill} stroke={stroke} />}
                <text textAnchor="middle" y="4" fontSize="13" fontWeight="550" fill="var(--color-text)">{label}</text>
              </g>;
            })}
          </svg>
        </div>
        <aside className="mermaid-inspector">
          {selected?.kind === "node" && chosen ? <>
            <h3>{t("mermaid.node", "Node")}</h3>
            <label className="stack"><small>{t("mermaid.label", "Label")}</small>
              <CommitField key={chosen.id} data-mermaid-label value={chosen.label} disabled={!api.canWrite}
                problem={(text) => text ? null : t("mermaid.labelEmpty", "Type a text for this node.")}
                onCommit={(label) => void run([{ op: "relabel_node", id: chosen.id, label }])} />
            </label>
            <label className="stack"><small>{t("mermaid.name", "Name")}</small>
              <CommitField key={chosen.id} data-mermaid-name value={chosen.id} disabled={!api.canWrite}
                problem={nameProblem} onCommit={(name) => void run([{ op: "rename_node", id: chosen.id, new_id: name }])
                  .then((done) => { if (done) setSelected({ kind: "node", id: name }); })} />
            </label>
            <small>{t("mermaid.shape", "Shape")}</small>
            <div className="seg" data-segment="mermaid-shape" role="group">
              {([["rect", "Rectangle"], ["round", "Rounded"], ["diamond", "Decision"]] as const).map(([shape, label]) =>
                <button type="button" key={shape} data-mermaid-shape={shape} aria-pressed={chosen.shape === shape}
                  disabled={!api.canWrite} onClick={() => void run([{ op: "reshape_node", id: chosen.id, shape }])}>
                  {t(`mermaid.shape${shape}`, label)}
                </button>)}
            </div>
            <button type="button" className="btn danger" data-mermaid-remove-node disabled={!api.canWrite}
              onClick={() => { void run([{ op: "delete_node", id: chosen.id }]); setSelected(null); }}>
              <Icon name="x" /> {t("mermaid.removeNode", "Remove node")}
            </button>
          </> : chosenEdge ? <>
            <h3>{t("mermaid.connection", "Connection")}</h3>
            <p>{t("mermaid.connectionFrom", "{from} → {to}", { from: chosenEdge.from, to: chosenEdge.to })}</p>
            <button type="button" className="btn danger" data-mermaid-remove-edge disabled={!api.canWrite || running > 0 || readFrom !== api.source}
              onClick={() => { void run([{ op: "delete_edge", index: chosenEdge.index }]); setSelected(null); }}>
              <Icon name="x" /> {t("mermaid.removeEdge", "Remove connection")}
            </button>
          </> : <small>{connect
            ? t("mermaid.connectHint", "Select two nodes to connect.")
            : t("mermaid.selectHint", "Select a node to edit it, or a connection to remove it.")}</small>}
        </aside>
      </div> : <div className="mermaid-source-panel">
        <label className="stack"><small>{t("mermaid.sourceLabel", "Mermaid source")}</small>
          <textarea className="field mono mermaid-source" data-mermaid-source aria-label={t("mermaid.sourceLabel", "Mermaid source")}
            value={draft?.body ?? saved} readOnly={!api.canWrite} spellCheck={false}
            onChange={(event) => { const body = event.target.value; setDraft((current) => ({ body, from: current?.from ?? saved })); }} />
        </label>
        <div className="row wrap">
          <button type="button" className="btn primary" data-mermaid-apply disabled={!api.canWrite} onClick={() => void saveSource()}>
            <Icon name="check" /> {t("mermaid.applySource", "Apply source")}
          </button>
          <button type="button" className="btn ghost" onClick={() => { void navigator.clipboard?.writeText(draft?.body ?? saved); }}>
            {t("mermaid.copySource", "Copy source")}
          </button>
          <small>{t("mermaid.sourceKept", "Hand-written source is preserved; only the part you change is written.")}</small>
        </div>
      </div>}
      {problem && <div className="mermaid-problem" role="alert" data-mermaid-error>
        <p>{problem.message}</p>
        {unsaved.current && (problem.changed ? <>
          <button type="button" className="btn" data-mermaid-keep onClick={() => void saveSource(true)}>{t("mermaid.keepMine", "Keep my text")}</button>
          <button type="button" className="btn" data-mermaid-theirs onClick={discardSource}>{t("mermaid.useLatest", "Use the latest version")}</button>
        </> : <button type="button" className="btn" data-mermaid-discard onClick={() => { discardSource(); onClose(); }}>
          {t("mermaid.closeUnsaved", "Close without saving")}</button>)}
      </div>}
    </div>
  );
}