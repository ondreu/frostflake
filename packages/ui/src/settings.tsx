import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";

// App settings: kept on this device (app config), never in the vault.

export type ThemeMode = "system" | "light" | "dark";

/** A few base colors; every other token derives from them. */
export type BaseColors = { accent: string; canvas: string };

/**
 * A theme preset: named base colors for light and dark. Catppuccin,
 * Solarized, and others are added here later; a user's own colors are a
 * preset with id "custom".
 */
export type ThemePreset = { id: string; name: string; light: BaseColors; dark: BaseColors };

export const ACCENTS: { id: string; name: string; light: string; dark: string }[] = [
  { id: "teal", name: "Teal", light: "#127A72", dark: "#5CC2B4" },
  { id: "moss", name: "Moss", light: "#5C7A4A", dark: "#9BC184" },
  { id: "sand", name: "Sand", light: "#A97A45", dark: "#DDB07A" },
  { id: "slate", name: "Slate", light: "#5C7590", dark: "#9DB4CF" },
  { id: "clay", name: "Clay", light: "#A4606C", dark: "#D89AA6" },
];

export const CANVASES: { id: string; name: string; light: string; dark: string }[] = [
  { id: "dirty", name: "Dirty white", light: "#E8E5DF", dark: "#17181A" },
  { id: "paper", name: "Paper", light: "#EEEDEA", dark: "#1A1A1A" },
  { id: "gray", name: "Gray", light: "#E3E4E6", dark: "#151719" },
];

export type Settings = {
  mode: ThemeMode;
  /** An id from ACCENTS, or a custom color as #RRGGBB. */
  accent: string;
  /** An id from CANVASES, or a custom color as #RRGGBB. */
  canvas: string;
  shadows: boolean;
  /** Show date links such as [[2026-12-05]] as Today, Yesterday, ... */
  relativeDates: boolean;
  bodySize: 14 | 16 | 18;
  lineWidth: number;
};

export const DEFAULT_SETTINGS: Settings = {
  mode: "system", accent: "teal", canvas: "dirty", shadows: true, relativeDates: false, bodySize: 16, lineWidth: 760,
};

const KEY = "pkm-settings";

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved && typeof saved === "object") return { ...DEFAULT_SETTINGS, ...saved };
    // Earlier versions kept only the theme.
    const theme = localStorage.getItem("pkm-theme");
    if (theme === "light" || theme === "dark") return { ...DEFAULT_SETTINGS, mode: theme };
  } catch { /* unreadable: defaults */ }
  return DEFAULT_SETTINGS;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The CSS variables a choice of base colors sets, for one mode. */
