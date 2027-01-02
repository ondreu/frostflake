import { keepPaired, pairedHost } from "./file-pairs.ts";
import { useReorder } from "./reorder.ts";
import { useVaultLook } from "./use-vault-look.ts";
import { InNotices, Notice } from "./notice";
import { fileEdited } from "./file-dates.ts";
import { focusLater } from "./focus-later";
import { RecorderPlace } from "./recorder-place";
import { useTidyVersions } from "./storage-settings";
import { typeColor } from "./type-color.ts";
import { FileIcon, KnownObjects, useKnownObjects } from "./file-icon";
import { appMenu } from "./menu-targets";
import { movesAsNote } from "./context-menu-model.ts";
import { newId } from "./id.ts";
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { errorMessage, type Capabilities, type FileKind, type Json, type NoteHost, type ObjectType, type PinnedEntry, type Snapshot } from "./host";
import { keptMine } from "./text-hunks.ts";
import { visibleSource } from "./selection";
import { type DraftItem } from "./batch-item";
import { BaseView, type BaseTarget } from "./bases";
import { hasProperties } from "./companion.ts";
import { AttachmentSections, CustomiseSections, InfoSection, NoteSections, PeekMain, PropertiesSection } from "./context-panel";
import { jumpInSource, OutlineSection } from "./outline-section";
import { BacklinkChip, BacklinkCount, linksAndInfo, NoteSheet } from "./note-sheet";
import { PhoneAdd } from "./phone-capture";
import { phoneNative, photoIntoNote } from "./phone-native.ts";
import { PhoneQuick, type HomeParts } from "./phone-home";
import { usePhoneLayer, type SheetItem } from "./phone-sheet";
import { DailyCard, DailySettingsSection, DailyView, hasDaily, useToday, type DailyInfo } from "./daily-view";
import { dayLabel, todayString } from "./daily-model";
import { ExplorerPanel } from "./explorer";
import { useArrangement } from "./use-arrangement.ts";
import { renamedRow, typesInOrder } from "./object-look.ts";
import { chosenFileView, fileKindOfBase, keepFileView } from "./file-bases.ts";
import { FollowLink, OfferNote } from "./follow-link.ts";
import { MissingNote } from "./missing-note";
import { OpenTag, TagLink } from "./open-tag";
import { chosenTagView, keepTagView, plainTag } from "./tag-bases.ts";
import { NewNoteDialog, NewObjectButton, NewObjectDialog, entryId } from "./new-object";
import { DeleteNoteDialog, RenameMoveDialog } from "./note-actions";
import { initialNoteFolder, moveTargetPath, retargetTabs } from "./note-actions-model";
import { InsertTemplateDialog } from "./templates";
import { BrokenTypes, useObjectTypes } from "./objects-view";
import { place, reopenTab } from "./workspace-navigation";
import { movedRecent, openedRecent, RECENT } from "./recent-model.ts";
import { NotebookKindContext, useNotebookKind } from "./notebook-kind";
import { typeWord } from "./object-props.ts";
import { TypeChip } from "./object-chip";
import { Popover } from "./base-popover";
import { Toast, type Said } from "./said";
import { isArtifactPath, linksFile, newFileSeed, newMenuEntries, newFileEntries, objectTypeLabel, fileKindLabel, objectFileTitle, type FileKind as ListedKind, type NewEntry } from "./object-shell-model.ts";
import { propertyValues, startingInputs } from "./objects-model";
import { ArtifactPermissionsSettingsSection } from "./artifact-permissions-settings";
import { MediaAttachment, ExternalFile, FilePreview, TextView, baseName, type PdfPlace } from "./attachments";
import { fileChanged } from "./attachment-changes";
import { ImportWorkbook, isWorkbook } from "./sheet-import";
import { isRemoteSource } from "./attachment-paths";
import { FileOpening, hasFilePage, type FileRequest, type FileTools } from "./file-opening";
import { FilePage, UnsavedMarks } from "./file-tab";
import { holdsLeave } from "./leave-safely";
import { askWith, fileMoved, findFile, forgetFiles, isUnsaved, keepFiles, lookAtFiles, mayLeave, openFile, unsavedFiles, watchFiles, type OpenFile } from "./open-files";
import { placeIn, type AnnotationPlace } from "./pdf-annotations";
import { setRunVault } from "./artifact-runs";
import { ArtifactRuntimeContext, clearArtifactSession } from "./artifact-view";
import type { GridHandle } from "./markdown-grid";
import type { WorkbookLocation } from "./workbook-view";
import { isSheet } from "./grid";
import { isCanvas } from "./canvas";
import { isDrawing } from "./excalidraw";
import { useFound } from "./use-paths";
import { FILE_TEMPLATES, fileFromTemplate, isTemplated, templatesOfKind, type TemplatedKind } from "./file-templates";
import { createDrawing, isDrawingPath, setDrawingVault, withDrawingSaved } from "./drawing-model";
import { saved } from "./note-saves";
import { SideSection } from "./side-section";
import { Icon, iconFor, type IconName } from "./icons";
import { CaptureDialog, InboxDetails, InboxNav, InboxProbe, InboxSummary, InboxView, type InboxStatus } from "./inbox-view";
import type { InboxNote } from "./inbox-model";
import { MobileSearch, useIsMobile, type MobileDockItem, type MobileMenuItem, type MobilePanel, type PhoneApp } from "./mobile";
import { loadedAhead } from "./ahead";
import { loadRichEditor, Preview, type Anchor } from "./preview";
import { isTitleHeading, namedForTitle, titleRenameTarget, addsToTitle, datedForTitle, retitledFile } from "./note-title";
import { titleHeading, unitsOf } from "./note-parts.ts";
import { useNoteReading } from "./note-reading.ts";
import { restoreUndoProblem, undoRestore } from "./history-undo.ts";
import { Shell, type SettingsBridge } from "./shell";
import { decideDraftAsync, unansweredDraftKey } from "./draft-store";
import { refusedTexts } from "./refused-text";
import { dateLink, wholeNotePatches } from "./units";
import { ConflictBanner } from "./conflict-banner";
import { openerOf, replacePlace } from "./workspace-navigation";

/** Keeps the exact bytes typed while a conflict pends, outside the vault. */
function rememberWorking(host: NoteHost, vaultKey: string | undefined, note: Snapshot) {
  if (!host.recordConflictWorking) return;
  void host.recordConflictWorking(vaultKey ?? "", note.path, note.source, note.revision).catch(() => undefined);
}
import { AgentWorkspace, type AgentProps } from "./agent-dock";
import { onOpenAi, openAi, openAiBeside } from "./ai-open";
import { loadSkills, withReady } from "./ai-skills";
import { askAssistant, runSkill, useAiVault, useAiVisible } from "./ai-view";
import { sendToHearth } from "./hearth-pending";
import { DeepSearch } from "./deep-search";
import { VaultSheet, VaultSwitcher } from "./vault-switcher";
import type { PhoneTabs } from "./phone-tabs";
import { blankTab, nextOpen } from "./phone-tabs-model.ts";
import { activateTab, applyHomeChoice, AI, closeTab, GRAPH, historyTarget, leaveGone, navigateTab, QUICK, readWorkspace, SEARCH, tabLabel, WorkspaceTabs, type Tab, type Workspace } from "./workspace-tabs";
import { t } from "./i18n";
import { readHomeStart, useSettings, type SettingsSection } from "./settings";
import { readSettings, setSettingsVault } from "./settings-store.ts";
import { isPlainNote } from "./share-copy.ts";
import { readPhoneHome, resolveHomeView } from "./home-choice";
import { Hearth, hearthLabel, hearthSymbol, type HearthSession } from "./hearth";
import { hearthUsage, recordNoteOpen } from "./hearth-history";
import type { VaultHost } from "./welcome";
import { useSyncFileRefresh } from "./sync-refresh-hook";
import { SheetView } from "./sheet";
import { SearchModelSettings } from "./search-model-card";
import { SearchIndexSettings } from "./search-index-card";
import { QuickSwitcher, QUICK_SWITCHER_SHORTCUT, isQuickSwitcherShortcut, quickSwitcherShortcutLabel, type SwitcherCommand } from "./switcher";
import { GraphView } from "./graph";
import { findTasks } from "./task-list.ts";
import { QuickAdd, TaskSettingsSection, TasksView, useTaskStoreValue, useTasks } from "./tasks-view";
import { TaskStoreContext, TaskToast } from "./task-parts";
import { oneAtATime, together } from "./burst.ts";
import { TASKS_CHANGED_EVENT, TaskDialog, openTaskDialog } from "./task-dialog.tsx";
import { movedStatus, taskNotice } from "./task-actions.ts";
import { widgetTask, type WidgetNews, type WidgetOpening } from "./tasks-widget.ts";
import { TrashView } from "./trash-view";
import { movedCopy, missingNoteCopy } from "./display-copy";
import { showBodyStatus } from "./editor-status.ts";
import { badgeText, openCount } from "./tasks-model";
import { importFiles, pickFiles } from "./file-upload.ts";
import { recorder } from "./recording.ts";
import { useDailySettings } from "./ai-daily.ts";
import { fileStem, hasCaptureName, shownName, shownPath, titleOf } from "./note-names.ts";
import { onNoteMoved, useNames, useNoteTitles } from "./use-note-names.ts";
import { isThere } from "./vault-paths.ts";

export type PanelContext = {
  capabilities: Capabilities;
  openPath: (path: string) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  note: Snapshot | undefined;
  queue: DraftItem[];
  setQueue: (queue: DraftItem[]) => void;
  recoveryId: string | null;
  setRecoveryId: (id: string | null) => void;
  /** Preview or Source: batch changes belong to Source. */
  view: "preview" | "source";
  /** Reloads the file explorer after files were added, moved, or removed. */
  refreshFiles: () => void;
  /** Shows the open notes as their files are now, in place: for notes sync has written. */
  reread: () => void;
  /** Opens the vault-level Recently deleted view. */
  openTrash: () => void;
};

export type EditorProps = {
  host: NoteHost;
  /** The vault name shown in the sidebar header. */
  subtitle?: string;
  vaultKey?: string;
  vaultLocation?: string;
  vaultSwitcher?: VaultHost;
  onVaultOpened?: () => void;
  titleBar?: ReactNode;
  /** The title bar says what is saved: here "saved" would only mean this tab. */
  titleBarSaysSaved?: boolean;
  nativeDesktop?: boolean;
  syncedVault?: boolean;
  initialSettings?: string;
  externalVault?: boolean;
  /** More of the sidebar, under "Open a note" (for example the notes list). */
  sidebar?: (context: PanelContext) => ReactNode;
  /** The side panel's sections after the note's own: batch, ... */
  panels?: (context: PanelContext) => ReactNode;
  /** What needs the user's attention, at the top of the side panel: recovery to review, ... */
  attention?: (context: PanelContext) => ReactNode;
  searchExtras?: (context: PanelContext) => ReactNode;
  /** More full-screen context views for the phone shell (desktop context panels stay as they are). */
  mobilePanels?: (context: PanelContext) => MobilePanel[];
  /** More phone dock items besides the built-in Inbox, Tasks, and Daily. */
  mobileDock?: MobileDockItem[];
  /** In the top bar, at the right: sync at a glance. */
  status?: (context: PanelContext) => ReactNode;
  /** Settings sections the app adds, such as Sync. */
  settings?: (context: PanelContext) => SettingsSection[];
  /** Advances only when a sync round writes notes; idle rounds leave it alone. */
  syncChanges?: number;
  /** Listen for captures saved outside the page (phone app); the problem says why one still waits. */
  onCaptures?: (changed: (problem: string | null) => void) => () => void;
  /** Listen for the tasks widget on the phone's home screen: ticks made there, and what a tap on it opens. */
  onTasksWidget?: (heard: (news: WidgetNews) => void) => () => void;
  /** Listen for system file drops (desktop); the callback receives imported paths and a refresh. */
  onFileDrop?: (onImported: (path: string) => void) => () => void;
};

// The drawing editor (and Excalidraw behind it) loads when a drawing opens.
// The canvas editor is its own chunk, loaded when a canvas opens.
const FileProperties = lazy(() => import("./file-properties"));
const NoteHistory = lazy(() => import("./note-history"));
const InboxRules = lazy(() => import("./rules-settings").then((module) => ({ default: module.InboxRules })));
const CanvasView = lazy(() => import("./canvas-view").then((module) => ({ default: module.CanvasView })));
const ArtifactPage = lazy(() => import("./artifact-page"));
const HtmlPage = lazy(() => import("./html-page"));
const WorkbookView = lazy(() => import("./workbook-view"));
const DrawingEditor = lazy(() => import("./drawing-editor").then((module) => ({ default: module.DrawingEditor })));
/** Runs when the page has nothing to do, or after `later` ms where it cannot tell (WebKit). Returns the way to call it off. */
function whenIdle(run: () => void, later: number): () => void {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(run);
    return () => cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(run, later);
  return () => window.clearTimeout(handle);
}
const { Part: SourceEditor, load: loadSourceEditor } = loadedAhead(() => import("./source-highlight-view"));
const FindBar = lazy(() => import("./find-bar"));
const PdfExport = lazy(() => import("./pdf-export"));
const ShareDialog = lazy(() => import("./share-dialog").then((module) => ({ default: module.ShareDialog })));
const ShareAsks = lazy(() => import("./share-links").then((module) => ({ default: module.ShareAsks })));
/** Somebody waits at a link; from then on, the part that asks the user stays. */
function useAsked(share: NoteHost["share"]): boolean {
  const waits = useSyncExternalStore(share?.subscribe ?? NEVER, () => share?.map()?.links.some((link) => link.asking.length > 0) ?? false);
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (waits) setAsked(true); }, [waits]);
  return asked || waits;
}
const NEVER = () => () => {};
/** The text Ctrl+F looks through, when the open view has one (see `findRoot` in find-bar). */
const hasFindText = () => Array.from(document.querySelectorAll(".doc-scroll:not([hidden]) :is(.source-layer, .preview .ProseMirror)")).some((node) => node.getClientRects().length > 0);
const SpellingSettings = lazy(() => import("./spelling"));
// It loads for everyone at the start: when it cannot (no network, a page that is being left), words go unchecked and the app goes on.
const Spelling = lazy(() => import("./spelling").then((module) => ({ default: module.Spelling }), () => ({ default: () => null })));
const VaultIdentity = lazy(() => import("./vault-identity"));
// The object notebook's dialogs (schema, type change, its Inbox) load on demand.
const TypePanel = lazy(() => import("./type-editor").then((module) => ({ default: module.TypePanel })));
const TypeSettings = lazy(() => import("./type-editor").then((module) => ({ default: module.TypeSettings })));
const NewBaseDialog = lazy(() => import("./base-new").then((module) => ({ default: module.NewBaseDialog })));
const NewType = lazy(() => import("./type-editor").then((module) => ({ default: module.NewType })));
const MergeObjects = lazy(() => import("./bulk-change").then((module) => ({ default: module.MergeObjects })));
const ChangeTypeDialog = lazy(() => import("./type-change").then((module) => ({ default: module.ChangeTypeDialog })));

/** The last object type created on this device, offered first in New. */
const LAST_TYPE_KEY = "pkm-last-object-type";
function lastObjectType(): string | null {
  try { return localStorage.getItem(LAST_TYPE_KEY); } catch { return null; }
}
function rememberObjectType(name: string): void {
  try { localStorage.setItem(LAST_TYPE_KEY, name); } catch { /* not kept */ }
}

/** The page or annotation a link to a PDF names (`[[file.pdf#page=3]]`); a link followed again goes there again. */
const pdfPlace = (at?: Anchor): AnnotationPlace | undefined => placeIn(at?.heading);

const isMedia = (kind: FileKind): kind is Extract<FileKind, { kind: "media" }> => kind.kind === "media" && /^(audio|video)\//.test(kind.mime);

/** The file a File object wraps, shown above its notes. */
function FileObjectPreview({ host, path, at, canWrite }: { host: NoteHost; path: string; at?: PdfPlace; canWrite: boolean }) {
  const [kind, setKind] = useState<Awaited<ReturnType<NoteHost["fileKind"]>> | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let live = true;
    setKind(null);
    setProblem("");
    host.fileKind(path).then((next) => { if (live) setKind(next); }, (error) => { if (live) setProblem(errorMessage(error)); });
    return () => { live = false; };
  }, [host, path]);
  return <section className="att-view file-object-preview" aria-label={t("objects.filePreview", "The file")} data-file-object={path}>
    {problem && <p className="notice" role="alert">{problem}</p>}
    {kind && (kind.kind === "image" || kind.kind === "pdf") && <FilePreview key={path} host={host} path={path} kind={kind} page={at?.page} canWrite={canWrite} />}
    {kind?.kind === "text" && <TextView host={host} path={path} language={kind.language} />}
    {kind && kind.kind !== "image" && kind.kind !== "pdf" && kind.kind !== "text" && (isMedia(kind)
      ? <MediaAttachment key={path} host={host} path={path} kind={kind} />
      : <ExternalFile host={host} path={path} kind={kind} />)}
  </section>;
}

/** How many recently opened notes the sidebar lists. */

/** Paths the editor opens as notes; every other file opens as an attachment. */
const NOTE_LIKE = /\.(md|csv|tsv|base|canvas|excalidraw)$/i;

const TASKS: Tab = { id: "tasks", label: t("workspace.tasks", "Tasks"), icon: "tasks" };
const INBOX: Tab = { id: "inbox", label: t("workspace.inbox", "Inbox"), icon: "inbox" };
const SETTINGS_TAB: Tab = { id: "settings", label: t("settings.title", "Settings"), icon: "gear" };
const HEARTH: Tab = { id: "hearth", label: hearthLabel, icon: "home" };
const DAILY: Tab = { id: "daily", label: t("workspace.daily", "Daily"), icon: "calendar" };
const TRASH: Tab = { id: "trash", label: t("trash.title", "Trash"), icon: "trash" };
const workspaceKey = (vaultKey: string, phone = false) => `frostflake.${phone ? "phone-tabs" : "workspace"}.${vaultKey}`;

/** The canvas that is shown saves itself; it has what is not in the file yet. */
const saveCanvas = (path: string, format: "svg" | "png") =>
  window.dispatchEvent(new CustomEvent("frostflake:save-canvas", { detail: { path, format } }));
const exportName = (format: "svg" | "png") => format === "png" ? t("canvas.exportPng", "Export as PNG") : t("canvas.exportSvg", "Export as SVG");

function fileTab(path: string, icon: IconName, baseView?: number): Tab {
  if (icon === "file" && isArtifactPath(path)) icon = "artifact";
  return { id: `file:${path}`, label: icon === "file" && !NOTE_LIKE.test(path) ? baseName(path) : noteName(path), path, icon, baseView };
}

/** The kind of an open document, as the side panel names it. */
function kindOf(path: string): string {
  return isCanvas(path) ? t("panel.kindCanvas", "Canvas") : isSheet(path) ? t("panel.kindTable", "Table")
    : isArtifactPath(path) ? t("objects.artifact", "Artifact") : isDrawingPath(path) ? t("panel.kindDrawing", "Drawing") : t("panel.kindNote", "Note");
}

const noteName = shownName;

function retargetWorkspace(workspace: Workspace, from: string, to: string): Workspace {
  const title = noteName(to);
  const gridTitle = t("grid.workspaceTab", "Grid: {note}", { note: title });
  const tabs = workspace.tabs.map((tab) => tab.history
    ? { ...tab, history: { ...tab.history, entries: tab.history.entries.map((entry) => entry.path === from
      ? { ...entry, path: to, id: `${entry.workbook ? "grid" : "file"}:${to}`, label: entry.workbook ? gridTitle : title } : entry) } }
    : tab);
  const active = workspace.tabs.find((tab) => tab.id === workspace.active);
  return {
    tabs: retargetTabs(tabs, from, to, title, gridTitle),
    active: active?.path === from ? `${active.workbook ? "grid" : "file"}:${to}` : workspace.active,
  };
}

/** The folder crumbs and the name above a note or an attachment. */
function DocumentTitle({ name, onRename }: {
  name: string;
  onRename?: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);

  function cancel() {
    submitting.current = true;
    setDraft(null);
    setError("");
    focusLater(() => trigger.current);
  }

  function commit() {
    if (draft === null || submitting.current || !onRename) return;
    if (draft.trim() === name) { cancel(); return; }
    submitting.current = true;
    setSaving(true);
    setError("");
    void onRename(draft).then(() => setDraft(null), (reason) => setError(errorMessage(reason))).finally(() => {
      submitting.current = false;
      setSaving(false);
    });
  }

  if (draft === null) return onRename
    ? <button type="button" className="document-title" data-document-title ref={trigger}
      title={t("note.editTitle", "Edit title")} onClick={() => { submitting.current = false; setDraft(name); }}>{name}</button>
    : <>{name}</>;
  return <span className="document-title-edit">
    <input value={draft} aria-label={t("note.title", "Title")} aria-invalid={Boolean(error)}
      autoFocus onFocus={(event) => event.currentTarget.select()} readOnly={saving}
      onChange={(event) => { setError(""); setDraft(event.currentTarget.value); }} onBlur={commit}
      onKeyDown={(event) => {
        if (saving || (event.key !== "Escape" && event.key !== "Enter")) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") cancel();
        else commit();
      }} />
    {error && <span className="document-title-error" role="alert">{error}</span>}
  </span>;
}

/**
 * Says on what a note's text stands in that it is one. The style sheets then
 * need not look for a canvas, a table or a drawing in it (`:has`), which the
 * browser did over the whole note with every block that was added. The page
 * itself is drawn with the mark: once a browser has looked in it, which it does
 * when a part of the note measures itself, it goes on doing so.
 */
function markText(section: HTMLElement | null, text: boolean) {
  const around = [section?.parentElement, section?.parentElement?.parentElement].filter((element) => !!element);
  for (const element of around) element.toggleAttribute("data-text", text);
  return () => { for (const element of around) element.removeAttribute("data-text"); };
}

