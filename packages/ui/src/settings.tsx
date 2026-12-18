import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { getImportHost } from "./import-host";
import { ImportWizard } from "./import-wizard";
import { DEFAULT_DAILY_APP_SETTINGS } from "./daily-model";
import { DEFAULT_INBOX_SETTINGS, type ProcessingMode } from "./inbox-model";
import { ACCENTS, CANVASES, HEX, THEMES, themeVariables } from "./theme";
import { URGENT_DAYS } from "./tasks-model";

// App settings: kept on this device (app config), never in the vault.

export type HomeStart = "auto" | "hearth" | "quick";

export type ThemeMode = "system" | "light" | "dark";

export { ACCENTS, CANVASES, THEMES, themeVariables, type BaseColors, type ThemePreset } from "./theme";

export type Settings = {
  mode: ThemeMode;
  /** A color scheme from THEMES. */
  theme: string;
  /** An id from ACCENTS, "theme" for the color scheme's own, or #RRGGBB. */
  accent: string;
  /** An id from CANVASES, "theme" for the color scheme's own, or #RRGGBB. */
  canvas: string;
  shadows: boolean;
  density: "comfortable" | "compact";
  welcomeSnow: boolean;
  desktopHome: HomeStart;
  phoneHome: HomeStart;
  hearthAmbient: boolean;
  uiSize: 13 | 15 | 17;
  /** Show date links such as [[2026-12-05]] as Today, Yesterday, ... */
  relativeDates: boolean;
  bodySize: 14 | 15 | 16 | 18;
  lineWidth: number;
  propertyPlacement: "side" | "below" | "hidden";
  /** Load images and web embeds from the internet when a note or canvas is shown. */
  loadRemote: boolean;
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
  tasksCompletedInList: boolean;
  tasksUrgencyDays: number;
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "system", theme: "default", accent: "frost", canvas: "dirty", shadows: true, relativeDates: false, bodySize: 15, lineWidth: 760,
  density: "comfortable", uiSize: 13, welcomeSnow: true, propertyPlacement: "side",
  desktopHome: "auto", phoneHome: "auto", hearthAmbient: true,
  loadRemote: true,
  inboxEnabled: DEFAULT_INBOX_SETTINGS.enabled,
  inboxProcessing: DEFAULT_INBOX_SETTINGS.processing,
  inboxFolder: DEFAULT_INBOX_SETTINGS.folder,
  attachmentFolder: "",
  ...DEFAULT_DAILY_APP_SETTINGS,
  excalidrawFolder: "Excalidraw",
  tasksView: "list", tasksCompletedInList: false, tasksUrgencyDays: URGENT_DAYS,
};

const KEY = "pkm-settings";

// `defaults` sits between the built-in defaults and the saved values: a host
// can choose its own starting point, and the user's saved choice still wins.
function load(defaults: Partial<Settings>): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved && typeof saved === "object") return { ...base, ...saved };
    // Earlier versions kept only the theme.
    const theme = localStorage.getItem("pkm-theme");
    if (theme === "light" || theme === "dark") return { ...base, mode: theme };
  } catch { /* unreadable: defaults */ }
  return base;
}

export function readHomeStart(phone: boolean): HomeStart {
  const saved = load({});
  const preferred = phone ? saved.phoneHome : saved.desktopHome;
  return preferred === "hearth" || preferred === "quick" ? preferred : "auto";
}

/** A settings section an app adds, such as Sync. */
export type SettingsSection = { id: string; name: string; icon: IconName; render: () => ReactNode };

type SettingsContext = {
  settings: Settings;
  update: (change: Partial<Settings>) => void;
  lineMode: "readable" | "full";
  setLineMode: (mode: "readable" | "full") => void;
  /** Opens settings, at a section when given. */
  open: (section?: string) => void;
  close: () => void;
  shown: string | null;
};