export function themeVariables(settings: Settings, dark: boolean): Record<string, string> {
  const vars: Record<string, string> = {};
  const preset = ACCENTS.find((accent) => accent.id === settings.accent);
  const accent = preset ? (dark ? preset.dark : preset.light) : HEX.test(settings.accent) ? settings.accent : null;
  if (accent && settings.accent !== "teal") {
    if (dark) {
      // A custom color is lifted for contrast on dark panels.
      const lifted = preset ? accent : `color-mix(in oklab, ${accent} 70%, white)`;
      vars["--accent"] = lifted;
      vars["--accent-ink"] = `color-mix(in oklab, ${lifted} 70%, white)`;
      vars["--on-accent"] = "#0F1B19";
    } else {
      vars["--accent"] = accent;
      vars["--accent-ink"] = `color-mix(in oklab, ${accent} 78%, black)`;
      vars["--on-accent"] = "#FFFFFF";
    }
    vars["--green"] = vars["--accent"];
  }
  const canvasPreset = CANVASES.find((canvas) => canvas.id === settings.canvas);
  const custom = HEX.test(settings.canvas) ? settings.canvas : null;
  if (settings.canvas !== "dirty" && (canvasPreset || custom)) {
    const base = canvasPreset ? (dark ? canvasPreset.dark : canvasPreset.light)
      : dark ? `color-mix(in oklab, ${custom} 14%, #141516)` : custom!;
    vars["--bg"] = base;
    if (dark) {
      vars["--panel"] = `color-mix(in oklab, ${base} 86%, white)`;
      vars["--panel-2"] = `color-mix(in oklab, ${base} 81%, white)`;
      vars["--panel-3"] = `color-mix(in oklab, ${base} 75%, white)`;
    } else {
      vars["--panel"] = `color-mix(in oklab, ${base} 12%, white)`;
      vars["--panel-2"] = `color-mix(in oklab, ${base} 30%, white)`;
      vars["--panel-3"] = `color-mix(in oklab, ${base} 45%, white)`;
    }
  }
  if (!settings.shadows) {
    vars["--shadow"] = "none";
    vars["--shadow-lg"] = "none";
  }
  vars["--body-size"] = `${settings.bodySize}px`;
  vars["--line-width"] = `${settings.lineWidth}px`;
  return vars;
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
export function SettingsProvider({ children, sections = [] }: { children: ReactNode; sections?: SettingsSection[] }) {
  const [settings, setSettings] = useState<Settings>(load);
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


function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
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

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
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
    { id: "appearance", name: "Appearance", icon: "palette" },
    { id: "editor", name: "Editor", icon: "type" },
    ...extra,
  ];
  const title = (sections.find((item) => item.id === section) ?? sections[0]).name;
  const added = extra.find((item) => item.id === section);
  return (
    <dialog ref={dialog} className="settings" aria-label="Settings" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-box">
        <nav className="set-nav" aria-label="Settings sections">
          <div className="set-title">Settings</div>
          {sections.map((item) => (
            <button key={item.id} type="button" aria-current={section === item.id} onClick={() => setSection(item.id)}>
              <Icon name={item.icon} />{item.name}
            </button>
          ))}
          <span className="grow" />
          <div className="set-foot"><span>Rust PKM</span><span>Settings stay on this device</span></div>
        </nav>
        <section className="set-body">
          <div className="set-head">
            <h2>{title}</h2>
            <button type="button" className="icobtn" aria-label="Close settings" onClick={onClose}><Icon name="x" /></button>
          </div>
          <div className="set-scroll">
            {added?.render()}
            {section === "appearance" && (
              <>
                <Row title="Theme" hint="System follows your device's light or dark setting.">
                  <Choice label="Theme" value={settings.mode} onChange={(mode) => update({ mode })} options={[
                    { value: "system", label: "System" },
                    { value: "light", label: <><Icon name="sun" />Light</> },
                    { value: "dark", label: <><Icon name="moon" />Dark</> },
                  ]} />
                </Row>
                <Row title="Accent" hint="Buttons, links, selection, and focus follow this color.">
                  <Swatches label="Accent" value={settings.accent} options={ACCENTS} dark={dark}
                    onChange={(accent) => update({ accent })} />
                </Row>
                <Row title="Canvas" hint="The color behind the panels; the panels are tinted from it.">
                  <Swatches label="Canvas" value={settings.canvas} options={CANVASES} dark={dark}
                    onChange={(canvas) => update({ canvas })} />
                </Row>
                <Row title="Panel shadows" hint="Lift the panels off the canvas.">
                  <Toggle label="Panel shadows" on={settings.shadows} onChange={(shadows) => update({ shadows })} />
                </Row>
                <div className="set-actions">
                  <button type="button" className="secondary" onClick={() => update({
                    accent: DEFAULT_SETTINGS.accent, canvas: DEFAULT_SETTINGS.canvas, shadows: DEFAULT_SETTINGS.shadows,
                  })}>Reset colors</button>
                </div>
              </>
            )}
            {section === "editor" && (
              <>
                <Row title="Text size" hint="The size of note text.">
                  <Choice label="Text size" value={settings.bodySize} onChange={(bodySize) => update({ bodySize })}
                    options={[14, 16, 18].map((size) => ({ value: size as 14 | 16 | 18, label: String(size) }))} />
                </Row>
                <Row title="Line width" hint="How wide the writing column may grow.">
                  <input type="range" aria-label="Line width" min={560} max={960} step={20} value={settings.lineWidth}
                    onChange={(event) => update({ lineWidth: Number(event.currentTarget.value) })} />
                </Row>
                <Row title="Relative dates" hint="Show date links such as [[2026-12-05]] as Today, Yesterday, or 3 days ago. The note keeps the date.">
                  <Toggle label="Relative dates" on={settings.relativeDates}
                    onChange={(relativeDates) => update({ relativeDates })} />
                </Row>
              </>
            )}
          </div>
        </section>
      </div>
    </dialog>
  );
}
