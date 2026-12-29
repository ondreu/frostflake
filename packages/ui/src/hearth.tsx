import { newId } from "./id.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import type { HomeParts } from "./phone-home";
import { usePhoneLayer } from "./phone-sheet";
import { useGlideList } from "./use-glide-list";
import { t } from "./i18n";
import { Icon } from "./icons";
import { themeFor, useDarkMode, useSettings } from "./settings";
import type { Anchor } from "./preview";
import { QuickSwitcher, type SwitcherCommand } from "./switcher";
import { ArtifactPermissionsSettingsSection } from "./artifact-permissions-settings";
import { clearHearthRecovery, loadHearthRecovery, planDefaultRestore, saveHearthRecovery, type HearthRecovery } from "./hearth-recovery";
import { createCardWatchdog, type CardLifecycleState, type CardStopReason } from "./hearth-watchdog";
import { hasArtifactPermission, subscribeArtifactPermissions } from "./artifact-permissions";
import { HearthCardContent } from "./hearth-card";
import { warmArtifactVm } from "./artifact-vm";
import { cardsAboutToRun } from "./hearth-warm";
import { HEARTH_TEMPLATES as hearthTemplates } from "./hearth-templates";
import { HearthCardActions, HearthLibrary, saveArtifactToLibrary, type HearthAddItem, type HearthAddMeta } from "./hearth-library";
import { useArranging } from "./hearth-arrange";
import { useHearthRest } from "./hearth-rest";
import { addCardGeometry, EMPTY_HEARTH, HEARTH_ROW, movePhoneCard, phoneCards, projectCards } from "./hearth-grid";
import { placeAddedCard, removeCardFromLayout } from "./hearth-layout-flow";
import type { KnownVault, VaultHost } from "./welcome";
import type { ArtifactRecord } from "./artifact-types";
import { habitCardSource, NoteChooser } from "./hearth-setup";
import { habitCsvHeader } from "./hearth-habit-template";
import type { ArtifactAction } from "./artifact-permissions";
import type { HearthCard, HearthLayout, HearthSnapshot } from "./hearth-types";
import { artifactMarkdown } from "./artifact-markdown";
import { onHearthCard, takeHearthCard } from "./hearth-pending";
import "./hearth.css";
import { shownName } from "./note-names.ts";
import { cleanArtifactSource } from "./artifact-source.ts";
import { artifactRun, noteRun } from "./artifact-runs.ts";
import { stopText } from "./artifact-stops.ts";
import { cardArtifact, followed } from "./hearth-link.ts";
import { isThere } from "./vault-paths.ts";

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
/** On a desktop the fire is bigger: more of them, from tiny sparks to a few large ones, thicker near the flame. */
const MORE_EMBERS: CSSProperties[] = Array.from({ length: 26 }, (_, index) => ({
  left: `${index % 3 ? (index * 61.8 + 17) % 100 : (index * 7.3) % 34}%`,
  "--ember-delay": `-${(((index * 29) % 100) / 100) * (8 + (index * 5) % 9)}s`,
  "--ember-duration": `${8 + (index * 5) % 9}s`,
  "--ember-drift": `${(index % 2 ? 1 : -1) * (14 + (index * 11) % 40)}px`,
  "--ember-opacity": 0.42 + (index % 6) * 0.07,
  "--ember-size": `${2 + (index * 5) % 4 + (index % 9 ? 0 : 2)}px`,
  "--ember-static-y": `${6 + ((index * 23) % 88)}%`,
} as CSSProperties));
const label = {
  add: t("hearth.add", "Add a card"), settings: t("hearth.settings", "Hearth settings"),
  edit: t("hearth.edit", "Edit layout"), scroll: t("hearth.scroll", "Scrollable dashboard"),
  ambient: t("hearth.ambient", "Ambient effects"), restore: t("hearth.restore", "Restore default layout"),
};
const STARTERS = ["tasks", "notes", "quick-capture", "daily-note"];
const SIZE_LIMIT = 2 * 1024 * 1024;
const uiError = () => t("hearth.writeFailed", "Hearth could not save the change. Reload and try again.");

type CardEvent = "show" | "hide" | "heartbeat" | "rest" | "restart";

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
  openNote(path: string, at?: Anchor): void; openTasks(): void; onVaultChanged(): void;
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

const STARTED = "frostflake.hearth.started.";
/** Built-in cards that began by themselves on this device: one somebody stopped since stays stopped. */
function startedHere(vaultKey: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STARTED + vaultKey) ?? "[]");
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string") : [];
  } catch { return []; }
}
function rememberStarted(vaultKey: string, id: string) {
  try { localStorage.setItem(STARTED + vaultKey, JSON.stringify([...startedHere(vaultKey).filter((entry) => entry !== id), id].slice(-400))); }
  catch { /* Then for this session. */ }
}