const Context = createContext<SettingsContext>({
  settings: DEFAULT_SETTINGS, shown: null, update: () => {}, lineMode: "readable", setLineMode: () => {}, open: () => {}, close: () => {},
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
  const [shown, setShown] = useState<string | null>(initialSection ?? null);
  const lineKey = vaultKey && `pkm-line-mode:${vaultKey}`;
  const [lineMode, setLineMode] = useState<"readable" | "full">(() => {
    try { if (lineKey && localStorage.getItem(lineKey) === "full") return "full"; } catch { /* device storage unavailable */ }
    return "readable";
  });
  const systemDark = useSystemDark();
  const dark = settings.mode === "dark" || (settings.mode === "system" && systemDark);
  const applied = useRef<string[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.density = settings.density === "compact" ? "compact" : "comfortable";
    root.dataset.lineMode = lineMode;
    for (const name of applied.current) root.style.removeProperty(name);
    const vars = themeVariables(settings, dark);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    root.style.setProperty("--type-ui", `${settings.uiSize}px`);
    applied.current = Object.keys(vars);
  }, [settings, dark, lineMode]);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: not kept */ }
  }, [settings]);
  useEffect(() => {
    try { if (lineKey) localStorage.setItem(lineKey, lineMode); } catch { /* device storage unavailable */ }
  }, [lineKey, lineMode]);

  const value = useMemo<SettingsContext>(() => ({
    settings,
    lineMode,
    setLineMode,
    update: (change) => {
      setSettings((current) => ({ ...current, ...change }));
      // Same-document localStorage writes do not fire `storage`; the shell
      // listens for this event so a home choice takes effect without reload.
      if (typeof window !== "undefined") window.dispatchEvent(new Event("pkm-settings-changed"));
    },
    shown,
    open: (section) => setShown(section ?? "categories"),
    close: () => setShown(null),
  }), [settings, shown, lineMode]);

  return (
    <Context.Provider value={value}>
      {children}
      {shown && !workspace && <SettingsDialog key={shown} initial={shown} extra={sections} onClose={() => setShown(null)} />}
    </Context.Provider>
  );
}


export function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="txt"><b>{title}</b><span>{hint}</span></div>
      <div className="set-control">{children}</div>
    </div>
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: ReactNode }[]; onChange: (value: T) => void;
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
      <label className="swatch custom" title="Your own color" aria-checked={custom !== null} role="radio"
        style={custom ? { background: custom } : undefined}>
        <span className="visually-hidden">Your own color</span>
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
    <dialog ref={dialog} className="settings phone-settings" aria-label={settingsTitle} onClose={onClose}>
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
// An older "auto" setting resolves to Hearth; show it as the default choice.
const homeChoice = (value: HomeStart): HomeStart => value === "quick" ? "quick" : "hearth";
const homeButtonHint = t("hearth.settings.buttonHint", "Home button beside Search: choose Hearth or Quick access.");

