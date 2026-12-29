import { useNotebook } from "./notebook-kind";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { phoneNative } from "./phone-native.ts";
import { AiSettings, AiWorkspaceSettings } from "./ai-settings";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import { mayLeave } from "./open-files";
import { readPhoneHome, writePhoneHome } from "./home-choice";
import { AboutPage } from "./about-page";
import { DEFAULT_DAILY_APP_SETTINGS, todayString } from "./daily-model";
import { DEFAULT_DATE_FORMATS, dateChoices, dateIn, setDateFormats, SYSTEM_DATE, type DateStyle } from "./date-format.ts";
import { DEFAULT_INBOX_SETTINGS, type ProcessingMode } from "./inbox-model";
import { CustomiseSections } from "./panel-sections";
import { ACCENTS, CANVASES, HEX, THEMES, themeFor, themeVariables, type Palette } from "./theme";
import { comboKeys, groupPages, PAGE_SCOPE, fold, pageFor, SCOPE, searchSettings, SHORTCUTS, type SearchHit } from "./settings-catalog";
import { URGENT_DAYS, type GroupBy, type SortKey } from "./tasks-model";
import { keepRingsWhole } from "./focus-rings.ts";
import { keepPaint } from "./first-paint.ts";
import { startThemedLists } from "./themed-lists.ts";
import "./settings.css";
import "./themed-lists.css";
import "./focus-rings.css";

// App settings: kept on this device (app config), never in the vault.

export type HomeStart = "hearth" | "quick";

export type ThemeMode = "system" | "light" | "dark";

export { ACCENTS, CANVASES, THEMES, themeFor, themeVariables, type BaseColors, type ThemePreset } from "./theme";

export type Settings = {
  mode: ThemeMode;
  /** A color scheme from THEMES. */
  theme: string;
  /** The color scheme of one mode; empty follows `theme`, where earlier versions kept one for both. */
  lightTheme: string;
  darkTheme: string;
  /** An id from ACCENTS, "theme" for the color scheme's own, or #RRGGBB. */
  accent: string;
  /** An id from CANVASES, "theme" for the color scheme's own, or #RRGGBB. */
  canvas: string;
  shadows: boolean;
  density: "comfortable" | "compact";
  welcomeSnow: boolean;
  home: HomeStart;
  hearthAmbient: boolean;
  uiSize: 13 | 15 | 17;
  /** Show date links such as [[2026-12-05]] as Today, Yesterday, ... */
  relativeDates: boolean;
  /** Forms from date-format.ts: how dates are written, "system" for the locale's own. */
  shortDate: string;
  longDate: string;
  bodySize: 14 | 15 | 16 | 18;
  lineWidth: number;
  /** The typeface of note text; code keeps the monospaced one. */
  noteFont: "sans" | "serif" | "mono";
  /** Between the lines of one block. */
  lineSpacing: "tight" | "normal" | "loose";
  /** Between one block and the next. */
  blockSpacing: "tight" | "normal" | "loose";
  caretBlink: "off" | "soft" | "sharp";
  /** How the caret goes to its next place. */
  caretMotion: "instant" | "smooth" | "slow";
  /** Off turns the browser's or system's spell checking off; on leaves it as it is. */
  spellcheck: boolean;
  /** Less movement in the app, also when the device does not ask for it. */
  reduceMotion: boolean;
  propertyPlacement: "side" | "below" | "hidden";
  /** The same choice in an object notebook, where the properties belong to the object's page. */
  objectProperties: "side" | "below" | "hidden";
  /** What a mouse wheel does on a canvas; with Ctrl it always zooms. */
  canvasWheel: "scroll" | "zoom";
  /** Load images and web embeds from the internet when a note or canvas is shown. */
  loadRemote: boolean;
  /** Sites (host names) shown as a card on a canvas and not as the page itself, because the user asked for it. */
  cardSites: string[];
  /** Show the Inbox view and its sidebar row. */
  inboxEnabled: boolean;
  /** What processing a capture does: flag it, replace its source, or move it. */
  inboxProcessing: ProcessingMode;
  /** The folder a moved capture goes to (used only for the move mode). */
  inboxFolder: string;
  /** Where pasted/dropped files go in our own vaults: "", "/", "./", "./sub", or a named folder (the Obsidian spellings); "" is the default folder. An external vault's own attachmentFolderPath wins over this. */
  attachmentFolder: string;
  /** The folder daily notes live in ("" is the vault root). */
  dailyFolder: string;
  /** The daily note's path format: YYYY, MM, DD, ddd, dddd, MMM, MMMM, and `/` for folders. */
  dailyFormat: string;
  /** A template note's path; empty means a new daily note starts empty. */
  dailyTemplate: string;
  /** Show every daily note in one column (the outliner) instead of one day. */
  dailyOutliner: boolean;
  /** Copy the last daily note's unfinished tasks into a new one. */
  dailyCarryOver: boolean;
  /** Where new drawings go; the Obsidian Excalidraw plugin's default folder. */
  excalidrawFolder: string;
  tasksView: "list" | "board" | "matrix";
  tasksGroup: GroupBy;
  tasksSort: SortKey;
  tasksCompletedInList: boolean;
  tasksUrgencyDays: number;
  /** What a new task is: a line in a note, or an object at once, also where its line is typed. */
  newTasks: "line" | "object";
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "system", theme: "default", lightTheme: "", darkTheme: "", accent: "frost", canvas: "dirty", shadows: true, relativeDates: false, ...DEFAULT_DATE_FORMATS, bodySize: 15, lineWidth: 760,
  density: "compact", uiSize: 13, welcomeSnow: true, propertyPlacement: "below", objectProperties: "below",
  home: "hearth", hearthAmbient: true,
  noteFont: "sans", lineSpacing: "normal", blockSpacing: "normal", caretBlink: "soft", caretMotion: "smooth", spellcheck: true, reduceMotion: false,
  canvasWheel: "scroll",
  loadRemote: true,
  cardSites: [],
  inboxEnabled: DEFAULT_INBOX_SETTINGS.enabled,
  inboxProcessing: DEFAULT_INBOX_SETTINGS.processing,
  inboxFolder: DEFAULT_INBOX_SETTINGS.folder,
  attachmentFolder: "",
  ...DEFAULT_DAILY_APP_SETTINGS,
  excalidrawFolder: "Excalidraw",
  tasksView: "list", tasksGroup: "due", tasksSort: "urgency", tasksCompletedInList: false, tasksUrgencyDays: URGENT_DAYS, newTasks: "line",
};

