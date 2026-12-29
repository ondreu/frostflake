import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./mermaid-editor.css";
import { Icon } from "./icons";
import { t } from "./i18n";
import type { MermaidEditorApi, MermaidResult } from "./mermaid-editor";
import { sameText } from "./mermaid-editor-model";
import { drawnWords } from "./mermaid-draw";
import { accept, addNext, addTo, changeField, clear, connect, nameProblem, readDiagram, removeFrom, type Accepted, type Draw } from "./mermaid-check";
import { childrenOf, list, movePart, nestPart, partOf, ruleOf, text, title, type Doc, type Field, type Part, type Rule } from "./mermaid-parts";
import { MermaidGallery } from "./mermaid-gallery";
import { SavePicture } from "./mermaid-save";
import { MermaidPicture } from "./mermaid-picture";
import { canMove, dropPart, dragsToConnect, setFields } from "./mermaid-place";
import { FieldInput, word } from "./mermaid-fields";
import { savesOnLeave } from "./leave-safely";

// The diagram editor. The picture is the one the note shows. Everything in it
// is a part with a small form; adding, connecting and picking also work on
// the picture. Every change is an edit of the diagram's text (mermaid-parts),
// drawn once before it is kept, and saved to that one fence at once.

const fresh = (source: string) => source.replace(/\r\n?/g, "\n");

