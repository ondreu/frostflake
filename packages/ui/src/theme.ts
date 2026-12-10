// Themes from a few base colors: every other token derives from them.
// Self-contained so `node --test` runs it.

export const HEX = /^#[0-9a-f]{6}$/i;

/**
 * The base colors of one mode: the accent and the canvas behind the
 * panels, and for full color schemes the panel and text colors too.
 */
export type BaseColors = { accent: string; canvas: string; panel?: string; ink?: string };

/** A color scheme: named base colors for light and dark. */
export type ThemePreset = { id: string; name: string; light: BaseColors; dark: BaseColors };

/** "default" keeps the built-in look; the rest are open color schemes. */
export const THEMES: ThemePreset[] = [
  {
    id: "default", name: "Default",
    light: { accent: "#3F739F", canvas: "#EAE8E3" },
    dark: { accent: "#6FA5DC", canvas: "#080A0D" },
  },
  {
    // Catppuccin Latte and Mocha (MIT): mauve on crust, base panels.
    id: "catppuccin", name: "Catppuccin",
    light: { accent: "#8839EF", canvas: "#DCE0E8", panel: "#EFF1F5", ink: "#4C4F69" },
    dark: { accent: "#CBA6F7", canvas: "#11111B", panel: "#1E1E2E", ink: "#CDD6F4" },
  },
  {
    // Solarized light and dark (MIT): blue on base2/base03.
    id: "solarized", name: "Solarized",
    light: { accent: "#268BD2", canvas: "#EEE8D5", panel: "#FDF6E3", ink: "#586E75" },
    dark: { accent: "#268BD2", canvas: "#002B36", panel: "#073642", ink: "#93A1A1" },
  },
];

export const ACCENTS: { id: string; name: string; light: string; dark: string }[] = [
  { id: "frost", name: "Frost", light: "#3F739F", dark: "#6FA5DC" },
  { id: "teal", name: "Teal", light: "#127A72", dark: "#5CC2B4" },
  { id: "moss", name: "Moss", light: "#5C7A4A", dark: "#9BC184" },
  { id: "sand", name: "Sand", light: "#A97A45", dark: "#DDB07A" },
  { id: "slate", name: "Slate", light: "#5C7590", dark: "#9DB4CF" },
  { id: "clay", name: "Clay", light: "#A4606C", dark: "#D89AA6" },
];

export const CANVASES: { id: string; name: string; light: string; dark: string }[] = [
  { id: "dirty", name: "Dirty white", light: "#EAE8E3", dark: "#080A0D" },
  { id: "paper", name: "Paper", light: "#EEEDEA", dark: "#1A1A1A" },
  { id: "gray", name: "Gray", light: "#E3E4E6", dark: "#151719" },
];

/** The parts of the settings a theme reads. */
export type ThemeSettings = {
  /** An id from THEMES; missing means "default". */
  theme?: string;
  /** An id from ACCENTS, "theme" for the scheme's own, or #RRGGBB. */
  accent: string;
  /** An id from CANVASES, "theme" for the scheme's own, or #RRGGBB. */
  canvas: string;
  shadows: boolean;
  bodySize: number;
  lineWidth: number;
};

const mix = (a: string, share: number, b: string) => `color-mix(in oklab, ${a} ${share}%, ${b})`;

/** The CSS variables a choice of colors sets, for one mode. */
export function themeVariables(settings: ThemeSettings, dark: boolean): Record<string, string> {
  const vars: Record<string, string> = {};
  const scheme = THEMES.find((theme) => theme.id === settings.theme && theme.id !== "default");
  const base = scheme ? (dark ? scheme.dark : scheme.light) : null;

  // Accent: a swatch, a custom color, or the scheme's own.
  const swatch = ACCENTS.find((accent) => accent.id === settings.accent);
  let accent: string | null = null;
  let exact = true;
  if (swatch && !(swatch.id === "frost" && !base)) accent = dark ? swatch.dark : swatch.light;
  else if (HEX.test(settings.accent)) { accent = settings.accent; exact = false; }
  else if (base && settings.accent === "theme") accent = base.accent;
  if (accent) {
    if (dark) {
      // A custom color is lifted for contrast on dark panels.
      const lifted = exact ? accent : mix(accent, 70, "white");
      vars["--accent"] = lifted;
      vars["--accent-ink"] = mix(lifted, 70, "white");
      vars["--on-accent"] = "#0F1B19";
    } else {
      vars["--accent"] = accent;
      vars["--accent-ink"] = mix(accent, 78, "black");
      vars["--on-accent"] = "#FFFFFF";
    }
    vars["--green"] = vars["--accent"];
  }

  // Canvas and panels: a swatch or custom color tints the panels; a
  // scheme gives its own canvas and panel.
  const canvasSwatch = CANVASES.find((canvas) => canvas.id === settings.canvas);
  const custom = HEX.test(settings.canvas) ? settings.canvas : null;
  const fromScheme = base && settings.canvas === "theme";
  if (fromScheme && base) {
    vars["--bg"] = base.canvas;
    const panel = base.panel ?? (dark ? mix(base.canvas, 86, "white") : mix(base.canvas, 12, "white"));
    vars["--panel"] = panel;
    vars["--panel-2"] = mix(panel, 82, base.canvas);
    vars["--panel-3"] = mix(panel, 64, base.canvas);
  } else if (settings.canvas !== "dirty" && (canvasSwatch || custom)) {
    const color = canvasSwatch ? (dark ? canvasSwatch.dark : canvasSwatch.light)
      : dark ? mix(custom!, 14, "#141516") : custom!;
    vars["--bg"] = color;
    if (dark) {
      vars["--panel"] = mix(color, 86, "white");
      vars["--panel-2"] = mix(color, 81, "white");
      vars["--panel-3"] = mix(color, 75, "white");
    } else {
      vars["--panel"] = mix(color, 12, "white");
      vars["--panel-2"] = mix(color, 30, "white");
      vars["--panel-3"] = mix(color, 45, "white");
    }
  }

  // Text: a scheme's ink, with the quieter text and lines derived from it.
  if (base?.ink) {
    const panel = vars["--panel"] ?? "var(--panel)";
    vars["--ink"] = base.ink;
    vars["--ink-2"] = mix(base.ink, 86, panel);
    vars["--muted"] = mix(base.ink, 66, panel);
    vars["--faint"] = mix(base.ink, 58, panel);
    vars["--line"] = mix(base.ink, 9, "transparent");
    vars["--line-2"] = mix(base.ink, 16, "transparent");
  }

  if (!settings.shadows) {
    vars["--shadow"] = "none";
    vars["--shadow-lg"] = "none";
  }
  vars["--body-size"] = `${settings.bodySize}px`;
  vars["--line-width"] = `${settings.lineWidth}px`;
  return vars;
}