const KEY = "pkm-settings";
/** The default place of properties has moved below the title on this device. */
const PROPERTIES_BELOW = "pkm-properties-below";

const NOTE_FONTS: Record<string, string> = {
  serif: 'Charter, "Iowan Old Style", Georgia, "Noto Serif", "Liberation Serif", serif', mono: "var(--font-mono)",
};
const BLOCK_SPACING: Record<string, string> = { tight: "var(--space-2)", loose: "var(--space-7)" };
const LINE_SPACING: Record<string, string> = { tight: "1.5", loose: "1.95" };

// `defaults` sits between the built-in defaults and the saved values: a host
// can choose its own starting point, and the user's saved choice still wins.
function load(defaults: Partial<Settings>): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved && typeof saved === "object") {
      const { desktopHome, phoneHome, ...preferences } = saved;
      // Every setting is written together, so an old "side" says nothing about a choice. It moves below once; what is picked after that stays.
      if (!localStorage.getItem(PROPERTIES_BELOW) && preferences.propertyPlacement === "side") preferences.propertyPlacement = "below";
      const home = [preferences.home, desktopHome, phoneHome].find((value) => value === "hearth" || value === "quick");
      return { ...base, ...preferences, home: home ?? base.home };
    }
    // Earlier versions kept only the theme.
    const theme = localStorage.getItem("pkm-theme");
    if (theme === "light" || theme === "dark") return { ...base, mode: theme };
  } catch { /* unreadable: defaults */ }
  return base;
}

export function readHomeStart(): HomeStart {
  return load({}).home;
}

/** A settings section an app adds, such as Sync. */
export type SettingsSection = { id: string; name: string; icon: IconName; render: () => ReactNode; /** Titles of rows this app does not have. */ without?: readonly string[] };

type SettingsContext = {
  settings: Settings;
  update: (change: Partial<Settings>) => void;
  lineMode: "readable" | "full";
  setLineMode: (mode: "readable" | "full") => void;
  /** Opens settings, at a section when given. */
  open: (section?: string) => void;
  close: () => void;
  /** The section on screen. */
  shown: string | null;
  /** The section its tab holds: also while another tab is in front. */
  held: string | null;
  /** Counts each time a section was asked for, so that it opens also when Settings are at another one by now. */
  visit: number;
  /** Goes to another tab and back; Settings stay as they are. Without tabs, leaving closes them. */
  leave: () => void;
  back: () => void;
};

const Context = createContext<SettingsContext>({
  settings: DEFAULT_SETTINGS, shown: null, held: null, visit: 0, update: () => {}, lineMode: "readable", setLineMode: () => {}, open: () => {}, close: () => {}, leave: () => {}, back: () => {},
});

export function useSettings() {
  return useContext(Context);
}

/** Whether the app shows its dark theme: the setting, or the device's when it follows the system. */
export function useDarkMode(): boolean {
  const { settings } = useSettings();
  const systemDark = useSystemDark();
  return settings.mode === "dark" || (settings.mode === "system" && systemDark);
}