export function MermaidBuilder({ api, onClose, leave, start }: {
  api: MermaidEditorApi; onClose: () => void; leave: { current: () => void }; start: boolean;
}) {
  /** The diagram as shown here, and as it was last read from or written to the note. */
  const [body, setBody] = useState<string | null>(null);
  const now = useRef({ body: "", saved: "", latest: "", ready: false });
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<"parts" | "source">("parts");
  const [gallery, setGallery] = useState(start);
  const [joining, setJoining] = useState<string | null>(null);
  const [problem, setProblem] = useState<MermaidResult>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Goes up when the picked part is to be typed into: on the picture, or in its form. */
  const [typing, setTyping] = useState(0);
  const [focus, setFocus] = useState(0);
  /** The list, the forms and the source, beside the picture (under it on a phone). */
  const [panel, setPanel] = useState(true);
  const latest = useRef(api);
  latest.current = api;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushing = useRef<Promise<boolean> | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [read, setRead] = useState(0);
  /** The diagram in the note, when it is not the one these edits started from. */
  const [, setInNote] = useState("");

  const show = useCallback((next: string) => { now.current.body = next; setBody(next); }, []);
  const dirty = () => now.current.ready && !sameText(now.current.body, now.current.saved);

  useEffect(() => {
    let current = true;
    void (async () => {
      const missing = () => { if (current) setProblem({ message: t("mermaid.editorMissing", "The diagram could not be read."), changed: false }); };
      try {
        const result = await api.host.mermaidModel?.(api.source, api.index);
        const found = result?.fences.find((item) => item.index === api.index);
        if (!current) return;
        if (!found) { missing(); return; }
        const bytes = new TextEncoder().encode(api.source);
        const inNote = fresh(new TextDecoder().decode(bytes.subarray(found.body_start_byte, found.body_end_byte)));
        const state = now.current;
        state.latest = inNote;
        setInNote(inNote);
        // What was typed here is kept; saving it finds out whether the note changed meanwhile.
        if (state.ready && (dirty() || flushing.current)) return;
        const first = !state.ready;
        state.saved = inNote;
        state.ready = true;
        show(inNote);
        if (first && !inNote.trim()) setGallery(true);
        else if (first && !readDiagram(inNote).kind) { setTab("source"); setPanel(true); }
      } catch { missing(); }
    })();
    return () => { current = false; };
  }, [api.host, api.source, api.index, read, show]);

  /** Saves until nothing is left to save. False when a write was refused. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    if (flushing.current) return flushing.current;
    const work = (async () => {
      setSaving(true);
      setProblem(null);
      while (dirty()) {
        const sending = now.current.body;
        let result: MermaidResult | undefined;
        try { result = await latest.current.applySource(sending, now.current.saved); }
        catch (cause) { result = { message: (cause as { message?: string })?.message ?? "", changed: false }; }
        if (result !== null) {
          setProblem(result?.message ? result : { message: t("mermaid.editorFailed", "The change could not be saved."), changed: false });
          return false;
        }
        now.current.saved = sending;
      }
      return true;
    })().finally(() => { flushing.current = null; setSaving(false); setRead((count) => count + 1); });
    flushing.current = work;
    return work;
  }, []);

  useEffect(() => savesOnLeave(async () => {
    await queue.current;
    if (latest.current.canWrite && !await flush()) throw new Error("the diagram is not saved");
  }), [flush]);
  // The view can go away without its Close (another note opens): what is typed is saved, not dropped.
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (dirty() && !flushing.current) void latest.current.applySource(now.current.body, now.current.saved);
  }, []);
  leave.current = () => { void queue.current.then(flush).then((done) => { if (done || !api.canWrite) onClose(); }); };

  const doc = useMemo(() => (body === null ? null : readDiagram(body)), [body]);
  const chosen = doc ? partOf(doc, picked) : undefined;
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  function select(key: string | null, edit = false) {
    setPicked(key);
    setJoining(null);
    setNotice(null);
    if (key !== null) setTab("parts");
    if (edit) setTyping((count) => count + 1);
  }

  /** Runs one edit on the text as it is by then. Edits wait for each other. */
  function change(work: (doc: Doc, draw: Draw) => Promise<Accepted | null>, options: { edit?: boolean; stay?: boolean } = {}): Promise<boolean> {
    const run = queue.current.then(async () => {
      const source = now.current.body;
      // A diagram that does not draw as it is can still be put right part by part.
      const draws = (await drawnWords(source)) !== null;
      const done = await work(readDiagram(source), draws ? drawnWords : async (next) => (await drawnWords(next)) ?? "");
      if (!done) {
        setNotice(t("mermaid.refused", "Mermaid cannot draw that here, so nothing was changed."));
        return false;
      }
      if (now.current.body !== source) return false;
      setNotice(null);
      show(done.text);
      if (!options.stay) select(done.focus, options.edit);
      void flush();
      return true;
    });
    queue.current = run.catch(() => undefined);
    return run;
  }

  function type(next: string) {
    show(next);
    setPicked(null);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 800);
  }
  async function back(step: () => void) {
    await queue.current;
    if (await flush()) step();
  }
  function choose(template: string) {
    setGallery(false);
    setPicked(null);
    setTab("parts");
    show(`${template}\n`);
    void flush();
  }

  function join(from: string, to: string) {
    void change((at, draw) => connect(at, from, to, draw), { edit: true });
  }
  function pick(key: string | null) {
    const target = doc && partOf(doc, key);
    if (joining === "" && target?.id && doc?.kind?.link?.kinds.includes(target.kind)) { setPicked(target.key); setJoining(target.id); return; }
    if (joining && target?.id && doc?.kind?.link?.kinds.includes(target.kind)) { join(joining, target.id); return; }
    select(key);
  }
  function openForm() {
    setPanel(true);
    setTab("parts");
    setFocus((count) => count + 1);
  }

  if (gallery) return <div className="mermaid-editor">
    <MermaidGallery replaces={!start && Boolean(body?.trim())} onPick={choose} onCancel={() => { if (body?.trim()) setGallery(false); else leave.current(); }} />
  </div>;

  const kind = doc?.kind;
  const link = kind?.link;
  const canWrite = api.canWrite && doc !== null;
  const inner = chosen && !link && ruleOf(doc!, ruleOf(doc!, chosen.kind)?.holds?.[0] ?? "");
  // The "+" on the picture: the next box with its arrow, or a new one under this one.
  const next = !canWrite || !chosen ? undefined
    : link?.next && chosen.id && link.kinds.includes(chosen.kind)
      ? { label: addWord(ruleOf(doc, link.next)!), run: () => void change((at, draw) => addNext(at, partOf(at, chosen.key)!, draw), { edit: true }) }
      : inner && inner.add?.(doc, chosen)
        ? { label: addWord(inner), run: () => void change((at, draw) => addTo(at, inner.kind, { parent: partOf(at, chosen.key)! }, draw), { edit: true }) } : undefined;
  // Where nothing goes inside, "+" is one more of the same.
  const same = canWrite && chosen && ruleOf(doc, chosen.kind);
  const beside = same && same.add && !same.single && !same.fixed && chosen.line >= 0 && same.kind !== link?.make && same.add(doc, partOf(doc, chosen.parent) ?? null)
    ? () => void change((at, draw) => { const own = partOf(at, chosen.key)!; return addTo(at, own.kind, { parent: partOf(at, own.parent) ?? null, after: own }, draw); }, { edit: true }) : undefined;
  const plus = next ?? (same && beside ? { label: addWord(same), run: beside } : undefined);
  /** An arrow asks for its two ends, where there are things to pick. */
  const asksEnds = (rule: Rule) => link?.make === rule.kind && doc!.parts.some((part) => part.id && link.kinds.includes(part.kind)) && link.kinds.some((item) => ruleOf(doc!, item)?.add);
  const touch = window.matchMedia("(pointer: coarse)").matches;
  const anything = touch ? t("mermaid.tapStart", "Tap anything to change it. Tap twice to type.") : t("mermaid.tipStart", "Click anything to change it. Double-click to type.");
  const tip = joining === "" ? touch ? t("mermaid.tapFrom", "Tap where it starts") : t("mermaid.tipFrom", "Click where it starts")
    : joining !== null ? touch ? t("mermaid.tapTo", "Now tap where it goes") : t("mermaid.tipTo", "Now click where it goes")
      : !chosen ? anything
        : HANDLED.has(kind?.id ?? "") && !ruleOf(doc!, chosen.kind)?.section ? t("mermaid.tipValue", "Drag it to change the value.")
          : dragsToConnect(doc!) && chosen.id ? t("mermaid.tipConnect", "Drag it onto another to connect them. + adds the next one.")
            : dragsToConnect(doc!) && chosen.values.from ? t("mermaid.tipEnds", "Drag either end to another box.")
              : canMove(doc!, chosen) ? t("mermaid.tipMove", "Drag it to move it.") : anything;
  const editing = { doc: doc!, change, select, pick, joining, setJoining, focus };
  return <div className="mermaid-editor" data-mermaid-kind={kind?.id ?? "text"} onKeyDownCapture={(event) => {
    if (event.key === "Escape" && joining !== null) { event.preventDefault(); event.stopPropagation(); setJoining(null); }
  }}>
    <div className="mermaid-toolbar mb-row mb-wrap">
      {/* Until the diagram is read there is nothing to come back to: Back would close the editor. */}
      <button type="button" className="btn" data-mermaid-gallery disabled={body === null} onClick={() => { void back(() => setGallery(true)); }}>
        <Icon name="drawing" /> {kind ? word(kind.name) : t("mermaid.chooseKind", "Choose a diagram")}
      </button>
      <button type="button" className="icobtn" data-mermaid-undo disabled={!canWrite} aria-label={t("mermaid.undo", "Undo")} title={t("mermaid.undo", "Undo")}
        onClick={() => void back(() => { api.undo(); setPicked(null); })}><Icon name="undo" /></button>
      {api.redo && <button type="button" className="icobtn" data-mermaid-redo disabled={!canWrite} aria-label={t("mermaid.redo", "Redo")} title={t("mermaid.redo", "Redo")}
        onClick={() => void back(() => { api.redo!(); setPicked(null); })}><Icon name="redo" /></button>}
      {doc && kind && <div className="mermaid-add mb-row mb-wrap" role="group" aria-label={t("mermaid.add", "Add")}>
        {kind.rules.filter((rule) => rule.add && !rule.hidden && !rule.single && (!rule.inside || rule.inside.includes("")) && rule.add(doc, null) !== null)
          .sort((a, b) => Number(a.kind === link?.make) - Number(b.kind === link?.make)).map((rule) =>
          <button type="button" className="btn" key={rule.kind} data-mermaid-add={rule.kind} disabled={!canWrite}
            aria-pressed={asksEnds(rule) ? joining !== null : undefined}
            onClick={() => { if (asksEnds(rule)) { setPicked(null); setNotice(null); setJoining(joining === null ? "" : null); } else void change((at, draw) => addTo(at, rule.kind, {}, draw), { edit: true }); }}><Icon name="plus" /> {word(rule.name)}</button>)}
      </div>}
      <span className="mb-grow" />
      <small role="status" data-mermaid-saved={!saving && !problem && !dirty()}>{problem ? "" : saving || dirty() ? t("mermaid.saving", "Saving…") : t("mermaid.allSaved", "Saved")}</small>
      <button type="button" className="icobtn" data-mermaid-reload aria-label={t("mermaid.reload", "Read the note again")} title={t("mermaid.reload", "Read the note again")}
        onClick={() => void back(() => void api.reload().then(() => setRead((count) => count + 1)).catch((cause: unknown) =>
          setProblem({ message: (cause as { message?: string })?.message ?? t("mermaid.reloadFailed", "The note could not be reloaded."), changed: false })))}>
        <Icon name="sync" />
      </button>
      <details className="diagram-options" data-mermaid-export onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) { event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false; }
      }}>
        <summary className="icobtn" aria-label={t("mermaid.savePicture", "Save as a picture")} title={t("mermaid.savePicture", "Save as a picture")}><Icon name="image" /></summary>
        <div className="diagram-menu"><SavePicture code={body ?? ""} onProblem={setNotice} /></div>
      </details>
      <button type="button" className="btn" data-mermaid-panel aria-label={t("mermaid.panel", "Details")} aria-expanded={panel} onClick={() => setPanel(!panel)}><Icon name="panel" /> <span>{t("mermaid.panel", "Details")}</span></button>
    </div>
    {problem && <div className="mermaid-problem" role="alert" data-mermaid-error>
      <p>{problem.message}</p>
      {dirty() && (problem.changed ? now.current.latest !== now.current.saved && <>
        <button type="button" className="btn" data-mermaid-keep onClick={() => void queue.current.then(() => flushing.current).then(() => { now.current.saved = now.current.latest; return flush(); })}>{t("mermaid.keepMine", "Keep my version")}</button>
        <button type="button" className="btn" data-mermaid-theirs onClick={() => { now.current.saved = now.current.latest; show(now.current.latest); setProblem(null); setPicked(null); }}>
          {t("mermaid.useLatest", "Use the latest version")}</button>
      </> : <>
        <button type="button" className="btn" onClick={() => void flush()}>{t("mermaid.tryAgain", "Try again")}</button>
        <button type="button" className="btn" data-mermaid-discard onClick={() => { show(now.current.saved); onClose(); }}>{t("mermaid.closeUnsaved", "Close without saving")}</button>
      </>)}
    </div>}
    {notice && <p className="mermaid-notice" role="alert" data-mermaid-notice>{notice}</p>}
    <div className="mermaid-workspace">
      <MermaidPicture doc={doc} picked={chosen?.key ?? null} joining={joining !== null} canWrite={canWrite} typing={typing} onPick={pick} onNext={plus} onBeside={next && beside ? beside : undefined} tip={tip} asking={joining !== null}
        onClear={canWrite && kind && body?.trim() === kind.template.trim() ? () => void change((at, draw) => clear(at, draw), { edit: true }) : undefined}
        onText={(at, value) => void change((now, draw) => {
          const part = partOf(now, at.key)!;
          const old = part.values[at.field];
          return changeField(now, part, at.field, at.index === undefined ? value : list(old).map((item, index) => (index === at.index ? value : item)), draw);
        })}
        onField={(key, name, value) => void change((now, draw) => changeField(now, partOf(now, key)!, name, value, draw))}
        onDrop={(key, drop) => void change(async (now, draw) => {
          const target = drop.where === "out" ? null : partOf(now, drop.target.key);
          const own = partOf(now, key);
          if (!own || target === undefined) return null;
          if (drop.where === "connect") return connect(now, own.id!, target!.id!, draw);
          return accept(dropPart(now, own, drop.where === "out" ? drop : { ...drop, target: target! }), draw, { parts: now.parts.filter((item) => item.line >= 0).length });
        }, { edit: drop.where === "connect" })}
        onValues={(changes) => void change((now, draw) => accept({ texts: [setFields(now, changes)], focus: changes[0].key }, draw))}
        onRemove={() => { if (chosen) void change((now, draw) => removeFrom(now, partOf(now, chosen.key)!, false, draw)); }}
        onMore={panel ? undefined : openForm} onNoText={openForm} />
      {panel && <aside className="mermaid-inspector">
        <div className="seg" data-segment="mermaid-mode" role="group" aria-label={t("mermaid.editorMode", "Edit as")}>
          <button type="button" data-mermaid-mode="visual" aria-pressed={tab === "parts"} onClick={() => setTab("parts")}>{t("mermaid.parts", "Parts")}</button>
          <button type="button" data-mermaid-mode="source" aria-pressed={tab === "source"} onClick={() => setTab("source")}>{t("mermaid.source", "Source")}</button>
        </div>
        {tab === "source" ? <textarea ref={field} className="field mono mermaid-source" data-mermaid-source aria-label={t("mermaid.sourceLabel", "Mermaid source")}
          value={body ?? ""} readOnly={!canWrite || body === null} spellCheck={false} onChange={(event) => type(event.target.value)} onBlur={() => { if (!problem) void flush(); }} />
          : !doc ? null : !kind ? <p className="mermaid-hint">{t("mermaid.unknownKind", "This diagram is edited as text. Open Source, or choose another diagram above.")}</p>
            : <Parts {...editing} picked={chosen ?? null} canWrite={canWrite}
              openLine={(line) => {
                setTab("source");
                const at = doc.lines.slice(0, line).join("\n").length + (line ? 1 : 0);
                requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(at, at + doc.lines[line].length); });
              }} />}
      </aside>}
    </div>
  </div>;
}