function SettingsContent({ initial, extra, onClose, phone = false }: SettingsViewProps & { onClose: () => void; phone?: boolean }) {
  const { settings, update, lineMode, setLineMode } = useSettings();
  const dark = useDarkMode();
  const [section, setSection] = useState(initial);
  const [importing, setImporting] = useState(false);
  const categoryButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const lastCategory = useRef("");
  const categories = phone && section === "categories";
  useEffect(() => {
    if (!phone) return;
    if (categories) categoryButton.current?.focus();
    else heading.current?.focus();
  }, [categories, phone]);

  const sections: { id: string; name: string; icon: IconName }[] = [
    { id: "appearance", name: "Appearance", icon: "palette" },
    { id: "workspace", name: t("settings.workspace", "Workspace"), icon: "panel" },
    { id: "editor", name: "Editor", icon: "type" },
    { id: "inbox", name: "Inbox", icon: "inbox" },
    ...extra,
    { id: "about", name: t("settings.about", "About"), icon: "code" },
  ];
  const title = (sections.find((item) => item.id === section) ?? sections[0]).name;
  const added = extra.find((item) => item.id === section);
  return (
    <div className="settings-box" data-phone={phone}>
      {importing ? (
        <div className="settings-import-wrap">
          <ImportWizard host={getImportHost()} onClose={() => setImporting(false)} />
        </div>
      ) : <>
        <nav className="set-nav" aria-label={t("settings.sections", "Settings sections")} hidden={phone && !categories}>
          <div className="set-nav-head">
            <div className="set-title">{settingsTitle}</div>
            {categories && <button type="button" className="icobtn set-close" aria-label={closeSettings}
              title={closeSettings} onClick={onClose}><Icon name="x" /></button>}
          </div>
          {sections.map((item) => (
            <button key={item.id} type="button" aria-current={section === item.id} ref={lastCategory.current === item.id ? categoryButton : undefined}
              onClick={() => { lastCategory.current = item.id; setSection(item.id); }}>
              <Icon name={item.icon} />{item.name}
            </button>
          ))}
        </nav>
        <section className="set-body" hidden={categories}>
          <div className="set-head">
            {phone && <button type="button" className="icobtn set-back" aria-label={t("settings.back", "Back to settings sections")}
              onClick={() => setSection("categories")}><Icon name="chevron" /></button>}
            <h2 ref={heading} tabIndex={-1}>{title}</h2>
            <button type="button" className="icobtn" aria-label={closeSettings} onClick={onClose}><Icon name="x" /></button>
          </div>
          <div className="set-scroll">
            {added?.render()}
            {section === "workspace" && <>
              <Row title={t("hearth.settings.desktop", "Desktop home page")} hint={homeButtonHint}>
                <Choice label={t("hearth.settings.desktop", "Desktop home page")} value={homeChoice(settings.desktopHome)}
                  onChange={(desktopHome) => update({ desktopHome })} options={HOME_CHOICES} />
              </Row>
              <Row title={t("import.settingsTitle", "Import notes…")} hint={t("import.settingsHint", "Preview a folder or Notion export before writing into one new folder. The source is never changed.")}>
                <button type="button" className="secondary" data-settings-import onClick={() => setImporting(true)}>
                  {t("import.open", "Open import wizard")}
                </button>
              </Row>
              <Row title={t("hearth.settings.phone", "Phone home page")} hint={homeButtonHint}>
                <Choice label={t("hearth.settings.phone", "Phone home page")} value={homeChoice(settings.phoneHome)}
                  onChange={(phoneHome) => update({ phoneHome })} options={HOME_CHOICES} />
              </Row>
            </>}
            {section === "appearance" && (
              <>
                <Row title="Theme" hint="System follows your device's light or dark setting.">
                  <Choice label="Theme" value={settings.mode} onChange={(mode) => update({ mode })} options={[
                    { value: "system", label: "System" },
                    { value: "light", label: <><Icon name="sun" />Light</> },
                    { value: "dark", label: <><Icon name="moon" />Dark</> },
                  ]} />
                </Row>
                <Row title="Color scheme" hint="Colors for light and dark together. Accent and canvas below can still change.">
                  <Choice label="Color scheme" value={settings.theme}
                    onChange={(theme) => update({ theme, accent: "theme", canvas: "theme" })}
                    options={THEMES.map((theme) => ({
                      value: theme.id,
                      label: <><span className="scheme-dots" aria-hidden="true">
                        <i style={{ background: (dark ? theme.dark : theme.light).canvas }} />
                        <i style={{ background: (dark ? theme.dark : theme.light).accent }} />
                      </span>{theme.id === "default" ? t("settings.scheme.glacier", "Glacier") : theme.name}</>,
                    }))} />
                </Row>
                <Row title="Accent" hint="Buttons, links, selection, and focus follow this color.">
                  <Swatches label="Accent" value={settings.accent} options={ACCENTS} dark={dark}
                    onChange={(accent) => update({ accent })} />
                </Row>
                <Row title={t("settings.background", "Background")} hint={t("settings.backgroundHint", "The color behind the panels (canvas); the panels are tinted from it.")}>
                  <Swatches label={t("settings.background", "Background")} value={settings.canvas} options={CANVASES} dark={dark}
                    onChange={(canvas) => update({ canvas })} />
                </Row>
                <Row title={t("settings.spacing", "Spacing")} hint={t("settings.densityHint", "How much room is between controls and rows (density).")}>
                  <Choice label={t("settings.spacing", "Spacing")} value={settings.density} onChange={(density) => update({ density })} options={[
                    { value: "comfortable", label: t("settings.density.comfortable", "Comfortable") },
                    { value: "compact", label: t("settings.density.compact", "Compact") },
                  ]} />
                </Row>
                <Row title={t("settings.uiTextSize", "Interface text size")} hint={t("settings.uiTextSizeHint", "Text in navigation and controls.")}>
                  <Choice label={t("settings.uiTextSize", "Interface text size")} value={settings.uiSize} onChange={(uiSize) => update({ uiSize })}
                    options={([13, 15, 17] as const).map((value) => ({ value, label: String(value) }))} />
                </Row>
                <Row title={t("welcome.snowfall", "Snowfall")} hint={t("settings.snowfallHint", "Show snowfall on the welcome screen.")}>
                  <Toggle label={t("welcome.snowfall", "Snowfall")} on={settings.welcomeSnow} onChange={(welcomeSnow) => update({ welcomeSnow })} />
                </Row>
                <Row title="Panel shadows" hint="Lift the panels off the canvas.">
                  <Toggle label="Panel shadows" on={settings.shadows} onChange={(shadows) => update({ shadows })} />
                </Row>
                <div className="set-actions">
                  <button type="button" className="secondary" onClick={() => update({
                    theme: DEFAULT_SETTINGS.theme, accent: DEFAULT_SETTINGS.accent, canvas: DEFAULT_SETTINGS.canvas,
                    shadows: DEFAULT_SETTINGS.shadows,
                  })}>Reset colors</button>
                </div>
              </>
            )}
            {section === "editor" && (
              <>
                <Row title="Text size" hint="The size of note text.">
                  <Choice label="Text size" value={settings.bodySize} onChange={(bodySize) => update({ bodySize })}
                    options={[14, 15, 16, 18].map((size) => ({ value: size as 14 | 15 | 16 | 18, label: String(size) }))} />
                </Row>
                <Row title="Line width" hint="How wide the writing column may grow.">
                  <Choice label={t("editor.column", "Writing column")} value={lineMode} onChange={setLineMode} options={[
                    { value: "readable", label: t("editor.readable", "Readable") },
                    { value: "full", label: t("editor.fullWidth", "Full width") },
                  ]} />
                  <input type="range" aria-label="Line width" min={560} max={960} step={20} value={settings.lineWidth}
                    disabled={lineMode === "full"}
                    onChange={(event) => update({ lineWidth: Number(event.currentTarget.value) })} />
                </Row>
                <Row title={t("properties.placement", "Properties placement")} hint={t("properties.placementHint", "Choose where to show the note’s properties.")}>
                  <Choice label={t("properties.placement", "Properties placement")} value={settings.propertyPlacement}
                    onChange={(propertyPlacement) => update({ propertyPlacement })} options={[
                      { value: "side", label: t("properties.side", "Side panel") },
                      { value: "below", label: t("properties.below", "Below title") },
                      { value: "hidden", label: t("properties.hidden", "Hidden") },
                    ]} />
                </Row>
                <Row title="Relative dates" hint="Show date links such as [[2026-12-05]] as Today, Yesterday, or 3 days ago. The note keeps the date.">
                  <Toggle label="Relative dates" on={settings.relativeDates}
                    onChange={(relativeDates) => update({ relativeDates })} />
                </Row>
                <Row title="Excalidraw folder" hint="Where new drawings go. The Obsidian Excalidraw plugin's default is Excalidraw.">
                  <input aria-label="Excalidraw folder" value={settings.excalidrawFolder}
                    onChange={(event) => update({ excalidrawFolder: event.currentTarget.value })} />
                </Row>
                <Row title={t("settings.attachmentFolder", "Attachment folder")}
                  hint={t("settings.attachmentFolderHint", "Where pasted and dropped files go. Leave empty for the default Attachments folder; / is the vault root, ./ beside the note, ./sub a subfolder of the note's folder, or a named folder. A vault from another app keeps its own attachmentFolderPath.")}>
                  <input aria-label={t("settings.attachmentFolder", "Attachment folder")} value={settings.attachmentFolder}
                    placeholder={t("settings.attachmentFolderDefault", "Attachments (default)")}
                    onChange={(event) => update({ attachmentFolder: event.currentTarget.value })} />
                </Row>
                <Row title="Load remote content (images and web embeds)"
                  hint="Images from the internet and embedded web pages load when a note or canvas is shown. Off: a link for images and a Load button for embeds.">
                  <Toggle label="Load remote content (images and web embeds)" on={settings.loadRemote}
                    onChange={(loadRemote) => update({ loadRemote })} />
                </Row>
              </>
            )}
            {section === "inbox" && (
              <>
                <Row title="Show the inbox"
                  hint="Captures are notes with an inbox property (inbox: agent, inbox: mobile, ...) that are not processed yet.">
                  <Toggle label="Show the inbox" on={settings.inboxEnabled}
                    onChange={(inboxEnabled) => update({ inboxEnabled })} />
                </Row>
                <Row title="Processing a capture"
                  hint="Flag adds processed: true and keeps the source. Replace sets inbox: processed. Move puts the note in the folder below.">
                  <Choice label="Processing a capture" value={settings.inboxProcessing}
                    onChange={(inboxProcessing) => update({ inboxProcessing })} options={[
                      { value: "flag", label: "Flag" },
                      { value: "replace", label: "Replace" },
                      { value: "move", label: "Move" },
                    ]} />
                </Row>
                <Row title="Move folder" hint="Where a processed capture goes when the mode above is Move.">
                  <input aria-label="Move folder" value={settings.inboxFolder}
                    disabled={settings.inboxProcessing !== "move"}
                    onChange={(event) => update({ inboxFolder: event.currentTarget.value })} />
                </Row>
              </>
            )}
            {section === "about" && (
              <>
                <Row title={t("settings.about.source", "Source code")}
                  hint={t("settings.about.sourceHint", "Read Frostflake's source in the public repository. The link opens in your browser.")}>
                  <a className="about-source-link" href="https://github.com/ondreu/frostflake"
                    target="_blank" rel="noopener noreferrer">
                    {t("settings.about.source", "Source code")}
                  </a>
                </Row>
                <p className="about-license">{t("settings.about.license", "License: AGPL-3.0-or-later")}</p>
              </>
            )}
          </div>
        </section>
      </>}
    </div>
  );
}