function useSystemDark() {
  const query = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
  const [dark, setDark] = useState(() => query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const change = (event: MediaQueryListEvent) => setDark(event.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [query]);
  return dark;
}

/** Holds the settings, applies the theme, and hosts the settings dialog. */
export function SettingsProvider({ children, sections = [], defaults = {}, workspace = false, initialSection, vaultKey }: {
  children: ReactNode; sections?: SettingsSection[]; defaults?: Partial<Settings>; workspace?: boolean; initialSection?: string; vaultKey?: string;
}) {
  const [settings, setSettings] = useState<Settings>(() => load(defaults));
  const [held, setHeld] = useState<string | null>(initialSection ?? null);
  const [away, setAway] = useState(false);
  const [visit, setVisit] = useState(0);
  const shown = away ? null : held;
  const lineKey = vaultKey && `pkm-line-mode:${vaultKey}`;
  const [lineMode, setLineMode] = useState<"readable" | "full">(() => {
    try { if (lineKey && localStorage.getItem(lineKey) === "full") return "full"; } catch { /* device storage unavailable */ }
    return "readable";
  });
  const systemDark = useSystemDark();
  const dark = settings.mode === "dark" || (settings.mode === "system" && systemDark);
  const applied = useRef<string[]>([]);
  // Before the children draw: every date below is written through it.
  setDateFormats(settings);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.density = settings.density === "compact" ? "compact" : "comfortable";
    root.dataset.lineMode = lineMode;
    for (const name of applied.current) root.style.removeProperty(name);
    const vars = themeVariables(settings, dark);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    root.style.setProperty("--type-ui", `${settings.uiSize}px`);
    // The defaults come from tokens.css; only another choice overrides them.
    const font = NOTE_FONTS[settings.noteFont], leading = LINE_SPACING[settings.lineSpacing], gap = BLOCK_SPACING[settings.blockSpacing];
    if (font) root.style.setProperty("--font-editor", font); else root.style.removeProperty("--font-editor");
    if (leading) root.style.setProperty("--leading-editor", leading); else root.style.removeProperty("--leading-editor");
    if (gap) root.style.setProperty("--block-gap", gap); else root.style.removeProperty("--block-gap");
    root.dataset.caretBlink = settings.caretBlink;
    root.dataset.caretMotion = settings.caretMotion;
    if (settings.spellcheck) root.removeAttribute("spellcheck"); else root.setAttribute("spellcheck", "false");
    if (settings.reduceMotion) root.dataset.motion = "reduce"; else delete root.dataset.motion;
    applied.current = Object.keys(vars);
    keepPaint(settings.mode, dark);
  }, [settings, dark, lineMode]);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
      localStorage.setItem(PROPERTIES_BELOW, "1");
      window.dispatchEvent(new Event("pkm-settings-changed"));
    } catch { /* private mode: not kept */ }
  }, [settings]);
  useEffect(() => {
    try { if (lineKey) localStorage.setItem(lineKey, lineMode); } catch { /* device storage unavailable */ }
  }, [lineKey, lineMode]);

  // Two helpers every screen of every app has: dropdowns in the theme's colours, and focus rings nothing cuts.
  useEffect(() => {
    const stop = [startThemedLists(), keepRingsWhole()];
    return () => { for (const end of stop) end(); };
  }, []);

  const value = useMemo<SettingsContext>(() => ({
    settings,
    lineMode,
    setLineMode,
    update: (change) => {
      setSettings((current) => ({ ...current, ...change }));
    },
    shown,
    held,
    visit,
    // Without a section, Settings that are open come back where they were.
    open: (section) => { setAway(false); if (section) setVisit((count) => count + 1); setHeld((current) => section ?? current ?? "categories"); },
    close: () => { setAway(false); setHeld(null); },
    leave: () => { if (workspace) setAway(true); else setHeld(null); },
    back: () => setAway(false),
  }), [settings, shown, held, visit, lineMode, workspace]);

  return (
    <Context.Provider value={value}>
      {children}
      {shown && !workspace && <SettingsDialog key={shown} initial={shown} extra={sections} onClose={() => setHeld(null)} />}
    </Context.Provider>
  );
}


/** One setting: its name, a hint only where the choice needs one, and its control. `wide` puts the control under the text. */
export function Row({ title, hint, wide = false, children }: { title: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="set-row" data-setting={title} data-wide={wide || undefined}>
      <div className="txt"><b>{title}</b>{hint && <span>{hint}</span>}</div>
      <div className="set-control">{children}</div>
    </div>
  );
}

/** A group of settings that belong together. `scope` says where they are kept when the page's cards differ. */
export function SetCard({ title, scope, children }: { title?: string; scope?: string; children: ReactNode }) {
  return (
    <section className="set-card" aria-label={title}>
      {title && <header className="set-card-head"><h3>{title}</h3>{scope && <small>{scope}</small>}</header>}
      <div className="set-card-body">{children}</div>
    </section>
  );
}

export function Choice<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: ReactNode }[]; onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={String(option.value)} type="button" aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

export function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" className="toggle" aria-checked={on} aria-label={label}
      onClick={() => onChange(!on)}><i aria-hidden="true" /></button>
  );
}

const GLACIER = THEMES[0] as { light: Palette; dark: Palette };

/** The color schemes of one mode as small pictures in their own colors, with a search. Light and dark each keep their own. */
function Schemes({ label }: { label: string }) {
  const { settings, update } = useSettings();
  const shown = useDarkMode();
  const [dark, setDark] = useState(shown);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => setDark(shown), [shown]);
  const chosen = themeFor(settings, dark)?.id ?? "default";
  const words = fold(query).split(/\s+/).filter(Boolean);
  const found = THEMES.flatMap(({ id, name, light, dark: night }) => {
    const colors = dark ? night : light;
    return colors && words.every((word) => fold(`${name} ${colors.name}`).includes(word)) ? [{ id, colors }] : [];
  });
  // Open each list at the chosen scheme, without moving the page.
  useLayoutEffect(() => {
    const box = list.current, one = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box) box.scrollTop = one ? one.offsetTop - (box.clientHeight - one.offsetHeight) / 2 : 0;
  }, [dark]);
  const choose = (id: string) => {
    const own = { accent: "theme", canvas: "theme" };
    if (dark) update({ darkTheme: id, ...own }); else update({ lightTheme: id, ...own });
  };
  return (
    <div className="scheme-picker">
      <div className="scheme-tools">
        <Choice label={t("settings.schemeMode", "Color scheme for")} value={dark ? "dark" : "light"} onChange={(mode) => { setDark(mode === "dark"); setQuery(""); }} options={[
          { value: "light", label: <><Icon name="sun" />{t("settings.theme.light", "Light")}</> },
          { value: "dark", label: <><Icon name="moon" />{t("settings.theme.dark", "Dark")}</> },
        ]} />
        <div className="set-search">
          <Icon name="search" />
          <input type="text" role="searchbox" value={query} autoComplete="off" spellCheck={false} enterKeyHint="search"
            aria-label={t("settings.schemeSearch", "Search color schemes")} placeholder={t("settings.schemeSearch", "Search color schemes")}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); } }} />
        </div>
      </div>
      {dark !== shown && <p className="scheme-note" role="status">{dark
        ? t("settings.schemeWhenDark", "The app is light now. You will see this scheme when it turns dark.")
        : t("settings.schemeWhenLight", "The app is dark now. You will see this scheme when it turns light.")}</p>}
      <div className="schemes" role="group" aria-label={label} ref={list}>
        {found.map(({ id, colors }) => {
          const style = {
            "--scheme-canvas": colors.canvas, "--scheme-panel": colors.panel, "--scheme-ink": colors.ink, "--scheme-accent": colors.accent,
            "--scheme-1": colors.keyword ?? colors.ink, "--scheme-2": colors.string ?? colors.ink, "--scheme-3": colors.number ?? colors.ink,
          } as CSSProperties;
          return (
            <button key={id} type="button" className="scheme" aria-pressed={chosen === id} onClick={() => choose(id)}>
              <span className="scheme-art" style={style} aria-hidden="true">
                <span><i /><i /><i /></span><span><i /><i /><i /><i /></span>
              </span>
              <span className="scheme-name" title={colors.name}>{colors.name}</span>
            </button>
          );
        })}
        {found.length === 0 && <p className="scheme-note">{t("settings.schemeNone", "No color scheme matches.")}</p>}
      </div>
    </div>
  );
}