const addWord = (rule: Rule) => t("mermaid.addPart", "Add {what}", { what: word(rule.name).toLowerCase() });

/** Diagrams whose numbers are dragged on the picture. */
const HANDLED = new Set(["xychart", "quadrant", "wardley", "pie", "radar", "gantt", "journey"]);

type Editing = {
  doc: Doc;
  change: (work: (doc: Doc, draw: Draw) => Promise<Accepted | null>, options?: { edit?: boolean; stay?: boolean }) => Promise<boolean>;
  select: (key: string | null, edit?: boolean) => void;
  /** Picks a part, or connects to it when something waits for the other end. */
  pick: (key: string | null) => void;
  joining: string | null;
  setJoining: (id: string | null) => void;
  focus: number;
};

/** The parts as a list; the picked one is open as a form. */
function Parts({ picked, canWrite, openLine, ...editing }: Editing & { picked: Part | null; canWrite: boolean; openLine: (line: number) => void }) {
  const { doc, change, pick } = editing;
  const kind = doc.kind!;
  const [whole, setWhole] = useState(false);
  const inOrder = (parent: string | null): Part[] => {
    const row = childrenOf(doc, parent).filter((part) => !ruleOf(doc, part.kind)?.hidden);
    // Flowcharts have no order of their own: boxes first, then the arrows between them.
    const all = kind.flow ? [...row].sort((a, b) => kind.rules.findIndex((rule) => rule.kind === a.kind) - kind.rules.findIndex((rule) => rule.kind === b.kind)) : row;
    return all.flatMap((part) => [part, ...inOrder(part.key)]);
  };
  return <div className="mermaid-parts">
    <ul className="mermaid-list">
      {(kind.head || kind.rules.some((rule) => rule.single)) && <li>
        <button type="button" className="mermaid-row" aria-expanded={whole} data-mermaid-whole onClick={() => setWhole(!whole)}>
          <Icon name="gear" /> <span>{t("mermaid.whole", "Whole diagram")}</span></button>
        {whole && <Whole doc={doc} change={change} canWrite={canWrite} />}
      </li>}
      {inOrder(null).map((part) => {
        const rule = ruleOf(doc, part.kind)!;
        const name = title(doc, part) || word(rule.name);
        const open = picked?.key === part.key;
        return <li key={part.key} style={{ marginInlineStart: `${Math.min(part.depth, 4) * 14}px` }} data-mermaid-part={part.kind}
          data-mermaid-node={part.id && part.kind !== "arrow" ? part.id : undefined}
          data-mermaid-edge={part.values.from && part.values.to ? `${text(part.values.from)}-${text(part.values.to)}` : undefined}>
          <button type="button" className="mermaid-row" aria-expanded={open} title={word(rule.name)} onClick={() => pick(open ? null : part.key)}>
            <Icon name={(rule.icon ?? "square") as "square"} /> <span>{name}</span></button>
          {open && <Card {...editing} key={part.key} part={part} rule={rule} canWrite={canWrite} />}
        </li>;
      })}
    </ul>
    {doc.opaque.length > 0 && <div className="mermaid-text-lines"><small>{t("mermaid.asText", "Edited in the source only")}</small>
      {doc.opaque.map((line) => <button type="button" key={line} className="mermaid-row mono" data-mermaid-line={line} onClick={() => openLine(line)}>{doc.lines[line].trim()}</button>)}
    </div>}
  </div>;
}

