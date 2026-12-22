import { newId } from "./id.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import type { HomeParts } from "./phone-home";
import { usePhoneLayer } from "./phone-sheet";
import { t } from "./i18n";
import { Icon } from "./icons";
import { useDarkMode, useSettings } from "./settings";
import { QuickSwitcher, type SwitcherCommand } from "./switcher";
import { ArtifactPermissionsSettingsSection } from "./artifact-permissions-settings";
import { clearHearthRecovery, loadHearthRecovery, planDefaultRestore, saveHearthRecovery, type HearthRecovery } from "./hearth-recovery";
import { createCardWatchdog, type CardLifecycleState, type CardStopReason } from "./hearth-watchdog";
import { hasArtifactPermission, subscribeArtifactPermissions } from "./artifact-permissions";
import { HearthCardContent } from "./hearth-card";
import { HEARTH_TEMPLATES as hearthTemplates } from "./hearth-templates";
import { HearthCardActions, HearthLibrary, saveArtifactToLibrary, type HearthAddItem, type HearthAddMeta } from "./hearth-library";
import { addCardGeometry, editRect, EMPTY_HEARTH, HEARTH_ROW, movePhoneCard, phoneCards, projectCards } from "./hearth-grid";
import { placeAddedCard, removeCardFromLayout } from "./hearth-layout-flow";
import type { KnownVault, VaultHost } from "./welcome";
import type { ArtifactRecord } from "./artifact-types";
import type { HearthCard, HearthGridRect, HearthLayout, HearthSnapshot } from "./hearth-types";
import "./hearth.css";

const mark = new URL("../../../assets/brand/flamefold.svg", import.meta.url).href;
export const hearthSymbol = new URL("../../../assets/brand/flamefold-symbolic.svg", import.meta.url).href;
export const hearthLabel = t("workspace.hearth", "Hearth");
// Stable style objects, re-rendering Hearth (theme, card state, refresh) must
// not recreate or restart the ambient CSS animations. Same deterministic
// spread and negative-delay trick as Quick access snowfall, but rising.
const EMBERS: CSSProperties[] = Array.from({ length: 10 }, (_, index) => ({
  left: `${(index * 37.13) % 100}%`,
  "--ember-delay": `-${(((index * 13) % 100) / 100) * (9 + (index % 6))}s`,
  "--ember-duration": `${9 + (index % 6)}s`,
  "--ember-drift": `${(index % 2 ? 1 : -1) * (6 + (index * 5) % 12)}px`,
  "--ember-opacity": 0.3 + (index % 7) * 0.035,
  "--ember-size": `${3 + (index * 7) % 3}px`,
  "--ember-static-y": `${10 + ((index * 17) % 80)}%`,
} as CSSProperties));
const label = {
  add: t("hearth.add", "Add artifact"), settings: t("hearth.settings", "Hearth settings"),
  edit: t("hearth.edit", "Edit layout"), scroll: t("hearth.scroll", "Scrollable dashboard"),
  ambient: t("hearth.ambient", "Ambient effects"), restore: t("hearth.restore", "Restore default layout"),
};
const STARTERS = ["tasks", "notes", "quick-capture", "daily-note"];
const SIZE_LIMIT = 2 * 1024 * 1024;
const uiError = () => t("hearth.writeFailed", "Hearth could not save the change. Reload and try again.");

export type HearthSession = { layout?: HearthLayout; cards: Map<string, string> };

type Props = {
  /** On the phone: the tiles and menu every home page carries; its search field is the shell's. */
  phoneParts?: HomeParts;
  host: NoteHost; vaultKey: string; vaultSwitcher?: VaultHost; canWrite: boolean; phone?: boolean; refresh: number;
  recent: string[]; frequent: string[]; selectedNotePath?: string; commands: SwitcherCommand[]; session: HearthSession; defaultSession?: boolean;
  /** The configured quick-switcher shortcut, read where the editor reads it. */
  shortcutLabel?: string;
  /** Opens the existing Deep search with the typed query. */
  onDeepSearch?: (query: string) => void;
  openNote(path: string): void; openTasks(): void; onVaultChanged(): void;
};

function defaults(): { layout: HearthLayout; sources: Map<string, string> } {
  const sources = new Map<string, string>();
  let layout = EMPTY_HEARTH;
  for (const id of STARTERS) {
    const template = hearthTemplates.find((entry) => entry.id === id);
    if (!template) continue;
    const card = addCardGeometry(layout, { id: newId(), title: template.title, template: id });
    layout = { ...layout, cards: [...layout.cards, card] };
    sources.set(card.id, template.source);
  }
  return { layout, sources };
}

function trustedCandidates(vaultKey: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(`frostflake.hearth.templates.${vaultKey}`) ?? "[]");
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string").slice(-200) : [];
  } catch { return []; }
}

function rememberCandidates(vaultKey: string, ids: string[]) {
  try {
    const trust = [...new Set([...trustedCandidates(vaultKey), ...ids])].slice(-200);
    localStorage.setItem(`frostflake.hearth.templates.${vaultKey}`, JSON.stringify(trust));
  } catch { /* Trust remains session-only if settings storage is unavailable. */ }
}