const ownColor = t("settings.ownColor", "Your own color");

function Swatches({ label, value, options, dark, onChange }: {
  label: string; value: string; options: { id: string; name: string; light: string; dark: string }[];
  dark: boolean; onChange: (value: string) => void;
}) {
  const custom = HEX.test(value) ? value : null;
  return (
    <div className="swatches" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" role="radio" aria-checked={value === option.id} title={option.name}
          aria-label={option.name} className="swatch" style={{ background: dark ? option.dark : option.light }}
          onClick={() => onChange(option.id)} />
      ))}
      <label className="swatch custom" title={ownColor} aria-checked={custom !== null} role="radio"
        style={custom ? { background: custom } : undefined}>
        <span className="visually-hidden">{ownColor}</span>
        <input type="color" value={custom ?? (dark ? options[0].dark : options[0].light)}
          onChange={(event) => onChange(event.currentTarget.value)} />
        {!custom && <Icon name="plus" />}
      </label>
    </div>
  );
}

const settingsTitle = t("settings.title", "Settings");
const closeSettings = t("settings.close", "Close settings");

type SettingsViewProps = { initial: string; extra: SettingsSection[] };

function SettingsDialog({ initial, extra, onClose }: SettingsViewProps & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} className="settings phone-settings" aria-label={settingsTitle} onClose={onClose}
      onCancel={(event) => {
        // Back, like Escape, first leaves the page it is on.
        const back = event.target === event.currentTarget
          && (dialog.current?.querySelector<HTMLButtonElement>(".set-way-back") ?? dialog.current?.querySelector<HTMLButtonElement>(".set-back[data-way]"));
        if (back) { event.preventDefault(); back.click(); }
      }}>
      <SettingsContent initial={initial} extra={extra} onClose={onClose} phone />
    </dialog>
  );
}

export function SettingsWorkspace({ initial, extra }: SettingsViewProps) {
  const { close } = useSettings();
  return <section className="settings settings-workspace" aria-label={settingsTitle}>
    <SettingsContent initial={initial === "categories" ? "appearance" : initial} extra={extra} onClose={close} />
  </section>;
}

const HOME_CHOICES: { value: HomeStart; label: string }[] = [
  { value: "hearth", label: t("workspace.hearth", "Hearth") },
  { value: "quick", label: t("workspace.quick", "Quick access") },
];
const homeTitle = t("hearth.settings.home", "Home page");

type Page = { id: string; name: string; icon: IconName; without?: readonly string[] };

/** Opens the found setting's row: scrolls to it, marks it for a moment and focuses its control. */
function useFoundRow(body: RefObject<HTMLElement | null>, found: SearchHit | null) {
  useEffect(() => {
    if (!found?.row) return;
    let timer = 0, tries = 0;
    // A page may still be loading its rows; look again for a short while.
    const look = () => {
      const row = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-setting]") ?? [])
        .find((element) => element.dataset.setting === found.label);
      if (!row && found.part && tries < 10 && !body.current?.querySelector(`[data-part-open~="${found.part}"]`)) {
        // It is behind one of the page's choices: that one is opened, from another one after going back.
        (body.current?.querySelector<HTMLElement>(`[data-part~="${found.part}"]`) ?? body.current?.querySelector<HTMLElement>(".set-way-back"))?.click();
      }
      if (!row) { if (++tries < 15) timer = window.setTimeout(look, 100); return; }
      const fold = row.closest("details");
      if (fold) fold.open = true;
      row.scrollIntoView({ block: "center" });
      row.dataset.found = "true";
      // In a choice, the chosen option takes the focus.
      (row.querySelector<HTMLElement>('[aria-pressed="true"], [aria-checked="true"]')
        ?? row.querySelector<HTMLElement>(".set-control :is(button, input, select, textarea, a):not(:disabled)"))?.focus({ preventScroll: true });
      timer = window.setTimeout(() => { delete row.dataset.found; }, 2000);
    };
    look();
    return () => window.clearTimeout(timer);
  }, [body, found]);
}