const problemOf = (doc: Doc, part: Part, rule: Rule, field: Field, value: string): string | null => {
  if (field.name === rule.id) switch (nameProblem(doc, part, value)) {
    case "empty": return t("mermaid.nameEmpty", "Type a name.");
    case "syntax": return t("mermaid.nameSyntax", "Use letters, numbers, - and _ without spaces. The text can be anything.");
    case "taken": return t("mermaid.nameTaken", "Something else has this name.");
    case "text": return t("mermaid.nameInText", "A line edited in the source only uses this name. Change it there.");
    default: return null;
  }
  if (!value && !field.optional) return t("mermaid.textEmpty", "Type something here.");
  if ((field.type === "number" || field.type === "range") && value && !/^-?\d+(\.\d+)?$/.test(value)) return t("mermaid.numberOnly", "Type a number.");
  return null;
};

/** The form of one part. */
function Card({ doc, part, rule, change, select, joining, setJoining, focus, canWrite }: Editing & { part: Part; rule: Rule; canWrite: boolean }) {
  const form = useRef<HTMLDivElement>(null);
  const opened = useRef(-1);
  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
    if (focus === opened.current || focus === 0) return;
    opened.current = focus;
    const first = form.current?.querySelector<HTMLInputElement>("input:not([type=range]):not([type=checkbox])");
    first?.focus();
    first?.select();
  }, [focus]);
  const { link } = doc.kind!;
  const at = part.key;
  const input = (field: Field) => {
    const value = field.name === "group" && doc.kind!.flow ? partOf(doc, part.parent)?.id ?? "" : part.values[field.name];
    return <FieldInput key={field.name} doc={doc} part={part} field={field} disabled={!canWrite}
      value={field.name === "label" && !value && !field.optional ? title(doc, part) : value ?? ""}
      problem={(next) => problemOf(doc, part, rule, field, next)}
      onCommit={(next) => void change((now, draw) => changeField(now, partOf(now, at)!, field.name, next, draw))} />;
  };
  const more = rule.fields.filter((field) => field.more);
  const holds = (rule.holds ?? []).map((kind) => ruleOf(doc, kind)!).filter((inner) => inner.add && inner.add(doc, part) !== null);
  const move = (icon: string, turn: string, name: string, make: (now: Doc, own: Part) => ReturnType<typeof movePart>) => {
    const next = make(doc, part);
    return next && <button type="button" className={`icobtn ${turn}`} disabled={!canWrite} aria-label={name} title={name}
      onClick={() => void change(async (now, draw) => { const done = make(now, partOf(now, at)!); return done && (await draw(done.texts[0])) !== null ? { text: done.texts[0], focus: done.focus } : null; })}>
      <Icon name={icon as "arrowUp"} /></button>;
  };
  const block = part.last > part.line && !rule.section;
  return <div ref={form} className="mermaid-card" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); select(null); } }}>
    {rule.fields.filter((field) => !field.more).map(input)}
    {more.length > 0 && <details><summary>{t("mermaid.more", "More")}</summary>{more.map(input)}</details>}
    <div className="mb-row mb-wrap">
      {holds.map((inner) => <button type="button" className="btn" key={inner.kind} data-mermaid-add-inside={inner.kind} disabled={!canWrite}
        onClick={() => void change((now, draw) => addTo(now, inner.kind, { parent: partOf(now, at)! }, draw), { edit: true })}><Icon name="plus" /> {word(inner.name)}</button>)}
      {part.id && link?.kinds.includes(part.kind) && <>
        {link.next && <button type="button" className="btn" data-mermaid-next disabled={!canWrite}
          onClick={() => void change((now, draw) => addNext(now, partOf(now, at)!, draw), { edit: true })}><Icon name="plus" /> {t("mermaid.addNext", "Next {what}", { what: word(ruleOf(doc, link.next)!.name).toLowerCase() })}</button>}
        <button type="button" className="btn" data-mermaid-connect aria-pressed={joining === part.id} disabled={!canWrite}
          onClick={() => setJoining(joining === part.id ? null : part.id!)}><Icon name="link" /> {t("mermaid.connect", "Connect")}</button>
      </>}
      {!rule.fixed && move("arrowUp", "", t("mermaid.up", "Move up"), (now, own) => movePart(now, own, -1))}
      {!rule.fixed && move("arrowUp", "turn-down", t("mermaid.down", "Move down"), (now, own) => movePart(now, own, 1))}
      {move("arrowUp", "turn-left", t("mermaid.out", "Move out one level"), (now, own) => nestPart(now, own, -1))}
      {move("arrowUp", "turn-right", t("mermaid.in", "Move under the one above"), (now, own) => nestPart(now, own, 1))}
      <span className="mb-grow" />
      {block && doc.kind!.nesting === "block" && !/\{$/.test(doc.lines[part.line].trim()) || part.kind === "group" && doc.kind!.flow ? <button type="button" className="btn" data-mermaid-unwrap disabled={!canWrite}
        onClick={() => void change((now, draw) => removeFrom(now, partOf(now, at)!, true, draw))}>{t("mermaid.unwrap", "Remove, keep contents")}</button> : null}
      <button type="button" className="btn danger" data-mermaid-remove={part.kind} disabled={!canWrite}
        onClick={() => void change((now, draw) => removeFrom(now, partOf(now, at)!, false, draw))}><Icon name="trash" /> {t("mermaid.delete", "Delete")}</button>
    </div>
    {joining === part.id && joining !== null && <p className="mermaid-hint" role="status">{t("mermaid.connectHint", "Now pick the other one, in the picture or in this list.")}</p>}
  </div>;
}

