import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { DEFAULT_DAILY_APP_SETTINGS } from "./daily-model";
import { DEFAULT_INBOX_SETTINGS, type ProcessingMode } from "./inbox-model";
import { ACCENTS, CANVASES, HEX, THEMES, themeVariables } from "./theme";
import { t, type I18nKey } from "./i18n.js";

const SCHEME_NAMES: Record<string, I18nKey> = {
  default: "settings.scheme.name.default", catppuccin: "settings.scheme.name.catppuccin",
  solarized: "settings.scheme.name.solarized",
};
const ACCENT_NAMES: Record<string, I18nKey> = {
  frost: "settings.accent.name.frost", teal: "settings.accent.name.teal", moss: "settings.accent.name.moss",
  sand: "settings.accent.name.sand", slate: "settings.accent.name.slate", clay: "settings.accent.name.clay",
};
const CANVAS_NAMES: Record<string, I18nKey> = {
  dirty: "settings.canvas.name.dirty", paper: "settings.canvas.name.paper", gray: "settings.canvas.name.gray",
};

// App settings: kept on this device (app config), never in the vault.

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
  /** Show date links such as [[2026-12-05]] as Today, Yesterday, ... */
  relativeDates: boolean;
  bodySize: 14 | 16 | 18;
  lineWidth: number;
  /** Load images and web embeds from the internet when a note or canvas is shown. */
  loadRemote: boolean;
  /** Show the Inbox view and its sidebar row. */
  inboxEnabled: boolean;
  /** What processing a capture does: flag it, replace its source, or move it. */
  inboxProcessing: ProcessingMode;
  /** The folder a moved capture goes to (used only for the move mode). */
  inboxFolder: string;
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
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "system", theme: "default", accent: "frost", canvas: "dirty", shadows: true, relativeDates: false, bodySize: 16, lineWidth: 760,
  loadRemote: true,
  inboxEnabled: DEFAULT_INBOX_SETTINGS.enabled,
  inboxProcessing: DEFAULT_INBOX_SETTINGS.processing,
  inboxFolder: DEFAULT_INBOX_SETTINGS.folder,
  ...DEFAULT_DAILY_APP_SETTINGS,
  excalidrawFolder: "Excalidraw",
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

/** A settings section an app adds, such as Sync. */
export type SettingsSection = { id: string; name: string; icon: IconName; render: () => ReactNode };

type SettingsContext = {
  settings: Settings;
  update: (change: Partial<Settings>) => void;
  /** Opens settings, at a section when given. */
  open: (section?: string) => void;
  close: () => void;
};