function SettingsContent({ initial, extra, onClose, phone = false }: SettingsViewProps & { onClose: () => void; phone?: boolean }) {
  const [section, setSection] = useState(pageFor(initial));
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<SearchHit | null>(null);
  const categoryButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const lastCategory = useRef("");
  const categories = phone && section === "categories";
  useEffect(() => {
    if (!phone) return;
    if (categories) categoryButton.current?.focus();
    else heading.current?.focus();
  }, [categories, phone]);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [section]);
  useFoundRow(body, found);

  const notebook = useNotebook();
  // The catalog puts each page in its group; the order here does not matter.
  const pages: Page[] = [
    { id: "appearance", name: t("settings.appearance", "Appearance"), icon: "palette" },
    { id: "workspace", name: t("settings.workspace", "Workspace"), icon: "panel" },
    { id: "editor", name: t("settings.editor", "Editor"), icon: "type" },
    { id: "inbox", name: t("settings.inbox", "Inbox"), icon: "inbox" },
    // An object notebook has its own places for files.
    ...(notebook === "objects" ? [] : [{ id: "files", name: t("settings.files", "Files"), icon: "file" as const }]),
    // The Inbox has a page without a vault too; the vault adds its rules to it.
    ...extra.filter((item) => pageFor(item.id) === item.id && item.id !== "inbox"),
    { id: "ai", name: t("ai.title", "AI"), icon: "chat" },
    { id: "privacy", name: t("settings.privacy", "Privacy"), icon: "eye" },
    ...(phone ? [] : [{ id: "keyboard", name: t("settings.keyboard", "Keyboard"), icon: "keyboard" as const }]),
    { id: "about", name: t("settings.about", "About"), icon: "info" },
  ];
  const groups = groupPages(pages);
  const title = (pages.find((item) => item.id === section) ?? pages[0]).name;
  const hits = searchSettings(query, groups.flatMap((group) => group.pages), phone);
  const hasVaultPage = pages.some((item) => item.id === "vault");
  const show = (page: string, hit: SearchHit | null = null) => {
    lastCategory.current = page;
    setFound(hit);
    setSection(page);
    if (hit) setQuery("");
  };
  const importRow = <Row title={t("import.settingsTitle", "Import notes…")} hint={t("import.settingsHint", "Copy a folder or a Notion export into a new notebook, as it is or as objects. You see everything first, and the original is never changed.")}>
    <button type="button" className="secondary" data-settings-import onClick={() => setImporting(true)}>
      {t("import.open", "Import notes")}
    </button>
  </Row>;
  return (
    <div className="settings-box" data-phone={phone}>
      {importing ? (
        <div className="settings-import-wrap">
          <ImportWizard host={getImportHost()} mayOpen={mayLeave} onClose={() => setImporting(false)} onDone={() => getImportHost()?.startOver?.()} />
        </div>
      ) : <>
        <nav className="set-nav" aria-label={t("settings.sections", "Settings sections")} hidden={phone && !categories}>
          <div className="set-nav-head">
            <div className="set-title">{settingsTitle}</div>
            {categories && <button type="button" className="icobtn set-close" aria-label={closeSettings}
              title={closeSettings} onClick={onClose}><Icon name="x" /></button>}
          </div>
          <div className="set-search">
            <Icon name="search" />
            <input type="text" role="searchbox" value={query} autoComplete="off" spellCheck={false} enterKeyHint="search"
              aria-label={t("settings.search", "Search settings")} placeholder={t("settings.search", "Search settings")}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && hits[0]) { event.preventDefault(); show(hits[0].page, hits[0]); }
                // The first Escape clears the search; the next one closes Settings.
                if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); setQuery(""); }
              }} />
          </div>
          {query.trim() ? <div className="set-hits" role="group" aria-label={t("settings.results", "Found settings")}>
            {hits.map((hit) => (
              <button key={`${hit.page}:${hit.row}:${hit.label}`} type="button" onClick={() => show(hit.page, hit)}>
                <span><b>{hit.label}</b>{hit.row && <small>{hit.pageName}</small>}</span>
              </button>
            ))}
            {!hits.length && <p role="status">{t("settings.noResults", "No setting matches “{query}”.", { query: query.trim() })}</p>}
          </div> : groups.map((group) => (
            <div key={group.id} className="set-group" role="group" aria-label={group.name || undefined}>
              {group.name && <h3 aria-hidden="true">{group.name}</h3>}
              <div>{group.pages.map((item) => (
                <button key={item.id} type="button" aria-current={section === item.id} ref={lastCategory.current === item.id ? categoryButton : undefined}
                  onClick={() => show(item.id)}>
                  <Icon name={item.icon} /><span>{item.name}</span>{phone && <Icon name="chevron" className="set-go" />}
                </button>
              ))}</div>
            </div>
          ))}
        </nav>
        <section className="set-body" hidden={categories}>
          <div className="set-head">
            {phone && <button type="button" className="icobtn set-back" data-way={initial === "categories" || undefined} aria-label={t("settings.back", "Back to settings sections")}
              onClick={() => { setFound(null); setSection("categories"); }}><Icon name="chevron" /></button>}
            <div>
              <h2 ref={heading} tabIndex={-1}>{title}</h2>
              {PAGE_SCOPE[section] && <p>{PAGE_SCOPE[section]}</p>}
            </div>
            <button type="button" className="icobtn" aria-label={closeSettings} onClick={onClose}><Icon name="x" /></button>
          </div>
          <div className="set-scroll" ref={body}><div className="set-page" data-page={section}>
            {section === "privacy" && <PrivacyPage />}
            {section === "inbox" && <InboxPage />}
            {extra.filter((item) => pageFor(item.id) === section).map((item) => <Fragment key={item.id}>{item.render()}</Fragment>)}
            {section === "vault" && <SetCard>{importRow}</SetCard>}
            {section === "ai" && <AiSettings />}
            {section === "workspace" && <WorkspacePage>{!hasVaultPage && <SetCard>{importRow}</SetCard>}</WorkspacePage>}
            {section === "appearance" && <AppearancePage />}
            {section === "editor" && <EditorPage phone={phone} />}
            {section === "files" && <FilesPage />}
            {section === "keyboard" && <KeyboardPage />}
            {section === "about" && <AboutPage />}
          </div></div>
        </section>
      </>}
    </div>
  );
}