/** What belongs to the diagram and not to one part: title, direction, axes. */
function Whole({ doc, change, canWrite }: Pick<Editing, "doc" | "change"> & { canWrite: boolean }) {
  const kind = doc.kind!;
  const inHead = Boolean(doc.head?.values.title);
  const head: Field[] = [...(inHead ? [{ name: "title", label: "Title", type: "text", mode: "raw", optional: true } as Field] : []), ...(doc.head && kind.head ? kind.head.fields : [])];
  return <div className="mermaid-card">
    {kind.rules.filter((rule) => rule.single && !(inHead && rule.kind === "title")).flatMap((rule) => {
      const part = doc.parts.find((item) => item.kind === rule.kind) ?? null;
      return rule.fields.map((field) => <FieldInput key={`${rule.kind}.${field.name}`} doc={doc} part={part} disabled={!canWrite}
        field={{ ...field, optional: true, label: rule.fields.length > 1 || field.type === "toggle" ? field.label : rule.name,
          options: field.type === "choice" && !field.options?.some(([value]) => value === "") ? [["", "Default"], ...field.options ?? []] : field.options }}
        value={part?.values[field.name] ?? ""} problem={(next) => problemOf(doc, part ?? doc.parts[0], rule, { ...field, optional: true }, next)} onCommit={(next) => void change((now, draw) => {
          const own = now.parts.find((item) => item.kind === rule.kind);
          const empty = text(next) === "" && rule.fields.every((other) => other === field || !text(own?.values[other.name]));
          if (own && empty) return removeFrom(now, own, false, draw);
          return own ? changeField(now, own, field.name, next, draw) : addTo(now, rule.kind, { over: { [field.name]: next } }, draw);
        }, { stay: true })} />);
    })}
    {head.map((field) => <FieldInput key={field.name} doc={doc} part={doc.head} field={field} disabled={!canWrite} value={doc.head!.values[field.name] ?? ""}
      problem={() => null} onCommit={(next) => void change((now, draw) => changeField(now, now.head!, field.name, next, draw), { stay: true })} />)}
  </div>;
}