const Context = createContext<SettingsContext>({
  settings: DEFAULT_SETTINGS, update: () => {}, open: () => {}, close: () => {},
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
export function SettingsProvider({ children, sections = [], defaults = {} }: {
  children: ReactNode; sections?: SettingsSection[]; defaults?: Partial<Settings>;
}) {
  const [settings, setSettings] = useState<Settings>(() => load(defaults));
  const [shown, setShown] = useState<string | null>(null);
  const systemDark = useSystemDark();
  const dark = settings.mode === "dark" || (settings.mode === "system" && systemDark);
  const applied = useRef<string[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    for (const name of applied.current) root.style.removeProperty(name);
    const vars = themeVariables(settings, dark);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    applied.current = Object.keys(vars);
  }, [settings, dark]);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: not kept */ }
  }, [settings]);

  const value = useMemo<SettingsContext>(() => ({
    settings,
    update: (change) => setSettings((current) => ({ ...current, ...change })),
    open: (section) => setShown(section ?? "appearance"),
    close: () => setShown(null),
  }), [settings]);

  return (
    <Context.Provider value={value}>
      {children}
      {shown && <SettingsDialog initial={shown} extra={sections} onClose={() => setShown(null)} />}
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

function Swatches({ label, value, options, dark, onChange, names }: {
  label: string; value: string; options: { id: string; name: string; light: string; dark: string }[];
  dark: boolean; onChange: (value: string) => void; names: Record<string, I18nKey>;
}) {
  const custom = HEX.test(value) ? value : null;
  return (
    <div className="swatches" role="radiogroup" aria-label={label}>
      {options.map((option) => {
        const name = names[option.id] ? t(names[option.id]) : option.name;
        return (
        <button key={option.id} type="button" role="radio" aria-checked={value === option.id} title={name}
          aria-label={name} className="swatch" style={{ background: dark ? option.dark : option.light }}
          onClick={() => onChange(option.id)} />
        );
      })}
      <label className="swatch custom" title={t("settings.customColor")} aria-checked={custom !== null} role="radio"
        style={custom ? { background: custom } : undefined}>
        <span className="visually-hidden">{t("settings.customColor")}</span>
        <input type="color" value={custom ?? (dark ? options[0].dark : options[0].light)}
          onChange={(event) => onChange(event.currentTarget.value)} />
        {!custom && <Icon name="plus" />}
      </label>
    </div>
  );
}

function SettingsDialog({ initial, extra, onClose }: {
  initial: string; extra: SettingsSection[]; onClose: () => void;
}) {
  const { settings, update } = useSettings();
  const [section, setSection] = useState<string>(initial);
  const dialog = useRef<HTMLDialogElement>(null);
  const dark = document.documentElement.dataset.theme === "dark";

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => element?.close?.();
  }, []);

  const sections: { id: string; name: string; icon: IconName }[] = [
    { id: "appearance", name: t("settings.section.appearance"), icon: "palette" },
    { id: "editor", name: t("settings.section.editor"), icon: "type" },
    { id: "inbox", name: t("settings.section.inbox"), icon: "inbox" },
    ...extra,
  ];
  const title = (sections.find((item) => item.id === section) ?? sections[0]).name;
  const added = extra.find((item) => item.id === section);
  return (
    <dialog ref={dialog} className="settings" aria-label={t("settings.title")} onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-box">
        <nav className="set-nav" aria-label={t("settings.sections")}>
          <div className="set-title">{t("settings.title")}</div>
          {sections.map((item) => (
            <button key={item.id} type="button" aria-current={section === item.id} onClick={() => setSection(item.id)}>
              <Icon name={item.icon} />{item.name}
            </button>
          ))}
          <span className="grow" />
          <div className="set-foot"><span>{t("app.name")}</span><span>{t("settings.onDevice")}</span></div>
        </nav>
        <section className="set-body">
          <div className="set-head">
            <h2>{title}</h2>
            <button type="button" className="icobtn" aria-label={t("settings.close")} onClick={onClose}><Icon name="x" /></button>
          </div>
          <div className="set-scroll">
            {added?.render()}
            {section === "appearance" && (
              <>
                <Row title={t("settings.theme")} hint={t("settings.theme.hint")}>
                  <Choice label={t("settings.theme")} value={settings.mode} onChange={(mode) => update({ mode })} options={[
                    { value: "system", label: t("settings.theme.system") },
                    { value: "light", label: <><Icon name="sun" />{t("settings.theme.light")}</> },
                    { value: "dark", label: <><Icon name="moon" />{t("settings.theme.dark")}</> },
                  ]} />
                </Row>
                <Row title={t("settings.scheme")} hint={t("settings.scheme.hint")}>
                  <Choice label={t("settings.scheme")} value={settings.theme}
                    onChange={(theme) => update({ theme, accent: "theme", canvas: "theme" })}
                    options={THEMES.map((theme) => ({
                      value: theme.id,
                      label: <><span className="scheme-dots" aria-hidden="true">
                        <i style={{ background: (dark ? theme.dark : theme.light).canvas }} />
                        <i style={{ background: (dark ? theme.dark : theme.light).accent }} />
                      </span>{SCHEME_NAMES[theme.id] ? t(SCHEME_NAMES[theme.id]) : theme.name}</>,
                    }))} />
                </Row>
                <Row title={t("settings.accent")} hint={t("settings.accent.hint")}>
                  <Swatches label={t("settings.accent")} value={settings.accent} options={ACCENTS} dark={dark} names={ACCENT_NAMES}
                    onChange={(accent) => update({ accent })} />
                </Row>
                <Row title={t("settings.canvas")} hint={t("settings.canvas.hint")}>
                  <Swatches label={t("settings.canvas")} value={settings.canvas} options={CANVASES} dark={dark} names={CANVAS_NAMES}
                    onChange={(canvas) => update({ canvas })} />
                </Row>
                <Row title={t("settings.shadows")} hint={t("settings.shadows.hint")}>
                  <Toggle label={t("settings.shadows")} on={settings.shadows} onChange={(shadows) => update({ shadows })} />
                </Row>
                <div className="set-actions">
                  <button type="button" className="secondary" onClick={() => update({
                    theme: DEFAULT_SETTINGS.theme, accent: DEFAULT_SETTINGS.accent, canvas: DEFAULT_SETTINGS.canvas,
                    shadows: DEFAULT_SETTINGS.shadows,
                  })}>{t("settings.resetColors")}</button>
                </div>
              </>
            )}
            {section === "editor" && (
              <>
                <Row title={t("settings.textSize")} hint={t("settings.textSize.hint")}>
                  <Choice label={t("settings.textSize")} value={settings.bodySize} onChange={(bodySize) => update({ bodySize })}
                    options={[14, 16, 18].map((size) => ({ value: size as 14 | 16 | 18, label: String(size) }))} />
                </Row>
                <Row title={t("settings.lineWidth")} hint={t("settings.lineWidth.hint")}>
                  <input type="range" aria-label={t("settings.lineWidth")} min={560} max={960} step={20} value={settings.lineWidth}
                    onChange={(event) => update({ lineWidth: Number(event.currentTarget.value) })} />
                </Row>
                <Row title={t("settings.relativeDates")} hint={t("settings.relativeDates.hint")}>
                  <Toggle label={t("settings.relativeDates")} on={settings.relativeDates}
                    onChange={(relativeDates) => update({ relativeDates })} />
                </Row>
                <Row title={t("settings.excalidrawFolder")} hint={t("settings.excalidrawFolder.hint")}>
                  <input aria-label={t("settings.excalidrawFolder")} value={settings.excalidrawFolder}
                    onChange={(event) => update({ excalidrawFolder: event.currentTarget.value })} />
                </Row>
                <Row title={t("settings.loadRemote")}
                  hint={t("settings.loadRemote.hint")}>
                  <Toggle label={t("settings.loadRemote")} on={settings.loadRemote}
                    onChange={(loadRemote) => update({ loadRemote })} />
                </Row>
              </>
            )}
            {section === "inbox" && (
              <>
                <Row title={t("settings.inbox.show")}
                  hint={t("settings.inbox.show.hint")}>
                  <Toggle label={t("settings.inbox.show")} on={settings.inboxEnabled}
                    onChange={(inboxEnabled) => update({ inboxEnabled })} />
                </Row>
                <Row title={t("settings.inbox.processing")}
                  hint={t("settings.inbox.processing.hint")}>
                  <Choice label={t("settings.inbox.processing")} value={settings.inboxProcessing}
                    onChange={(inboxProcessing) => update({ inboxProcessing })} options={[
                      { value: "flag", label: t("settings.inbox.processing.flag") },
                      { value: "replace", label: t("settings.inbox.processing.replace") },
                      { value: "move", label: t("settings.inbox.processing.move") },
                    ]} />
                </Row>
                <Row title={t("settings.inbox.moveFolder")} hint={t("settings.inbox.moveFolder.hint")}>
                  <input aria-label={t("settings.inbox.moveFolder")} value={settings.inboxFolder}
                    disabled={settings.inboxProcessing !== "move"}
                    onChange={(event) => update({ inboxFolder: event.currentTarget.value })} />
                </Row>
              </>
            )}
          </div>
        </section>
      </div>
    </dialog>
  );
}