function WorkspacePage({ children }: { children?: ReactNode }) {
  const { settings, update } = useSettings();
  // The phone keeps its own home page (home-choice.ts).
  const workspace = !document.querySelector(".phone-shell");
  const [phoneHome, setPhoneHome] = useState(readPhoneHome);
  const ambient = t("settings.hearthAmbient", "Hearth ambient effects");
  const snowfall = t("welcome.snowfall", "Snowfall");
  return <>
    <SetCard title={t("settings.card.home", "Home")}>
      <Row title={homeTitle}>
        {workspace ? <Choice label={homeTitle} value={settings.home} onChange={(home) => update({ home })} options={HOME_CHOICES} />
          : <Choice label={homeTitle} value={phoneHome} onChange={(home) => { writePhoneHome(home === "hearth" ? "hearth" : "quick"); setPhoneHome(readPhoneHome()); }} options={HOME_CHOICES} />}
      </Row>
      <Row title={ambient} hint={t("settings.hearthAmbientHint", "Soft light and embers behind the cards.")}>
        <Toggle label={ambient} on={settings.hearthAmbient} onChange={(hearthAmbient) => update({ hearthAmbient })} />
      </Row>
      <Row title={snowfall} hint={t("settings.snowfallHint", "Show snowfall on the welcome screen.")}>
        <Toggle label={snowfall} on={settings.welcomeSnow} onChange={(welcomeSnow) => update({ welcomeSnow })} />
      </Row>
    </SetCard>
    <SetCard title={t("settings.sidePanel", "Side panel")}>
      <Row wide title={t("settings.sidePanelSections", "Side panel sections")}
        hint={t("settings.sidePanelHint", "Which sections a note shows in the side panel, and in what order.")}>
        <CustomiseSections />
      </Row>
    </SetCard>
    <AiWorkspaceSettings />
    {children}
  </>;
}

/** The forms of one style, each shown as today would be written. */
function DateRow({ style, title, hint }: { style: DateStyle; title: string; hint: string }) {
  const { settings, update } = useSettings();
  const field = style === "short" ? "shortDate" : "longDate";
  const today = todayString();
  const known = dateChoices(style);
  return <Row title={title} hint={hint}>
    <select aria-label={title} value={known.includes(settings[field]) ? settings[field] : SYSTEM_DATE}
      onChange={({ currentTarget: { value } }) => { if (style === "short") update({ shortDate: value }); else update({ longDate: value }); }}>
      {known.map((id) => <option key={id} value={id}>{id === SYSTEM_DATE
        ? t("settings.dates.system", "System: {date}", { date: dateIn(style, id, today) }) : dateIn(style, id, today)}</option>)}
    </select>
  </Row>;
}

function AppearancePage() {
  const { settings, update } = useSettings();
  const dark = useDarkMode();
  const theme = t("settings.theme", "Theme"), scheme = t("settings.scheme", "Color scheme"), accent = t("settings.accent", "Accent");
  const background = t("settings.background", "Background"), shadows = t("settings.shadows", "Panel shadows");
  const spacing = t("settings.spacing", "Spacing"), uiText = t("settings.uiTextSize", "Interface text size");
  const motion = t("settings.reduceMotion", "Reduce motion");
  const builtIn = !themeFor(settings, dark);
  const accents = ACCENTS.map((item) => item.id === "frost" && builtIn
    ? { ...item, light: GLACIER.light.accent, dark: GLACIER.dark.accent } : item);
  const canvases = CANVASES.map((item) => item.id === "dirty" ? { ...item, light: GLACIER.light.canvas, dark: GLACIER.dark.canvas } : item);
  return <>
    <SetCard title={t("settings.card.colors", "Colors")}>
      <Row title={theme} hint={t("settings.themeHint", "System follows your device's light or dark setting.")}>
        <Choice label={theme} value={settings.mode} onChange={(mode) => update({ mode })} options={[
          { value: "system", label: t("settings.theme.system", "System") },
          { value: "light", label: <><Icon name="sun" />{t("settings.theme.light", "Light")}</> },
          { value: "dark", label: <><Icon name="moon" />{t("settings.theme.dark", "Dark")}</> },
        ]} />
      </Row>
      <Row wide title={scheme} hint={t("settings.schemeHint", "One for light and one for dark. Sets the accent and background too; you can change them below.")}>
        <Schemes label={scheme} />
      </Row>
      <Row title={accent} hint={t("settings.accentHint", "Buttons, links and selection.")}>
        <Swatches label={accent} value={settings.accent} options={accents} dark={dark} onChange={(accent) => update({ accent })} />
      </Row>
      <Row title={background} hint={t("settings.backgroundHint", "The color behind the panels; the panels are tinted from it.")}>
        <Swatches label={background} value={settings.canvas} options={canvases} dark={dark} onChange={(canvas) => update({ canvas })} />
      </Row>
      <Row title={shadows} hint={t("settings.shadowsHint", "Lift the panels off the background.")}>
        <Toggle label={shadows} on={settings.shadows} onChange={(shadows) => update({ shadows })} />
      </Row>
      <div className="set-actions">
        <button type="button" className="ghost" onClick={() => update({
          theme: DEFAULT_SETTINGS.theme, lightTheme: "", darkTheme: "", accent: DEFAULT_SETTINGS.accent, canvas: DEFAULT_SETTINGS.canvas,
          shadows: DEFAULT_SETTINGS.shadows,
        })}>{t("settings.resetColors", "Reset colors")}</button>
      </div>
    </SetCard>
    <SetCard title={t("settings.card.dates", "Dates")}>
      <DateRow style="short" title={t("settings.dates.short", "Short date")} hint={t("settings.dates.shortHint", "In lists, tasks and tables. System follows your device's region.")} />
      <DateRow style="long" title={t("settings.dates.long", "Long date")} hint={t("settings.dates.longHint", "Above a day's note and in calendars. File names keep their own format.")} />
    </SetCard>
    <SetCard title={t("settings.card.size", "Size and movement")}>
      <Row title={spacing} hint={t("settings.densityHint", "How much room is between controls and rows.")}>
        <Choice label={spacing} value={settings.density} onChange={(density) => update({ density })} options={[
          { value: "comfortable", label: t("settings.density.comfortable", "Comfortable") },
          { value: "compact", label: t("settings.density.compact", "Compact") },
        ]} />
      </Row>
      <Row title={uiText} hint={t("settings.uiTextSizeHint", "Text in navigation and controls.")}>
        <Choice label={uiText} value={settings.uiSize} onChange={(uiSize) => update({ uiSize })}
          options={([13, 15, 17] as const).map((value) => ({ value, label: String(value) }))} />
      </Row>
      <Row title={motion} hint={t("settings.reduceMotionHint", "Turns animations off. Your device's own setting always counts too.")}>
        <Toggle label={motion} on={settings.reduceMotion} onChange={(reduceMotion) => update({ reduceMotion })} />
      </Row>
    </SetCard>
  </>;
}