const DECLINED = "frostflake.hearth.declined.";
/** Said on this device, for a vault Hearth may not write to. */
function refuseStartersHere(vaultKey: string, refused = true) {
  try { if (refused) localStorage.setItem(DECLINED + vaultKey, "1"); else localStorage.removeItem(DECLINED + vaultKey); } catch { /* Then for this session. */ }
}
function startersOffered(layout: HearthLayout, vaultKey: string): boolean {
  if (layout.starterOffer === false) return false;
  try { return localStorage.getItem(DECLINED + vaultKey) === null; } catch { return true; }
}

function validNotePath(path: string): boolean {
  return /\.md$/i.test(path) && !path.includes("\\") && !path.split("/").some((part) => !part || part.startsWith("."));
}

const noteTitle = shownName;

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

export function Hearth(props: Props) {
  const { host, vaultKey, canWrite, phone = false, refresh, recent, commands, session } = props;
  const { settings, update } = useSettings();
  const dark = useDarkMode();
  const candidates = useRef(new Set(trustedCandidates(vaultKey)));
  const started = useRef(new Set(startedHere(vaultKey)));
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
  const [cardUndo, setCardUndo] = useState<{ text: string; run: () => Promise<unknown> } | null>(null);
  const [held, setHeld] = useState(false);
  const [pulse, setPulse] = useState(0);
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
  const [follow, setFollow] = useState<{ card: HearthCard; saved: number } | null>(null);
  const cardsNow = useRef<HearthCard[]>([]);
  const watchdog = useRef(createCardWatchdog({
    onStop: (id, reason) => {
      const card = cardsNow.current.find((entry) => entry.id === id), run = card && artifactRun(cardArtifact(card));
      if (run && reason !== "teardown") noteRun(cardArtifact(card), run.version, "stopped", stopText(reason === "revoked" ? "revoked" : "unresponsive"));
      setCardStates((previous) => new Map(previous).set(id, "stopped"));
      setCardStopReasons((previous) => new Map(previous).set(id, reason));
    },
  }));
  const [box, setBox] = useState({ width: 900, height: 440 });
  const [retry, setRetry] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const glide = useGlideList(".hearth-card, .hearth-drop", true);
  const rest = useHearthRest(!phone && settings.hearthAmbient);
  const settingsMenu = useRef<HTMLDetailsElement>(null);
  const [options, setOptions] = useState(false);
  usePhoneLayer(phone && options, () => { if (settingsMenu.current) settingsMenu.current.open = false; });
  const permissionDialog = useRef<HTMLDialogElement>(null);
  const configureDialog = useRef<HTMLDialogElement>(null);
  const targetDialog = useRef<HTMLDialogElement>(null);
  const copyDialog = useRef<HTMLDialogElement>(null);
  const restoreDialog = useRef<HTMLDialogElement>(null);
  const followDialog = useRef<HTMLDialogElement>(null);
  const layout = snapshot?.layout ?? EMPTY_HEARTH;
  cardsNow.current = layout.cards;
  const persistent = Boolean(canWrite && host.hearthRead && host.hearthWrite && host.hearthCardWrite);
  const medium = box.width < 720;
  const columns = medium ? 8 : 12;
  const saved = projectCards(layout.cards, medium);
  const requiredRows = Math.max(0, ...[...saved.values()].map(({y,h}) => y + h));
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
      // Their sandboxes load while the cards' files are read.
      if (persistent && stored) {
        const node = viewport.current;
        warmArtifactVm(cardsAboutToRun(stored.layout.cards, { vaultKey, phone, medium: (node?.clientWidth || 900) < 720, height: node?.clientHeight || window.innerHeight }));
      }
      if (!persistent && session.layout) setSnapshot({ layout: session.layout, revision: null });
      else if (stored) setSnapshot((previous) => previous?.revision && previous.revision === stored.revision ? previous : stored);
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
    if (follow && !followDialog.current?.open) followDialog.current?.showModal();
  }, [follow]);
  useEffect(() => {
    if (restorePreview && !restoreDialog.current?.open) restoreDialog.current?.showModal();
  }, [restorePreview]);

  // Cards read again when the person comes back to the app and when the day
  // turns. Reading is all this does; no note is created or changed here.
  useEffect(() => {
    let last = Date.now(), day = new Date().toDateString();
    const again = () => { last = Date.now(); day = new Date().toDateString(); setPulse((count) => count + 1); };
    const back = () => { if (document.visibilityState === "visible" && Date.now() - last > 15_000) again(); };
    const clock = window.setInterval(() => { if (new Date().toDateString() !== day) again(); }, 30_000);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => { window.clearInterval(clock); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, []);
  // The message with Undo leaves by itself, but not while someone reads it or arranges cards.
  const said = Boolean(cardUndo || status || undo);
  useEffect(() => {
    if (!said || held || editing) return;
    const timer = window.setTimeout(dismiss, 10_000);
    return () => window.clearTimeout(timer);
  }, [said, held, editing, cardUndo, status, undo]);
  function dismiss() { setCardUndo(null); setStatus(""); setUndo(null); setHeld(false); }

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
      if (hasArtifactPermission(vaultKey, cardArtifact(card), "run")) grantedRuns.current.add(card.id);
    }
  }, [layout.cards, vaultKey]);
  useEffect(() => subscribeArtifactPermissions(() => {
    for (const card of layout.cards) {
      const granted = hasArtifactPermission(vaultKey, cardArtifact(card), "run");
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
    setError(""); setStatus(""); setCardUndo(null);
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

  function updateLayout(next: HearthLayout) {
    if (next !== layout) void save(next).catch(() => {});
  }

  async function add(definition: HearthAddItem, meta: HearthAddMeta) {
    const { setup } = meta;
    const placed = placeAddedCard(layout, { id: newId(), title: setup?.title ?? definition.title,
      template: meta.source !== "template" ? undefined : setup?.habitFile ? "habit-csv" : definition.id }, medium, availableRows);
    if (!placed) throw new Error(t("hearth.full", "This dashboard is full. Enable Scrollable dashboard or rearrange the cards."));
    const card = placed.card;
    if (definition.profile) card.profile = definition.profile;
    if (definition.follows) card.follows = definition.follows;
    if (setup?.notePath) card.notePath = setup.notePath;
    let made = definition.source;
    if (setup?.habits?.length) {
      // The new file gets the next free name; an existing one is never touched.
      const file = setup.habitFile ? await host.importAttachment!({ name: "habits.csv", folder: "Attachments",
        bytes: new TextEncoder().encode(habitCsvHeader(setup.habits)) }) : undefined;
      if (file && !file.path.startsWith("Attachments/")) throw new Error(t("hearth.habit.place", "The table file was saved as {path}, where cards cannot use it. Keep the ticks in daily notes instead.", { path: file.path }));
      made = habitCardSource(setup.habits, file?.path);
    }
    if (card.template) {
      candidates.current.add(card.id);
      if (persistent) rememberCandidates(vaultKey, [card.id]);
    }
    try {
      const source = restoreCardState(made, meta.restoreState);
      await save(placed.layout, new Map([[card.id, source]]));
      setStatus(t("hearth.added", "{title} added.", { title: card.title }));
      // Show the person what they just added, wherever it landed.
      window.setTimeout(() => viewport.current?.querySelector(`[data-card-id="${CSS.escape(card.id)}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "instant" }), 50);
      if (placed.scrollableEnabled && !phone) setStatus(t("hearth.scrollEnabledForAdd", "Scrollable dashboard enabled so every card stays reachable."));
      if (persistent && meta.source === "import" && !definition.follows) saveArtifactToLibrary(vaultKey, {
        id: card.id, title: definition.title, description: definition.description, source: definition.source, profile: definition.profile,
      });
    } catch (failure) {
      candidates.current.delete(card.id);
      if (persistent && card.template) removeCandidate(vaultKey, card.id);
      throw failure;
    }
    setLibrary(false);
  }

  // A card sent from the chat is added as soon as the layout is there.
  const addPending = useRef(() => {});
  addPending.current = () => {
    if (!snapshot || pending.current || !persistent) return;
    const card = takeHearthCard();
    if (card) void add({ id: `import:${newId()}`, title: card.title, description: "", source: card.source, follows: card.follows }, { source: "import" })
      .catch((failure) => setError(errorMessage(failure) || uiError()));
  };
  useEffect(() => { addPending.current(); }, [snapshot, persistent]);
  useEffect(() => onHearthCard(() => addPending.current()), []);

  async function removeCard(card: HearthCard, source?: string) {
    try {
      await save(removeCardFromLayout(layout, card.id));
      setStatus(t("hearth.removed", "{title} removed.", { title: card.title }));
      if (persistent && source && !card.template && !followed(card)) saveArtifactToLibrary(vaultKey, {
        id: card.id, title: card.title, description: "", source, profile: card.profile === "preact-htm" ? card.profile : undefined,
      });
    } catch { /* The failed layout write already surfaced its error. */ }
  }

  function toggleSettings(action: () => void) {
    if (settingsMenu.current) settingsMenu.current.open = false;
    action();
  }

  const { shown, press, keyDown, blur, said: keysSaid } = useArranging({
    layout, medium, phone, editing, busy, rowLimit, viewport, save,
    onNoRoom: () => { setCardUndo(null); setUndo(null); setStatus(t("hearth.noRoom", "There is no more room on this page. Turn on Scrollable dashboard to go further down.")); },
  });

  function grip(card: HearthCard, resize: boolean) {
    const moveLabel = resize ? t("hearth.resize", "Resize {title}", { title: card.title }) : t("hearth.move", "Move {title}", { title: card.title });
    return <button type="button" className={`hearth-grip ${resize ? "resize" : "move"}`} aria-label={moveLabel} title={moveLabel} aria-disabled={busy}
      tabIndex={phone ? -1 : undefined} aria-hidden={phone || undefined}
      aria-description={t("hearth.arrowHelp", "Arrow keys adjust the card, Enter keeps the change, Escape takes it back.")}
      onPointerDown={(event) => { event.stopPropagation(); press(event, card, resize); }} onKeyDown={phone ? undefined : (event) => keyDown(event, card, resize)} onBlur={blur}>
      {resize ? <span className="hearth-corner" aria-hidden="true" /> : <Icon name="grip" />}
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
    void save({ ...previous.layout, cards: next.layout.cards, scrollable: false }, next.sources).then(() => {
      restoreDialog.current?.close();
      setRestorePreview(null);
      setStatus(parked
        ? t("hearth.restoredWithRecovery", "Default layout restored. Your previous cards are kept under {id} and can be brought back from Edit layout.", { id: parked.id })
        : t("hearth.restored", "Default layout restored."));
    }, () => {
      // Nothing was replaced: the dialog stays open and shows why.
      for (const id of ids) {
        candidates.current.delete(id);
        if (persistent) removeCandidate(vaultKey, id);
      }
    });
  }

  /** The offer of starter cards goes for good, on every device of the vault; Undo brings it back. */
  function declineStarters() {
    if (!snapshot || busy) return;
    if (!persistent) refuseStartersHere(vaultKey);
    void save({ ...layout, starterOffer: false }).then(() => setStatus(t("hearth.declined", "All right. Add cards any time from Hearth settings.")), () => {});
  }

  /** From an empty Hearth nothing is replaced, so there is nothing to preview. */
  function useStarters() {
    if (!snapshot || busy || layout.cards.length) return;
    const next = defaults(), ids = next.layout.cards.map((card) => card.id);
    for (const id of ids) candidates.current.add(id);
    if (persistent) rememberCandidates(vaultKey, ids);
    void save({ ...layout, cards: next.layout.cards }, next.sources).then(() => setStatus(t("hearth.started", "Four cards to start with. Change them any time.")), () => {
      for (const id of ids) { candidates.current.delete(id); if (persistent) removeCandidate(vaultKey, id); }
    });
  }

  const offerCardUndo = useCallback((run: () => Promise<unknown>, action: ArtifactAction | "vault", said?: string) => {
    const text = said ?? (action === "toggle-task" ? t("hearth.done.task", "Task updated.")
      : action === "capture-inbox" ? t("hearth.done.capture", "Note captured.")
        : action === "append-daily" ? t("hearth.done.daily", "Line added to today’s note.")
          : action === "append-note" ? t("hearth.done.note", "Line added to the note.")
          : action === "set-daily-property" || action === "upsert-csv-row" ? t("hearth.done.habit", "Habit saved.")
            : t("hearth.done.other", "Note saved."));
    // One message at a time: an older one must not come back when this one is used.
    setStatus("");
    setUndo(null);
    setCardUndo({ text, run });
  }, []);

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

  async function configureNote(chosen: string) {
    if (!configure) return;
    const path = chosen.trim();
    setError("");
    try {
      if (path && (!validNotePath(path) || !await isThere(host, path))) {
        throw new Error(t("hearth.configureMissing", "Choose a Markdown note in this vault."));
      }
      await save({ ...layout, cards: layout.cards.map((card) => card.id === configure.card.id
        ? { ...card, notePath: path || undefined, ...(path && (card.title === noteTitle(configure.path) || card.title === "Note" || card.title === "Selected note" || card.title === "List") ? { title: noteTitle(path) } : {}) } : card) });
      configureDialog.current?.close();
      setConfigure(null);
    } catch (failure) { setError(errorMessage(failure) || uiError()); }
  }

  /** Brings the card's own page up to the artifact it follows, for a use that needs a page of its own. */
  async function refreshCopy(card: HearthCard) {
    const path = followed(card);
    if (!path) return;
    const source = cleanArtifactSource((await host.readNote(path)).source), own = await host.hearthCardRead!(card.id);
    if (own.source !== source) await host.hearthCardWrite!(card.id, source, own.revision);
  }

  async function offerFollow(card: HearthCard) {
    setError("");
    let saved = 0;
    try { saved = followed(card) ? 0 : (await host.hearthArtifactRead?.(card.id))?.records.length ?? 0; } catch { /* Unreadable: there is nothing to mention. */ }
    setFollow({ card, saved });
  }

  async function followArtifact(path: string | null, card: HearthCard) {
    setError("");
    try {
      // On its own again: with the page as it is now, not as it was once.
      if (path === null) await refreshCopy(card).catch(() => { /* The artifact is gone; the last copy stays. */ });
      await save({ ...layout, cards: layout.cards.map((entry) => entry.id === card.id ? { ...entry, follows: path ?? undefined } : entry) });
      setStatus(path ? t("hearth.follows", "{title} now follows {file}.", { title: card.title, file: shownName(path) })
        : t("hearth.followsNot", "{title} is its own page now.", { title: card.title }));
      followDialog.current?.close();
      setFollow(null);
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
      await refreshCopy(targetCopy.card);
      await props.vaultSwitcher.copyHearthArtifact(targetCopy.card.id, targetCopy.target, exportName(targetCopy.card.title));
      targetDialog.current?.close();
      setTargetCopy(null);
      setError("");
      setStatus(t("hearth.copiedToVault", "Artifact copied to the selected vault."));
    } catch (failure) { setError(errorMessage(failure) || uiError()); }
    finally { setBusy(false); }
  }

  async function copyToNote(path: string) {
    if (!copy || !persistent) return;
    if (!validNotePath(path)) {
      setError(t("hearth.copyPath", "Enter the path of a note in this vault."));
      return;
    }
    try {
      const note = await host.readNote(path);
      const end = new TextEncoder().encode(note.source).length;
      await host.editNote({ path, revision: note.revision, patches: [{ startByte: end, endByte: end, replacement: artifactMarkdown(copy.title, copy.source, copy.profile) }] });
      copyDialog.current?.close();
      setCopy(null);
      setStatus(t("hearth.copied", "Copied to the end of {note}.", { note: noteTitle(path) }));
      props.onVaultChanged();
    } catch (failure) {
      setError(errorMessage(failure) || uiError());
    }
  }

  const onLifecycle = useCallback((id: string, event: CardEvent) => {
    const wd = watchdog.current;
    if (event === "show") { const state = wd.setVisible(id, true); setCardStates((previous) => new Map(previous).set(id, state)); }
    else if (event === "hide") { const state = wd.setVisible(id, false); setCardStates((previous) => new Map(previous).set(id, state)); }
    else if (event === "heartbeat") wd.heartbeat(id);
    else if (event === "rest") wd.rest(id);
    else if (event === "restart") { wd.restart(id); setCardStates((previous) => new Map(previous).set(id, "running")); setCardStopReasons((previous) => { const next = new Map(previous); next.delete(id); return next; }); }
  }, []);
  const cards = phone ? phoneCards(layout.cards) : layout.cards;
  const places = shown?.places ?? saved, dropAt = shown?.by === "pointer" ? shown.places?.get(shown.id) : undefined;
  const inOrder = (id: string) => shown?.order ? { order: shown.order.indexOf(id) } : undefined;
  return <section className="hearth" data-dark={dark} data-glacier={!themeFor(settings, dark)}
    data-phone={phone} data-loading={!loaded || undefined} data-empty={loaded && !layout.cards.length} data-ambient={settings.hearthAmbient}
    aria-label={hearthLabel} ref={rest}>
    <div className="hearth-light" aria-hidden="true"><div className="hearth-embers">{EMBERS.map((style, index) => <i key={index} style={style} />)}
      {!phone && MORE_EMBERS.map((style, index) => <i key={`more-${index}`} style={style} />)}</div></div>
    <header className="hearth-header">
      <div className="hearth-brand"><img src={mark} alt="" /><h1>{hearthLabel}</h1></div>
      {!phone && <QuickSwitcher anchored host={host} recent={recent} commands={commands} onOpen={props.openNote} refresh={refresh}
        shortcutLabel={props.shortcutLabel} onDeepSearch={props.onDeepSearch} />}
      <div className="hearth-toolbar">
        {editing && <button type="button" className="hearth-done" onClick={() => setEditing(false)}>{t("hearth.done", "Done")}</button>}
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
      {loaded && !layout.cards.length && startersOffered(layout, vaultKey) && <div className="hearth-start">
        <p>{t("hearth.emptyText", "A calm page for what you open every day.")}</p>
        <div><button type="button" className="primary" disabled={busy || !snapshot} onClick={useStarters}>{t("hearth.useStarters", "Start with four cards")}</button>
          <button type="button" className="hearth-quiet" onClick={() => setLibrary(true)}>{t("hearth.chooseCards", "Choose cards")}</button></div>
        <small>{t("hearth.starterList", "Tasks, Notes, Quick capture and Daily note")}</small>
        <button type="button" className="hearth-decline" disabled={busy || !snapshot} onClick={declineStarters}>{t("hearth.noThanks", "No thanks")}</button>
      </div>}
    </header>
    <div className="hearth-notices">
      {!persistent && loaded && <p role="status" className="hearth-quiet-note">{t("hearth.readOnly", "Read-only vault. Hearth changes are kept for this session.")}</p>}
      {fixedOverflow && editing && <p role="status">{t("hearth.scrollNotice", "Scroll to reach the other cards, or rearrange the dashboard.")}</p>}
      {editing && recovery && <p role="status">{t("hearth.recoveryKept", "Previous cards are kept under {id} ({count} cards). Open Edit layout to bring them back.", { id: recovery.id, count: recovery.cards.length })} <button type="button" disabled={busy || !snapshot} onClick={() => void bringBackRecovery()}>{t("hearth.bringBack", "Bring back previous cards ({id})", { id: recovery.id })}</button></p>}
      {!loaded && <p role="status" className="hearth-quiet-note hearth-loading">{t("hearth.loading", "Loading Hearth…")}</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => { setError(""); setUndo(null); setRetry(retry + 1); }}>
        {t("hearth.reload", "Reload")}</button></p>}
    </div>
    <div className="hearth-scroll" ref={viewport} data-editing={editing}>
      {props.phoneParts?.tiles}
      <div className="hearth-grid" ref={glide} style={{ "--hearth-columns": phone ? 1 : columns,
        "--hearth-row": `${HEARTH_ROW}px` } as CSSProperties}>
        {cards.map((card, index) => {
          // The held card stays in its old cell and follows the hand; the drop place shows where it goes.
          const rect = dropAt && shown!.id === card.id ? saved.get(card.id)! : places.get(card.id)!;
          return <HearthItem key={card.id} card={card} host={host} session={session}
            style={phone ? inOrder(card.id) : { gridColumn: `${rect.x + 1} / span ${rect.w}`, gridRow: `${rect.y + 1} / span ${rect.h}` }}
            props={props} persistent={persistent} onError={setError} templateCandidate={candidates.current.has(card.id) || !!card.template && !started.current.has(card.id)} onTemplateAutorun={() => {
              started.current.add(card.id);
              if (persistent) rememberStarted(vaultKey, card.id);
              candidates.current.delete(card.id);
              if (persistent) removeCandidate(vaultKey, card.id);
            }}
            onPermissions={() => setPermissions(true)}
            onConfigure={card.template === "selected-note" || card.template === "list" ? () => { setError(""); setConfigure({ card, path: typeof card.notePath === "string" ? card.notePath : "" }); } : undefined}
            onRemove={(source) => removeCard(card, source)}
            onFollow={persistent && !card.template ? () => void offerFollow(card) : undefined}
            onUnfollow={persistent && followed(card) ? () => void followArtifact(null, card) : undefined}
            onCopyToVault={persistent && props.vaultSwitcher?.copyHearthArtifact ? () => pickVault(card) : undefined}
            onCopy={(source) => setCopy({ path: "", title: card.title, source, profile: typeof card.profile === "string" ? card.profile : undefined })} editing={editing}
            lifecycle={cardStates.get(card.id) ?? "running"} stopReason={cardStopReasons.get(card.id)}
            onLifecycle={onLifecycle} onUndo={offerCardUndo} refreshKey={`${refresh}:${pulse}`}
            lifted={shown?.by === "keys" && shown.id === card.id}
            onPress={editing && !phone ? (event) => { if (event.pointerType === "mouse" && !(event.target as Element).closest("button, summary, details, dialog, a, input")) press(event, card, false); } : undefined}
            controls={!editing ? null : phone ? <div className="hearth-phone-order">{grip(card, false)}
              <button type="button" disabled={!index || busy} aria-label={t("hearth.earlier", "Move {title} earlier", { title: card.title })}
                onClick={() => updateLayout(movePhoneCard(layout, card.id, -1))}><Icon name="arrowUp" /></button>
              <button type="button" disabled={index === cards.length - 1 || busy} aria-label={t("hearth.later", "Move {title} later", { title: card.title })}
                onClick={() => updateLayout(movePhoneCard(layout, card.id, 1))}><Icon className="hearth-down" name="arrowUp" /></button>
            </div> : <>{grip(card, false)}{grip(card, true)}</>} />;
        })}
        {shown?.by === "pointer" && <div className="hearth-drop" aria-hidden="true" style={dropAt
          ? { gridColumn: `${dropAt.x + 1} / span ${dropAt.w}`, gridRow: `${dropAt.y + 1} / span ${dropAt.h}` } : { ...inOrder(shown.id), height: shown.height }} />}
      </div>
      {editing && <button type="button" className="hearth-add" onClick={() => setLibrary(true)}><Icon name="plus" />{label.add}</button>}
    </div>
    <div className="hearth-toast" role="status" data-shown={said || Boolean(keysSaid) || undefined} data-keys={Boolean(keysSaid) || undefined} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      {keysSaid ? <span>{keysSaid}</span> : said && <><span>{cardUndo?.text || status || t("hearth.updated", "Hearth updated.")}</span>
        {(cardUndo || undo) && <button type="button" disabled={busy} onClick={() => {
          if (cardUndo) {
            const { run } = cardUndo;
            setCardUndo(null);
            setError("");
            void run().then(() => setStatus(t("hearth.undone", "Undone.")), (failure) => setError(errorMessage(failure) || uiError()));
          } else if (undo && snapshot?.revision !== undo.appliedRevision) {
            setError(t("hearth.undoStale", "Hearth changed elsewhere. This layout change can no longer be undone safely."));
            setUndo(null);
          } else if (undo) {
            refuseStartersHere(vaultKey, false);
            void save(undo.previous.layout, undefined, true).catch(() => {});
          }
        }}>{t("common.undo", "Undo")}</button>}
        <button type="button" className="hearth-toast__close" aria-label={t("common.dismiss", "Dismiss")} onClick={dismiss}><Icon name="x" /></button></>}
    </div>
    <HearthLibrary open={library} onClose={() => setLibrary(false)} host={host} canWrite={persistent} phone={phone} recent={recent} vaultKey={vaultKey} templates={hearthTemplates} onAdd={add} />
    {permissions && <dialog ref={permissionDialog} className="hearth-dialog" onClose={() => setPermissions(false)} aria-label={t("hearth.permissions", "Artifact permissions")}>
      <ArtifactPermissionsSettingsSection vaultKey={vaultKey} host={host} canWrite={props.canWrite} />
      <p className="hearth-builtin-note">{t("hearth.builtInAccess", "Built-in cards are part of the app: they read what they show and write only when you press something. They need no permission here.")}</p>
      <footer><button type="button" onClick={() => permissionDialog.current?.close()}>{t("common.close", "Close")}</button></footer>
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
      <footer><button type="button" onClick={() => restoreDialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
        <button type="button" className="primary" disabled={busy} onClick={confirmRestore}>{t("hearth.restoreApply", "Restore default layout")}</button></footer>
    </dialog>}
    {configure && <dialog ref={configureDialog} className="hearth-dialog hearth-dialog--notes" onClose={() => setConfigure(null)} aria-label={t("hearth.chooseNote", "Choose a note")}>
      <h2>{t("hearth.chooseNote", "Choose a note")}</h2>
      {error && <p role="alert">{error}</p>}
      <NoteChooser host={host} recent={recent} value={configure.path} onPick={(path) => { if (!busy) void configureNote(path); }} />
      <footer><button type="button" onClick={() => configureDialog.current?.close()}>{t("common.cancel", "Cancel")}</button></footer>
    </dialog>}
    {follow && <dialog ref={followDialog} className="hearth-dialog hearth-dialog--notes" onClose={() => setFollow(null)} aria-label={t("hearth.followTitle", "Follow an artifact")}>
      <h2>{t("hearth.followTitle", "Follow an artifact")}</h2>
      <p>{t("hearth.followText", "The card then runs this file: every change of the artifact shows here, with the data saved in it.")}
        {follow.saved > 0 && <>{" "}{t("hearth.followSaved", "What this card saved itself ({count} entries) stays in its own page and is not shown.", { count: follow.saved })}</>}</p>
      {error && <p role="alert">{error}</p>}
      <NoteChooser artifacts host={host} recent={recent} value={followed(follow.card) ?? undefined} onPick={(path) => { if (!busy) void followArtifact(path, follow.card); }} />
      <footer><button type="button" onClick={() => followDialog.current?.close()}>{t("common.cancel", "Cancel")}</button></footer>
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
    {copy && <dialog ref={copyDialog} className="hearth-dialog hearth-dialog--notes" onClose={() => setCopy(null)} aria-label={t("hearth.copyNote", "Copy to note")}>
      <h2>{t("hearth.copyNote", "Copy to note")}</h2>
      {error && <p role="alert">{error}</p>}
      {copy.path ? <><p>{t("hearth.copyConfirm", "The card is added at the end of {note}. The rest of the note stays as it is.", { note: noteTitle(copy.path) })}</p>
        <footer><button type="button" onClick={() => setCopy({ ...copy, path: "" })}>{t("common.back", "Back")}</button>
          <button type="button" className="primary" autoFocus onClick={() => void copyToNote(copy.path)}>{t("hearth.insertArtifact", "Add to note")}</button></footer></>
        : <><NoteChooser host={host} recent={recent} onPick={(path) => setCopy({ ...copy, path })} />
          <footer><button type="button" onClick={() => copyDialog.current?.close()}>{t("common.cancel", "Cancel")}</button></footer></>}
    </dialog>}
  </section>;
}

function HearthItem({ card, host, session, props, style, persistent, onPermissions, onRemove, onCopy, onError, editing, controls, templateCandidate, onConfigure, onCopyToVault, onTemplateAutorun, lifecycle, stopReason, onLifecycle, onUndo, refreshKey, onFollow, onUnfollow, lifted, onPress }: {
  card: HearthCard; host: NoteHost; session: HearthSession; props: Props; style?: CSSProperties; persistent: boolean;
  onPermissions(): void; onRemove(source?: string): void | Promise<void>; onCopy(source: string): void; onError(reason: string): void;
  editing: boolean; controls: ReactNode; templateCandidate: boolean; onTemplateAutorun(): void; onConfigure?: () => void; onCopyToVault?: () => void | Promise<void>;
  lifecycle: CardLifecycleState; stopReason?: CardStopReason;
  onUndo(run: () => Promise<unknown>, action: ArtifactAction | "vault", said?: string): void; refreshKey: string;
  onLifecycle(id: string, event: CardEvent): void;
  onFollow?: () => void; onUnfollow?: () => void;
  lifted: boolean; onPress?: (event: PointerEvent<HTMLElement>) => void;
}) {
  const article = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [source, setSource] = useState<Snapshot | null>(null);
  const [sourceVersion, setSourceVersion] = useState(0);
  const [problem, setProblem] = useState("");
  const path = followed(card);
  const memory = path ? undefined : session.cards.get(card.id);
  useEffect(() => {
    const node = article.current;
    if (!node) return;
    let timer = 0;
    // A card just out of view keeps running for a moment: the phone's keyboard
    // and cards that grow above it move it, and stopping it would drop focus.
    const leave = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (node.contains(document.activeElement)) { leave(); return; }
        setVisible(false);
        onLifecycle(card.id, "hide");
      }, 1_000);
    };
    const observer = new IntersectionObserver((entries) => {
      window.clearTimeout(timer);
      if (!entries[entries.length - 1].isIntersecting) { leave(); return; }
      setVisible(true);
      onLifecycle(card.id, "show");
    }, { rootMargin: "300px" });
    observer.observe(node);
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [card.id, onLifecycle]);
  useEffect(() => {
    if (memory !== undefined || !path && !host.hearthCardRead) return;
    let mounted = true;
    void (path ? host.readNote(path) : host.hearthCardRead!(card.id)).then((value) => { if (mounted) { setSource(value); setProblem(""); } },
      (failure) => { if (!mounted) return; setSource(null); setProblem(path ? t("hearth.followedGone", "The artifact this card follows was moved or deleted: {path}", { path }) : errorMessage(failure) || t("hearth.missing", "This card’s artifact is unavailable.")); });
    return () => { mounted = false; };
  }, [host, card.id, path, memory, props.refresh]);
  const availableSource = memory ?? source?.source;
  // The card reads its file itself, at the same time as the menu above it does.
  const readable = availableSource !== undefined || !problem && Boolean(path || host.hearthCardRead);
  async function latestSource(): Promise<string> {
    if (memory !== undefined) return memory;
    if (path) return (await host.readNote(path)).source;
    return (await host.hearthCardRead!(card.id)).source;
  }
  function useLatest(action: (current: string) => void) {
    void latestSource().then(action, (failure) => onError(errorMessage(failure) || uiError()));
  }
  return <article ref={article} className="hearth-card" data-card={card.template} data-card-id={card.id} data-lifted={lifted || undefined} style={style} aria-label={card.title} onPointerDown={onPress}>
    <header className="hearth-card-head"><h2>{card.title}</h2>
      {availableSource !== undefined && <HearthCardActions vaultKey={props.vaultKey} artifactId={card.id} title={card.title} source={availableSource}
        profile={card.profile === "preact-htm" ? card.profile : undefined} revision={source?.revision} getSource={latestSource}
        onFollow={onFollow} onUnfollow={onUnfollow} onOpenArtifact={path ? () => props.openNote(path) : undefined}
        onEditSave={path ? undefined : async (next, openingRevision) => {
          if (new TextEncoder().encode(next).length > SIZE_LIMIT) throw new Error(t("hearth.tooLarge", "The artifact exceeds 2 MB."));
          if (persistent && openingRevision) setSource(await host.hearthCardWrite!(card.id, next, openingRevision));
          else if (persistent) throw new Error(uiError());
          else session.cards.set(card.id, next);
          setSourceVersion((version) => version + 1);
        }}
        onExport={() => useLatest((current) => download(card.title, current))}
        onCopyToNote={persistent ? () => useLatest(onCopy) : undefined}
        phone={props.phone} configureLabel={t("hearth.chooseNoteMenu", "Choose note")} onPermissions={onPermissions} onCopyToVault={onCopyToVault} onConfigure={onConfigure} onRemove={() => { void latestSource().then(onRemove, () => onRemove()); }} />}
      {problem && editing && <button type="button" onClick={() => { void onRemove(); }}>{t("hearth.remove", "Remove")}</button>}
    </header>
    {controls}
    {problem && <div className="hearth-card-status" role="alert"><p>{problem}</p>
      {path && onFollow && <button type="button" onClick={onFollow}>{t("hearth.followAgain", "Choose the artifact")}</button>}
      {path && onUnfollow && <button type="button" onClick={onUnfollow}>{t("hearth.useCopy", "Use the last copy")}</button>}
    </div>}
    {lifecycle === "stopped" && <p className="hearth-card-status" role="alert">
      {stopReason === "revoked" ? stopText("revoked") : stopReason === "watchdog" ? stopText("unresponsive")
        : t("hearth.cardLeft", "Stopped when Hearth was closed.")}{" "}
      <button type="button" onClick={() => onLifecycle(card.id, "restart")}>{t("hearth.cardRestart", "Run again")}</button>
    </p>}
    {readable && <div className="hearth-card-body" inert={editing || undefined}>
      <HearthCardContent key={sourceVersion} host={host} card={card} source={memory} visible={visible && lifecycle !== "stopped"} onOpenNote={(path) => props.openNote(path)}
        frequentNotes={props.frequent} selectedNotePath={typeof card.notePath === "string" ? card.notePath : card.template === "list" ? undefined : props.selectedNotePath} onOpenTasks={props.openTasks}
        onVaultChanged={props.onVaultChanged} allowTemplateAutorun={templateCandidate} onTemplateAutorun={onTemplateAutorun}
        ephemeralPermissions={!persistent} onUndo={onUndo} refreshKey={refreshKey}
        onHeartbeat={() => onLifecycle(card.id, "heartbeat")}
        onWatchdogTick={() => onLifecycle(card.id, "heartbeat")}
        onRest={() => onLifecycle(card.id, "rest")} />
    </div>}
  </article>;
}