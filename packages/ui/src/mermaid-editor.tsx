import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";
import type { MermaidFence, MermaidOperation, NoteHost } from "./host";
import { editorModel, flowchartLayout } from "./mermaid-editor-model";

/** What the note view gives the visual editor. Every write goes through the note host. */
export type MermaidEditorApi = {
  host: NoteHost;
  source: string;
  index: number;
  canWrite: boolean;
  apply: (operations: MermaidOperation[]) => Promise<void>;
  applySource: (body: string) => Promise<void>;
  openSource: () => void;
  reload: () => Promise<void>;
  undo: () => void;
  status: (message: string) => void;
};

/** The note view also knows which fence a block is: count mermaid fences before it. */
export type MermaidParts = Omit<MermaidEditorApi, "index" | "apply" | "applySource" | "openSource"> & {
  indexAt: (start: number) => number;
  apply: (index: number, operations: MermaidOperation[]) => Promise<void>;
  applySource: (index: number, body: string) => Promise<void>;
  openSource: (start: number) => void;
  /** One-shot signal from the Insert block: open the visual editor right away. */
  visualRequest?: number;
  clearVisualRequest?: () => void;
};

type Selection = { kind: "node"; id: string } | { kind: "edge"; from: string; to: string } | null;

/** The visual flowchart editor from the approved design example, backed by the core model. */
export function MermaidEditor({ api, onClose }: { api: MermaidEditorApi; onClose: () => void }) {
  const [fence, setFence] = useState<MermaidFence | null>(null);
  const [mode, setMode] = useState<"visual" | "source">("visual");
  const [body, setBody] = useState("");
  const [selected, setSelected] = useState<Selection>(null);
  const [connect, setConnect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const marker = useRef(`mermaid-editor-${Math.random().toString(36).slice(2, 9)}`);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const result = await api.host.mermaidModel?.(api.source, api.index);
        const found = result?.fences.find((item) => item.index === api.index) ?? null;
        if (!current) return;
        setFence(found);
        setError(found ? null : t("mermaid.editorMissing", "The diagram could not be read."));
        if (found) {
          const bytes = new TextEncoder().encode(api.source);
          setBody(new TextDecoder().decode(bytes.subarray(found.body_start_byte, found.body_end_byte)));
        }
      } catch {
        if (current) setError(t("mermaid.editorMissing", "The diagram could not be read."));
      }
    })();
    return () => { current = false; };
  }, [api.host, api.source, api.index, revision]);

  const model = useMemo(() => (fence ? editorModel(fence.model) : null), [fence]);
  const nodes = model?.nodes ?? [];
  const edges = model?.edges ?? [];
  const direction = model?.direction ?? "TD";
  const positions = useMemo(() => flowchartLayout(nodes.map((node) => node.id), direction), [nodes, direction]);
  const chosen = selected?.kind === "node" ? nodes.find((node) => node.id === selected.id) : null;

  async function run(operations: MermaidOperation[]) {
    if (!api.canWrite || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.apply(operations);
      setRevision((value) => value + 1);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? t("mermaid.editorFailed", "The change could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  function selectNode(id: string) {
    if (connect && selected?.kind === "node" && selected.id !== id) {
      void run([{ op: "add_edge", from: selected.id, to: id }]);
      setConnect(false);
      setSelected({ kind: "edge", from: selected.id, to: id });
      return;
    }
    setSelected({ kind: "node", id });
  }

  return (
    <div className="mermaid-editor">
      <div className="mermaid-toolbar row wrap">
        <button type="button" className="btn primary" data-mermaid-add disabled={!api.canWrite || busy || !fence}
          onClick={() => void run([{ op: "add_node", label: t("mermaid.newNode", "New node") }])}>
          <Icon name="plus" /> {t("mermaid.addNode", "Add node")}
        </button>
        <button type="button" className={connect ? "btn selected" : "btn"} data-mermaid-connect
          aria-pressed={connect} disabled={!api.canWrite || busy} onClick={() => setConnect(!connect)}>
          <Icon name="link" /> {t("mermaid.connect", "Connect")}
        </button>
        <div className="seg" data-segment="mermaid-mode" role="group" aria-label={t("mermaid.editorMode", "Editor mode")}>
          <button type="button" data-mermaid-mode="visual" aria-pressed={mode === "visual"}
            onClick={() => setMode("visual")}>{t("mermaid.visual", "Visual")}</button>
          <button type="button" data-mermaid-mode="source" aria-pressed={mode === "source"}
            onClick={() => setMode("source")}>{t("mermaid.source", "Source")}</button>
        </div>
        {mode === "visual" && <div className="seg" data-segment="mermaid-dir" role="group"
          aria-label={t("mermaid.direction", "Direction")}>
          <button type="button" data-mermaid-direction="LR" aria-pressed={direction === "LR"}
            disabled={!api.canWrite || busy} onClick={() => void run([{ op: "set_direction", direction: "LR" }])}>
            {t("mermaid.leftRight", "Left → right")}
          </button>
          <button type="button" data-mermaid-direction="TD" aria-pressed={direction === "TD"}
            disabled={!api.canWrite || busy} onClick={() => void run([{ op: "set_direction", direction: "TD" }])}>
            {t("mermaid.topBottom", "Top → bottom")}
          </button>
        </div>}
        <span className="grow" />
        <button type="button" className="btn ghost" data-mermaid-undo disabled={busy || !api.canWrite}
          onClick={() => api.undo()}>{t("mermaid.undo", "Undo")}</button>
        <button type="button" className="btn ghost" data-mermaid-reload disabled={busy}
          onClick={() => void api.reload().then(() => setRevision((value) => value + 1)).catch((cause: unknown) =>
            setError((cause as { message?: string })?.message ?? t("mermaid.reloadFailed", "The note could not be reloaded.")))}>
          <Icon name="sync" /> {t("mermaid.reload", "Reload")}
        </button>
        <span className="tag">{t("mermaid.flowchart", "Flowchart")}</span>
        <button type="button" className="icobtn" aria-label={t("mermaid.closeEditor", "Close editor")} onClick={onClose}>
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
            {edges.map((edge, index) => {
              const from = positions[edge.from];
              const to = positions[edge.to];
              if (!from || !to) return null;
              const dx = to.x - from.x;
              const dy = to.y - from.y;
              const length = Math.hypot(dx, dy) || 1;
              const active = selected?.kind === "edge" && selected.from === edge.from && selected.to === edge.to;
              return <path key={`${edge.from}-${edge.to}-${index}`} data-mermaid-edge={`${edge.from}-${edge.to}`}
                d={`M${from.x + dx / length * 56} ${from.y + dy / length * 27}L${to.x - dx / length * 60} ${to.y - dy / length * 31}`}
                fill="none" stroke={active ? "var(--color-accent-ink)" : "var(--color-text-muted)"}
                strokeWidth={active ? 2.5 : 1.7} markerEnd={`url(#${marker.current})`}
                role="button" tabIndex={0}
                aria-label={t("mermaid.selectEdge", "Select connection: {from} to {to}", { from: edge.from, to: edge.to })}
                onClick={() => setSelected({ kind: "edge", from: edge.from, to: edge.to })}
                onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault(); setSelected({ kind: "edge", from: edge.from, to: edge.to }); } }} />;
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
              <input className="field" data-mermaid-label value={chosen.label} disabled={!api.canWrite || busy}
                onChange={(event) => {
                  const label = event.target.value;
                  setSelected({ kind: "node", id: chosen.id });
                  void run([{ op: "relabel_node", id: chosen.id, label }]);
                }} />
            </label>
            <label className="stack"><small>{t("mermaid.name", "Name")}</small>
              <input className="field" data-mermaid-name value={chosen.id} disabled={!api.canWrite || busy}
                onChange={(event) => void run([{ op: "rename_node", id: chosen.id, new_id: event.target.value }])} />
            </label>
            <small>{t("mermaid.shape", "Shape")}</small>
            <div className="seg" data-segment="mermaid-shape" role="group">
              {([["rect", "Rectangle"], ["round", "Rounded"], ["diamond", "Decision"]] as const).map(([shape, label]) =>
                <button type="button" key={shape} data-mermaid-shape={shape} aria-pressed={chosen.shape === shape}
                  disabled={!api.canWrite || busy} onClick={() => void run([{ op: "reshape_node", id: chosen.id, shape }])}>
                  {t(`mermaid.shape${shape}`, label)}
                </button>)}
            </div>
            <button type="button" className="btn danger" data-mermaid-remove-node disabled={!api.canWrite || busy}
              onClick={() => { void run([{ op: "delete_node", id: chosen.id }]); setSelected(null); }}>
              <Icon name="x" /> {t("mermaid.removeNode", "Remove node")}
            </button>
          </> : selected?.kind === "edge" ? <>
            <h3>{t("mermaid.connection", "Connection")}</h3>
            <p>{t("mermaid.connectionFrom", "{from} → {to}", { from: selected.from, to: selected.to })}</p>
            <button type="button" className="btn danger" data-mermaid-remove-edge disabled={!api.canWrite || busy}
              onClick={() => { void run([{ op: "delete_edge", from: selected.from, to: selected.to }]); setSelected(null); }}>
              <Icon name="x" /> {t("mermaid.removeEdge", "Remove connection")}
            </button>
          </> : <small>{connect
            ? t("mermaid.connectHint", "Select two nodes to connect.")
            : t("mermaid.selectHint", "Select a node to edit it, or a connection to remove it.")}</small>}
        </aside>
      </div> : <div className="mermaid-source-panel">
        <label className="stack"><small>{t("mermaid.sourceLabel", "Mermaid source")}</small>
          <textarea className="field mono mermaid-source" data-mermaid-source aria-label={t("mermaid.sourceLabel", "Mermaid source")}
            value={body} onChange={(event) => setBody(event.target.value)} spellCheck={false} />
        </label>
        <div className="row wrap">
          <button type="button" className="btn primary" data-mermaid-apply disabled={!api.canWrite || busy}
            onClick={() => void api.applySource(body).then(() => setRevision((value) => value + 1))
              .catch((cause: unknown) => setError((cause as { message?: string })?.message ?? t("mermaid.editorFailed", "The change could not be saved.")))}>
            <Icon name="check" /> {t("mermaid.applySource", "Apply source")}
          </button>
          <button type="button" className="btn ghost" onClick={() => { void navigator.clipboard?.writeText(body); }}>
            {t("mermaid.copySource", "Copy source")}
          </button>
          <small>{t("mermaid.sourceKept", "Hand-written source is preserved; only the part you change is written.")}</small>
        </div>
      </div>}
      {error && <p className="diagram-note" role="status" data-mermaid-error>{error}</p>}
    </div>
  );
}