function EditorPage({ phone }: { phone: boolean }) {
  const { settings, update, lineMode, setLineMode } = useSettings();
  const objects = useNotebook() === "objects";
  const size = t("settings.textSize", "Text size"), font = t("settings.noteFont", "Note font");
  const leading = t("settings.lineSpacing", "Line spacing"), width = t("settings.lineWidth", "Line width");
  const gap = t("settings.blockSpacing", "Block spacing"), blink = t("settings.caretBlink", "Caret blink"), glide = t("settings.caretMotion", "Caret movement");
  const placement = t("properties.placement", "Properties placement");
  const dates = t("settings.relativeDates", "Relative dates"), spelling = t("settings.spellcheck", "Check spelling");
  const wheel = t("settings.canvasWheel", "Mouse wheel on a canvas");
  return <>
    <SetCard title={t("settings.card.text", "Note text")}>
      <Row title={font}>
        <Choice label={font} value={settings.noteFont} onChange={(noteFont) => update({ noteFont })} options={[
          { value: "sans", label: t("settings.font.sans", "Sans") },
          { value: "serif", label: <span className="font-serif">{t("settings.font.serif", "Serif")}</span> },
          { value: "mono", label: <span className="font-mono">{t("settings.font.mono", "Mono")}</span> },
        ]} />
      </Row>
      <Row title={size}>
        <Choice label={size} value={settings.bodySize} onChange={(bodySize) => update({ bodySize })}
          options={([14, 15, 16, 18] as const).map((value) => ({ value, label: String(value) }))} />
      </Row>
      <Row title={leading}>
        <Choice label={leading} value={settings.lineSpacing} onChange={(lineSpacing) => update({ lineSpacing })} options={[
          { value: "tight", label: t("settings.leading.tight", "Tight") },
          { value: "normal", label: t("settings.leading.normal", "Normal") },
          { value: "loose", label: t("settings.leading.loose", "Loose") },
        ]} />
      </Row>
      <Row title={gap} hint={t("settings.blockSpacingHint", "The room between paragraphs, headings and other blocks.")}>
        <Choice label={gap} value={settings.blockSpacing} onChange={(blockSpacing) => update({ blockSpacing })} options={[
          { value: "tight", label: t("settings.leading.tight", "Tight") },
          { value: "normal", label: t("settings.leading.normal", "Normal") },
          { value: "loose", label: t("settings.leading.loose", "Loose") },
        ]} />
      </Row>
      {/* A phone always writes across its whole width. */}
      {!phone && <Row title={width} hint={t("settings.lineWidthHint", "Full width uses the whole panel; that choice is remembered for each vault.")}>
        <div className="set-width">
          <Choice label={t("editor.column", "Writing column")} value={lineMode} onChange={setLineMode} options={[
            { value: "readable", label: t("editor.readable", "Readable") },
            { value: "full", label: t("editor.fullWidth", "Full width") },
          ]} />
          <input type="range" aria-label={width} min={560} max={960} step={20} value={settings.lineWidth}
            disabled={lineMode === "full"}
            onChange={(event) => update({ lineWidth: Number(event.currentTarget.value) })} />
        </div>
      </Row>}
    </SetCard>
    <SetCard title={t("settings.card.writing", "Writing")}>
      <Row title={placement} hint={t("properties.placementHint", "Choose where to show the note’s properties.")}>
        <Choice label={placement} value={objects ? settings.objectProperties : settings.propertyPlacement}
          onChange={(place) => objects ? update({ objectProperties: place }) : update({ propertyPlacement: place })} options={[
            { value: "side", label: t("properties.side", "Side panel") },
            { value: "below", label: t("properties.below", "Below title") },
            { value: "hidden", label: t("properties.hidden", "Hidden") },
          ]} />
      </Row>
      <Row title={blink}>
        <Choice label={blink} value={settings.caretBlink} onChange={(caretBlink) => update({ caretBlink })} options={[
          { value: "off", label: t("settings.caret.off", "Off") },
          { value: "soft", label: t("settings.caret.soft", "Soft") },
          { value: "sharp", label: t("settings.caret.sharp", "Sharp") },
        ]} />
      </Row>
      <Row title={glide} hint={t("settings.caretMotionHint", "Reduced motion always moves the caret at once.")}>
        <Choice label={glide} value={settings.caretMotion} onChange={(caretMotion) => update({ caretMotion })} options={[
          { value: "instant", label: t("settings.caret.instant", "Instant") },
          { value: "smooth", label: t("settings.caret.smooth", "Smooth") },
          { value: "slow", label: t("settings.caret.slow", "Slow") },
        ]} />
      </Row>
      <Row title={dates} hint={t("settings.relativeDatesHint", "Show date links such as [[2026-12-05]] as Today, Yesterday, or 3 days ago. The note keeps the date.")}>
        <Toggle label={dates} on={settings.relativeDates} onChange={(relativeDates) => update({ relativeDates })} />
      </Row>
      <Row title={spelling} hint={t("settings.spellcheckHint", "Underline misspelled words, where your browser or device offers it.")}>
        <Toggle label={spelling} on={settings.spellcheck} onChange={(spellcheck) => update({ spellcheck })} />
      </Row>
    </SetCard>
    <SetCard title={t("settings.card.canvas", "Canvas")}>
      <Row title={wheel} hint={t("settings.canvasWheelHint", "With Ctrl held the wheel always zooms, and with Shift it always scrolls sideways.")}>
        <Choice label={wheel} value={settings.canvasWheel} onChange={(canvasWheel) => update({ canvasWheel })} options={[
          { value: "scroll", label: t("settings.canvasWheel.scroll", "Scrolls") },
          { value: "zoom", label: t("settings.canvasWheel.zoom", "Zooms") },
        ]} />
      </Row>
    </SetCard>
  </>;
}