function removeCandidate(vaultKey: string, id: string) {
  try { localStorage.setItem(`frostflake.hearth.templates.${vaultKey}`, JSON.stringify(trustedCandidates(vaultKey).filter((entry) => entry !== id))); }
  catch { /* The in-memory eligibility has already been consumed. */ }
}

function validNotePath(path: string): boolean {
  return /\.md$/i.test(path) && !path.includes("\\") && !path.split("/").some((part) => !part || part.startsWith("."));
}

function exportName(title: string): string {
  const name = title.replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/^[ _-]+/, "");
  return `${[...name].slice(0, 76).join("") || "artifact"}.artifact.html`;
}

function download(title: string, source: string) {
  const file = new Blob([source], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = exportName(title);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function restoreCardState(source: string, records?: ArtifactRecord[]): string {
  if (!records?.length) return source;
  const lines = records.map((record) => JSON.stringify(record).replaceAll("<", "\\u003c")).join("\n");
  const emptyMarker = /(<script\b[^>]*\bdata-frostflake-state\s*=\s*["']ndjson["'][^>]*>)\s*(<\/script\s*>)/i;
  return emptyMarker.test(source) ? source.replace(emptyMarker, (_marker, open, close) => `${open}\n${lines}\n${close}`)
    : `${source}\n<script type="application/json" data-frostflake-state="ndjson">\n${lines}\n</script>\n`;
}

function artifactFence(title: string, source: string, profile?: string): string {
  let width = 3;
  for (const run of source.matchAll(/`{3,}/g)) width = Math.max(width, run[0].length + 1);
  const marker = "`".repeat(width);
  const safeTitle = title.replace(/["\\\r\n]/g, " ");
  return `\n\n${marker}artifact html title="${safeTitle}"${profile === "preact-htm" ? " profile=preact-htm" : ""}\n${source}${source.endsWith("\n") ? "" : "\n"}${marker}\n`;
}

export function Hearth(props: Props) {
  const { host, vaultKey, canWrite, phone = false, refresh, recent, commands, session } = props;
  const { settings, update } = useSettings();
  const dark = useDarkMode();
  const candidates = useRef(new Set(trustedCandidates(vaultKey)));
  const [snapshot, setSnapshot] = useState<HearthSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [editing, setEditing] = useState(false);
  const [library, setLibrary] = useState(false);
  const [permissions, setPermissions] = useState(false);
  const [undo, setUndo] = useState<{ previous: HearthSnapshot; appliedRevision: string | null } | null>(null);
  const [configure, setConfigure] = useState<{ card: HearthCard; path: string } | null>(null);
  const [targetCopy, setTargetCopy] = useState<{ card: HearthCard; target: string; vaults: KnownVault[] } | null>(null);
  const [copy, setCopy] = useState<{ path: string; title: string; source: string; profile?: string } | null>(null);
  const [restorePreview, setRestorePreview] = useState<{
    previous: HearthSnapshot; sources: Map<string, string>; next: ReturnType<typeof defaults>;
  } | null>(null);
  const [recoveryTick, setRecoveryTick] = useState(0);
  // Reload on every tick: confirmRestore/bringBackRecovery bump the tick
  // after writing localStorage, and the initializer alone would keep the
  // mount-time snapshot (so Bring back never appears in the same session).
  const recovery = useMemo(() => loadHearthRecovery(vaultKey), [vaultKey, recoveryTick]);
  const [cardStates, setCardStates] = useState<Map<string, CardLifecycleState>>(new Map());
  const [cardStopReasons, setCardStopReasons] = useState<Map<string, CardStopReason>>(new Map());
  const watchdog = useRef(createCardWatchdog({
    onStop: (id, reason) => {
      setCardStates((previous) => new Map(previous).set(id, "stopped"));
      setCardStopReasons((previous) => new Map(previous).set(id, reason));
    },
  }));
  const [box, setBox] = useState({ width: 900, height: 440 });
  const [retry, setRetry] = useState(0);
  const [drag, setDrag] = useState<{ id: string; rect?: HearthGridRect } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const settingsMenu = useRef<HTMLDetailsElement>(null);
  const [options, setOptions] = useState(false);
  usePhoneLayer(phone && options, () => { if (settingsMenu.current) settingsMenu.current.open = false; });
  const permissionDialog = useRef<HTMLDialogElement>(null);
  const configureDialog = useRef<HTMLDialogElement>(null);
  const targetDialog = useRef<HTMLDialogElement>(null);
  const copyDialog = useRef<HTMLDialogElement>(null);
  const restoreDialog = useRef<HTMLDialogElement>(null);
  const layout = snapshot?.layout ?? EMPTY_HEARTH;
  const persistent = Boolean(canWrite && host.hearthRead && host.hearthWrite && host.hearthCardWrite);
  const medium = box.width < 720;
  const columns = medium ? 8 : 12;
  const positions = projectCards(layout.cards, medium);
  const requiredRows = Math.max(0, ...[...positions.values()].map(({y,h}) => y + h));
  const availableRows = Math.floor((box.height + 8) / (HEARTH_ROW + 8));
  const fixedOverflow = !phone && !layout.scrollable && requiredRows > availableRows;
  const rowLimit = !phone && !layout.scrollable ? Math.max(requiredRows, availableRows) : undefined;

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setBox({ width: node.clientWidth, height: node.clientHeight }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    const read = host.hearthRead?.() ?? Promise.resolve(null);
    void read.then((stored) => {
      if (!live || pending.current) return;
      if (!persistent && session.layout) setSnapshot({ layout: session.layout, revision: null });
      else if (stored) setSnapshot(stored);
      else if (!persistent && props.defaultSession) {
        const initial = defaults();
        session.layout = initial.layout;
        for (const [id, source] of initial.sources) { session.cards.set(id, source); candidates.current.add(id); }
        setSnapshot({ layout: initial.layout, revision: null });
      } else setSnapshot({ layout: EMPTY_HEARTH, revision: null });
      setLoaded(true);
    }, (failure) => {
      if (!live) return;
      setError(errorMessage(failure) || t("hearth.readFailed", "Hearth could not load."));
      setLoaded(true);
    });
    return () => { live = false; };
  }, [host, persistent, props.defaultSession, refresh, retry, session]);

  useEffect(() => {
    const dismiss = (event: globalThis.PointerEvent) => {
      if (settingsMenu.current?.open && !settingsMenu.current.contains(event.target as Node)) settingsMenu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  useEffect(() => {
    if (permissions && !permissionDialog.current?.open) permissionDialog.current?.showModal();
  }, [permissions]);
  useEffect(() => {
    if (copy && !copyDialog.current?.open) copyDialog.current?.showModal();
  }, [copy]);
  useEffect(() => {
    if (targetCopy && !targetDialog.current?.open) targetDialog.current?.showModal();
  }, [targetCopy]);
  useEffect(() => {
    if (configure && !configureDialog.current?.open) configureDialog.current?.showModal();
  }, [configure]);
  useEffect(() => {
    if (restorePreview && !restoreDialog.current?.open) restoreDialog.current?.showModal();
  }, [restorePreview]);

  // Leaving Hearth stops every card worker; unmount is the leave path the
  // editor gives us (Quick access and other tabs unmount this shell).
  useEffect(() => {
    const wd = watchdog.current;
    return () => {
      wd.teardownAll();
      wd.dispose();
    };
  }, []);

  // Permission changes revoke running cards at once: the bridge guard
  // already rechecks every request, and the watchdog mirrors the stop only
  // for cards whose run grant actually disappeared (a grant elsewhere,
  // e.g. a template autorun, must not stop healthy cards).
  const grantedRuns = useRef(new Set<string>());
  useEffect(() => {
    for (const card of layout.cards) {
      if (hasArtifactPermission(vaultKey, `hearth:${card.id}`, "run")) grantedRuns.current.add(card.id);
    }
  }, [layout.cards, vaultKey]);
  useEffect(() => subscribeArtifactPermissions(() => {
    for (const card of layout.cards) {
      const instance = `hearth:${card.id}`;
      const granted = hasArtifactPermission(vaultKey, instance, "run");
      const was = grantedRuns.current.has(card.id);
      if (was && !granted) watchdog.current.revoke(card.id);
      else if (!was && granted) grantedRuns.current.add(card.id);
      else if (!granted) grantedRuns.current.delete(card.id);
    }
  }), [layout.cards, vaultKey]);

  async function save(next: HearthLayout, cardSources = new Map<string, string>(), undoing = false) {
    if (!snapshot || pending.current) throw new Error(t("hearth.busy", "Wait for the current Hearth change to finish."));
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      let saved: HearthSnapshot;
      if (persistent) {
        for (const [id, source] of cardSources) await host.hearthCardWrite!(id, source, null);
        saved = await host.hearthWrite!(next, snapshot.revision);
      } else {
        for (const [id, source] of cardSources) session.cards.set(id, source);
        session.layout = next;
        saved = { layout: next, revision: null };
      }
      setSnapshot(saved);
      setUndo(undoing ? null : { previous: snapshot, appliedRevision: saved.revision });
    } catch (failure) {
      setError(errorMessage(failure) || uiError());
      throw failure;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function updateLayout(next: HearthLayout | null) {
    if (next === layout) return;
    if (!next) {
      setError(t("hearth.noRoom", "There is no room there. Rearrange the cards or enable Scrollable dashboard."));
      return;
    }
    void save(next).catch(() => {});
  }

  async function add(definition: HearthAddItem, meta: HearthAddMeta) {
    const placed = placeAddedCard(layout, { id: newId(), title: definition.title,
      template: meta.source === "template" ? definition.id : undefined }, medium, availableRows);
    if (!placed) throw new Error(t("hearth.full", "This dashboard is full. Enable Scrollable dashboard or rearrange the cards."));
    const card = placed.card;
    if (definition.profile) card.profile = definition.profile;
    if (card.template) {
      candidates.current.add(card.id);
      if (persistent) rememberCandidates(vaultKey, [card.id]);
    }
    try {
      const source = restoreCardState(definition.source, meta.restoreState);
      await save(placed.layout, new Map([[card.id, source]]));
      if (placed.scrollableEnabled) setStatus(t("hearth.scrollEnabledForAdd", "Scrollable dashboard enabled so every card stays reachable."));
      if (persistent && meta.source === "import") saveArtifactToLibrary(vaultKey, {
        id: card.id, title: definition.title, description: definition.description, source: definition.source, profile: definition.profile,
      });
    } catch (failure) {
      candidates.current.delete(card.id);
      if (persistent && card.template) removeCandidate(vaultKey, card.id);
      throw failure;
    }
    setLibrary(false);
  }

  async function removeCard(card: HearthCard, source?: string) {
    try {
      await save(removeCardFromLayout(layout, card.id));
      if (persistent && source && !card.template) saveArtifactToLibrary(vaultKey, {
        id: card.id, title: card.title, description: "", source, profile: card.profile === "preact-htm" ? card.profile : undefined,
      });
    } catch { /* The failed layout write already surfaced its error. */ }
  }

  function toggleSettings(action: () => void) {
    if (settingsMenu.current) settingsMenu.current.open = false;
    action();
  }

  function rectChange(event: KeyboardEvent<HTMLButtonElement>, card: HearthCard, rect: HearthGridRect, resize: boolean) {
    const offset: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = offset[event.key];
    if (!delta) return;
    event.preventDefault();
    updateLayout(editRect(layout, card.id, medium, rect, ...delta, resize, rowLimit));
  }

  function grip(card: HearthCard, rect: HearthGridRect, resize: boolean) {
    const moveLabel = resize ? t("hearth.resize", "Resize {title}", { title: card.title }) : t("hearth.move", "Move {title}", { title: card.title });
    const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
      if (!event.isPrimary || event.button !== 0 || busy) return;
      const target = event.currentTarget;
      target.setPointerCapture(event.pointerId);
      const { clientX, clientY } = event;
      let next: HearthLayout | null = layout;
      const pointerId = event.pointerId;
      const release = () => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", done);
        target.removeEventListener("lostpointercapture", cancel);
        window.removeEventListener("keydown", escape);
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
        setDrag(null);
      };
      const move = (pointer: globalThis.PointerEvent) => {
        const x = Math.round((pointer.clientX - clientX) / ((box.width + 8) / columns));
        const y = Math.round((pointer.clientY - clientY) / (HEARTH_ROW + 8));
        next = editRect(layout, card.id, medium, rect, x, y, resize, rowLimit);
        const cardNext = next?.cards.find((item) => item.id === card.id);
        setDrag({ id: card.id, rect: cardNext && (medium ? cardNext.grid.medium : cardNext.grid.wide) });
      };
      const done = () => { release(); updateLayout(next); };
      const cancel = () => release();
      const escape = (key: globalThis.KeyboardEvent) => { if (key.key === "Escape") { key.stopPropagation(); release(); } };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", done);
      target.addEventListener("lostpointercapture", cancel);
      window.addEventListener("keydown", escape);
    };
    return <button type="button" className={`hearth-grip ${resize ? "resize" : "move"}`} aria-label={moveLabel} title={moveLabel}
      aria-description={t("hearth.arrowHelp", "Use the arrow keys to adjust the card.")} disabled={busy} onPointerDown={onPointerDown} onKeyDown={(event) => rectChange(event, card, rect, resize)}>
      <Icon name={resize ? "square" : "dots"} />
    </button>;
  }

  async function readCardSources(): Promise<Map<string, string>> {
    const sources = new Map<string, string>();
    for (const card of layout.cards) {
      const memory = session.cards.get(card.id);
      if (memory !== undefined) { sources.set(card.id, memory); continue; }
      if (host.hearthCardRead) {
        try { sources.set(card.id, (await host.hearthCardRead(card.id)).source); } catch { /* The vault file stays as the recovery copy. */ }
      }
    }
    return sources;
  }

  async function previewRestore() {
    if (!snapshot) return;
    setError("");
    const next = defaults();
    const sources = await readCardSources();
    setRestorePreview({ previous: snapshot, sources, next });
  }

  function confirmRestore() {
    if (!restorePreview || busy) return;
    const { previous, sources, next } = restorePreview;
    const ids = next.layout.cards.map((card) => card.id);
    for (const id of ids) candidates.current.add(id);
    if (persistent) rememberCandidates(vaultKey, ids);
    const parked = saveHearthRecovery(vaultKey, previous.layout, sources, Date.now());
    setRecoveryTick((tick) => tick + 1);
    void save({ ...previous.layout, cards: next.layout.cards, scrollable: false }, next.sources).catch(() => {
      for (const id of ids) {
        candidates.current.delete(id);
        if (persistent) removeCandidate(vaultKey, id);
      }
    }).then(() => {
      restoreDialog.current?.close();
      setRestorePreview(null);
      setStatus(parked
        ? t("hearth.restoredWithRecovery", "Default layout restored. Your previous cards are kept under {id} and can be brought back from Edit layout.", { id: parked.id })
        : t("hearth.restored", "Default layout restored."));
    });
  }

  async function bringBackRecovery() {
    if (!snapshot || busy) return;
    const parked = loadHearthRecovery(vaultKey);
    if (!parked) return;
    const kept = new Map(layout.cards.map((card) => [card.id, card]));
    // The restored defaults carry new ids. A parked starter card takes back
    // the place of the default made from the same template (its own id,
    // geometry and file return; the default's file stays in the vault), so
    // bring-back returns exactly the previous dashboard plus any new cards.
    let cards = [...layout.cards];
    const sources = new Map<string, string>();
    for (const entry of parked.cards) {
      if (kept.has(entry.card.id)) continue;
      const twin = entry.card.template
        ? cards.findIndex((card) => card.template === entry.card.template && !parked.cards.some((other) => other.card.id === card.id))
        : -1;
      if (twin >= 0) {
        cards = cards.filter((_, index) => index !== twin);
      }
      cards.push(entry.card);
      sources.set(entry.card.id, entry.source);
    }
    if (!sources.size) {
      setStatus(t("hearth.recoveryEmpty", "Those cards are already on this dashboard."));
      return;
    }
    // save() writes every source in `sources` itself (hearthCardWrite with
    // expectedRevision null = must-not-exist), so do not pre-write them here:
    // a pre-write would make save()'s write fail as a conflict and the
    // layout would never be saved. Session copies keep the cards usable
    // until the save lands.
    for (const [id, source] of sources) session.cards.set(id, source);
    // Restore default layout never deletes card files, so a parked card's
    // file is usually still in the vault: write only the ones that are gone
    // (save() writes must-not-exist and would refuse an existing file).
    const missing = new Map<string, string>();
    for (const [id, source] of sources) {
      if (persistent && host.hearthCardRead) {
        try { await host.hearthCardRead(id); continue; } catch { /* gone: write it back */ }
      }
      missing.set(id, source);
    }
    void save({ ...layout, cards, scrollable: Boolean(layout.scrollable ?? parked.scrollable) }, missing).then(() => {
      // Only a successful layout write means the cards are back. A failed
      // write leaves the parked snapshot as the user's way back.
      clearHearthRecovery(vaultKey, parked.id);
      setRecoveryTick((tick: number) => tick + 1);
      setStatus(t("hearth.recoveryRestored", "Your previous cards were brought back."));
    }, () => { /* save() already surfaced the error; keep the snapshot. */ });
  }

  async function configureNote() {
    if (!configure) return;
    const path = configure.path.trim();
    setError("");
    try {
      if (path && (!validNotePath(path) || !(await host.listPaths()).includes(path))) {
        throw new Error(t("hearth.configureMissing", "Choose a Markdown note in this vault."));
      }
      await save({ ...layout, cards: layout.cards.map((card) => card.id === configure.card.id
        ? { ...card, notePath: path || undefined } : card) });
      configureDialog.current?.close();
      setConfigure(null);
    } catch (failure) { setError(errorMessage(failure) || uiError()); }
  }

  async function pickVault(card: HearthCard) {
    try {
      const vaults = (await props.vaultSwitcher?.listVaults() ?? []).filter((entry) => entry.kind === "app" && entry.writable && entry.id !== vaultKey);
      if (!vaults.length) throw new Error(t("hearth.noCopyVault", "There is no other writable Frostflake vault on this device."));
      setError("");
      setTargetCopy({ card, target: vaults[0].id, vaults });
    } catch (failure) { setError(errorMessage(failure) || uiError()); }
  }

  async function copyToVault() {
    if (!targetCopy || !props.vaultSwitcher?.copyHearthArtifact || busy) return;
    setBusy(true);
    try {
      await props.vaultSwitcher.copyHearthArtifact(targetCopy.card.id, targetCopy.target, exportName(targetCopy.card.title));
      targetDialog.current?.close();
      setTargetCopy(null);
      setError("");
      setStatus(t("hearth.copiedToVault", "Artifact copied to the selected vault."));
    } catch (failure) { setError(errorMessage(failure) || uiError()); }
    finally { setBusy(false); }
  }

  async function copyToNote() {
    if (!copy || !persistent) return;
    const path = copy.path.trim();
    if (!validNotePath(path)) {
      setError(t("hearth.copyPath", "Enter the path of a note in this vault."));
      return;
    }
    try {
      const note = await host.readNote(path);
      const end = new TextEncoder().encode(note.source).length;
      await host.editNote({ path, revision: note.revision, patches: [{ startByte: end, endByte: end, replacement: artifactFence(copy.title, copy.source, copy.profile) }] });
      copyDialog.current?.close();
      setCopy(null);
      props.onVaultChanged();
    } catch (failure) {
      setError(errorMessage(failure) || uiError());
    }
  }

  const onLifecycle = useCallback((id: string, event: "show" | "hide" | "heartbeat" | "restart") => {
    const wd = watchdog.current;
    if (event === "show") { const state = wd.setVisible(id, true); setCardStates((previous) => new Map(previous).set(id, state)); }
    else if (event === "hide") { const state = wd.setVisible(id, false); setCardStates((previous) => new Map(previous).set(id, state)); }
    else if (event === "heartbeat") wd.heartbeat(id);
    else if (event === "restart") { wd.restart(id); setCardStates((previous) => new Map(previous).set(id, "running")); setCardStopReasons((previous) => { const next = new Map(previous); next.delete(id); return next; }); }
  }, []);
  const cards = phone ? phoneCards(layout.cards) : layout.cards;
  return <section className="hearth" data-dark={dark} data-glacier={settings.theme === "default"}
    data-phone={phone} data-empty={loaded && !layout.cards.length} data-ambient={settings.hearthAmbient}
    aria-label={hearthLabel}>
    <div className="hearth-light" aria-hidden="true">{EMBERS.map((style, index) => <i key={index} style={style} />)}</div>
    <header className="hearth-header">
      <div className="hearth-brand"><img src={mark} alt="" /><h1>{hearthLabel}</h1></div>
      {!phone && <QuickSwitcher anchored host={host} recent={recent} commands={commands} onOpen={props.openNote} refresh={refresh}
        shortcutLabel={props.shortcutLabel} onDeepSearch={props.onDeepSearch} />}
      <div className="hearth-toolbar">
        {editing && <button className="hearth-text-button" onClick={() => setEditing(false)}>{t("hearth.done", "Done")}</button>}
        <details ref={settingsMenu} className="hearth-settings" onToggle={(event) => setOptions(event.currentTarget.open)} onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }} onKeyDown={(event) => {
          if (event.key === "Escape" && event.currentTarget.open) {
            event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
          <summary className="hearth-icon" aria-label={label.settings} title={label.settings}><Icon name="gear" /></summary>
          <div className="hearth-options">
            <button type="button" onClick={() => toggleSettings(() => setLibrary(true))}><Icon name="plus" />{label.add}</button>
            <button type="button" onClick={() => toggleSettings(() => setEditing(true))}><Icon name="table" />{label.edit}</button>
            {!phone && <button type="button" aria-pressed={Boolean(layout.scrollable)} disabled={busy || !snapshot}
              onClick={() => toggleSettings(() => updateLayout({ ...layout, scrollable: !layout.scrollable }))}>
              <Icon name="list" />{label.scroll}<span>{layout.scrollable ? t("hearth.on", "On") : t("hearth.off", "Off")}</span>
            </button>}
            <button type="button" aria-pressed={settings.hearthAmbient}
              onClick={() => toggleSettings(() => update({ hearthAmbient: !settings.hearthAmbient }))}><Icon name="spark" />{label.ambient}
              <span>{settings.hearthAmbient ? t("hearth.on", "On") : t("hearth.off", "Off")}</span></button>
            <button type="button" disabled={busy || !snapshot} onClick={() => toggleSettings(() => void previewRestore())}><Icon name="refresh" />{label.restore}</button>
            {editing && recovery && <button type="button" disabled={busy || !snapshot} onClick={() => toggleSettings(() => void bringBackRecovery())}>
              <Icon name="refresh" />{t("hearth.bringBack", "Bring back previous cards ({id})", { id: recovery.id })}</button>}
          </div>
        </details>
        {props.phoneParts?.menu}
      </div>
    </header>
    <div className="hearth-notices">
      {!persistent && loaded && <p role="status">{t("hearth.readOnly", "Read-only vault. Hearth changes are kept for this session.")}</p>}
      {fixedOverflow && editing && <p role="status">{t("hearth.scrollNotice", "Scroll to reach the other cards, or rearrange the dashboard.")}</p>}
      {editing && recovery && <p role="status">{t("hearth.recoveryKept", "Previous cards are kept under {id} ({count} cards). Open Edit layout to bring them back.", { id: recovery.id, count: recovery.cards.length })} <button type="button" disabled={busy || !snapshot} onClick={() => void bringBackRecovery()}>{t("hearth.bringBack", "Bring back previous cards ({id})", { id: recovery.id })}</button></p>}
      {status && <p role="status">{status}</p>}
      {!loaded && <p role="status">{t("hearth.loading", "Loading Hearth…")}</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => { setError(""); setUndo(null); setRetry(retry + 1); }}>
        {t("hearth.reload", "Reload")}</button></p>}
      {undo && <p role="status">{t("hearth.updated", "Hearth updated.")} <button type="button" disabled={busy}
        onClick={() => {
          if (snapshot?.revision !== undo.appliedRevision) {
            setError(t("hearth.undoStale", "Hearth changed elsewhere. This layout change can no longer be undone safely."));
            setUndo(null);
          } else void save(undo.previous.layout, undefined, true).catch(() => {});
        }}>{t("common.undo", "Undo")}</button></p>}
    </div>
    <div className="hearth-scroll" ref={viewport} data-editing={editing}>
      {props.phoneParts?.tiles}
      <div className="hearth-grid" style={{ "--hearth-columns": phone ? 1 : columns,
        "--hearth-row": `${HEARTH_ROW}px` } as CSSProperties}>
        {cards.map((card, index) => {
          const rect = drag?.id === card.id && drag.rect ? drag.rect : positions.get(card.id)!;
          return <HearthItem key={card.id} card={card} host={host} session={session}
            style={phone ? undefined : { gridColumn: `${rect.x + 1} / span ${rect.w}`, gridRow: `${rect.y + 1} / span ${rect.h}` }}
            props={props} persistent={persistent} onError={setError} templateCandidate={candidates.current.has(card.id)} onTemplateAutorun={() => {
              candidates.current.delete(card.id);
              if (persistent) removeCandidate(vaultKey, card.id);
            }}
            onPermissions={() => setPermissions(true)}
            onConfigure={card.template === "selected-note" ? () => { setError(""); setConfigure({ card, path: typeof card.notePath === "string" ? card.notePath : "" }); } : undefined}
            onRemove={(source) => removeCard(card, source)}
            onCopyToVault={persistent && props.vaultSwitcher?.copyHearthArtifact ? () => pickVault(card) : undefined}
            onCopy={(source) => setCopy({ path: "", title: card.title, source, profile: typeof card.profile === "string" ? card.profile : undefined })} editing={editing}
            lifecycle={cardStates.get(card.id) ?? "running"} stopReason={cardStopReasons.get(card.id)}
            onLifecycle={onLifecycle}
            controls={!editing ? null : phone ? <div className="hearth-phone-order">
              <button type="button" disabled={!index || busy} aria-label={t("hearth.earlier", "Move {title} earlier", { title: card.title })}
                onClick={() => updateLayout(movePhoneCard(layout, card.id, -1))}><Icon name="arrowUp" /></button>
              <button type="button" disabled={index === cards.length - 1 || busy} aria-label={t("hearth.later", "Move {title} later", { title: card.title })}
                onClick={() => updateLayout(movePhoneCard(layout, card.id, 1))}><Icon className="hearth-down" name="arrowUp" /></button>
            </div> : <>{grip(card, rect, false)}{grip(card, rect, true)}</>} />;
        })}
      </div>
      {editing && <button type="button" className="hearth-add" onClick={() => setLibrary(true)}><Icon name="plus" />{label.add}</button>}
    </div>
    <HearthLibrary open={library} onClose={() => setLibrary(false)} vaultKey={vaultKey} templates={hearthTemplates} onAdd={add} />
    {permissions && <dialog ref={permissionDialog} className="hearth-dialog" onClose={() => setPermissions(false)} aria-label={t("hearth.permissions", "Artifact permissions")}>
      <ArtifactPermissionsSettingsSection vaultKey={vaultKey} host={host} canWrite={props.canWrite} />
      <button type="button" onClick={() => permissionDialog.current?.close()}>{t("common.close", "Close")}</button>
    </dialog>}
    {restorePreview && <dialog ref={restoreDialog} className="hearth-dialog" onClose={() => setRestorePreview(null)} aria-label={t("hearth.restorePreview", "Restore default layout")}>
      <h2>{t("hearth.restorePreview", "Restore default layout")}</h2>
      {(() => {
        const plan = planDefaultRestore(restorePreview.previous.layout, restorePreview.next.layout, restorePreview.sources);
        return <>
          <p>{t("hearth.restorePreviewText", "The default cards will replace the current dashboard. Nothing you made is deleted: the cards below stay in your vault and are kept under a recovery id you can bring back.")}</p>
          {plan.removed.length > 0 && <><h3>{t("hearth.restoreRemoved", "Will be replaced")}</h3><ul>
            {plan.removed.map((entry) => <li key={entry.id}>{entry.title} — {entry.recoverable
              ? t("hearth.restoreKept", "kept recoverable")
              : t("hearth.restoreFileKept", "file stays in the vault")}</li>)}
          </ul></>}
          {plan.added.length > 0 && <><h3>{t("hearth.restoreAdded", "Will be added")}</h3><ul>
            {plan.added.map((entry) => <li key={entry.id}>{entry.title}</li>)}
          </ul></>}
        </>;
      })()}
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={busy} onClick={confirmRestore}>{t("hearth.restoreApply", "Restore default layout")}</button>
      <button type="button" onClick={() => restoreDialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
    </dialog>}
    {configure && <dialog ref={configureDialog} className="hearth-dialog" onClose={() => setConfigure(null)} aria-label={t("hearth.configure", "Configure") }>
      <form onSubmit={(event) => { event.preventDefault(); void configureNote(); }}>
        <label>{t("hearth.notePath", "Note path")}<input autoFocus value={configure.path}
          onChange={(event) => setConfigure({ ...configure, path: event.currentTarget.value })} /></label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{t("common.save", "Save")}</button>
        <button type="button" onClick={() => configureDialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
      </form>
    </dialog>}
    {targetCopy && <dialog ref={targetDialog} className="hearth-dialog" onClose={() => setTargetCopy(null)} aria-label={t("hearth.copyVault", "Copy to another vault")}>
      <form onSubmit={(event) => { event.preventDefault(); void copyToVault(); }}>
        <label>{t("hearth.destination", "Destination vault")}<select autoFocus value={targetCopy.target}
          onChange={(event) => setTargetCopy({ ...targetCopy, target: event.currentTarget.value })}>
          {targetCopy.vaults.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select></label>
        <p>{t("hearth.copyFileName", "The copy will be saved as {file} without permission grants.", { file: exportName(targetCopy.card.title) })}</p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{t("hearth.copyVaultApply", "Copy artifact")}</button>
        <button type="button" onClick={() => targetDialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
      </form>
    </dialog>}
    {copy && <dialog ref={copyDialog} className="hearth-dialog" onClose={() => setCopy(null)} aria-label={t("hearth.copyNote", "Copy to note")}>
      <form onSubmit={(event) => { event.preventDefault(); void copyToNote(); }}>
        <label>{t("hearth.notePath", "Note path")}<input autoFocus required value={copy.path}
          onChange={(event) => setCopy({ ...copy, path: event.currentTarget.value })} /></label>
        {error && <p role="alert">{error}</p>}
        <button type="submit">{t("hearth.insertArtifact", "Insert artifact at end")}</button>
        <button type="button" onClick={() => copyDialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
      </form>
    </dialog>}
  </section>;
}

function HearthItem({ card, host, session, props, style, persistent, onPermissions, onRemove, onCopy, onError, editing, controls, templateCandidate, onConfigure, onCopyToVault, onTemplateAutorun, lifecycle, stopReason, onLifecycle }: {
  card: HearthCard; host: NoteHost; session: HearthSession; props: Props; style?: CSSProperties; persistent: boolean;
  onPermissions(): void; onRemove(source?: string): void | Promise<void>; onCopy(source: string): void; onError(reason: string): void;
  editing: boolean; controls: ReactNode; templateCandidate: boolean; onTemplateAutorun(): void; onConfigure?: () => void; onCopyToVault?: () => void | Promise<void>;
  lifecycle: CardLifecycleState; stopReason?: CardStopReason;
  onLifecycle(id: string, event: "show" | "hide" | "heartbeat" | "restart"): void;
}) {
  const article = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [source, setSource] = useState<Snapshot | null>(null);
  const [sourceVersion, setSourceVersion] = useState(0);
  const [problem, setProblem] = useState("");
  const memory = session.cards.get(card.id);
  useEffect(() => {
    const node = article.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
      onLifecycle(card.id, entry.isIntersecting ? "show" : "hide");
    }, { rootMargin: "100px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [card.id, onLifecycle]);
  useEffect(() => {
    if (memory !== undefined || !host.hearthCardRead) return;
    let mounted = true;
    void host.hearthCardRead(card.id).then((value) => { if (mounted) { setSource(value); setProblem(""); } },
      (failure) => { if (mounted) setProblem(errorMessage(failure) || t("hearth.missing", "This card’s artifact is unavailable.")); });
    return () => { mounted = false; };
  }, [host, card.id, memory, props.refresh]);
  const availableSource = memory ?? source?.source;
  async function latestSource(): Promise<string> {
    if (memory !== undefined) return memory;
    return (await host.hearthCardRead!(card.id)).source;
  }
  function useLatest(action: (current: string) => void) {
    void latestSource().then(action, (failure) => onError(errorMessage(failure) || uiError()));
  }
  return <article ref={article} className="hearth-card" style={style} aria-label={card.title}>
    <header className="hearth-card-head"><h2>{card.title}</h2>
      {availableSource !== undefined && <HearthCardActions vaultKey={props.vaultKey} artifactId={card.id} title={card.title} source={availableSource}
        profile={card.profile === "preact-htm" ? card.profile : undefined} revision={source?.revision} getSource={latestSource}
        onEditSave={async (next, openingRevision) => {
          if (new TextEncoder().encode(next).length > SIZE_LIMIT) throw new Error(t("hearth.tooLarge", "The artifact exceeds 2 MB."));
          if (persistent && openingRevision) setSource(await host.hearthCardWrite!(card.id, next, openingRevision));
          else if (persistent) throw new Error(uiError());
          else session.cards.set(card.id, next);
          setSourceVersion((version) => version + 1);
        }}
        onExport={() => useLatest((current) => download(card.title, current))}
        onCopyToNote={persistent ? () => useLatest(onCopy) : undefined}
        onPermissions={onPermissions} onCopyToVault={onCopyToVault} onConfigure={onConfigure} onRemove={() => { void latestSource().then(onRemove, () => onRemove()); }} />}
      {problem && editing && <button type="button" onClick={() => { void onRemove(); }}>{t("hearth.remove", "Remove")}</button>}
    </header>
    {controls}
    {problem && <p className="hearth-card-status" role="alert">{problem}</p>}
    {lifecycle === "stopped" && <p className="hearth-card-status" role="alert">
      {stopReason === "revoked"
        ? t("hearth.cardRevoked", "Stopped: this card's permission was revoked.")
        : stopReason === "watchdog"
          ? t("hearth.cardWatchdog", "Stopped: this card stopped responding.")
          : t("hearth.cardStopped", "Stopped.")}
      {stopReason === "revoked" && <button type="button" onClick={() => onLifecycle(card.id, "restart")}>{t("hearth.cardRestart", "Run again")}</button>}
    </p>}
    {availableSource !== undefined && <div className="hearth-card-body" inert={editing || undefined}>
      <HearthCardContent key={sourceVersion} host={host} card={card} source={memory} visible={visible && lifecycle !== "stopped"} onOpenNote={props.openNote}
        frequentNotes={props.frequent} selectedNotePath={typeof card.notePath === "string" ? card.notePath : props.selectedNotePath} onOpenTasks={props.openTasks}
        onVaultChanged={props.onVaultChanged} allowTemplateAutorun={templateCandidate} onTemplateAutorun={onTemplateAutorun}
        ephemeralPermissions={!persistent}
        onHeartbeat={() => onLifecycle(card.id, "heartbeat")}
        onWatchdogTick={() => onLifecycle(card.id, "heartbeat")} />
    </div>}
  </article>;
}