function DocHeader({ path, name, hideName = false, tags = [], onRename, chip, tagsSlot }: { chip?: ReactNode; /** Holds the tags the editor shows and changes; without it they are only shown. */ tagsSlot?: (element: HTMLDivElement | null) => void; path: string; name: string; hideName?: boolean; tags?: readonly string[]; onRename?: (name: string) => Promise<void> }) {
  return (
    <header className="note-header" data-path={path}>
      {chip ?? (path.includes("/") && (
        <p className="crumbs" aria-label="Folder">
          {path.split("/").slice(0, -1).map((folder, index) => (
            <span key={index}>{folder}</span>
          ))}
        </p>
      ))}
      {!hideName && <h1><DocumentTitle key={path} name={name} onRename={onRename} /></h1>}
      {tagsSlot ? <div ref={tagsSlot} /> : tags.length > 0 && <div className="note-tags" aria-label="Tags">
        {tags.map((tag) => <TagLink className="tag" key={tag} tag={tag} />)}
      </div>}
    </header>
  );
}

function LineWidthControl() {
  const { lineMode, setLineMode } = useSettings();
  const label = t("editor.fullWidth", "Full width");
  return <button type="button" className="secondary" aria-pressed={lineMode === "full"}
    onClick={() => setLineMode(lineMode === "full" ? "readable" : "full")}><Icon name={lineMode === "full" ? "check" : "square"} />{label}
    <span className="option-state" aria-hidden="true">{lineMode === "full" ? t("common.on", "On") : t("common.off", "Off")}</span></button>;
}

/** Runs when what it stands in is taken off the page: a phone that goes back to its lists takes the note away without a blur. */
function OnGone({ run }: { run: () => void }) {
  const last = useRef(run);
  last.current = run;
  useEffect(() => () => last.current(), []);
  return null;
}