function FilesPage() {
  const { settings, update } = useSettings();
  const attachments = t("settings.attachmentFolder", "Attachment folder"), drawings = t("settings.excalidrawFolder", "Excalidraw folder");
  return (
    <SetCard title={t("settings.card.newFiles", "Where new files go")}>
      <Row title={attachments}
        hint={t("settings.attachmentFolderHint", "For pasted and dropped files. Type a folder name, / for the top of the vault, or ./ for the note's own folder. A vault from another app keeps its own choice.")}>
        <input aria-label={attachments} value={settings.attachmentFolder}
          placeholder={t("settings.attachmentFolderDefault", "Attachments (default)")}
          onChange={(event) => update({ attachmentFolder: event.currentTarget.value })} />
      </Row>
      <Row title={drawings} hint={t("settings.excalidrawFolderHint", "For new drawings. Obsidian's Excalidraw plugin uses Excalidraw too.")}>
        <input aria-label={drawings} value={settings.excalidrawFolder}
          onChange={(event) => update({ excalidrawFolder: event.currentTarget.value })} />
      </Row>
    </SetCard>
  );
}

/** On the phone app: puts one of its widgets on the home screen. */
export function WidgetRow({ kind }: { kind: "capture" | "tasks" }) {
  const [manual, setManual] = useState(false);
  const native = phoneNative();
  if (!native) return null;
  const label = kind === "capture" ? t("settings.inbox.widget", "Quick capture on the home screen") : t("settings.tasks.widget", "Tasks on the home screen");
  const hint = kind === "capture" ? t("settings.inbox.widgetHint", "One tap to write or photograph something into the Inbox, also with the app closed.")
    : t("settings.tasks.widgetHint", "What is due today and overdue, to tick off also with the app closed. Anyone who sees the home screen can read it.");
  return <Row title={label} hint={manual
    ? t("settings.inbox.widgetManual", "This home screen cannot be asked. Touch and hold an empty place on it, choose Widgets, then Frostflake.")
    : hint}>
    <button type="button" className="secondary" aria-label={`${t("common.add", "Add")}: ${label}`}
      onClick={() => void native.addWidget(kind).then((asked) => setManual(!asked), () => setManual(true))}>{t("common.add", "Add")}</button>
  </Row>;
}

function InboxPage() {
  const { settings, update } = useSettings();
  const inbox = t("settings.inbox.show", "Show the inbox");
  return <SetCard>
    <Row title={inbox}
      hint={t("settings.inbox.showHint", "What you capture waits there until you decide what to do with it.")}>
      <Toggle label={inbox} on={settings.inboxEnabled} onChange={(inboxEnabled) => update({ inboxEnabled })} />
    </Row>
    <WidgetRow kind="capture" />
  </SetCard>;
}

function PrivacyPage() {
  const { settings, update } = useSettings();
  const remote = t("settings.loadRemote", "Load remote content (images and web embeds)");
  return <SetCard title={t("settings.card.internet", "Internet")} scope={SCOPE.device}>
    <Row title={remote}
      hint={t("settings.loadRemoteHint", "Images from the internet and embedded web pages load when a note or canvas is shown. Off: a link for images and a Load button for embeds.")}>
      <Toggle label={remote} on={settings.loadRemote} onChange={(loadRemote) => update({ loadRemote })} />
    </Row>
  </SetCard>;
}

function KeyboardPage() {
  const mac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
  return <>{SHORTCUTS.map((group) => (
    <SetCard key={group.name} title={group.name}>
      <dl className="set-keys">{group.keys.map((item) => (
        <div key={item.label}><dt>{item.label}</dt><dd>{comboKeys(item.combo, mac).map((key) => <kbd key={key}>{key}</kbd>)}</dd></div>
      ))}</dl>
    </SetCard>
  ))}</>;
}