export function Editor({ host: given, subtitle, vaultKey, vaultLocation, vaultSwitcher, onVaultOpened, titleBar, titleBarSaysSaved, nativeDesktop, syncedVault, initialSettings, externalVault,
  sidebar, panels, attention, searchExtras, mobilePanels, mobileDock, status: statusSlot, settings, onCaptures, onTasksWidget, onFileDrop, syncChanges }: EditorProps) {
  // A file and its File object go to the trash, and come back, together.
  const host = useMemo(() => pairedHost(given), [given]);
  useAiVault(vaultKey ?? vaultLocation, nativeDesktop ? vaultLocation : null, host.mcpProgram, host);
  const mobile = useIsMobile();
  const panelId = useId();
  const hearthSession = useRef<{ key: string | undefined; state: HearthSession }>({ key: vaultKey, state: { cards: new Map() } });
  if (hearthSession.current.key !== vaultKey) hearthSession.current = { key: vaultKey, state: { cards: new Map() } };
  const hearthAvailable = Boolean(vaultKey && host.hearthRead);
  // Each notebook has its own folders in the settings.
  setSettingsVault(vaultKey ?? vaultLocation);
  useLayoutEffect(() => {
    setSettingsVault(vaultKey ?? vaultLocation);
    return () => setSettingsVault(null);
  }, [vaultKey, vaultLocation]);
  const [homePreference, setHomePreference] = useState(readHomeStart);
  const [phoneHome, setPhoneHome] = useState(readPhoneHome);
  useEffect(() => {
    const changed = () => { setHomePreference(readHomeStart()); setPhoneHome(readPhoneHome()); };
    window.addEventListener("pkm-settings-changed", changed);
    window.addEventListener("storage", changed);
    return () => { window.removeEventListener("pkm-settings-changed", changed); window.removeEventListener("storage", changed); };
  }, []);
  const homeView = resolveHomeView(mobile ? phoneHome : homePreference, hearthAvailable);
  const homeTab = homeView === "hearth" ? HEARTH : QUICK;
  useTidyVersions(host, vaultKey);
  useEffect(() => { setRunVault(vaultKey); return () => clearArtifactSession(vaultKey); }, [vaultKey]);
  const [workspace, setWorkspace] = useState(() => !mobile && vaultKey ? applyHomeChoice(readWorkspace(workspaceKey(vaultKey), homeTab), homeTab)
    // The phone starts on Home, with the notes that were open one tap away.
    : blankTab(vaultKey ? readWorkspace(workspaceKey(vaultKey, true), homeTab) : { tabs: [], active: "" }, homeTab));
  /** The phone opened this from a list or a sheet, and shows it, also when it was open already. */
  const [asked, setAsked] = useState<{ path: string } | null>(null);
  const request = useRef(0);
  const startingTab = useRef(!mobile ? workspace.tabs.find((tab) => tab.id === workspace.active) : undefined);
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.active) ?? QUICK;
  const workbookHandle = useRef<GridHandle>(null);
  const leavingWorkbook = useRef(false);
  const graphOn = activeTab.id === GRAPH.id;
  const tasksOn = activeTab.id === TASKS.id;
  const inboxOn = activeTab.id === INBOX.id;
  const dailyOn = activeTab.id === DAILY.id;
  const trashOn = activeTab.id === TRASH.id;
  const hearthOn = activeTab.id.split(":")[0] === HEARTH.id && homeView === "hearth";
  const quickOn = activeTab.id.split(":")[0] === QUICK.id && homeView === "quick";
  const searchOn = activeTab.id === SEARCH.id;
  const aiOn = activeTab.id === AI.id;
  const aiVisible = useAiVisible(host);
  const [beside, setBeside] = useState<{ path: string; kept?: boolean; note?: Snapshot; error?: string } | null>(null);
  /** The phone's "Links & info" sheet for the open note; another note starts with it closed. */
  const [noteSheet, setNoteSheet] = useState(false);
  const [contextRequest, setContextRequest] = useState(0);
  const [graphSummary, setGraphSummary] = useState<{ notes: number; links: number; similar: number } | null>(null);
  const [propertiesTarget, setPropertiesTarget] = useState<HTMLDivElement | null>(null);
  /** Above the whole note: between its title and its properties the toolbar would tear them apart. */
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [tagsTarget, setTagsTarget] = useState<HTMLDivElement | null>(null);
  const [besideTags, setBesideTags] = useState<HTMLDivElement | null>(null);
  const [mediaTarget, setMediaTarget] = useState<HTMLDivElement | null>(null);
  const [mediaAddsTarget, setMediaAddsTarget] = useState<HTMLSpanElement | null>(null);
  const [blockDrafts, setBlockDrafts] = useState<Record<string, string[]>>({});
  const keepBlockDraft = useCallback((path: string, text: string) => {
    setBlockDrafts((existing) => {
      const previous = existing[path] ?? [];
      return previous.includes(text) ? existing : { ...existing, [path]: [...previous, text] };
    });
  }, []);
  const besideRequest = useRef(0);
  const [recent, setRecent] = useState<string[]>(() => workspace.tabs.flatMap((tab) => tab.path ? [tab.path] : []).slice(-RECENT).reverse());
  const [capabilityHost, setCapabilityHost] = useState<NoteHost>();
  const [capabilities, setCapabilities] = useState<Capabilities>({
    write: false, batch: false, recover: false, search: false,
  });
  const [recoveryId, setRecoveryId] = useState<string | null>(null);
  const [queue, setQueue] = useState<DraftItem[]>([]);
  /** The capture selected in the Inbox view, shown in the context panel. */
  const [inboxSelected, setInboxSelected] = useState<InboxNote | null>(null);
  /** The day the Daily view shows (a local YYYY-MM-DD). */
  const [dailyDay, setDailyDay] = useState(() => todayString());
  /** The open day's note, shown in the context panel. */
  const [dailyInfo, setDailyInfo] = useState<DailyInfo | null>(null);
  /** Whether the inbox is on and how many captures wait: the sidebar row and the phone dock's badge. */
  const [inboxStatus, setInboxStatus] = useState<InboxStatus>({ enabled: false, count: null });
  const today = useToday();
  const dailyEnabled = hasDaily(host);
  const dailyNoteSettings = useDailySettings();
  /** Whether the quick switcher is open (Ctrl+K or Cmd+K). */
  const [switching, setSwitching] = useState(false);
  /** A query carried into Deep search from Hearth's anchored results. */
  /** What Deep search was asked to look for; a new request starts it afresh. */
  const [deepSearch, setDeepSearch] = useState({ query: "", again: 0 });
  const [note, setNote] = useState<Snapshot>();
  // The phone's "Links & info" sheet closes when another note opens.
  useEffect(() => setNoteSheet(false), [note?.path]);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [noteActivation, setNoteActivation] = useState(0);
  /** A file shown instead of a note (an image, text, or a file the apps open elsewhere), or null. */
  const [attachment, setAttachment] = useState<{ path: string; kind: FileKind } | null>(null);
  /** Something is being made, moved or brought back: nothing else is opened or changed meanwhile. */
  const [working, setWorking] = useState(false);
  /** A file is on its way. Another one can be asked for then; the last one asked for is shown. */
  const [opening, setOpening] = useState(false);
  const busy = working || opening;
  /**
   * The note whose first H1 is its title (it matched the file name when the
   * note was shown): editing that heading renames the note when the user
   * leaves it. `titleCommit` is the note being renamed, so the page heading
   * stays hidden until the move lands.
   */
  const [titled, setTitled] = useState<string | null>(null);
  const titledRef = useRef(titled);
  titledRef.current = titled;
  const [titleCommit, setTitleCommit] = useState<string | null>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  /** How often each note was saved in this window. */
  const saves = useRef(new Map<string, number>());
  /** Both versions of a held draft conflict in Source view (WEX-01), or null. */
  const [draftConflict, setDraftConflict] = useState<{ mine: string; theirs: string; base: string } | null>(null);
  const [status, setStatus] = useState("");
  // A failed open keeps its safe diagnostic beside the plain sentence, so it
  // can be inspected and copied without putting browser text into status.
  const [openFailure, setOpenFailure] = useState<{ message: string; detail: string } | null>(null);
  useNames();
  const failedOpen = (message: string, detail: unknown) => {
    setStatus(message);
    setOpenFailure({ message, detail: typeof detail === "string" ? detail : "" });
  };
  const [view, setView] = useState<"preview" | "source">("preview");
  const viewNow = useRef(view);
  viewNow.current = view;
  const [filesVersion, setFilesVersion] = useState(0);
  const [pins, setPins] = useState<PinnedEntry[] | null>(null);
  const [pinError, setPinError] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const refreshFiles = useCallback(() => setFilesVersion((version) => version + 1), []);
  // Notes written by sync are not local edits, so nothing else bumps the
  // version; every host feeds the same applied-change marker here.
  useSyncFileRefresh(syncChanges, refreshFiles);
  useNoteTitles(host, filesVersion, note);
  useEffect(() => onNoteMoved(captureMoved));
  const base: BaseTarget | null = activeTab.icon === "table" && activeTab.baseView !== undefined
    ? { base: activeTab.path ?? null, view: activeTab.baseView, ...(activeTab.files ? { files: activeTab.files } : {}), ...(activeTab.tag ? { tag: activeTab.tag } : {}) } : null;
  /** Where in the opened note to go: a heading or block a link named. */
  const [anchor, setAnchor] = useState<(Anchor & { nonce: number }) | undefined>();
  /** The page of its PDF a link to a File object names. */
  const filePlace = useMemo(() => pdfPlace(anchor), [anchor]);
  /** The vault's tasks, shared by the sidebar count, the Tasks view, notes and queries. */
  const tasks = useTasks(host, filesVersion);
  const openNow = useRef<string[]>([]);
  openNow.current = [note?.path, beside?.path].filter((path) => path !== undefined);
  /** The lists, the tasks and the views follow a run of changes (an agent's edits, a page's writes) together, not after each. */
  const [listsFollow] = useState(() => together(() => setFilesVersion((version) => version + 1)));
  useEffect(() => () => listsFollow.cancel(), [listsFollow]);
  /** An open note is read again at once, and once more after the changes that came meanwhile. */
  const readOpen = useRef<(path: string) => Promise<void>>(async () => {});
  const [openFollows] = useState(() => oneAtATime((path) => readOpen.current(path), 150));
  /** Something in the app wrote `path`: an open note shows it, and the lists follow once a burst of writes is over. */
  function noteWritten(path: string) {
    if (openNow.current.includes(path)) openFollows(path);
    listsFollow();
  }
  /** A page changed `path`, or took changes back (""): what is open is read again. */
  function fileChangedByPage(path: string) {
    if (path) noteWritten(path); else for (const open of openNow.current) noteWritten(open);
  }
  useEffect(() => {
    // The note a task went into may be open: it shows it at once.
    const changed = (event: Event) => {
      const path = (event as CustomEvent<{ path?: string } | null>).detail?.path;
      // The tasks are read with the lists.
      if (path) noteWritten(path); else listsFollow();
    };
    window.addEventListener(TASKS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, changed);
    // The event is the contract; the handler is intentionally re-bound only when its dependencies change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshFiles, host]);
  // The settings' provider is further in, so what is saved is read.
  const drawingFolder = () => readSettings().excalidrawFolder.trim() || "Excalidraw";
  /** Shell publishes the live Settings close callback here (N7). */
  const settingsBridge = useRef<SettingsBridge>({});
  /** The type whose settings were asked for from its row; a new object each time. */
  const [typeShown, setTypeShown] = useState<{ name: string } | null>(null);
  const objects = useObjectTypes(host, filesVersion);
  /** Object notebook (Objects only, typed New, schema in Settings) or folder notebook (Explorer). */
  const notebook = useNotebookKind(host, filesVersion);
  const objectShell = notebook === "objects";
  const vaultLook = useVaultLook(host, vaultSwitcher && vaultLocation, filesVersion);
  /** The switcher names an object's type in an object notebook (and leaves templates out). */
  const arranging = useArrangement(host, objectShell, filesVersion, (problem) => setStatus(problem));
  const fileTemplates = useFound(host, objectShell ? [FILE_TEMPLATES] : [], filesVersion);
  const known = useKnownObjects(host, objectShell ? objects.types : null, filesVersion, arranging);
  const switcherType = objectShell ? (path: string) => objectTypeLabel(path, objects.types, t) : undefined;
  /** Change type… for the open note (object notebooks). */
  const [changingType, setChangingType] = useState(false);
  const [merging, setMerging] = useState(false);
  /** What the last change of a type or of an object's type did, with its Undo. */
  const [said, setSaid] = useState<Said | null>(null);
  /** The type being edited beside its overview or one of its objects. */
  const [typeOpen, setTypeOpen] = useState<string | null>(null);
  const lastType = useRef<ObjectType | null>(null);
  /** The New type dialog. */
  const [addingType, setAddingType] = useState(false);
  const [addingView, setAddingView] = useState(false);
  /** The New object dialog: open with the type chosen (null: the first), or closed. */
  const [creatingNote, setCreatingNote] = useState(false);
  const [vaultSheet, setVaultSheet] = useState(false);
  /** The Insert template dialog (quick-switcher command), or closed. */
  const [insertingTemplate, setInsertingTemplate] = useState(false);
  /** A `{{cursor}}` byte to jump to once the just-created note is drawn. */
  const pendingCursor = useRef<number | undefined>(undefined);
  const [creating, setCreating] = useState<{ type: string | null; template?: string; ask?: boolean } | null>(null);
  /** The rename/move or delete dialog for the open note, or closed. */
  // Which note is renamed or deleted; its dialog shows over that very note only.
  const [sharing, setSharing] = useState<string | null>(null);
  const shareAsked = useAsked(host.share);
  const [organising, setOrganising] = useState<{ what: "rename" | "delete"; path: string } | null>(null);
  /** The note that was read last, also before it is drawn. */
  const loadedPath = useRef<string | null>(null);

  /** Counts the calls for the find bar; 0 is closed. */
  const [finding, setFinding] = useState(0);
  const closeFind = useCallback(() => setFinding(0), []);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && !event.defaultPrevented
        && hasFindText() && !document.querySelector("dialog:modal, [aria-modal='true']")) {
        event.preventDefault();
        setFinding((count) => count + 1);
        return;
      }
      // A browser keeps these keys for its own tabs; the app's window has them.
      if (event.key.toLowerCase() === "t" && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !event.defaultPrevented) {
        event.preventDefault();
        void menuState.current.reopenClosed();
        return;
      }
      if (isQuickSwitcherShortcut(event)) {
        event.preventDefault();
        setSwitching(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The configured shortcut's label, read from the same definition the
  // listener above uses; shown wherever the switcher is hinted.
  const shortcutLabel = (() => {
    const platform = typeof navigator !== "undefined" ? navigator.platform : "";
    const meta = /mac/i.test(platform);
    return quickSwitcherShortcutLabel(QUICK_SWITCHER_SHORTCUT.control, meta);
  })();

  // Slice 2 menus hand tab and link commands back to the existing app paths.
  // A ref keeps the listener stable while the closures stay current; no menu
  // writes a file or changes a workspace directly.
  const menuState = useRef({ workspace, note, busy, removeTab, reopenClosed, rememberClosed, restoreTab, selectTab, openBeside, saveWorkbook, host });
  menuState.current = { workspace, note, busy, removeTab, reopenClosed, rememberClosed, restoreTab, selectTab, openBeside, saveWorkbook, host };
  useEffect(() => {
    const onTabCommand = (event: Event, saved = false) => {
      const detail = (event as CustomEvent<{ command: string; id: string; path: string }>).detail;
      if (!detail) return;
      const live = menuState.current;
      if (live.busy) return;
      const index = live.workspace.tabs.findIndex((entry) => entry.id === detail.id);
      if (index < 0) return;
      if (detail.command === "close") { void live.removeTab(detail.id); return; }
      if (detail.command !== "closeOthers" && detail.command !== "closeToRight") return;
      const closing = live.workspace.tabs.filter((entry, at) =>
        entry.id !== detail.id && entry.id !== "settings" &&
        (detail.command === "closeOthers" || at > index));
      if (!closing.length) return;
      const files = unsavedFiles().filter((file) => closing.some((entry) => entry.path === file.state.path && !entry.workbook));
      if (files.length) { void mayLeave(files).then((leave) => { if (leave) onTabCommand(event, saved); }); return; }
      if (!saved && closing.some((entry) => entry.id === live.workspace.active && entry.workbook)) {
        void live.saveWorkbook().then((done) => { if (done) onTabCommand(event, true); });
        return;
      }
      const next = closing.reduce((all, entry) => closeTab(all, entry.id), live.workspace);
      live.rememberClosed(live.workspace.tabs, closing.map((entry) => entry.id));
      setWorkspace(next);
      if (closing.some((entry) => entry.id === live.workspace.active)) {
        const target = next.tabs.find((entry) => entry.id === detail.id) ?? QUICK;
        if (target.path && target.baseView === undefined) void live.restoreTab(target);
        else live.selectTab(target);
      }
    };
    window.addEventListener("pkm-tab-command", onTabCommand);
    return () => {
      window.removeEventListener("pkm-tab-command", onTabCommand);
    };
  }, []);

  useEffect(() => {
    let live = true;
    void host.capabilities().then((next) => {
      if (live) { setCapabilities(next); setCapabilityHost(host); }
    }, (error) => {
      if (live) { setStatus(errorMessage(error)); setCapabilityHost(host); }
    });
    return () => { live = false; };
  }, [host]);
  const canWrite = capabilities.write;
  // A file that came by sync or from another program gets its object by itself.
  useEffect(() => objectShell && canWrite && host.giveFileObject && !host.cardOnly ? keepPaired(host, () => setFilesVersion((version) => version + 1)) : undefined, [host, objectShell, canWrite]);
  /** Also makes, moves and deletes files; the guest of a shared note only changes its text. */
  const canMake = canWrite && !capabilities.textOnly;
  const taskStore = useTaskStoreValue({ host, canWrite, state: tasks, onChanged: noteWritten,
    onOpen: (task) => void openPath(task.path, task.object ? undefined : { byte: task.start_byte }),
    onMoved: (from, to) => {
      retarget(from, to);
      setRecent((paths) => movedRecent(paths, from, to));
      if (note?.path === from) void host.readNote(to).then(setNote, () => {});
    } });
  const canPin = canMake && !!host.pin && !!host.unpin;

  useEffect(() => {
    if (!host.listPinned || pinBusy) return;
    let active = true;
    void host.listPinned().then((items) => {
      if (active) setPins(items.filter((entry) => !/\.base$/i.test(entry.path)));
    }, (error) => {
      if (active) setPinError(errorMessage(error));
    });
    return () => { active = false; };
  }, [host, filesVersion, pinBusy]);

  async function changePins(write: () => Promise<PinnedEntry[]>) {
    if (!canWrite || pinBusy) return;
    setPinBusy(true);
    setPinError("");
    try {
      setPins(await write());
    } catch (error) {
      setPinError(errorMessage(error));
    } finally {
      setPinBusy(false);
    }
  }

  const notePinned = pins?.some((pin) => pin.path === note?.path) ?? false;
  const pinLabel = notePinned ? t("pins.unpin", "Unpin note") : t("pins.pin", "Pin note");
  function togglePin(path: string) {
    const write = notePinned ? host.unpin : host.pin;
    if (write) void changePins(() => write.call(host, path));
  }
  const canCreateNote = typeof host.createNote === "function";
  const canCapture = typeof host.captureNote === "function" && canMake;
  const captureSource = mobile ? "mobile" : typeof (globalThis as { __TAURI_INVOKE__?: unknown }).__TAURI_INVOKE__ === "function" ? "desktop" : "web";
  const [capturing, setCapturing] = useState(false);
  const canCreateObject = typeof host.createObject === "function" && !objects.error && objects.types.length > 0;
  const creatableTypes = objectShell ? objects.types.filter((type) => type.name !== "File") : objects.types;
  const switcherCommands: SwitcherCommand[] = canCreateObject && canMake ? [
    { id: "new-object", label: "New object…", icon: "plus", run: () => setCreating({ type: null }) },
    ...creatableTypes.flatMap((type): SwitcherCommand[] => [
      { id: `new:${type.name}`, label: `New ${type.name}`, icon: "plus", run: () => { rememberObjectType(type.name); setCreating({ type: type.name, ask: true }); } },
      { id: `untitled:${type.name}`, label: `Untitled ${type.name}`, icon: "plus", run: () => void createUntitled(type.name) },
    ]),
  ] : [];
  // An object notebook has no untyped note: every new note is a typed object.
  if (canCreateNote && canMake && !objectShell) switcherCommands.push(
    { id: "new-note", label: t("note.newCommand", "New note…"), icon: "plus", run: () => setCreatingNote(true) },
    { id: "new-from-template", label: t("templates.newFrom", "New note from template…"), icon: "file", run: () => setCreatingNote(true) },
  );
  if (canWrite && note && typeof host.insertTemplate === "function") switcherCommands.push({
    id: "insert-template", label: t("templates.insertCommand", "Insert template…"), icon: "file",
    run: () => setInsertingTemplate(true),
  });
  if (note && /\.md$/i.test(note.path) && !isDrawing(note.source)) switcherCommands.push({
    id: "export-pdf", label: t("pdf.command", "Export to PDF…"), icon: "download", run: () => setExportingPdf(true),
  });
  if (canCapture) switcherCommands.push({
    id: "capture-note", label: t("inbox.captureCommand", "Capture to Inbox…"), icon: "inbox", run: () => setCapturing(true),
  });
  if (canMake && host.addTask) switcherCommands.push({
    id: "new-task", label: t("tasks.newCommand", "New task…"), icon: "tasks", run: () => openTaskDialog(),
  });
  switcherCommands.push(
    { id: "all-notes-view", label: t("bases.openAllNotes", "Open all notes view"), icon: "table",
      run: () => setBase({ base: null, view: 0 }) },
    { id: "deep-search", label: SEARCH.label, icon: "search", run: () => selectView(SEARCH) },
    { id: "ai", label: AI.label, icon: "chat", run: () => openAi({ page: "chat" }) },
    ...(aiVisible && host.aiFiles ? [{ id: "ai-skills", label: t("skills.open", "AI skills"), icon: "spark" as const, run: () => openAi({ page: "skills" }) },
      { id: "ai-agents", label: t("assistants.open", "AI agents"), icon: "chat" as const, run: () => openAi({ page: "agents" }) }] : []),
    ...(aiVisible ? [{ id: "ai-connections", label: t("connections.open", "AI connections"), icon: "link" as const, run: () => openAi({ page: "connections" }) }] : []),
  );
  if (canMake && host.createDrawing) switcherCommands.push(
    { id: "new-drawing", label: "New drawing", icon: "drawing", run: () => void newDrawingIn(drawingFolder()) },
  );
  if (canMake && host.importAttachment) switcherCommands.push(
    { id: "new-artifact", label: t("objects.newArtifact", "New artifact"), icon: "artifact", run: () => void newFileObject("artifact") },
  );
  if (canMake && host.importAttachment) switcherCommands.push(
    { id: "new-table", label: t("objects.newTable", "New table"), icon: "table", run: () => void newFileObject("table") },
    { id: "new-canvas", label: t("objects.newCanvas", "New canvas"), icon: "canvas", run: () => void newFileObject("canvas") },
  );
  if (canMake && note && objectShell && host.previewTypeChange && /\.md$/i.test(note.path) && !note.path.startsWith("Templates/")) switcherCommands.push(
    { id: "change-type", label: t("objects.changeTypeCommand", "Change type…"), icon: "objects", run: () => setChangingType(true) },
  );
  if (canMake && note && objectShell && host.previewBulkChange && /\.md$/i.test(note.path) && !note.path.startsWith("Templates/")) switcherCommands.push(
    { id: "merge-object", label: t("bulk.mergeCommand", "Merge with another object…"), icon: "link", run: () => setMerging(true) },
  );
  /** Creates a drawing in `folder` with the plugin's default name, and opens it. */
  async function newDrawingIn(folder: string, from?: string) {
    const template = objectShell ? from ?? templatesFor("drawings")[0] : undefined;
    try {
      const path = template ? await fileFromTemplate(host, "drawings", template) : (await createDrawing(host, folder)).path;
      fileEdited(host, path, true);
      setFilesVersion((version) => version + 1);
      await objectCreated(path, "Drawing created.");
    } catch (error) {
      setStatus(errorMessage(error));
    }
  }

  /** The templates of a kind of file, the default first; a folder notebook has none. */
  const templatesFor = (kind: TemplatedKind) => templatesOfKind(kind, fileTemplates.found?.(FILE_TEMPLATES).paths ?? [], arranging.arrangement.looks[kind]?.template);

  /** A new table, canvas or artifact: created like a dropped file. An object notebook puts it in its own folder, a folder notebook beside its notes at the top. */
  async function newFileObject(kind: "table" | "canvas" | "artifact", from?: string) {
    if (!host.importAttachment) return;
    const listed = kind === "table" ? "tables" : kind === "canvas" ? "canvases" : "artifacts";
    const template = objectShell ? from ?? templatesFor(listed)[0] : undefined;
    try {
      const seed = newFileSeed(kind);
      const path = template ? await fileFromTemplate(host, listed, template)
        : (await host.importAttachment({ bytes: new TextEncoder().encode(seed.text), name: seed.name, ...(objectShell ? {} : { folder: "" }) })).path;
      fileEdited(host, path, true);
      await objectCreated(path, kind === "table" ? t("objects.tableCreated", "Table created.") : kind === "artifact" ? t("objects.artifactCreated", "Artifact created.") : t("objects.canvasCreated", "Canvas created."));
    } catch (error) {
      setStatus(errorMessage(error));
    }
  }

  /** "New" in Files: the device's files, each as its own File object. An empty one would hold nothing. */
  async function uploadFiles(properties?: Record<string, Json>) {
    const files = await pickFiles();
    if (!files.length) return;
    const { paths, message, problem } = await importFiles(host, files, errorMessage, properties);
    if (paths.length === 1) await objectCreated(paths[0], problem || message);
    else { refreshFiles(); setStatus([message, problem].filter(Boolean).join(" ")); }
  }

  /** What the button of a list of files makes. */
  function newFileOf(kind: ListedKind) {
    const several = isTemplated(kind) && objectShell ? templatesFor(kind) : [];
    /** Several templates: the button asks which. */
    const from = (make: (template: string) => void) => several.length > 1 ? { from: several.map((path) => ({ path, label: objectFileTitle(path), run: () => make(path) })) } : {};
    if (kind === "views" ? !host.createBaseFile : kind === "drawings" ? !host.createDrawing : !host.importAttachment) return undefined;
    switch (kind) {
      case "tables": return { label: t("objects.newTable", "New table"), run: () => void newFileObject("table"), ...from((path) => void newFileObject("table", path)) };
      case "canvases": return { label: t("objects.newCanvas", "New canvas"), run: () => void newFileObject("canvas"), ...from((path) => void newFileObject("canvas", path)) };
      case "artifacts": return { label: t("objects.newArtifact", "New artifact"), run: () => void newFileObject("artifact"), ...from((path) => void newFileObject("artifact", path)) };
      case "drawings": return { label: t("objects.newDrawing", "New drawing"), run: () => void newDrawingIn("Drawings"), ...from((path) => void newDrawingIn("Drawings", path)) };
      case "files": return { label: t("objects.newFile", "New file"), run: () => void uploadFiles() };
      case "views": return { label: t("bases.newView", "New view"), run: () => setAddingView(true) };
      default: return undefined;
    }
  }

  /** One entry of the object notebook's New menu. */
  function newEntry(entry: NewEntry) {
    if (entry.kind === "type") { rememberObjectType(entry.type); setCreating({ type: entry.type, template: entry.template }); return; }
    if (entry.kind === "newType") { setAddingType(true); return; }
    if (entry.kind === "drawing") { void newDrawingIn(objectShell ? "Drawings" : drawingFolder(), entry.template); return; }
    if (entry.kind === "recording") { recordSound(); return; }
    void newFileObject(entry.kind, entry.template);
  }

  /** A recording that belongs to no note: it opens like any new file once it is saved. */
  function recordSound() {
    void recorder.start(host, { note: null, put: async (file) => {
      const object = await host.findFileWrapper?.(file.path).catch(() => null);
      await objectCreated(object ?? file.path, "");
      return t("record.saved", "Recording saved.");
    } }).then((started) => { if (!started) setStatus(t("record.one", "Another recording is not done yet.")); });
  }

  /** Creates an object with a placeholder title; the person fills it in later. */
  async function createUntitled(typeName: string) {
    if (busy || !host.createObject) return;
    const type = objects.types.find((candidate) => candidate.name === typeName);
    if (!type) return;
    setWorking(true);
    try {
      const receipt = await host.createObject({
        type: type.name, title: "Untitled",
        properties: propertyValues(type, startingInputs(type)),
      });
      await objectCreated(receipt.path, t("objects.createdUntitled", "Created {type} “Untitled”.", { type: type.name }));
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  /** Opens the created object and says what happened to its base. */
  async function objectCreated(path: string, message: string) {
    setCreating(null);
    setCreatingNote(false);
    setFilesVersion((version) => version + 1);
    const cursor = pendingCursor.current;
    pendingCursor.current = undefined;
    await openPath(path, cursor !== undefined ? { byte: cursor } : undefined);
    setStatus(message);
  }

  /** A file has another name: its tabs, their history and marks being made on it follow. */
  function retarget(from: string, to: string) {
    fileMoved(from, to);
    refusedTexts(host, vaultKey).move(from, to);
    setWorkspace((current) => retargetWorkspace(current, from, to));
  }

  /** A finished capture has its title as its name, and after an Undo its old one: what is open goes along. */
  function captureMoved(from: string, to: string) {
    retarget(from, to);
    setRecent((paths) => movedRecent(paths, from, to));
    if (note?.path === from) void host.readNote(to).then(setNote, () => {});
  }

  function selectTab(tab: Tab) {
    setWorkspace((current) => activateTab(current, tab));
  }

  async function saveWorkbook() {
    if (!activeTab.workbook || !workbookHandle.current) return true;
    if (leavingWorkbook.current) return false;
    leavingWorkbook.current = true;
    try {
      return await workbookHandle.current.flush();
    } finally {
      leavingWorkbook.current = false;
    }
  }

  function openWorkbook(saved: Snapshot, workbook: WorkbookLocation) {
    acceptNote(saved);
    selectTab({
      id: `grid:${saved.path}`,
      icon: "table",
      path: saved.path,
      label: t("grid.workspaceTab", "Grid: {note}", { note: noteName(saved.path) }),
      workbook,
    });
  }

  function searchDeeper(query: string) {
    setDeepSearch(({ again }) => ({ query, again: again + 1 }));
    selectView(SEARCH);
  }

  /** What was on its way to be opened does not come in front of what was asked for since. */
  function stopOpening() {
    request.current += 1;
    setOpening(false);
  }

  function selectView(tab: Tab) {
    if (working) return;
    stopOpening();
    settingsBridge.current.leave?.();
    if (activeTab.workbook) void saveWorkbook().then((saved) => { if (saved) selectTab(tab); });
    else selectTab(tab);
  }

  /**
   * Daily quick access. The Explorer has a folder row titled `Daily` too, so
   * the shortcut carries an explicit name: a name-driven click (or a screen
   * reader) reaches this control rather than expanding the folder. A note
   * open in the other pane may still be loading; cancelling that request
   * keeps it from reopening the old note over today's Daily view, and the
   * note's own editor flushes any pending edit as it unmounts.
   */
  function openDaily(day = today) {
    settingsBridge.current.leave?.();
    if (activeTab.workbook) {
      void saveWorkbook().then((saved) => {
        if (saved) { setDailyDay(day); selectTab(DAILY); }
      });
      return;
    }
    stopOpening();
    setDailyDay(day);
    selectTab(DAILY);
  }

  /** Navigation replaces the current tab; a new tab comes from + or a middle click. */
  function openFileTab(tab: Tab, index?: number, restoring?: Tab) {
    if (mobile && !restoring && index === undefined && tab.path) setAsked({ path: tab.path });
    setWorkspace((current) => {
      if (restoring) return activateTab(current, restoring);
      const active = current.tabs.find(({ id }) => id === current.active);
      // A file with unsaved marks keeps its tab: what is opened from it gets another.
      if (!mobile && active && !active.workbook && active.path !== tab.path && isUnsaved(active.path)) {
        return activateTab(current, current.tabs.find((each) => each.path === tab.path && !each.workbook) ?? { ...tab, history: undefined });
      }
      return navigateTab(current, tab, index);
    });
  }

  /** A tab for the file, behind the one that is shown; a file that has a tab keeps it. */
  function openBehind(path: string) {
    const target = path.split("#")[0];
    setWorkspace((current) => current.tabs.some((tab) => tab.path === target && !tab.workbook) ? current
      : { ...current, tabs: [...current.tabs, fileTab(target, /\.base$/i.test(target) ? "table" : isDrawingPath(target) ? "drawing" : "file")] });
    setStatus(t("tab.openedBehind", "{name} is open in another tab.", { name: noteName(target) }));
  }

  function goHistory(delta: number) {
    const target = historyTarget(activeTab, delta);
    if (!target || busy) return false;
    const index = activeTab.history!.index + delta;
    if (!place(target)) {
      // A view: Tasks, the Inbox, a new tab. The phone goes back to its own screens.
      if (mobile) return false;
      settingsBridge.current.leave?.();
      const view = /^(quick|hearth)(:|$)/.test(target.id) ? homeTab : target;
      setWorkspace((current) => navigateTab(current, view, index));
      return true;
    }
    if (target.files || target.tag) { openFileTab(target, index); return true; }
    if (!target.path) return false;
    void openPath(target.path, undefined, index);
    return true;
  }

  /** Back on the phone reached this document: the tab's own history first, then the tab that has it. */
  function returnTo(path: string) {
    if (busy || activeTab.workbook) return false;
    const { entries, index } = activeTab.history ?? { entries: [], index: 0 };
    const steps = entries.flatMap((entry, at) => place(entry) === path && at !== index ? [at - index] : []).sort((a, b) => Math.abs(a) - Math.abs(b));
    if (steps.length) return goHistory(steps[0]);
    if (path.startsWith("files:")) { openFiles(path.slice(6) as ListedKind); return true; }
    if (path.startsWith("tag:")) { openTag(path.slice(4)); return true; }
    const tab = workspace.tabs.find((each) => each.path === path && !each.workbook) ?? [GRAPH, TASKS, INBOX, DAILY, TRASH].find(({ id }) => id === path);
    // Its tab was closed since: it gets one again, and the tab that is open keeps its own.
    const base = /\.base$/i.test(path);
    void restoreTab(tab ?? fileTab(path, base ? "table" : "file", base ? 0 : undefined));
    return true;
  }

  const historyControls = useRef(goHistory);
  historyControls.current = goHistory;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      historyControls.current(event.key === "ArrowLeft" ? -1 : 1);
    };
    const onMouse = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      if (event.type === "mouseup") historyControls.current(event.button === 3 ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouse);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouse);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);

  /** The list of one kind of file, in the view that was last chosen there. */
  function openFiles(files: ListedKind) {
    setBase({ base: null, view: chosenFileView(files, localStorage), files });
  }

  /** Every note with a tag, as a base; where a tag is clicked does not matter. */
  function openTag(tag: string) {
    if (working) return;
    const target = { base: null, view: chosenTagView(localStorage), tag: plainTag(tag) };
    if (mobile) setAsked({ path: `tag:${target.tag}` });
    setBase(target);
  }
  const tagOpener = useRef(openTag);
  tagOpener.current = openTag;
  /** The note a link names that is not there: it can be made. */
  const [unmade, setUnmade] = useState<{ target: string; name: string; from: string; open: (path: string) => void } | null>(null);
  const noteOffer = useRef<FollowLink>(() => {});
  noteOffer.current = (target, from, open) => {
    const words = target.split("#")[0].trim().replace(/\.md$/i, "");
    if (!words || busy || !canMake || linksFile(words) || !(objectShell ? canCreateObject : canCreateNote)) {
      setStatus(t("link.missing", "There is no note named {target}.", { target: words || target }));
      return;
    }
    setUnmade({ target, name: words.slice(words.lastIndexOf("/") + 1), from: from ?? note?.path ?? "", open });
  };
  const offerNow = useCallback<FollowLink>((...link) => noteOffer.current(...link), []);
  async function makeMissing(typeName: string | null) {
    if (!unmade) return;
    const { target, name, from, open } = unmade;
    const words = target.split("#")[0].trim();
    const type = objects.types.find((candidate) => candidate.name === typeName);
    const { path } = type ? await host.createObject!({ type: type.name, title: name, properties: propertyValues(type, startingInputs(type)) })
      : await host.createNote!({ title: name, folder: words.includes("/") ? words.slice(0, words.lastIndexOf("/")).replace(/^\/+/, "") : "" });
    if (type) rememberObjectType(type.name);
    setUnmade(null);
    refreshFiles();
    open(path);
    // A type that names its objects by a pattern gives another name than the link has.
    if (!await host.resolveLink(from, target)) setStatus(t("link.otherName", "{name} is made. The link says another name, so it does not lead there yet.", { name: noteName(path) }));
  }
  const linkFollower = useRef<FollowLink>(() => {});
  linkFollower.current = (target, from, open) => void host.resolveLink(from ?? note?.path ?? "", target).then((found) => {
    if (found) { open(found.path, { heading: found.heading, block: found.block }); return; }
    const words = target.split("#")[0].replace(/\.md$/i, "");
    const day = dateLink(words);
    if (day && host.dailyNote) openDaily(day);
    else offerNow(target, from, open);
  }).catch((error) => setStatus(errorMessage(error)));
  const followNow = useCallback<FollowLink>((...link) => linkFollower.current(...link), []);
  const openTagNow = useCallback((tag: string) => tagOpener.current(tag), []);

  /** A view chosen in a list the app makes is kept: no base holds it. */
  function pickBaseView(target: BaseTarget) {
    if (!target.base && target.files) keepFileView(target.files, target.view, localStorage);
    else if (!target.base && target.tag) keepTagView(target.view, localStorage);
    setBase(target);
  }

  function setBase(target: BaseTarget) {
    if (target.base) {
      settingsBridge.current.leave?.();
      openFileTab(fileTab(target.base, "table", target.view));
    }
    else if (target.files || target.tag) {
      // A list of files, or of the notes with a tag, opens in the tab, like the list of a type does, and Back leads to it.
      const tab: Tab = target.files
        ? { id: `files:${target.files}`, label: fileKindLabel(target.files, t).label, icon: "table", baseView: target.view, files: target.files }
        : { id: `tag:${target.tag}`, label: `#${target.tag}`, icon: "table", baseView: target.view, tag: target.tag };
      if (working) return;
      stopOpening();
      settingsBridge.current.leave?.();
      if (activeTab.workbook) void saveWorkbook().then((saved) => { if (saved) openFileTab(tab); });
      else openFileTab(tab);
    }
    else selectView({ id: "bases", label: t("workspace.views", "Views"), icon: "table", baseView: target.view });
  }

  useEffect(() => {
    if (!vaultKey) return;
    try { localStorage.setItem(workspaceKey(vaultKey, mobile), JSON.stringify(workspace)); } catch { /* Device storage unavailable. */ }
  }, [vaultKey, mobile, workspace]);

  useEffect(() => {
    setWorkspace((previous) => applyHomeChoice(previous, homeTab));
  }, [homeTab]);

  useEffect(() => setDrawingVault(vaultKey), [vaultKey]);

  /** The titles files had when they were opened, for those whose type adds something to it. The next note opens before the last is renamed. */
  const patternTitles = useRef(new Map<string, string>());
  const renameTitleRef = useRef<(path: string, title: string) => Promise<void>>(async () => {});
  renameTitleRef.current = renameTitle;
  /**
   * Renames the note to the title typed into its heading. Never mid-typing:
   * the rename remounts the editor, so it waits until focus leaves the note
   * or another note opens, then lets the editor's blur save land before the
   * move (which checks the revision, so a later save makes it fail safely).
   */
  function commitTitleRename(path: string) {
    titledRef.current = null;
    setTitled(null);
    setTitleCommit(path);
    // The editor saves on blur (and its debounce may still be pending):
    // wait for that save, however long it takes, then rename from the heading the vault now holds,
    // so a title typed back to the old name renames nothing.
    window.setTimeout(() => {
      // Back in the note already: keep tracking, rename on the next leave.
      if (noteRef.current?.path === path && document.activeElement?.closest(".preview")) {
        titledRef.current = path;
        setTitled(path);
        setTitleCommit(null);
        return;
      }
      // A note moved or deleted meanwhile (by a folder operation, say) has
      // nothing left to rename: stay quiet rather than overwrite that
      // operation's own status. Only the rename's own failure is reported.
      void saved(path).then(() => host.readNote(path)).then((latest) => unitsOf(host, latest.source)).then((units) => {
        const before = patternTitles.current.get(path);
        patternTitles.current.delete(path);
        const title = before === undefined ? titleRenameTarget(null, titleHeading(units), fileStem(path), true)
          : retitledFile(fileStem(path), before, titleHeading(units) ?? "");
        return title ? renameTitleRef.current(path, title).catch((reason) => setStatus(errorMessage(reason))) : undefined;
      }, () => undefined)
        .finally(() => setTitleCommit((current) => current === path ? null : current));
    }, 1500);
  }
  // Another note opened: the one left behind is renamed if its title changed.
  useEffect(() => {
    const left = titledRef.current;
    if (left && left !== note?.path) commitTitleRename(left);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.path]);

  async function renameTitle(path: string, title: string) {
    if (!host.moveNote || !canWrite || busy || blockDrafts[path]?.length) {
      throw new Error(t("note.renamePending", "Finish editing this file before renaming it."));
    }
    // Two endings make the kind, and both stay: .excalidraw.md and .artifact.html.
    const compound = /\.(excalidraw)\.md$|\.(artifact)\.html$/i.exec(path);
    const entered = compound ? title.trim().replace(/(?:\.excalidraw)?\.md$|(?:\.artifact)?\.html$/i, "").replace(/\.(excalidraw|artifact)$/i, "") : title;
    const filename = compound && entered ? `${entered}.${(compound[1] ?? compound[2]).toLowerCase()}` : entered;
    const target = moveTargetPath(path, initialNoteFolder(path), filename);
    if (!target) throw new Error(t("note.invalidTitle", "Enter a valid file name."));
    if (target === path) return;
    setWorking(true);
    try {
      if (await isThere(host, target)) {
        throw new Error(t("note.titleTaken", "A file with that name already exists."));
      }
      const moved = await withDrawingSaved(path, async (saved) =>
        host.moveNote!(path, (saved ?? (note?.path === path ? note : await host.readNote(path))).revision, target));
      retarget(path, moved.path);
      if (note?.path === path) setNote(moved);
      setAttachment((current) => current?.path === path ? { ...current, path: moved.path } : current);
      setRecent((paths) => movedRecent(paths, path, moved.path));
      refreshFiles();
      setStatus(movedStatus(movedCopy(t, moved.path, moved.unlinked, true), moved.unlinked));
    } catch (reason) {
      const code = (reason as { code?: string } | null)?.code ?? "";
      if (/exists|taken|collision/i.test(code) || /already exists|name is taken/i.test(errorMessage(reason))) {
        throw new Error(t("note.titleTaken", "A file with that name already exists."));
      }
      throw reason;
    } finally { setWorking(false); }
  }

  /** A capture's title is its property: the file keeps the name it was saved under until it is finished. */
  async function retitle(path: string, typed: string) {
    const title = typed.trim();
    if (!title) throw new Error(t("note.emptyTitle", "Write a title."));
    if (busy || blockDrafts[path]?.length) throw new Error(t("note.renamePending", "Finish editing this file before renaming it."));
    const current = await host.readNote(path);
    const patch = await host.planPropertyEdit(current.source, { set: { title } });
    if (patch) acceptNote(await host.editNote({ path, revision: current.revision, patches: [patch] }));
  }

  async function restoreMissingNote() {
    const target = missingNote;
    if (!target?.trashPath || !host.restoreFromTrash || busy) return;
    setWorking(true);
    try {
      const restored = await host.restoreFromTrash(target.trashPath);
      setMissingNote(null);
      setFilesVersion((version) => version + 1);
      setStatus(t("trash.restored", "Restored {path}.", { path: restored.path ?? target.path }));
      if (restored.path) await openPath(restored.path);
    } catch (error) { setStatus(errorMessage(error)); }
    finally { setWorking(false); }
  }

  async function loadNote(notePath: string, options?: { request: number; anchor?: Anchor; index?: number; restoring?: Tab }) {
    const id = options?.request ?? ++request.current;
    setOpening(true);
    try {
      const current = await readLatest(notePath);
      if (id !== request.current) return;
      setNote(current);
      loadedPath.current = current.path;
      if (options) recordNoteOpen(vaultKey, current.path);
      setAttachment(null);
      setMissingNote(null);
      setRecent((paths) => openedRecent(paths, current.path));
      setDraftConflict(null);
      // A plain open stays quiet: the status line is for saves and trouble,
      // not for announcing that a note opened. It is cleared, though: a
      // stale "Change saved." from the previous note would mislead, and an
      // unchanged status value would not re-render the next save's message.
      setStatus("");
      setOpenFailure(null);
      // WEX-02: a draft held for this note (crash, reload, stale tab) is
      // restored, merged, or conflict-bannered here too, so Source view
      // never silently shows the saved text over an unsaved draft. The
      // live-preview editor runs the same decision on its own open; the
      // banner below is Source view's surface for the same draft.
      if (host.getDraft && canWrite) {
        void (async () => {
          const stored = await host.getDraft!(current.path).catch(() => null);
          if (!stored || stored.path !== current.path || id !== request.current) return;
          const merge = async (base: string, ours: string, theirs: string) => {
            if (!host.mergeNotes) return { clean: false } as const;
            return host.mergeNotes(base, ours, theirs).catch(() => ({ clean: false } as const));
          };
          // Only the draft read above goes: a newer one may have been typed since.
          const clearStored = async () => {
            const held = await host.getDraft!(current.path).catch(() => null);
            if (held && held.time === stored.time && held.text === stored.text) await host.clearDraft?.(current.path).catch(() => undefined);
          };
          const outcome = await decideDraftAsync(stored, current, merge);
          // The note editor puts its draft back itself; here only Source view's banner is prepared.
          const editing = viewNow.current === "preview" && !isSheet(current.path) && !isCanvas(current.path)
            && !isDrawingPath(current.path) && !(/\.md$/i.test(current.path) && isDrawing(current.source));
          if (editing && outcome.action !== "conflict") return;
          if (outcome.action === "saved") return clearStored();
          if (outcome.action === "conflict") {
            setDraftConflict({ mine: stored.text, theirs: current.source, base: stored.baseText });
            return;
          }
          const text = outcome.action === "merged" ? outcome.text : stored.text;
          const patches = wholeNotePatches(current.source, text);
          if (patches.length === 0) return clearStored();
          const saved = await host.editNote({ path: current.path, revision: current.revision, patches });
          if (id === request.current) acceptNote(saved);
          else {
            // Opened again meanwhile: that open may have read the file before this save, or after a later one.
            saves.current.set(saved.path, (saves.current.get(saved.path) ?? 0) + 1);
            void readLatest(saved.path).then(acceptNote, () => undefined);
          }
          await clearStored();
          rememberWorking(host, vaultKey, saved);
          if (outcome.action === "merged") setStatus("Merged with changes made elsewhere.");
        })().catch(() => undefined);
        // The live-preview editor may have restored the same draft first:
        // a revision conflict here is benign, and an unhandled rejection
        // would surface as a page error in the browser checks.
      }
      if (options) {
        setNoteActivation(id);
        openFileTab(fileTab(current.path, isSheet(current.path) ? "table" : isCanvas(current.path) ? "canvas" :
          isDrawingPath(current.path) ? "drawing" : "file"), options.index, options.restoring);
        setAnchor(options.anchor ? { ...options.anchor, nonce: Date.now() } : undefined);
      }
    } catch (error) {
      if (id === request.current) {
        const text = errorMessage(error);
        if (/NotFoundError|could not be read|not_found/i.test(text)) {
          // A still-open tab must explain a delete made elsewhere without
          // showing the host's raw storage error. Restore is offered only
          // when the file really is in the vault trash.
          void (async () => {
            const entries = await host.listTrash?.().catch(() => []) ?? [];
            const trashed = entries.find((entry) => entry.originalPath === notePath);
            if (id !== request.current) return;
            setMissingNote({ path: notePath, trashPath: trashed?.trashPath });
            setStatus(missingNoteCopy(t, Boolean(trashed)));
          })();
        } else failedOpen(text, (error as { detail?: unknown } | null)?.detail);
      }
    } finally {
      if (id === request.current) setOpening(false);
    }
  }

  /** Set for the next openPath when nobody asked to see that page: Settings in front of it stay. */
  const behindSettings = useRef(false);

  async function openPath(nextPath: string, at?: Anchor, index?: number, restoring?: Tab, asked?: FileRequest) {
    const behind = behindSettings.current;
    behindSettings.current = false;
    if (!behind) settingsBridge.current.leave?.();
    if (working || (activeTab.workbook && !await saveWorkbook())) return;
    if (mobile && nextPath !== activeTab.path && isUnsaved(activeTab.path) && !await mayLeave([findFile(activeTab.path)!])) return;
    if (activeTab.workbook && !restoring && index === undefined) {
      restoring = workspace.tabs.find((tab) => tab.path === nextPath && !tab.workbook) ?? fileTab(nextPath, "file");
    }
    setOpenFailure(null);
    // `Note.md#Heading` and `Note.md#^block`, as canvas file cards name them.
    const hash = /^(.*?\.(?:md|csv|base|canvas|pdf))#(.*)$/i.exec(nextPath);
    if (hash && !at) {
      nextPath = hash[1];
      at = hash[2].startsWith("^") ? { block: hash[2].slice(1) } : { heading: hash[2].split("#").pop() };
    }
    // A note opened from the Graph lives in Context until the main tab moves
    // to another note; it must not stay pinned across tab changes.
    if (beside && !beside.kept && NOTE_LIKE.test(nextPath) && nextPath !== beside.path) {
      besideRequest.current++;
      setBeside(null);
    }
    const id = ++request.current;
    const basePath = /\.base$/i.test(nextPath);
    if (basePath) {
      openFileTab(fileTab(nextPath, "table", index === undefined ? 0 : activeTab.history?.entries[index]?.baseView ?? 0), index, restoring);
      setOpening(false);
      return;
    }
    if (nextPath === note?.path && at && !attachment) {
      openFileTab(workspace.tabs.find((tab) => tab.path === nextPath && !tab.workbook) ?? fileTab(nextPath, "file"), index, restoring);
      setAnchor({ ...at, nonce: Date.now() });
      setView("preview");
      setOpening(false);
      return;
    }
    if (NOTE_LIKE.test(nextPath)) {
      await loadNote(nextPath, { request: id, anchor: at, index, restoring });
      return;
    }
    // A tab of the file itself stays that.
    // An annotation is shown in the PDF itself.
    if (objectShell && host.findFileWrapper && !pdfPlace(at)?.annotation && !asked && !restoring && index === undefined) {
      // A File object opens as its wrapper: the file above, the notes about it below.
      const wrapper = await host.findFileWrapper(nextPath).catch(() => null);
      if (wrapper && id === request.current) {
        await loadNote(wrapper, { request: id, anchor: at, index, restoring });
        return;
      }
    }
    setOpening(true);
    try {
      const kind = await kindOfFile(nextPath);
      if (id !== request.current) return;
      if (kind.kind === "image" || kind.kind === "pdf") arrange(nextPath, kind, asked ?? { path: nextPath, ...pdfPlace(at), spot: findFile(nextPath)?.state.spot, pictures: findFile(nextPath)?.state.pictures });
      setAttachment({ path: nextPath, kind });
      if (!isRemoteSource(nextPath)) setRecent((paths) => openedRecent(paths, nextPath));
      setStatus("");
      openFileTab(fileTab(nextPath, "file"), index, restoring);
    } catch (error) {
      if (id === request.current) failedOpen(errorMessage(error), (error as { detail?: unknown } | null)?.detail);
    } finally {
      if (id === request.current) setOpening(false);
    }
  }

  /** From a note, a drawing opens in a tab of its own beside the note's; a phone has one page and its Back. */
  function openFromNote(next: string, at?: Anchor) {
    // Pictures and PDFs too; in an object notebook a link leads to the File object about it.
    const [path, anchor] = next.split(/#(?=(?:page|annotation)=)/i);
    const place = pdfPlace(at) ?? placeIn(anchor);
    if ((!objectShell || place?.annotation) && hasFilePage(path)) { void showFile({ path, ...place }); return; }
    if (mobile || !isDrawingPath(next)) { void openPath(next, at); return; }
    const target = fileTab(next, "drawing");
    const from = activeTab.path ? { ...activeTab, history: undefined } : undefined;
    void openPath(next, undefined, undefined, workspace.tabs.find((tab) => tab.path === next)
      ?? { ...target, history: from && { entries: [from, target], index: 1 } });
  }

  const kindOfFile = async (path: string): Promise<FileKind> => isRemoteSource(path) ? { kind: "image", mime: "image/*" } : host.fileKind(path);
  /** What the tab of a file is to show. Unsaved marks keep the place they were begun for. */
  function arrange(path: string, kind: FileKind, { annotate, page, annotation, spot, pictures }: FileRequest): OpenFile {
    const file = openFile(path);
    file.kind = kind;
    const { annotating, unsaved, go } = file.state;
    file.set({ annotating: annotate || annotating, go: page ? { page, annotation } : go, ...(unsaved && file.state.spot ? {} : { spot: spot ?? null, pictures: pictures ?? [] }) });
    return file;
  }
  /** Opens a picture or a PDF in its own tab, the one it has already or one beside; a phone has one page and its Back. */
  async function showFile(asked: FileRequest) {
    const { path } = asked;
    if (mobile) { await openPath(path, undefined, undefined, undefined, asked); return; }
    const { history, ...from } = activeTab;
    const target = fileTab(path, "file");
    const open = workspace.tabs.find((tab) => tab.path === path && !tab.workbook);
    await openPath(path, undefined, undefined, open ?? { ...target, history: from.path ? { entries: [from, target], index: 1 } : undefined }, asked);
    const file = findFile(path);
    if (file && activeTab.path !== path) file.opener = activeTab.id;
  }
  /** Another file in the tab of `file`: the next picture of the note. */
  async function showInstead(file: OpenFile, asked: FileRequest) {
    const from = file.state.path;
    if (working || asked.path === from) return;
    if (file.state.unsaved && mobile && !await mayLeave([file])) return;
    if (!mobile && (file.state.unsaved || workspace.tabs.some((tab) => tab.path === asked.path && !tab.workbook))) { await showFile(asked); return; }
    stopOpening();
    const id = request.current;
    try {
      const kind = await kindOfFile(asked.path);
      if (id !== request.current) return;
      const next = arrange(asked.path, kind, asked);
      next.opener = file.opener;
      setAttachment({ path: asked.path, kind });
      setWorkspace((current) => replacePlace(current, from, fileTab(asked.path, "file")));
    } catch (error) { failedOpen(errorMessage(error), (error as { detail?: unknown } | null)?.detail); }
  }
  /** Its marks are in a new file now, and its tab goes on with that one. */
  function goOn(file: OpenFile, path: string) {
    const from = file.state.path;
    const kind: FileKind = file.kind?.kind === "image" ? { kind: "image", mime: /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg" } : file.kind!;
    file.kind = kind;
    file.set({ path });
    setAttachment((current) => current?.path === from ? { path, kind } : current);
    setWorkspace((current) => replacePlace(current, from, fileTab(path, "file")));
    setRecent((paths) => openedRecent(paths, path));
  }
  const files = useRef({ showFile, showInstead, goOn, acceptNote });
  files.current = { showFile, showInstead, goOn, acceptNote };
  const showFileNow = useCallback((asked: FileRequest) => void files.current.showFile(asked), []);
  const fileTools = useMemo<FileTools>(() => ({
    host, phone: mobile,
    instead: (file, asked) => void files.current.showInstead(file, asked),
    goOn: (file, path) => files.current.goOn(file, path),
    noteSaved: (saved) => files.current.acceptNote(saved),
    say: setStatus,
    filesChanged: refreshFiles,
    // Once the layer over the page is gone, or Back would only close that.
    leave: (file) => void mayLeave([file]).then((leave) => { if (leave) window.setTimeout(() => window.history.back(), 60); }),
  }), [host, mobile, refreshFiles]);
  /** Files with unsaved marks that are about to go, and the person's word on them. */
  const [leaving, setLeaving] = useState<{ files: OpenFile[]; answer: (leave: boolean) => void } | null>(null);
  useEffect(() => askWith((going) => new Promise((answer) => setLeaving((before) => {
    before?.answer(false);
    return { files: going, answer: (leave) => { setLeaving(null); answer(leave); } };
  }))), []);
  // Text that only this page shows, until somebody copies or answers it.
  const unanswered = useRef(false);
  unanswered.current = draftConflict !== null || Object.values(blockDrafts).some((drafts) => drafts.length > 0);
  useEffect(() => holdsLeave(() => unanswered.current ? t("leave.unanswered", "Something you wrote could not be saved. Answer the message above the note, then restart.") : null), []);
  // The browser's own question, only while there is something to lose.
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const look = () => { if (unsavedFiles().length || recorder.live) window.addEventListener("beforeunload", ask); else window.removeEventListener("beforeunload", ask); };
    look();
    const stops = [watchFiles(look), recorder.subscribe(look)];
    return () => { stops.forEach((stop) => stop()); window.removeEventListener("beforeunload", ask); };
  }, []);
  useEffect(() => () => forgetFiles(), [host, vaultKey]);
  // A recording is for this vault: what there is of it stays on the device and is offered when the vault opens again.
  useEffect(() => () => { void recorder.leave(); }, [host, vaultKey]);
  useEffect(() => {
    keepFiles(new Set([attachment?.path, ...workspace.tabs.flatMap((tab) => [tab.path, ...(tab.history?.entries.map(({ path }) => path) ?? [])])].filter((path) => path !== undefined)));
  }, [workspace, attachment]);
  useEffect(() => { void lookAtFiles(host, fileChanged); }, [host, filesVersion, attachment]);

  async function restoreTab(tab: Tab) {
    if (tab.path && tab.baseView === undefined) await openPath(tab.path, undefined, undefined, tab);
    else selectView(tab);
  }

  /** The tabs in the order they were last open. */
  const usedTabs = useRef<string[]>([]);
  useEffect(() => { usedTabs.current = [...usedTabs.current.filter((id) => id !== workspace.active).slice(-50), workspace.active]; }, [workspace.active]);

  /** The open file was deleted: what was there before it comes back. */
  function goFromGone(path: string) {
    const { workspace } = menuState.current;
    const next = (mobile ? null : leaveGone(workspace, path)) ?? closeTab(workspace, workspace.active, homeTab, usedTabs.current);
    setWorkspace(next);
    const target = next.tabs.find((tab) => tab.id === next.active);
    if (!target?.path || target.baseView !== undefined) return;
    if (NOTE_LIKE.test(target.path)) void loadNote(target.path, { request: ++request.current, restoring: target });
    else {
      behindSettings.current = true;
      void openPath(target.path, undefined, undefined, target);
    }
  }

  /** Tabs closed in this window, the last one at the end. */
  const closedTabs = useRef<{ tab: Tab; index: number }[]>([]);
  function rememberClosed(tabs: readonly Tab[], ids: readonly string[]) {
    tabs.forEach((tab, index) => { if (ids.includes(tab.id) && !tab.workbook && tab.id !== homeTab.id) closedTabs.current.push({ tab, index }); });
    closedTabs.current = closedTabs.current.slice(-20);
  }
  async function reopenClosed() {
    const { workspace, busy } = menuState.current;
    if (busy || (activeTab.workbook && !await saveWorkbook())) return;
    const back = reopenTab(workspace, closedTabs.current);
    if (!back) return;
    setWorkspace(back.workspace);
    await restoreTab(back.tab);
  }

  /** Answers false when the tab stays. */
  async function removeTab(id: string): Promise<boolean> {
    if (busy || (id === activeTab.id && activeTab.workbook && !await saveWorkbook())) return false;
    const file = findFile(menuState.current.workspace.tabs.find((tab) => tab.id === id && !tab.workbook)?.path);
    if (file?.state.unsaved && !await mayLeave([file])) return false;
    // As they are after that question.
    const { workspace } = menuState.current;
    const next = closeTab(workspace, id, homeTab, usedTabs.current);
    rememberClosed(workspace.tabs, [id]);
    if (workspace.active === id && next.active !== id) {
      const closed = workspace.tabs.find((tab) => tab.id === id)!;
      // The phone goes on with another open note; its home pages are no tabs to land on.
      const target = (file && openerOf(next.tabs, closed, file.opener)) ?? (mobile && !closed.workbook ? nextOpen(workspace, id) : null)
        ?? next.tabs.find((tab) => tab.id === next.active) ?? QUICK;
      next.active = target.id;
      setWorkspace(next);
      if (target.path && target.baseView === undefined) {
        if (NOTE_LIKE.test(target.path)) await loadNote(target.path, { request: ++request.current, restoring: target });
        else {
          behindSettings.current = true;
          await openPath(target.path, undefined, undefined, target);
        }
      }
    } else setWorkspace(next);
    return true;
  }

  /** Asks what every open tab needs asked, and answers with the closing of them all; null when they stay. */
  async function clearTabs(): Promise<(() => void) | null> {
    if (busy || (activeTab.workbook && !await saveWorkbook())) return null;
    const files = unsavedFiles().filter((file) => menuState.current.workspace.tabs.some((tab) => tab.path === file.state.path && !tab.workbook));
    if (files.length && !await mayLeave(files)) return null;
    return () => {
      const { tabs } = menuState.current.workspace;
      rememberClosed(tabs, tabs.map((tab) => tab.id));
      request.current += 1;
      setWorkspace({ tabs: [homeTab], active: homeTab.id });
    };
  }

  /** The phone's switcher: the same tabs, in a sheet. */
  const phoneTabs: PhoneTabs = {
    workspace,
    choose: (tab) => {
      if (working) return;
      setAsked({ path: place(tab) ?? (tab.id === SEARCH.id ? "deep-search" : tab.id) });
      void restoreTab(tab);
    },
    close: (tab) => removeTab(tab.id),
    add: async () => {
      if (busy) return false;
      const file = findFile(activeTab.path);
      if (file?.state.unsaved && !await mayLeave([file])) return false;
      setWorkspace((current) => blankTab(current, homeTab));
      return true;
    },
    clear: clearTabs,
  };

  const [trashUndo, setTrashUndo] = useState<{ trashPath: string; path: string } | null>(null);
  const [missingNote, setMissingNote] = useState<{ path: string; trashPath?: string } | null>(null);

  async function undoTrashDelete() {
    if (!trashUndo || !host.restoreFromTrash || busy) return;
    setWorking(true);
    try {
      const restored = await host.restoreFromTrash(trashUndo.trashPath);
      setTrashUndo(null);
      setStatus(restored.taken
        ? t("trash.restoredTaken", "Restored as {path} (the original name was taken).", { path: restored.path })
        : t("trash.restored", "Restored {path}.", { path: restored.path }));
      setFilesVersion((version) => version + 1);
      await openPath(restored.path);
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  /**
   * TrashView restored the file and updated its list. Refresh the Explorer
   * tree first, then openPath clears the status on every open, so announce the
   * restore only after it settles and drop the now-useless "Moved to Trash ·
   * Undo" (R11).
   */
  function afterTrashRestore(path: string, showNote?: (path?: string) => void) {
    setTrashUndo(null);
    // The restored file changes the file list: refresh it before opening the
    // note so an expanded folder shows the note without a manual reload.
    refreshFiles();
    void openPath(path).then(
      () => {
        setStatus(t("trash.restored", "Restored {path}.", { path }));
        showNote?.(path);
      },
      (error: unknown) => setStatus(errorMessage(error)),
    );
  }

  /** Shows a note in the side panel. One opened from the Graph gives way to the next note of the main page; one that was asked for stays. */
  async function openBeside(path: string, fromGraph = false) {
    settingsBridge.current.leave?.();
    if (mobile || !/\.md$/i.test(path) || isDrawingPath(path)) { await openPath(path); return; }
    const id = ++besideRequest.current;
    const kept = !fromGraph;
    setBeside({ path, kept });
    setContextRequest((current) => current + 1);
    try {
      const snapshot = await readLatest(path);
      if (id !== besideRequest.current) return;
      if (isDrawing(snapshot.source)) { setBeside(null); await openPath(path); }
      else setBeside({ path, kept, note: snapshot });
    } catch (error) {
      if (id === besideRequest.current) setBeside({ path, kept, error: errorMessage(error) });
    }
  }

  /** The note of a tab goes to the side panel, and its tab closes. */
  async function moveBeside(id: string) {
    const path = workspace.tabs.find((tab) => tab.id === id)?.path;
    if (busy || !path) return;
    await removeTab(id);
    await openBeside(path);
  }

  function chooseFile(path: string, besideRequested = false) {
    void (besideRequested ? openBeside(path) : openPath(path));
  }

  useEffect(() => {
    const previous = startingTab.current;
    startingTab.current = undefined;
    if (previous?.path && previous.baseView === undefined) {
      behindSettings.current = true;
      void restoreTab(previous);
    }
  }, []);

  /** The note as it is after every save of this window: one that ended during the read is read again. */
  async function readLatest(path: string): Promise<Snapshot> {
    for (let attempt = 0; ; attempt += 1) {
      const before = saves.current.get(path);
      const read = await host.readNote(path);
      if (saves.current.get(path) === before || attempt === 4) return read;
    }
  }

  readOpen.current = async (path) => {
    if (!openNow.current.includes(path)) return;
    try {
      const latest = await readLatest(path);
      if (!openNow.current.includes(path)) return;
      if (path !== noteRef.current?.path || latest.revision !== noteRef.current.revision || beside?.path === path) acceptNote(latest);
    } catch (error) {
      // Deleted on another device: say so, as opening it would.
      if (path === noteRef.current?.path && /NotFoundError|not_found/i.test(errorMessage(error)) && !isUnsaved(path)) void loadNote(path);
    }
  };

  /** Sync wrote something: the open notes follow their files, with no other sign than the new text. */
  function reread() { for (const path of new Set(openNow.current)) openFollows(path); }

  function acceptNote(saved: Snapshot) {
    saves.current.set(saved.path, (saves.current.get(saved.path) ?? 0) + 1);
    setNote((current) => current?.path === saved.path ? saved : current);
    setBeside((current) => current?.path === saved.path ? { ...current, note: saved } : current);
  }


  const source = note ? visibleSource(note.source) : "";
  // An Excalidraw drawing (an `.excalidraw.md` note) is read-only here.
  const drawing = !!note && (isDrawingPath(note.path) || (/\.md$/i.test(note.path) && isDrawing(note.source)));
  const isText = view === "preview" && !!note && !isSheet(note.path) && !isCanvas(note.path) && !drawing;
  const notePage = useCallback((section: HTMLElement | null) => markText(section, isText), [isText]);
  /** The way back from a drawing to the note it was opened from; the note's own tab when it is still there. */
  const drawingFrom = drawing ? historyTarget(activeTab, -1) : undefined;
  function leaveDrawing() {
    if (busy || !drawingFrom) return;
    if (!drawingFrom.path) { goHistory(-1); return; }
    const open = workspace.tabs.find((tab) => tab.id !== activeTab.id && tab.path === drawingFrom.path);
    if (!open) { goHistory(-1); return; }
    setWorkspace((current) => ({ ...current, tabs: current.tabs.filter((tab) => tab.id !== activeTab.id) }));
    void restoreTab(open);
  }

  // In Preview, a first H1 that says the file's name is the note's title: a
  // page heading above it would be the title twice. One that says something
  // else is a heading of the text, under the name.
  const richPage = !!note && view === "preview" && !isSheet(note.path) && !isCanvas(note.path) && !drawing;
  const reading = useNoteReading(host, note ?? null);
  // Not known yet: no name either, or a note with its title in the text would show both for a moment.
  const templateType = note && objects.types.find((type) => type.template === note.path || type.templates?.includes(note.path));
  const isTemplate = !!templateType;
  const typePattern = reading?.type ? objects.types.find(({ name }) => name === reading.type)?.file_name : undefined;
  // No rename to the heading is on its way, and it is not what a type's pattern (like `{{date}} {{title}}`) or a day adds to.
  const namedOtherwise = !!reading && !hasCaptureName(note!.path) && titled !== note!.path && titleCommit !== note!.path
    && !namedForTitle(reading.heading, fileStem(note!.path), typePattern);
  const titleInBody = richPage && (reading ? reading.heading !== null && (!namedOtherwise || isTemplate) : /\.md$/i.test(note.path));
  // A note shown with its title as the first H1 is tracked for renames.
  useEffect(() => {
    // Only what is read from this very text may change what the file is called.
    if (!note || reading?.source !== note.source || !canWrite || !host.moveNote || view !== "preview" || !/\.md$/i.test(note.path)
      || isDrawingPath(note.path) || isDrawing(note.source)) return;
    if (titledRef.current !== note.path && titleCommit !== note.path
      && isTitleHeading(reading.heading, fileStem(note.path))) {
      titledRef.current = note.path;
      patternTitles.current.delete(note.path);
      setTitled(note.path);
      return;
    }
    // A type that adds a day to the title, as meetings once did: the file follows the title in its name.
    const { heading } = reading;
    if (titledRef.current !== note.path && titleCommit !== note.path && heading && (addsToTitle(typePattern) || reading.type === "Meeting" && datedForTitle(fileStem(note.path), heading)) && retitledFile(fileStem(note.path), heading, `${heading} 2`)) {
      titledRef.current = note.path;
      patternTitles.current.set(note.path, heading);
      setTitled(note.path);
    }
  }, [note, reading, canWrite, host, view, titleCommit, typePattern]);
  // Canvases and drawings are never edited as raw text here.
  const canWriteSource = canWrite && !!note && !isCanvas(note.path) && !drawing;

  // Fetch the editor's chunk once the window stands, and the Source view's
  // once a note is open, while the page is idle: the first note opens as fast
  // as the next one, and switching to Source shows the editable field at once,
  // not a read-only placeholder that would swallow the first tap or keystroke.
  const hasNote = !!note;
  useEffect(() => whenIdle(() => void loadRichEditor().catch(() => undefined), 300), []);
  useEffect(() => hasNote ? whenIdle(() => void loadSourceEditor().catch(() => undefined), 1500) : undefined, [hasNote]);

  // Captures made outside the page (the phone's capture screen, a share) landed in the Inbox.
  useEffect(() => onCaptures?.((problem) => { refreshFiles(); if (problem) setStatus(problem); }), [onCaptures, refreshFiles]);
  // A widget on the phone's home screen ticked tasks, or was tapped.
  const [tapped, setTapped] = useState<{ opening: WidgetOpening } | null>(null);
  useEffect(() => onTasksWidget?.(({ ticked, open }) => {
    if (ticked) refreshFiles();
    if (open) setTapped({ opening: open });
  }), [onTasksWidget, refreshFiles]);
  const noteTap = tapped?.opening.kind === "note" || tapped?.opening.kind === "daily";
  const tasksReady = tasks.enabled && tasks.tasks !== null && !busy;
  useEffect(() => {
    // The window for a task needs the list, which is still loading when the tap started the app.
    if (!tapped || (noteTap ? busy : !tasksReady)) return;
    setTapped(null);
    void showTapped(tapped.opening);
  }, [tapped, noteTap, busy, tasksReady]);
  async function showTapped(opening: WidgetOpening) {
    // What is being written in an open window must not make way for the tap.
    if (document.querySelector("dialog[open], .phone-sheet")) { taskNotice({ text: t("tasks.widgetWaits", "Finish what is open here first, then tap the widget again."), problem: true }); return; }
    if (opening.kind === "add") { openTaskDialog(); return; }
    if (opening.kind === "daily") { openDaily(); return; }
    if (opening.kind === "note") { if (opening.path) await openPath(opening.path); return; }
    selectView(TASKS);
    if (opening.kind !== "task") return;
    try {
      // Asked now: the list on the screen can be older than the tick just made.
      const task = widgetTask((await findTasks(host, { global_filter: tasks.filter || null, today: tasks.today, paths: opening.task ? [opening.task.task.path] : [] })).tasks, opening);
      if (task) openTaskDialog({ task });
      else setStatus(t("tasks.widgetGone", "This task has changed since the home screen showed it. Look for it here."));
    } catch (problem) { setStatus(errorMessage(problem)); }
  }
  // System file drops (desktop): imports already landed natively; refresh
  // the tree and say where each file went.
  useEffect(() => onFileDrop?.((path) => { refreshFiles(); setStatus(t("files.imported", "Imported {path}.", { path })); }), [onFileDrop, refreshFiles]);
  /** Whether the graph, the Tasks view, the Inbox view, or the Daily view replaces the note. */
  const overlay = graphOn || tasksOn || inboxOn || dailyOn || quickOn || hearthOn || searchOn || aiOn;
  const noteShown = note?.path === activeTab.path && !base && !overlay && !attachment;
  /** The attachment shown now, or null while a base, the graph, or the tasks are shown. */
  const shownAttachment = attachment && attachment.path === activeTab.path && !base && !overlay ? attachment : null;
  /** A picture from the internet is no file of the vault. */
  const remotePicture = !!shownAttachment && isRemoteSource(shownAttachment.path);
  const shownFile = shownAttachment && (shownAttachment.kind.kind === "image" || shownAttachment.kind.kind === "pdf") ? findFile(shownAttachment.path) ?? openFile(shownAttachment.path) : null;
  if (shownFile) shownFile.kind = shownAttachment!.kind;
  // The phone's "Links & info" sheet also closes when another attachment opens.
  useEffect(() => setNoteSheet(false), [shownAttachment?.path]);
  /** The side panel names what it inspects. */
  const panelTitle = graphOn ? GRAPH.label : tasksOn ? t("panel.tasks", "Tasks") : inboxOn ? t("panel.inbox", "Inbox")
    : dailyOn ? t("panel.daily", "Daily") : trashOn ? TRASH.label : hearthOn ? HEARTH.label : quickOn ? QUICK.label
    : base ? t("panel.base", "Base") : shownAttachment ? isArtifactPath(shownAttachment.path) ? t("objects.artifact", "Artifact") : t("panel.attachment", "Attachment")
    : noteShown && note ? kindOf(note.path) : t("panel.details", "Details");
  /** What the AI chat sees of the app: the note last open, opening notes, and reloading after its changes. */
  const agentProps: AgentProps = {
    host, notePath: note?.path ?? null, canWrite,
    ...(homeView === "hearth" && canMake && host.hearthCardWrite ? { onHearth: (card) => { sendToHearth(card); if (!mobile) selectView(HEARTH); } } : {}),
    onOpen: (next: string) => void openPath(next),
    onChanged: noteWritten,
  };
  const openAiPage = useRef<Parameters<typeof onOpenAi>[0]>(() => {});
  openAiPage.current = (target) => {
    if (target.ask) {
      openAiBeside();
      void askAssistant(host, target.ask, { notePath: note?.path, changed: agentProps.onChanged }).catch((error) => setStatus((error as Error)?.message ?? String(error)));
      return;
    }
    if (!target.skill) { if (!mobile) selectView(AI); return; }
    void loadSkills(host).then((skills) => {
      const skill = withReady(skills).find((item) => item.name === target.skill);
      if (!skill) return;
      openAiBeside();
      return runSkill(host, skill, { notePath: note?.path, selection: target.selection, changed: agentProps.onChanged });
    }).catch((error) => setStatus((error as Error)?.message ?? String(error)));
  };
  useEffect(() => onOpenAi((target) => openAiPage.current(target)), []);
  const context: PanelContext = {
    capabilities, openPath, reread, busy, setBusy: setWorking, note: noteShown ? note : undefined, queue, setQueue, recoveryId, setRecoveryId, view,
    refreshFiles, openTrash: () => { settingsBridge.current.leave?.(); selectView(TRASH); },
  };
  const vaultTop = <VaultSwitcher name={subtitle ?? t("vault.local", "Local vault")}
    kind={capabilityHost !== host ? t("vault.opening", "Opening…") : !canWrite ? t("vault.readOnly", "Read-only") : syncedVault ? t("vault.synced", "Synced vault") : t("vault.local", "Local vault")}
    current={vaultLocation} host={vaultSwitcher} onOpened={onVaultOpened} canOfferEditing={externalVault && !canWrite} look={vaultLook.look} />;
  const pinDrag = useReorder(pins?.length ?? 0, (from, to) => void changePins(() => host.movePinned!(pins![from].path, to)));
  const pinnedNotes = host.listPinned && (!!pins?.length || pinError) && <SideSection id="pinned" title={t("workspace.pinned", "Pinned")}>
      {pins?.map((pin, index) => <div className="pin-row" key={pin.path} {...(canPin && host.movePinned && !pinBusy && !mobile ? pinDrag(index) : {})}>
        <button type="button" className="row" title={shownPath(pin.path)} disabled={working || pin.missing}
          aria-current={pin.path === note?.path} onClick={(event) => chooseFile(pin.path, event.ctrlKey)}>
          <FileIcon path={pin.path} name={isArtifactPath(pin.path) ? "artifact" : undefined} /><span>{noteName(pin.path)}</span>
          {pin.missing && <small>{t("pins.missing", "Missing")}</small>}
        </button>
        {canPin && <details>
          <summary className="icobtn" aria-label={t("pins.options", "Pin options for {note}", { note: noteName(pin.path) })}>
            <Icon name="dots" />
          </summary>
          <div className="pin-tools">
            {host.movePinned && <>
              <button type="button" className="secondary" disabled={pinBusy || index === 0}
                onClick={() => void changePins(() => host.movePinned!(pin.path, index - 1))}>{t("pins.moveUp", "Move up")}</button>
              <button type="button" className="secondary" disabled={pinBusy || index + 1 === pins.length}
                onClick={() => void changePins(() => host.movePinned!(pin.path, index + 1))}>{t("pins.moveDown", "Move down")}</button>
            </>}
            <button type="button" className="secondary" disabled={pinBusy}
              onClick={() => void changePins(() => host.unpin!(pin.path))}>{t("pins.unpin", "Unpin note")}</button>
          </div>
        </details>}
      </div>)}
      {pinError && <p className="notice" role="alert">{pinError}</p>}
    </SideSection>;
  function renderHearth(parts?: HomeParts) {
    if (capabilityHost !== host) return <p role="status">{t("hearth.loading", "Loading Hearth…")}</p>;
    const usage = hearthUsage(vaultKey ?? "");
    return <Hearth key={vaultKey} host={host} vaultKey={vaultKey ?? ""} vaultSwitcher={vaultSwitcher} canWrite={canMake} phone={mobile} phoneParts={parts}
      refresh={filesVersion} recent={[...new Set([...recent, ...usage.recent])]} frequent={usage.frequent} selectedNotePath={note?.path}
      commands={switcherCommands} session={hearthSession.current.state} shortcutLabel={shortcutLabel}
      onDeepSearch={searchDeeper}
      defaultSession={Boolean(externalVault && !canWrite)}
      openNote={(path, at) => { void openPath(path, at); if (path === activeTab.path) parts?.showNote(); }}
      openTasks={() => selectView(TASKS)}
      onVaultChanged={refreshFiles} />;
  }
  function renderPhoneQuick(parts: HomeParts) {
    return <PhoneQuick parts={parts} vault={vaultTop} status={statusSlot?.(context)} recent={recent} typeOf={switcherType}
      onOpen={(path) => { void openPath(path); if (path === activeTab.path) parts.showNote(); }} />;
  }
  // A table on the whole screen lies over its note: Back closes it, unless it cannot be saved.
  usePhoneLayer(mobile && !!activeTab.workbook, () => { void removeTab(activeTab.id); return false; });
  const noteTab = activeTab.workbook ? workspace.tabs.find((tab) => tab.path === activeTab.path && !tab.workbook) ?? activeTab : activeTab;
  const phonePanels: MobilePanel[] = [
    { id: "search", label: t("search.submit", "Search"), render: (showNote, back) => <MobileSearch host={host} back={back} recent={recent}
      typeOf={switcherType} commands={switcherCommands} open={(path, at) => { void openPath(path, at); if (path === activeTab.path) showNote(); }}
      onDeepSearch={(query) => { searchDeeper(query); showNote(); }} /> },
    ...(host.listTrash ? [{ id: TRASH.id, label: TRASH.label, render: (showNote: (path?: string) => void) => (
        <TrashView host={host} canWrite={canMake} refresh={filesVersion}
          onRestored={(path) => afterTrashRestore(path, showNote)}
          onStatus={setStatus} />) }] : []),
    ...(statusSlot ? [{
      id: "sync", label: "Sync",
      render: () => (
        <div className="mobile-sync">
          {statusSlot(context)}
          <p className="instruction">Sync setup and details are in Settings.</p>
        </div>
      ),
    }] : []),
    ...(mobilePanels?.(context) ?? []),
  ];
  /** The properties of an open canvas, drawing or table; a note has its own on its page. */
  const fileProperties = (onOpen: (path: string) => void) => note && <PropertiesSection><Suspense fallback={null}>
      <FileProperties key={note.path} host={host} path={note.path} revision={note.revision} refresh={filesVersion} canWrite={canWrite}
        onOpen={onOpen} onImported={refreshFiles} onChanged={() => {
          refreshFiles();
          // A drawing that is a note has another text now.
          if (/\.md$/i.test(note.path)) void host.readNote(note.path).then((saved) => setNote((current) => current?.path === saved.path ? saved : current), () => {});
        }} /></Suspense></PropertiesSection>;
  const phoneNote = !!note && noteShown && !activeTab.workbook;
  const templateOrigin = useRef<{ path: string; settings: boolean; view: number } | null>(null);
  const templateSave = useRef<() => Promise<boolean>>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState(false);
  useEffect(() => setTemplateError(false), [noteActivation]);
  function openTemplate(path: string, settings: boolean) {
    templateOrigin.current = { path, settings, view: base?.base === editedType?.base ? base?.view ?? 0 : 0 };
    if (mobile) setTypeOpen(null);
    void openPath(path);
  }
  async function saveTemplate() {
    if (!note || !templateType || !templateSave.current || savingTemplate) return;
    const origin = templateOrigin.current?.path === note.path ? templateOrigin.current : null;
    const id = request.current;
    setSavingTemplate(true);
    setTemplateError(false);
    setStatus("");
    try {
      const saved = await templateSave.current();
      if (request.current !== id || noteRef.current?.path !== note.path) return;
      if (!saved) { setTemplateError(true); return; }
      if (origin?.settings) {
        setTypeShown({ name: templateType.name });
        settingsBridge.current.open?.("objects");
      } else {
        pickBaseView({ base: templateType.base, view: origin?.view ?? 0 });
        setTypeOpen(templateType.name);
      }
    } catch (problem) {
      setStatus(errorMessage(problem));
      setTemplateError(true);
    } finally {
      setSavingTemplate(false);
    }
  }
  // The type's own template goes with the type: it is not renamed, retyped or deleted on its own.
  const isDefinition = objectShell && !!note && objects.types.some((type) => type.template === note.path);
  const canDelete = !!note && canWrite && !!host.deleteNote && !isDefinition && movesAsNote(note.path) && !/\.base$/i.test(note.path);
  const deleteLabel = note && /\.md$/i.test(note.path) ? t("note.deleteTitle", "Delete this note…") : t("file.delete", "Delete…");
  const previewLabel = note ? (isSheet(note.path) ? "Grid" : isCanvas(note.path) ? "Canvas" : drawing ? "Drawing" : "Preview") : "Preview";
  const phoneMenu: MobileMenuItem[] = phoneNote ? [
    { id: "links-info", label: linksAndInfo(), icon: "link", onSelect: () => setNoteSheet(true) },
    ...(/\.md$/i.test(note.path) && !drawing ? [{ id: "find", label: t("find.title", "Find in note"), icon: "search" as const, onSelect: () => setFinding((count) => count + 1) },
      { id: "export-pdf", label: t("pdf.command", "Export to PDF…"), icon: "download" as const, onSelect: () => setExportingPdf(true) }] : []),
    { id: "view-preview", label: previewLabel, icon: "file", checked: view === "preview", onSelect: () => setView("preview") },
    { id: "view-source", label: "Source", icon: "type", checked: view === "source", onSelect: () => setView("source") },
    ...(isCanvas(note.path) && view === "preview" ? (["png", "svg"] as const).map((format) => (
      { id: `export-${format}`, label: exportName(format), icon: "download" as const, onSelect: () => saveCanvas(note.path, format) })) : []),
    ...(host.listLocalVersions || host.listNoteVersions ? [{
      id: "history", label: t("history.title", "Version history"), icon: "history" as const,
      onSelect: () => setHistoryPath(note.path),
    }] : []),
    ...(canPin && pins && /\.md$/i.test(note.path) ? [{
      id: "pin", label: pinLabel, icon: "pin" as const, disabled: pinBusy, onSelect: () => togglePin(note.path),
    }] : []),
    ...(host.share && isPlainNote(note.path) ? [{
      id: "share-note", label: t("share.menu", "Share…"), icon: "people" as const, onSelect: () => setSharing(note.path),
    }] : []),
    ...(canWrite && host.moveNote && !isDefinition ? [{
      id: "rename-move", label: t("note.renameMove", "Rename or move…"), icon: "file" as const,
      onSelect: () => setOrganising({ what: "rename", path: note.path }),
    }] : []),
    ...(canWrite && objectShell && !isTemplate && host.previewTypeChange && /\.md$/i.test(note.path) ? [{
      id: "change-type", label: t("objects.changeTypeCommand", "Change type…"), icon: "objects" as const,
      onSelect: () => setChangingType(true),
    }] : []),
    ...(canWrite && objectShell && !isTemplate && host.previewBulkChange && /\.md$/i.test(note.path) ? [{
      id: "merge-object", label: t("bulk.mergeCommand", "Merge with another object…"), icon: "link" as const,
      onSelect: () => setMerging(true),
    }] : []),
    ...(canDelete ? [{
      id: "delete-note", label: deleteLabel, icon: "trash" as const, danger: true,
      onSelect: () => setOrganising({ what: "delete", path: note.path }),
    }] : []),
  ] : shownAttachment && !remotePicture ? [
    { id: "links-info", label: linksAndInfo(), icon: "link", onSelect: () => setNoteSheet(true) },
  ] : [];
  const phoneDock: MobileDockItem[] = [
    {
      id: "inbox", label: "Inbox", icon: "inbox", visible: inboxStatus.enabled,
      badge: inboxStatus.count ?? undefined,
      render: ({ showNote }) => (
        <InboxView host={host} canWrite={canMake} refresh={filesVersion} objectTypes={objectShell ? objects.types : null} selectedPath={null}
          onSelect={() => {}} inlineDetails
          onOpen={(path) => { void openPath(path); showNote(path); }}
          onProcessed={() => setFilesVersion((version) => version + 1)} />
      ),
    },
    {
      id: "tasks", label: "Tasks", icon: "tasks", visible: tasks.enabled,
      badge: tasks.tasks ? openCount(tasks.tasks, tasks.cut) : undefined,
      onSelect: () => void tasks.reload(),
      render: ({ showNote }) => (
        <TaskStoreContext.Provider value={taskStore && { ...taskStore, open: (task) => { taskStore.open(task); showNote(task.path); } }}>
          <TasksView state={tasks} />
        </TaskStoreContext.Provider>
      ),
    },
    {
      id: "daily", label: "Daily", icon: "calendar", visible: dailyEnabled,
      onSelect: () => setDailyDay(today),
      render: ({ showNote }) => (
        <DailyView version={filesVersion} host={host} objects={pageObjects} canWrite={canMake} day={dailyDay} onDay={setDailyDay} today={today}
          onInfo={setDailyInfo} onStatus={setStatus} onRecovery={setRecoveryId} inlineStatus
          openPath={(next, at) => { void openPath(next, at); showNote(next); }}
          onCreated={() => setFilesVersion((version) => version + 1)} />
      ),
    },
    {
      id: "graph", label: GRAPH.label, icon: "graph",
      render: ({ showNote }) => (
        <GraphView host={host} current={note?.path ?? null} refresh={filesVersion}
          onOpen={(next) => { void openPath(next); showNote(next); }} />
      ),
    },
    ...(mobileDock ?? []),
  ];
  const creationAvailable = canCreateNote || canCreateObject;
  // An object notebook: New <type> only (last used first, Note by default), then a table, a drawing and a canvas.
  const objectEntries = () => newMenuEntries(canCreateObject ? typesInOrder(objects.types, arranging.arrangement.order) : [], lastObjectType(),
    { drawing: !!host.createDrawing, files: !!host.importAttachment, recording: !!host.recordings, types: !!host.createObjectType,
      templates: { table: templatesFor("tables").slice(1), canvas: templatesFor("canvases").slice(1), drawing: templatesFor("drawings").slice(1), artifact: templatesFor("artifacts").slice(1) } }, t);
  /** What a folder notebook can make beside notes. */
  const fileEntries = () => newFileEntries({ drawing: !!host.createDrawing, files: !!host.importAttachment, recording: !!host.recordings }, t);
  async function sourcePhoto(insert: (text: string) => Promise<boolean>) {
    const native = phoneNative();
    if (!native || !note) return;
    try {
      const where = await photoIntoNote(native, note.path, insert);
      if (where) refreshFiles();
      if (where === "inbox") setStatus(t("capture.photoInbox", "The photo is in your Inbox."));
    } catch (problem) { setStatus(errorMessage(problem)); }
  }
  /** What the phone's add button can create. */
  const phoneItems = (): SheetItem[] => !canMake ? [] : objectShell
    ? objectEntries().map((entry) => ({ id: entryId(entry), label: entry.label, detail: entry.hint,
      icon: iconFor(entry.icon), iconColor: entry.color, disabled: busy, onSelect: () => newEntry(entry) }))
    : [
      ...(canCreateNote ? [{ id: "note", label: t("note.new", "New note"), icon: "file" as const, disabled: busy, onSelect: () => setCreatingNote(true) }] : []),
      ...(host.addTask ? [{ id: "task", label: t("tasks.new", "New task"), icon: "tasks" as const, disabled: busy, onSelect: () => openTaskDialog() }] : []),
      ...(canCreateObject ? objects.types.map((type) => ({ id: `type:${type.name}`, label: type.name, icon: iconFor(type.icon), iconColor: typeColor(type), disabled: busy,
        onSelect: () => setCreating({ type: type.name }) })) : []),
      ...fileEntries().map((entry) => ({ id: entryId(entry), label: entry.label, icon: iconFor(entry.icon), disabled: busy, onSelect: () => newEntry(entry) })),
    ];
  const phoneInbox = inboxStatus.enabled && canCapture;
  const overviewType = objectShell && base?.base ? objects.types.find((type) => type.base === base.base) : undefined;
  const fileKind = objectShell && base ? base.files ?? fileKindOfBase(base.base, objects.types.map((type) => type.base)) : null;
  const filesOverview = fileKind ? { kind: fileKind, ...fileKindLabel(fileKind, t), create: newFileOf(fileKind) } : undefined;
  const listType = canMake && canCreateObject ? overviewType : undefined;
  const noteType = objectShell && note && noteShown ? objects.types.find((type) => type.name === reading?.type) : undefined;
  const canEditTypes = objectShell && !!host.previewSchemaChange;
  const pageObjects = objectShell && objects.types.length ? { types: objects.types, onTypeChanged: canEditTypes ? (next: Said) => { setSaid(next); typesChanged(); } : undefined } : undefined;
  const typeChip = note && noteType && <TypeChip type={noteType} template={!isTemplate ? undefined : isDefinition ? null : noteName(note.path)} onOverview={() => void openPath(noteType.base)}
    onEditType={canEditTypes ? () => editType(noteType.name) : undefined}
    onChangeType={canWrite && !isTemplate && host.previewTypeChange ? () => setChangingType(true) : undefined} />;
  // A renamed type is read again under its new name; until then its panel stays as it was.
  const found = typeOpen === null ? undefined : objects.types.find((type) => type.name === typeOpen);
  if (found) lastType.current = found;
  const editedType = typeOpen === null ? null : found ?? lastType.current;
  const typePanelOn = !!editedType && !overlay && (base ? base.base === editedType.base : !!noteShown);
  // Another object, a canvas or a drawing came to the front: the panel was about the type of the one before.
  const shownType = templateType ?? noteType;
  const shownPlace = base ? null : noteShown ? note?.path : null;
  useEffect(() => {
    if (!shownPlace || !found || (/\.md$/i.test(shownPlace) && !drawing && (!shownType || shownType.name === found.name))) return;
    setTypeOpen(null);
  }, [shownPlace, shownType?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  function editType(name: string) {
    if (!mobile && typePanelOn && typeOpen === name) { setTypeOpen(null); return; }
    setTypeOpen(name);
    if (!mobile) setContextRequest((current) => current + 1);
  }
  /** A renamed type takes its overview along: the open tab follows it. */
  async function typeRenamed(from: string, to: string) {
    const old = (objects.types.find((type) => type.name === from) ?? lastType.current)?.base;
    const next = (await host.objectTypes!()).types.find((type) => type.name === to);
    await objects.reload();
    if (arranging.arrangement.order.includes(`type:${from}`)) arranging.arrange((now) => ({ ...now, order: renamedRow(now.order, from, to) }));
    if (old && next) retarget(old, next.base);
    setTypeOpen((current) => current === null ? null : to);
  }
  /** Something about a type changed, which may have written to the open object. */
  function typesChanged() {
    refreshFiles();
    const moved = movedObjects.current;
    movedObjects.current = new Map();
    if (note && noteShown) void loadNote(moved.get(note.path) ?? note.path);
  }
  /** Objects went to the folder of another type: open tabs and recent notes follow them. */
  const movedObjects = useRef<ReadonlyMap<string, string>>(new Map());
  function objectsMoved(moves: ReadonlyMap<string, string>) {
    movedObjects.current = moves;
    for (const [from, to] of moves) { fileMoved(from, to); refusedTexts(host, vaultKey).move(from, to); }
    setWorkspace((current) => {
      const open = new Set(current.tabs.flatMap((tab) => [tab.path, ...(tab.history?.entries.map((entry) => entry.path) ?? [])]));
      return [...open].reduce((next, path) => { const to = path && moves.get(path); return to ? retargetWorkspace(next, path, to) : next; }, current);
    });
    setRecent((paths) => [...new Set(paths.map((path) => moves.get(path) ?? path))]);
  }
  const typePanel = () => editedType && <Suspense fallback={<p role="status">{t("common.loading", "Loading…")}</p>}>
    <TypePanel host={host} types={objects.types} type={editedType} canWrite={canMake} refresh={filesVersion} onChanged={typesChanged} onRenamed={typeRenamed} onMoved={objectsMoved}
      onRemoved={(next) => { setTypeOpen(null); setSaid(next); }} onOpen={(path) => openTemplate(path, false)} />
  </Suspense>;
  // What the right-click menu knows of the open vault; always as it is now.
  useEffect(() => {
    const show = (id: string) => () => { settingsBridge.current.leave?.(); id === "daily" ? openDaily() : selectView(SEARCH); };
    const organise = (path: string, id: string, what: "rename" | "delete") => () => {
      const tab = workspace.tabs.find((entry) => entry.id === id);
      settingsBridge.current.leave?.();
      if (note?.path === path && noteShown) { setOrganising({ what, path }); return; }
      loadedPath.current = null;
      // A note that is gone does not open; the dialog must not fall on the one shown before.
      void (tab ? restoreTab(tab) : openPath(path)).then(() => { if (loadedPath.current === path) setOrganising({ what, path }); });
    };
    appMenu.current = {
      empty: () => {
        const items = busy ? [] : phoneItems();
        return [
          ...(items.length ? [{ id: "new", label: t("menu.new", "New"), icon: "plus" as const, items: items.map(({ id, label, icon, onSelect }) => ({ id: `new-${id}`, label, icon, run: onSelect })) }] : []),
          ...(dailyEnabled ? [{ id: "today", label: t("menu.today", "Today's note"), icon: "calendar" as const, run: show("daily") }] : []),
          "-",
          ...(note && noteShown && /\.md$/i.test(note.path) && !drawing ? [{ id: "find", label: t("find.title", "Find in note"), icon: "search" as const, run: () => setFinding((count) => count + 1) }] : []),
          { id: "search", label: t("menu.searchVault", "Search the vault"), icon: "search", run: show("search") },
          { id: "settings", label: t("settings.title", "Settings"), icon: "gear", run: () => settingsBridge.current.open?.() },
        ];
      },
      openBeside: mobile ? undefined : (path) => void openBeside(path),
      showInFolder: host.revealInFolder ? (path) => void host.revealInFolder!(path).catch((error) => setStatus(errorMessage(error))) : undefined,
      moveBeside: mobile ? undefined : (id) => void moveBeside(id),
      typeSettings: objectShell ? (name) => { setTypeShown({ name }); settingsBridge.current.open?.("objects"); } : undefined,
      openBehind: mobile ? undefined : (target, link, from) => {
        if (!link) { openBehind(target); return; }
        void host.resolveLink(from ?? note?.path ?? "", target).then((found) => {
          if (found) openBehind(found.path);
          else offerNow(target, from, openBehind);
        }).catch((error) => setStatus(errorMessage(error)));
      },
      openLinkBeside: mobile ? undefined : (target, from) => void host.resolveLink(from ?? note?.path ?? "", target).then((found) => {
        if (found) return openBeside(found.path);
        offerNow(target, from, (path) => void openBeside(path));
      }).catch((error) => setStatus(errorMessage(error))),
      tab: ({ id, path }) => {
        const type = objectShell && objects.types.some((entry) => entry.template === path);
        const can = canWrite && !busy && movesAsNote(path) && !type && NOTE_LIKE.test(path) && !/\.base$/i.test(path);
        return { rename: can && host.moveNote ? organise(path, id, "rename") : undefined, remove: can && host.deleteNote ? organise(path, id, "delete") : undefined };
      },
      share: host.share ? setSharing : undefined,
      say: setStatus,
    };
  });
  useEffect(() => () => { appMenu.current = null; }, []);
  const phone: PhoneApp = {
    tabs: phoneTabs, asked,
    home: homeView, hearthAvailable, pinned: mobile ? pinnedNotes : undefined,
    add: phoneInbox || phoneItems().length ? () => setCapturing(true) : undefined,
    ownTitle: phoneNote && !isSheet(note.path) && !isCanvas(note.path) && !drawing,
    links: phoneNote ? { open: () => setNoteSheet(true), count: <BacklinkCount host={host} path={note.path} revision={note.revision} refresh={filesVersion} /> }
      : shownAttachment && !remotePicture ? { open: () => setNoteSheet(true), count: null } : undefined,
    sourcePhoto: phoneNote && canWrite && phoneNative() ? (insert) => void sourcePhoto(insert) : undefined,
    vaults: vaultSwitcher && (() => setVaultSheet(true)),
    explorerMenu: canMake && !objectShell ? ([
      ["newNote", t("explorer.newNote", "New note"), "file", true], ["newNoteFromTemplate", t("explorer.newNoteFromTemplate", "New note from template"), "file", true],
      ["newBase", t("bases.newBase", "New base"), "table", !!host.createBaseFile], ["newFolder", t("files.newFolder", "New folder"), "folder", true],
      ["newDrawing", t("explorer.newDrawing", "New drawing"), "drawing", !!host.createDrawing], ["newRecording", t("slash.record", "Record audio"), "microphone", !!host.recordings], ["importFolder", t("files.importFolder", "Import a folder"), "inbox", !!host.importFolder],
    ] as const).filter((entry) => entry[3]).map(([command, label, icon]) => ({ id: command, label, icon, disabled: busy,
      onSelect: () => window.dispatchEvent(new CustomEvent("pkm-explorer-command", { detail: { command, path: "" } })) })) : [],
    create: listType && (listType.name === "File" ? newFileOf("files") : undefined) || listType && { label: t("bases.newOfType", "New {type}", { type: typeWord(listType) }), run: () => setCreating({ type: listType.name, ask: true }) }
      || (fileKind ? newFileOf(fileKind) : undefined),
  };
  function newButton() {
    if (objectShell) {
      const entries = objectEntries();
      return entries.length > 0 && <NewObjectButton entries={entries} types={[]} plain={false}
        disabled={busy || !canMake} onEntry={newEntry} onPick={(type) => setCreating({ type })} onNote={() => {}} />;
    }
    // Until the host has said which kind of notebook this is, a click would make an untyped note in an object notebook.
    return creationAvailable && <NewObjectButton types={canCreateObject ? objects.types : []} plain={canCreateNote}
      disabled={busy || !canMake || notebook === null} onPick={(type) => setCreating({ type })} onNote={() => setCreatingNote(true)} files={fileEntries()} onEntry={newEntry} />;
  }
  return (
    <ArtifactRuntimeContext.Provider value={{ vaultKey, recent, refresh: filesVersion, changed: fileChangedByPage }}>
    <NotebookKindContext.Provider value={notebook}>
    <TaskStoreContext.Provider value={taskStore}>
    <KnownObjects.Provider value={known}><OpenTag.Provider value={openTagNow}><FollowLink.Provider value={followNow}><OfferNote.Provider value={offerNow}><FileOpening.Provider value={showFileNow}>
    <Shell
      explorerLabel={objectShell ? t("objects.title", "Objects") : undefined}
      mobileDock={phoneDock}
      mobileHome={(parts) => homeView === "hearth" ? renderHearth(parts) : renderPhoneQuick(parts)}
      phone={phone}
      mobileDocPlace={`${workspace.tabs.indexOf(noteTab)}/${noteTab.history?.index ?? 0}`}
      mobileDocumentReturn={returnTo}
      mobileDocumentForward={!busy && historyTarget(activeTab, 1) ? () => { goHistory(1); } : undefined}
      mobileMenu={phoneMenu}
      mobileStatus={base ? "" : status}
      mobileTitle={searchOn ? SEARCH.label : graphOn ? GRAPH.label : tasksOn ? "Tasks" : inboxOn ? "Inbox" : dailyOn ? "Daily" : trashOn ? t("trash.title", "Trash")
        : base ? (base.base ? noteName(base.base).replace(/\.base$/i, "") : base.files ? fileKindLabel(base.files, t).label : base.tag ? `#${base.tag}` : "Views")
        : shownAttachment ? isArtifactPath(shownAttachment.path) ? noteName(shownAttachment.path) : baseName(shownAttachment.path) : note ? noteName(note.path) : "Frostflake"}
      mobileDocPath={shownAttachment?.path ?? (noteShown ? note?.path : undefined) ?? base?.base ?? (base ? place(base) : undefined) ?? (searchOn ? "deep-search" : graphOn ? "graph" : tasksOn ? "tasks" : inboxOn ? "inbox" : dailyOn ? "daily" : trashOn ? "trash" : null)}
      mobilePanels={phonePanels}
      titleBar={titleBar}
      initialSettings={initialSettings}
      vaultKey={vaultKey}
      settingsBridge={settingsBridge} onTabToSide={mobile ? undefined : (id) => void moveBeside(id)}
      activeTab={activeTab.id}
      tabPanelId={panelId}
      tabLabel={tabLabel(activeTab)}
      contextRequest={contextRequest}
      contextTitle={typePanelOn && !mobile ? t("objects.editType", "Edit type") : panelTitle}
      contextPeek={!!beside}
      contextCustomise={note && noteShown ? <CustomiseSections /> : undefined}
      contextHidden={searchOn || aiOn}
      onOpenAi={() => selectView(AI)}
      agent={agentProps}
      tabs={(settings) => <WorkspaceTabs
        workspace={!settings.open ? workspace : { tabs: [...workspace.tabs, SETTINGS_TAB], active: settings.shown ? SETTINGS_TAB.id : workspace.active }}
        panelId={panelId} settingsOpen={settings.shown}
        onActivate={(tab) => {
          if (tab.id === SETTINGS_TAB.id) { settings.back(); return; }
          if (working) return;
          settings.leave();
          if (tab.id !== workspace.active) void restoreTab(tab);
        }}
        onNew={() => {
          settings.leave();
          selectView({ ...homeTab, id: `${homeTab.id}:${newId()}` });
        }}
        onClear={async () => {
          const act = await clearTabs();
          return act && (() => { settings.close(); act(); });
        }}
        onClose={(id) => id === SETTINGS_TAB.id ? settings.close() : void removeTab(id)}
        onMove={(from, to) => setWorkspace((current) => {
          if (from >= current.tabs.length || to >= current.tabs.length) return current;
          const tabs = [...current.tabs];
          tabs.splice(to, 0, tabs.splice(from, 1)[0]);
          return { ...current, tabs };
        })} />}
      top={vaultTop}
      railActions={<>
        {homeView === "hearth"
          ? <button type="button" className="icobtn" aria-label={HEARTH.label} title={HEARTH.label}
            onClick={() => selectView(HEARTH)}><span className="hearth-nav-mark" aria-hidden="true"
              style={{ "--hearth-nav-mark": `url(${hearthSymbol})` } as React.CSSProperties} /></button>
          : <button type="button" className="icobtn" aria-label={QUICK.label} title={QUICK.label}
            onClick={() => { settingsBridge.current.leave?.(); selectView(QUICK); }}><Icon name="spark" /></button>}
        <button type="button" className="icobtn" aria-label={SEARCH.label} title={SEARCH.label} onClick={() => selectView(SEARCH)}><Icon name="search" /></button>
        <button type="button" className="icobtn" aria-label={GRAPH.label} title={t("graph.hint", "Flake: the graph of your notes")} onClick={() => selectView(GRAPH)}><Icon name="graph" /></button>
      </>}
      sidebarTop={<>
        <div className="create-row">
          {newButton()}
          {creationAvailable && <span className="grow" />}
          {/* One home control beside Search. The class stays stable for the
              harnesses that use the sidebar's quick-open anchor. */}
          {homeView === "hearth"
            ? <button type="button" className="icobtn quick-open" title={HEARTH.label} aria-label={HEARTH.label}
              onClick={() => selectView(HEARTH)}><span className="hearth-nav-mark" aria-hidden="true"
                style={{ "--hearth-nav-mark": `url(${hearthSymbol})` } as React.CSSProperties} /></button>
            : <button type="button" className="icobtn quick-open" title={QUICK.label} aria-label={QUICK.label}
              aria-keyshortcuts="Control+K Meta+K" onClick={() => { settingsBridge.current.leave?.(); selectView(QUICK); }}><Icon name="spark" /></button>}
          <button type="button" className="icobtn deep-open" title={SEARCH.label} aria-label={SEARCH.label}
            onClick={() => selectView(SEARCH)}><Icon name="search" /></button>
        </div>
        <div className="sidebar-shortcuts">
          <InboxNav count={inboxStatus.count} current={inboxOn}
            onOpen={() => selectView(INBOX)} />
          {tasks.enabled && (
            <button type="button" className="row tasks-open" aria-current={tasksOn}
              onClick={() => { selectView(TASKS); void tasks.reload(); }}>
              <Icon name="tasks" /><span>Tasks</span>
              {!!tasks.tasks && openCount(tasks.tasks, tasks.cut) > 0 && <em className="count" aria-label={`${openCount(tasks.tasks, tasks.cut)} open`}>{badgeText(openCount(tasks.tasks, tasks.cut))}</em>}
            </button>
          )}
          {dailyEnabled && (
            <button type="button" className="row daily-open" aria-current={dailyOn}
              aria-label={DAILY.label} title={`${DAILY.label}, ${dayLabel(today)}`} onClick={() => openDaily()}>
              <Icon name="calendar" /><span>Daily</span>
            </button>
          )}
          {host.listTrash && (
            <button type="button" className="row trash-open" aria-current={trashOn}
              onClick={() => selectView(TRASH)}>
              <Icon name="trash" /><span>{t("trash.title", "Trash")}</span>
            </button>
          )}
        </div>
      </>}
      sidebarTop2={(
        <>
          {pinnedNotes}
        </>
      )}
      sidebar={(
        <>
          <ExplorerPanel host={host} files={base?.files} tag={base?.tag} onFiles={openFiles} current={base?.base ?? shownAttachment?.path ?? note?.path} refresh={filesVersion} disabled={working}
            canWrite={canMake} newDrawing={(folder) => void newDrawingIn(folder)} newRecording={host.recordings ? recordSound : undefined}
            objects={objects.available && !objects.error ? objects.types : null} notebook={notebook}
            onNewObject={canCreateObject ? (type) => { rememberObjectType(type); setCreating({ type, ask: true }); } : undefined}
            onNewFile={objectShell ? newFileOf : undefined}
            onNewType={canCreateObject && host.createObjectType ? () => setAddingType(true) : undefined}
            onMoved={(moved, from) => {
              retarget(from, moved.path);
              if (note?.path === from && "source" in moved) { setNote(moved); setAttachment(null); }
              setAttachment((current) => current?.path === from ? { ...current, path: moved.path } : current);
              setRecent((paths) => movedRecent(paths, from, moved.path));
              refreshFiles();
              const unlinked = "unlinked" in moved ? moved.unlinked : undefined;
              setStatus(movedStatus(movedCopy(t, moved.path, unlinked), unlinked));
            }}
            onImported={(message) => { refreshFiles(); setStatus(message); }}
            onInlineProblem={() => setStatus("")}
            onDeleted={(path, trashPath) => {
              // The Explorer panel now owns the Undo control for row deletes;
              // the shell's status line says "Moved to trash." once. The
              // document-head undo bar stays for deletes started in the editor.
              setStatus(trashPath ? t("trash.moved", "Moved to trash.") : t("trash.deleted", "Deleted."));
              refreshFiles();
              setRecent((paths) => paths.filter((item) => item !== path));
              if (note?.path === path) setNote(undefined);
              const file = findFile(path);
              // Its marks are nowhere else: the tab stays and says so.
              if (file?.state.unsaved || file?.state.busy) { file.set({ gone: true }); return; }
              if (activeTab.path === path && !activeTab.workbook) { setAttachment(null); goFromGone(path); }
            }}
            open={chooseFile} openBeside={mobile ? undefined : openBeside} />
          {recent.length > 0 && !mobile && (
            <SideSection id="recent" title={t("workspace.recent", "Recent")}>
              {recent.map((recentPath) => (
                <button key={recentPath} type="button" className="row" title={shownPath(recentPath)} data-open-path={recentPath}
                  aria-current={recentPath === (shownAttachment?.path ?? note?.path)} disabled={working}
                  onClick={(event) => chooseFile(recentPath, event.ctrlKey)}>
                  <FileIcon path={recentPath} name={isArtifactPath(recentPath) ? "artifact" : "file"} /><span>{noteName(recentPath)}</span>
                </button>
              ))}
            </SideSection>
          )}
          {sidebar?.(context)}
        </>
      )}
      sidebarBottom={!mobile && <button type="button" className="row graph-open" title={t("graph.hint", "Flake: the graph of your notes")} aria-current={graphOn} onClick={() => selectView(GRAPH)}>
        <Icon name="graph" /><span>{GRAPH.label}</span>
      </button>}
      docHead={(
        <div className="document-actions">
          {(activeTab.path || activeTab.history) && <div className="document-navigation">
            <button type="button" className="icobtn" aria-label={t("workspace.back", "Back")} title={t("workspace.back", "Back")}
              disabled={busy || !historyTarget(activeTab, -1)} onClick={() => goHistory(-1)}><Icon name="chevron" className="back-icon" /></button>
            <button type="button" className="icobtn" aria-label={t("workspace.forward", "Forward")} title={t("workspace.forward", "Forward")}
              disabled={busy || !historyTarget(activeTab, 1)} onClick={() => goHistory(1)}><Icon name="chevron" /></button>
          </div>}
          {/* The status line keeps a single text child: a live region with a
              button inside reads poorly, and replacing its text must not
              strand a separate text node (the desktop sync check clears it). */}
          {!base && <p className="status" role="status">{titleBarSaysSaved && status === t("editor.saved", "Saved.") ? "" : status}</p>}
          {!base && missingNote?.trashPath && host.restoreFromTrash && <button type="button" className="secondary"
            disabled={busy} onClick={() => void restoreMissingNote()}>{t("note.restore", "Restore")}</button>}
          {trashUndo && host.restoreFromTrash && <Notice key={trashUndo.trashPath} text={noteName(trashUndo.path)} undoLabel={t("explorer.undoDelete", "Undo delete")} mark={{ "data-trash-undo": "" }}
            busy={busy} undo={() => void undoTrashDelete()} onClose={() => setTrashUndo(null)} />}
          {note && noteShown && (
            <>
              {canPin && pins && /\.md$/i.test(note.path) && <button type="button" className="icobtn"
                aria-label={pinLabel} title={pinLabel} disabled={pinBusy} onClick={() => togglePin(note.path)}><Icon name="pin" /></button>}
              <button type="button" className="icobtn reload-action" title="Reload latest version" aria-label="Reload latest version" disabled={busy}
                onClick={() => void loadNote(note.path)}><Icon name="refresh" /><span className="visually-hidden">Reload latest version</span></button>
              <details className="editor-options" key={note.path} onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }} onKeyDown={(event) => {
                if (event.key !== "Escape" || !event.currentTarget.open) return;
                event.preventDefault();
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }}>
                <summary className="icobtn" aria-label={t("editor.viewOptions", "View options")}><Icon name="dots" /></summary>
                <div className="editor-options-menu">
                  <div className="seg" role="group" aria-label={t("editor.view", "View")}>
                    <button type="button" aria-pressed={view === "preview"} onClick={(event) => {
                      setView("preview");
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                    }}>{isSheet(note.path) ? t("editor.grid", "Grid") : isCanvas(note.path) ? t("editor.canvas", "Canvas")
                      : drawing ? t("editor.drawing", "Drawing") : t("editor.preview", "Preview")}</button>
                    <button type="button" aria-pressed={view === "source"} onClick={(event) => {
                      setView("source");
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                    }}>{t("editor.source", "Source")}</button>
                  </div>
                  <LineWidthControl />
                  {/\.md$/i.test(note.path) && !drawing && <button type="button" className="secondary" onClick={(event) => {
                    const options = event.currentTarget.closest("details");
                    if (options) options.open = false;
                    setFinding((count) => count + 1);
                  }}><Icon name="search" />{t("find.title", "Find in note")}</button>}
                  {/\.md$/i.test(note.path) && !drawing && <button type="button" className="secondary" data-export-pdf onClick={(event) => {
                    const options = event.currentTarget.closest("details");
                    if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                    setExportingPdf(true);
                  }}><Icon name="download" />{t("pdf.command", "Export to PDF…")}</button>}
                  {isCanvas(note.path) && view === "preview" && (["png", "svg"] as const).map((format) => <button key={format} type="button" className="secondary"
                    data-export-canvas={format} onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      saveCanvas(note.path, format);
                    }}><Icon name="download" />{exportName(format)}</button>)}
                  {host.listNoteVersions && host.readNoteVersion && <button type="button" className="secondary"
                    onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setHistoryPath(note.path);
                    }}><Icon name="history" />{t("history.title", "Version history")}</button>}
                  {host.share && isPlainNote(note.path) && <button type="button" className="secondary" data-share-note
                    onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setSharing(note.path);
                    }}><Icon name="link" />{t("share.menu", "Share…")}</button>}
                  {canWrite && host.moveNote && !isDefinition && <button type="button" className="secondary"
                    onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setOrganising({ what: "rename", path: note.path });
                    }}><Icon name="type" />{t("note.renameMove", "Rename or move…")}</button>}
                  {canWrite && objectShell && !isTemplate && host.previewTypeChange && /\.md$/i.test(note.path) && <button type="button" className="secondary"
                    data-change-type onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setChangingType(true);
                    }}><Icon name="objects" />{t("objects.changeTypeCommand", "Change type…")}</button>}
                  {canWrite && objectShell && !isTemplate && host.previewBulkChange && /\.md$/i.test(note.path) && <button type="button" className="secondary"
                    data-merge-object onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setMerging(true);
                    }}><Icon name="link" />{t("bulk.mergeCommand", "Merge with another object…")}</button>}
                  {canDelete && <button type="button" className="secondary danger" data-delete-note
                    onClick={(event) => {
                      const options = event.currentTarget.closest("details");
                      if (options) { options.open = false; options.querySelector("summary")?.focus(); }
                      setOrganising({ what: "delete", path: note.path });
                    }}><Icon name="trash" />{deleteLabel}</button>}
                </div>
              </details>
            </>
          )}
        </div>
      )}
      context={typePanelOn && !mobile ? <>{attention?.(context)}{typePanel()}</> : (
        <>
          {attention?.(context)}
          {beside && <section className="beside-editor" data-links-from={beside.path} aria-label={t("workspace.beside", "Open beside")}>
            <div className="beside-head">
              <h3 title={shownPath(beside.path)}>{noteName(beside.path)}</h3>
              {beside.note && <button type="button" className="icobtn"
                aria-label={t("workspace.beside.promote", "Open in workspace")} title={t("workspace.beside.promote", "Open in workspace")}
                onClick={() => { const path = beside.path; besideRequest.current++; setBeside(null); void openPath(path); }}><Icon name="square" /></button>}
              <button type="button" className="icobtn" aria-label={t("workspace.beside.close", "Close second editor")}
                onClick={(event) => {
                  // The button goes away with the note: the focus stays in the panel.
                  const panel = event.currentTarget.closest(".right-col");
                  besideRequest.current++;
                  setBeside(null);
                  focusLater(() => panel?.querySelector<HTMLElement>(".context-control button"), { preventScroll: true });
                }}><Icon name="x" /></button>
            </div>
            <div ref={setBesideTags} />
            {beside.error ? <p role="alert" className="notice">{beside.error}</p> : beside.note ?
              <Preview key={beside.path} host={host} note={beside.note} canWrite={canWrite} vaultKey={vaultKey}
                onNote={(saved) => {
                  setBeside((current) => current?.path === saved.path ? { ...current, note: saved } : current);
                  setNote((current) => current?.path === saved.path ? saved : current);
                }} onStatus={setStatus} onRecovery={setRecoveryId} onFilesImported={refreshFiles} onAbandonedBlockDraft={keepBlockDraft}
                taskRefresh={filesVersion} beside tagsTarget={besideTags}
                objects={objectShell && objects.types.length ? { types: objects.types } : undefined}
                openPath={(next) => void openBeside(next, !beside.kept)} />
              : <p role="status">{t("workspace.noteLoading", "Opening note…")}</p>}
          </section>}
          {shownAttachment && !remotePicture && <AttachmentSections key={shownAttachment.path} host={host} path={shownAttachment.path}
            kind={shownAttachment.kind} refresh={filesVersion} onOpen={(next) => void openPath(next)} />}
          {note && noteShown && (() => {
            const markdown = /\.md$/i.test(note.path) && !isCanvas(note.path) && !drawing;
            const sections = <NoteSections host={host} path={note.path} revision={note.revision} refresh={filesVersion}
              onOpen={(next) => void openPath(next)}
              properties={hasProperties(note.path) && !markdown ? fileProperties((next) => void openPath(next))
                : !markdown ? undefined : view === "source" ? <PropertiesSection host={host} source={note.source} onOpen={(next) => void openPath(next)} />
                : <PropertiesSection target={setPropertiesTarget} />}
              outline={!markdown ? undefined : <OutlineSection host={host} source={note.source} view={view === "source" ? "source" : "preview"}
                onJump={(item) => {
                  if (view === "source" && jumpInSource(item, note.source)) return;
                  void openPath(note.path, { byte: item.byte });
                }} />}
              info={<InfoSection kind={kindOf(note.path)} path={note.path} source={note.source} />} />;
            // Under a peek the main note's sections stay reachable, folded.
            return beside ? <PeekMain name={noteName(note.path)}>{sections}</PeekMain> : sections;
          })()}
          {inboxOn && inboxSelected && (
            <InboxDetails host={host} note={inboxSelected} canWrite={canMake}
              onOpen={(path) => void openPath(path)} />
          )}
          {inboxOn && !inboxSelected && <InboxSummary host={host} />}
          {dailyOn && dailyInfo && <DailyCard info={dailyInfo} today={today} />}
          {!noteShown && !shownAttachment && !beside && !inboxOn && !dailyOn && !graphOn && <p className="context-empty">
            <Icon name="file" />{activeTab.path || overlay
              ? t("panel.nothing", "Nothing to inspect in this view.")
              : t("workspace.context.empty", "No note selected")}
          </p>}
          {graphOn && !beside && graphSummary && <section className="ctx-card" aria-label={t("graph.title", "Flake")}>
            <dl className="graph-summary">
              <dt>{t("graph.notes", "Notes")}</dt><dd>{graphSummary.notes}</dd>
              <dt>{t("graph.links", "Links")}</dt><dd>{graphSummary.links}</dd>
              <dt>{t("graph.similarCount", "Similar notes")}</dt><dd>{graphSummary.similar}</dd>
            </dl>
            <p className="instruction">{t("graph.pickNote", "Select a note to open it beside the graph.")}</p>
          </section>}
          {panels?.(context)}
        </>
      )}
      topRight={statusSlot?.(context)}
      commandMenu={{ shortcut: shortcutLabel, open: () => setSwitching(true) }}
      settingsSections={[
        ...(host.spelling ? [{
          id: "spelling", name: t("spelling.title", "Spelling"), icon: "type" as const,
          render: () => <Suspense fallback={null}><SpellingSettings host={host} canWrite={canWrite} /></Suspense>,
        }] : []),
        ...(vaultSwitcher ? [{
          id: "vault-look", name: t("vault.title", "Vault"), icon: "folder" as const,
          render: () => <Suspense fallback={null}><VaultIdentity name={subtitle ?? t("vault.local", "Local vault")} current={vaultLocation} host={vaultSwitcher} look={vaultLook.look} onLook={vaultLook.change} canWrite={canWrite} onOpened={onVaultOpened} /></Suspense>,
        }] : []),
        ...(vaultKey ? [{
          id: "artifact-permissions", name: t("artifactPermissions.title", "Artifact permissions"), icon: "objects" as const,
          render: () => <ArtifactPermissionsSettingsSection vaultKey={vaultKey} host={host} canWrite={canMake} />,
        }] : []),
        ...(tasks.enabled ? [{
          id: "tasks", name: t("tasks.title", "Tasks"), icon: "tasks" as const,
          render: () => <TaskSettingsSection host={host} canWrite={canMake} onSaved={refreshFiles} />,
        }] : []),
        ...(dailyEnabled ? [{
          id: "daily", name: "Daily notes", icon: "calendar" as const,
          render: () => <DailySettingsSection host={host} canWrite={canMake} onSaved={refreshFiles} />,
        }] : []),
        ...(host.vaultRules ? [{
          id: "inbox", name: t("settings.inbox", "Inbox"), icon: "inbox" as const,
          render: () => <Suspense fallback={null}><InboxRules host={host} canWrite={canMake} onSaved={refreshFiles} /></Suspense>,
        }] : []),
        ...(objects.available && objectShell ? [{
          id: "objects", name: "Objects", icon: "objects" as const,
          render: () => <>
            {!objects.error ? <Suspense fallback={<p role="status">{t("objects.loading", "Loading objects…")}</p>}>
              <TypeSettings host={host} types={objects.types} canWrite={canMake} refresh={filesVersion} onChanged={typesChanged} onMoved={objectsMoved}
                onOpen={(path) => openTemplate(path, true)} open={typeShown} /></Suspense>
              : <BrokenTypes state={objects} />}
          </>,
        }] : []),
        ...(host.searchModel || host.searchIndex ? [{ id: "search", name: t("settings.searchPage", "Search"), icon: "search" as const,
          without: host.searchIndex ? [] : [t("searchIndex.size", "Saved for search")],
          render: () => <>
            {host.searchModel && <SearchModelSettings host={host} />}
            {host.searchIndex && <SearchIndexSettings host={host} />}
          </> }] : []),
        ...(settings?.(context) ?? []),
      ]}
      probe={(
        <>
          {switching && <QuickSwitcher host={host} recent={recent} typeOf={switcherType} commands={switcherCommands} shortcutLabel={shortcutLabel}
            onClose={() => setSwitching(false)} onOpen={(next, at) => void openPath(next, at)}
            onDeepSearch={(query) => { setSwitching(false); searchDeeper(query); }} />}
          {leaving && <UnsavedMarks files={leaving.files} answer={leaving.answer} onStay={({ state: { path } }) => {
            const tab = menuState.current.workspace.tabs.find((each) => each.path === path && !each.workbook);
            if (tab && path !== activeTab.path) void menuState.current.restoreTab(tab);
          }} />}
          <TaskDialog quick={(done) => <QuickAdd autoFocus roomy onAdded={done} />} />
          <TaskToast />
          {host.spelling && canWrite && <Suspense fallback={null}><Spelling host={host} refresh={filesVersion} say={setStatus} /></Suspense>}
          {canWrite && host.recordings && <RecorderPlace host={host} />}
          {finding > 0 && note && <Suspense fallback={null}><FindBar again={finding} phone={mobile} onClose={closeFind} /></Suspense>}
          {exportingPdf && note && <Suspense fallback={null}><PdfExport key={note.path} host={host} note={note} vaultKey={vaultKey} phone={mobile} onClose={() => setExportingPdf(false)} /></Suspense>}
          <InboxProbe host={host} refresh={filesVersion} onChange={setInboxStatus} />
          {creatingNote && canCreateNote && canMake && <NewNoteDialog host={host} onClose={() => setCreatingNote(false)}
            onCreatedReceipt={(receipt) => { pendingCursor.current = receipt.cursor_byte; }}
            onCreated={(path) => void objectCreated(path, t("note.created", "Note created."))} />}
          {capturing && mobile && <PhoneAdd host={host} vaultKey={vaultKey ?? ""} source={captureSource} inbox={phoneInbox} items={phoneItems()}
            onClose={() => setCapturing(false)}
            onCaptured={() => { setCapturing(false); setFilesVersion((version) => version + 1); setStatus(t("inbox.capturedTo", "Saved to your Inbox. Open Inbox to process it.")); }} />}
          {capturing && !mobile && canCapture && <CaptureDialog host={host} source={captureSource}
            onClose={() => setCapturing(false)}
            onCaptured={(path) => { setCapturing(false); setFilesVersion((version) => version + 1); setStatus(t("inbox.capturedTo", "Saved to your Inbox. Open Inbox to process it.")); void path; }} />}
          {insertingTemplate && note && typeof host.insertTemplate === "function" && (
            <InsertTemplateDialog host={host} onClose={() => setInsertingTemplate(false)}
              onPick={(templatePath) => {
                setInsertingTemplate(false);
                window.dispatchEvent(new CustomEvent("pkm-insert-template", { detail: { path: note.path, templatePath } }));
              }} />
          )}
          {vaultSheet && mobile && vaultSwitcher && <VaultSheet current={vaultLocation} host={vaultSwitcher} onOpened={onVaultOpened}
            canOfferEditing={externalVault && !canWrite} onClose={() => setVaultSheet(false)} />}
          {creating && canCreateObject && (
            <NewObjectDialog host={host} types={objects.types} initialType={creating.type} template={creating.template} ask={creating.ask} canWrite={canMake}
              onClose={() => setCreating(null)}
              daily={dailyEnabled ? async (day) => {
                const opened = await host.dailyNote!(day, dailyNoteSettings);
                if (opened.created) setFilesVersion((version) => version + 1);
                setCreating(null);
                openDaily(day);
              } : undefined}
              onCursor={(byte) => { pendingCursor.current = byte; }}
              onCreated={(receipt, message) => void objectCreated(receipt.path, message)} />
          )}
          {changingType && note && canWrite && objectShell && (
            <Suspense fallback={null}>
              <ChangeTypeDialog host={host} types={objects.types} paths={[note.path]} onClose={() => setChangingType(false)}
                onChanged={({ moved: [{ from, to }], text, undo }) => {
                  setChangingType(false);
                  retarget(from, to);
                  setRecent((paths) => movedRecent(paths, from, to));
                  refreshFiles();
                  void loadNote(to, { request: ++request.current }).then(() => setSaid({ text, undo: async () => {
                    await undo();
                    retarget(to, from);
                    await loadNote(from, { request: ++request.current });
                  } }));
                }} />
            </Suspense>
          )}
          {merging && note && canWrite && objectShell && (
            <Suspense fallback={null}>
              <MergeObjects host={host} types={objects.types} paths={[note.path]} onClose={() => setMerging(false)}
                onDone={({ text, undo }, { keep, other }) => {
                  setMerging(false);
                  // Tabs of the object that went show the one that has its text now.
                  retarget(other, keep);
                  setRecent((paths) => movedRecent(paths, other, keep));
                  refreshFiles();
                  void loadNote(keep, { request: ++request.current }).then(() => setSaid({ text, undo: async () => {
                    await undo!();
                    refreshFiles();
                    await loadNote(keep, { request: ++request.current });
                  } }));
                }} />
            </Suspense>
          )}
          {addingView && canMake && <Suspense fallback={null}><NewBaseDialog host={host} folder="" mobile={mobile} title={t("bases.newView", "New view")} onClose={() => setAddingView(false)}
            onCreated={(path) => { setAddingView(false); void objectCreated(path, t("objects.viewCreated", "View created.")); }} /></Suspense>}
          {addingType && canMake && <Suspense fallback={null}><NewType host={host} types={objects.types} onClose={() => setAddingType(false)}
            onAdded={() => { void objects.reload(); refreshFiles(); }}
            onCreated={(name) => {
              setAddingType(false);
              void host.objectTypes!().then(async ({ types }) => {
                await objects.reload();
                refreshFiles();
                const made = types.find((type) => type.name === name);
                if (made) await openPath(made.base);
              });
            }} /></Suspense>}
          {mobile && editedType && (typePanelOn || !base) && <Popover label={t("objects.editType", "Edit type")} title={t("objects.editType", "Edit type")} sheet onClose={() => setTypeOpen(null)}>{typePanel()}</Popover>}
          {sharing && host.share && <Suspense fallback={null}><ShareDialog host={host} share={host.share} what={{ kind: "note", path: sharing }} notebook={subtitle ?? ""}
            onSync={() => settingsBridge.current.open?.("sync")} onClose={() => setSharing(null)} /></Suspense>}
          {shareAsked && host.share && <Suspense fallback={null}><ShareAsks share={host.share} /></Suspense>}
          {organising?.what === "rename" && note?.path === organising.path && canWrite && host.moveNote && (
            <RenameMoveDialog host={host} note={note} onClose={() => setOrganising(null)}
              onMoved={(moved, from) => {
                setOrganising(null);
                retarget(from, moved.path);
                setNote(moved);
                setRecent((paths) => movedRecent(paths, from, moved.path));
                refreshFiles();
                const unlinked = "unlinked" in moved ? moved.unlinked : undefined;
                setStatus(movedStatus(movedCopy(t, moved.path, unlinked), unlinked));
              }} />
          )}
          {organising?.what === "delete" && note?.path === organising.path && canWrite && host.deleteNote && (
            <DeleteNoteDialog host={host} note={note} onClose={() => setOrganising(null)}
              onDeleted={(path, broken, trashPath) => {
                setOrganising(null);
                setTrashUndo(trashPath ? { trashPath, path } : null);
                setNote(undefined);
                goFromGone(path);
                setRecent((paths) => paths.filter((item) => item !== path));
                refreshFiles();
                setStatus(trashPath
                  ? (broken.length ? t("note.trashedBroken", "Moved to trash. {count} link(s) to it no longer work.", { count: broken.length }) : t("note.trashed", "Moved {path} to the trash.", { path }))
                  : broken.length
                    ? t("note.deletedBroken", "Deleted. {count} link(s) to it no longer work.", { count: broken.length })
                    : t("note.deleted", "Deleted {path}.", { path }));
              }} />
          )}
        </>
      )}
    >
      {said && <InNotices><div className="said-floating"><Toast key={said.text} said={said} onClose={() => setSaid(null)} onUndone={(next) => { setSaid(next); typesChanged(); }} /></div></InNotices>}
      {recoveryId && <p className="notice"><a href="#recovery">Review recovery record</a></p>}

      {tasksOn && !graphOn && (
        <TasksView state={tasks} />
      )}
      {inboxOn && !graphOn && (
        <InboxView host={host} canWrite={canMake} refresh={filesVersion} objectTypes={objectShell ? objects.types : null}
          selectedPath={inboxSelected?.path ?? null}
          onSelect={setInboxSelected}
          onOpen={(path) => void openPath(path)}
          onProcessed={() => setFilesVersion((version) => version + 1)} />
      )}
      {dailyOn && !graphOn && (
        <DailyView version={filesVersion} host={host} objects={pageObjects} canWrite={canMake} day={dailyDay} onDay={setDailyDay} today={today}
          onInfo={setDailyInfo} onStatus={setStatus} onRecovery={setRecoveryId}
          openPath={(next, at) => void openPath(next, at)}
          onCreated={() => setFilesVersion((version) => version + 1)} />
      )}
      {trashOn && !graphOn && (
        <TrashView host={host} canWrite={canMake} refresh={filesVersion}
          onRestored={(path) => afterTrashRestore(path)}
          onStatus={setStatus} />
      )}
      {workspace.tabs.some((tab) => tab.id === GRAPH.id) && <div hidden={!graphOn}>
        <GraphView host={host} current={note?.path ?? null} beside={beside?.path} refresh={filesVersion}
          onOpen={(next) => void openBeside(next, true)} onSummary={setGraphSummary} />
      </div>}
      {workspace.tabs.some((tab) => tab.id === SEARCH.id) && <div hidden={!searchOn}>
        <DeepSearch key={deepSearch.again} host={host} initialQuery={deepSearch.query} active={searchOn} recent={recent} typeOf={switcherType}
          refresh={filesVersion} open={(next, at) => void openPath(next, at)} />
        {searchExtras && capabilities.search && <details className="search-extra">
          <summary>{t("search.citations", "Search with citations")}</summary>{searchExtras(context)}
        </details>}
      </div>}
      {aiOn && <AgentWorkspace {...agentProps} />}
      {hearthOn && !mobile && renderHearth()}
      {quickOn && !mobile && <QuickSwitcher key={activeTab.id} host={host} recent={recent} commands={switcherCommands} shortcutLabel={shortcutLabel}
        typeOf={switcherType} refresh={filesVersion} onOpen={(next, at) => void openPath(next, at)} onDeepSearch={searchDeeper} actions={<div className="quick-actions">
          {newButton()}
          <button type="button" className="secondary" onClick={() => selectView(SEARCH)}><Icon name="search" />{SEARCH.label}</button>
        </div>} />}

      {historyPath && historyPath === note?.path && <Suspense><NoteHistory key={historyPath} host={host} path={historyPath}
        canWrite={canWrite} unfinished={!!blockDrafts[historyPath]?.length}
        onClose={() => setHistoryPath(null)} onRestore={(saved, before, when) => {
          const adopt = (next: Snapshot) => {
            acceptNote(next);
            if (next.recovery_id) setRecoveryId(next.recovery_id);
            refreshFiles();
          };
          adopt(saved);
          setHistoryPath(null);
          setSaid({ text: t("history.restoredFrom", "Restored the version from {when}.", { when }), undo: async () => adopt(await undoRestore(host, saved, before)),
            failed: restoreUndoProblem });
        }} /></Suspense>}
      {base && !overlay && (
        <BaseView host={host} target={base} canWrite={canWrite} refresh={filesVersion}
          onOpen={(next) => void openPath(next)} onTarget={pickBaseView} onChanged={refreshFiles} files={filesOverview} vault={vaultKey}
          object={overviewType && { type: overviewType, types: objects.types, onChanged: refreshFiles, onMoved: objectsMoved, editing: typePanelOn,
            upload: overviewType.name === "File" && host.importAttachment ? uploadFiles
              : overviewType.name === "Daily" && dailyEnabled ? () => setCreating({ type: "Daily" }) : undefined,
            elsewhere: overviewType.name === "Task" && tasks.tasks ? { open: () => { selectView(TASKS); void tasks.reload(); },
              label: t("objects.openTasks", "{count} open tasks in all notes", { count: openCount(tasks.tasks, tasks.cut) }) } : undefined,
            onEditType: canEditTypes ? () => editType(overviewType.name) : undefined }}
          documentTitle={base.base ? <h1 className="base-title"><DocumentTitle key={base.base} name={noteName(base.base)}
            onRename={canWrite && host.moveNote ? (title) => renameTitle(base.base!, title) : undefined} /></h1> : undefined} />
      )}
      {showBodyStatus({ noteShown, attachmentShown: Boolean(shownAttachment), baseShown: Boolean(base),
        overlayShown: Boolean(overlay), trashShown: trashOn }) && <p className="instruction" role="status">
        {busy ? t("workspace.noteLoading", "Opening note…") : status}
      </p>}
      {!busy && status === openFailure?.message && openFailure.detail && <details className="error-detail">
        <summary>{t("error.details", "Error details")}</summary>
        <code>{openFailure.detail}</code>
        <button type="button" className="ghost" onClick={() => {
          const detail = openFailure.detail;
          if (navigator.clipboard) void navigator.clipboard.writeText(detail).catch(() => undefined);
        }}>{t("common.copy", "Copy")}</button>
      </details>}
      {shownAttachment && (
        <section className="att-view" key={shownFile ? `file ${shownFile.id}` : shownAttachment.path} data-file={shownAttachment.path}>
          {shownFile && <FilePage file={shownFile} canWrite={canWrite} tools={fileTools} />}
          {!shownFile && !/\.html$/i.test(shownAttachment.path) && <DocHeader path={shownAttachment.path} name={baseName(shownAttachment.path)} />}
          {shownAttachment.kind.kind === "text" && (
            isArtifactPath(shownAttachment.path)
              ? <Suspense fallback={<p role="status">{t("artifact.loading", "Loading artifact…")}</p>}>
                <ArtifactPage host={host} path={shownAttachment.path} canWrite={canWrite}
                  onHearth={homeView === "hearth" && canMake && host.hearthCardWrite ? (card) => { sendToHearth(card); if (!mobile) selectView(HEARTH); } : undefined}
                  title={<DocumentTitle key={shownAttachment.path} name={noteName(shownAttachment.path)}
                    onRename={canWrite && host.moveNote ? (name) => renameTitle(shownAttachment.path, name) : undefined} />}
                  onOpenNote={(next) => openPath(next)} onOpenTasks={() => selectView(TASKS)} onChanged={refreshFiles}
                  onAskAi={aiVisible ? () => openAiBeside(t("artifact.askDraft", "Change the artifact [[{name}]]: ", { name: noteName(shownAttachment.path) })) : undefined} />
              </Suspense>
              : /\.html$/i.test(shownAttachment.path)
              ? <Suspense fallback={<p role="status">{t("htmlPage.loading", "Loading page…")}</p>}>
                <HtmlPage host={host} path={shownAttachment.path} title={baseName(shownAttachment.path)}
                  onOpenNote={(next) => openPath(next)} onOpenTasks={() => selectView(TASKS)} onChanged={refreshFiles} />
              </Suspense>
              : <TextView host={host} path={shownAttachment.path} language={shownAttachment.kind.language} />
          )}
          {!shownFile && shownAttachment.kind.kind !== "text" && (
            isMedia(shownAttachment.kind)
              ? <MediaAttachment host={host} path={shownAttachment.path} kind={shownAttachment.kind} />
              : <>
                {canMake && isWorkbook(shownAttachment.path) && <ImportWorkbook key={shownAttachment.path} host={host} path={shownAttachment.path}
                  onMade={(made) => { refreshFiles(); void openPath(made); }} />}
                <ExternalFile host={host} path={shownAttachment.path} kind={shownAttachment.kind} />
              </>
          )}
          {mobile && noteSheet && <NoteSheet onClose={() => setNoteSheet(false)}>
            <AttachmentSections host={host} path={shownAttachment.path} kind={shownAttachment.kind} refresh={filesVersion}
              onOpen={(next) => { setNoteSheet(false); void openPath(next); }} onPlace={() => setNoteSheet(false)} />
          </NoteSheet>}
        </section>
      )}
      {note && noteShown && activeTab.workbook && <Suspense fallback={<p role="status">{t("grid.loading", "Loading table…")}</p>}>
        <WorkbookView key={activeTab.id + ":" + activeTab.workbook.start} host={host} note={note} location={activeTab.workbook}
          canWrite={canWrite} handle={workbookHandle} onNote={acceptNote} onClose={() => void removeTab(activeTab.id)}
          openPath={(next, at) => void openPath(next, at)} />
      </Suspense>}
      {note && noteShown && !activeTab.workbook && (
        <section ref={notePage} data-text={isText ? "" : undefined}
          className={view === "preview" && isSheet(note.path) ? "sheet-page" : undefined} onBlur={(event) => {
          if (titledRef.current === note.path && !event.currentTarget.contains(event.relatedTarget as Node | null)) commitTitleRename(note.path);
        }}>
          <OnGone run={() => { if (titledRef.current === note.path) commitTitleRename(note.path); }} />
          {!mobile && <div className="note-toolbar" ref={setToolbarTarget} />}
          <div ref={setMediaTarget} />
          {!(drawing && view === "preview") && <DocHeader path={note.path} name={noteName(note.path)} hideName={titleInBody} tags={reading?.tags} tagsSlot={richPage ? setTagsTarget : undefined}
            chip={noteType || (objectShell && isTemplate) ? <>
              <div className="note-type-line">
                {typeChip}
                {isTemplate && canWrite && <button type="button" className="primary" disabled={savingTemplate || busy} onClick={() => void saveTemplate()}>
                  {t("objects.saveTemplate", "Save template")}
                </button>}
                <span className="note-type-adds" ref={setMediaAddsTarget} />
              </div>
              {isTemplate && templateError && <p className="bv-problem" role="alert">{status || t("objects.templateUnsaved", "The template still has unsaved changes.")}</p>}
            </> : undefined}
            onRename={!canWrite ? undefined : titleOf(note.path) !== null ? (title) => retitle(note.path, title) : host.moveNote ? (title) => renameTitle(note.path, title) : undefined} />}
          {objectShell && reading?.file && <FileObjectPreview host={host} path={reading.file} at={filePlace} canWrite={canWrite} />}
          <ConflictBanner host={host} path={note.path} vaultKey={vaultKey ?? ""} canWrite={canWrite}
            revision={note.revision} onChanged={() => setFilesVersion((value: number) => value + 1)} />
          {blockDrafts[note.path]?.length > 0 && <div className="banner" role="alert">
            <p>{t("block.recoverDrafts", "Your block source was not saved.")}</p>
            {blockDrafts[note.path].map((draft) => <pre key={draft}>{draft}</pre>)}
            <button type="button" className="secondary" onClick={() => setBlockDrafts((existing) => ({ ...existing, [note.path]: [] }))}>
              {t("common.dismiss", "Dismiss")}
            </button>
          </div>}
          {view === "preview" && isSheet(note.path) && (
            <SheetView key={note.path} host={host} note={note} canWrite={canWrite}
              onNote={acceptNote} onStatus={setStatus} openPath={(next, at) => void openPath(next, at)} />
          )}
          {view === "preview" && isCanvas(note.path) && (
            <Suspense fallback={null}>
              <CanvasView key={note.path} host={host} vaultKey={vaultKey} note={note} canWrite={canWrite}
                onNote={acceptNote} onStatus={setStatus} onOpen={(next) => void openPath(next)} refresh={filesVersion}
                onVaultChanged={refreshFiles} onOpenTasks={() => selectView(TASKS)} onDraft={keepBlockDraft} />
            </Suspense>
          )}
          {view === "preview" && drawing && (
            <Suspense fallback={<p className="instruction">Opening the drawing…</p>}>
              <DrawingEditor key={note.path} host={host} note={note} canWrite={canWrite} vaultKey={vaultKey}
                title={<h1><DocumentTitle key={note.path} name={noteName(note.path)}
                  onRename={canWrite && host.moveNote ? (title) => renameTitle(note.path, title) : undefined} /></h1>}
                back={drawingFrom && place(drawingFrom) ? { label: drawingFrom.path ? noteName(drawingFrom.path) : drawingFrom.label, run: leaveDrawing } : undefined}
                onNote={acceptNote} onStatus={setStatus} onRecovery={setRecoveryId} />
            </Suspense>
          )}
          {view === "preview" && !isSheet(note.path) && !isCanvas(note.path) && !drawing && (
            <Preview key={note.path} templateSave={isTemplate ? templateSave : undefined} host={host} note={note} canWrite={canWrite} vaultKey={vaultKey}
              onNote={acceptNote} onStatus={setStatus} onRecovery={setRecoveryId} anchor={anchor} activation={noteActivation}
              onChangeType={canWrite && objectShell && host.previewTypeChange ? () => setChangingType(true) : undefined}
              objects={pageObjects}
              propertiesTarget={mobile ? undefined : propertiesTarget} mediaTarget={mediaTarget} mediaAddsTarget={mediaAddsTarget} tagsTarget={tagsTarget} titleAbove={!titleInBody}
              toolbarTarget={mobile ? undefined : toolbarTarget} taskRefresh={filesVersion}
              onAbandonedBlockDraft={keepBlockDraft}
              onFilesImported={refreshFiles} onOpenWorkbook={openWorkbook} openPath={openFromNote} />
          )}
          {view === "source" && <div className="editor source-editor">
            {draftConflict && (
              <div className="banner draft-conflict" role="alert">
                <p>This part of the note changed elsewhere, so your edit was not saved. Your text is kept below until you choose.</p>
                <p>Your version:</p>
                <pre>{draftConflict.mine}</pre>
                <p>Latest version:</p>
                <pre>{draftConflict.theirs}</pre>
                <div className="actions">
                  <button type="button" onClick={() => void (async () => {
                    if (!note) return;
                    const latest = await host.readNote(note.path);
                    const kept = await keptMine(draftConflict.base, draftConflict.mine, draftConflict.theirs, latest.source, host.mergeNotes?.bind(host));
                    if (kept === null) {
                      setDraftConflict({ ...draftConflict, theirs: latest.source });
                      setStatus("The same words changed again. Look at both versions once more.");
                      return;
                    }
                    const patches = wholeNotePatches(latest.source, kept);
                    if (patches.length > 0) {
                      const saved = await host.editNote({ path: note.path, revision: latest.revision, patches });
                      acceptNote(saved);
                    }
                    await host.clearDraft?.(note.path).catch(() => undefined);
                    await host.clearDraft?.(unansweredDraftKey(note.path)).catch(() => undefined);
                    setDraftConflict(null);
                    setStatus("Saved your version.");
                  })()}>Keep mine</button>
                  <button type="button" className="secondary" onClick={() => void (async () => {
                    if (!note) return;
                    await host.clearDraft?.(note.path).catch(() => undefined);
                    await host.clearDraft?.(unansweredDraftKey(note.path)).catch(() => undefined);
                    setDraftConflict(null);
                    setStatus("Kept the latest version; your draft was discarded.");
                  })()}>Keep theirs</button>
                  <button type="button" className="secondary"
                    onClick={() => void navigator.clipboard?.writeText(draftConflict.mine).then(() => setStatus("Copied."))}>
                    Copy my text
                  </button>
                </div>
              </div>
            )}
            {/* Findings 3 and the user's decision of December 20: the Source view
                looks like the editor and is directly editable (no Replacement panel). */}
            <Suspense fallback={<label className="source-field"><span className="sr-only">Markdown</span>
              <textarea value={source} className="source-input" readOnly spellCheck={false} /></label>}>
              <SourceEditor key={note.path} templateSave={isTemplate ? templateSave : undefined} host={host} note={note} canWrite={canWriteSource && !draftConflict}
                onSaved={(saved) => { acceptNote(saved); rememberWorking(host, vaultKey, saved); }}
                onConflict={(mine, theirs, base) => setDraftConflict({ mine, theirs, base })}
                onStatus={setStatus} onRecovery={setRecoveryId} />
            </Suspense>
          </div>}
          {mobile && <BacklinkChip host={host} path={note.path} revision={note.revision} refresh={filesVersion}
            onOpen={() => setNoteSheet(true)} />}
          {mobile && noteSheet && <NoteSheet onClose={() => setNoteSheet(false)}>
            <NoteSections host={host} path={note.path} revision={note.revision} refresh={filesVersion}
              onOpen={(next) => { setNoteSheet(false); void openPath(next); }}
              properties={hasProperties(note.path) && (!/\.md$/i.test(note.path) || drawing) ? fileProperties((next) => { setNoteSheet(false); void openPath(next); }) : undefined}
              outline={!/\.md$/i.test(note.path) || isCanvas(note.path) || drawing ? undefined
                : <OutlineSection host={host} source={note.source} view={view === "source" ? "source" : "preview"}
                  onJump={(item) => {
                    setNoteSheet(false);
                    if (view === "source" && jumpInSource(item, note.source)) return;
                    void openPath(note.path, { byte: item.byte });
                  }} />}
              info={<InfoSection kind={kindOf(note.path)} path={note.path} source={note.source} />} />
          </NoteSheet>}
        </section>
      )}
    </Shell>
    {unmade && <MissingNote name={unmade.name} onCreate={makeMissing} onClose={() => setUnmade(null)}
      types={objectShell ? objectEntries().flatMap((entry) => entry.kind === "type" && !entry.template ? [entry] : []) : null} />}
    </FileOpening.Provider></OfferNote.Provider></FollowLink.Provider></OpenTag.Provider></KnownObjects.Provider>
    </TaskStoreContext.Provider>
    </NotebookKindContext.Provider>
    </ArtifactRuntimeContext.Provider>
  );
}
