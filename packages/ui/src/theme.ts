// Themes as data: a few official colors each, and every other token worked out from them.
// Self-contained so `node --test` runs it.

export const HEX = /^#[0-9a-f]{6}$/i;

/** What the picture of a theme shows: the canvas behind the panels, a panel, its text and the accent. */
export type BaseColors = { canvas: string; panel: string; ink: string; accent: string };

/** Everything a theme says about one mode. All other roles are worked out from these. */
export type Palette = BaseColors & {
  /** The full name in the list, such as "Catppuccin Mocha". */
  name: string;
  /** Red, green and yellow also mean danger, success and warning. */
  red: string; green: string; yellow: string; blue: string; magenta: string; cyan: string; orange: string;
  /** Code. */
  comment: string; keyword: string; string: string; number: string; func: string; type: string;
};

/** A theme has a light side, a dark side, or both; each is offered only for its own mode. */
export type ThemePreset = { id: string; name: string; light?: Palette; dark?: Palette };

const ORDER = ["canvas", "panel", "ink", "accent", "red", "green", "yellow", "blue", "magenta", "cyan", "orange",
  "comment", "keyword", "string", "number", "func", "type"] as const;

/** One mode of a theme, its colors in the order above. */
function side(name: string, colors: string): Palette {
  return { name, ...Object.fromEntries(colors.split(" ").map((color, at) => [ORDER[at], `#${color}`])) } as Palette;
}

/**
 * Every theme, as data. Sources, licenses and the few official colors made
 * stronger to be readable are in themes/SOURCES.md; a test keeps both in step.
 * "default" is Glacier: its colors are in themes/glacier-*.css, and here only
 * for its picture.
 */
export const THEMES: ThemePreset[] = [
  { id: "default", name: "Glacier",
    light: side("Glacier Light", "E3EDF2 F7FBFD 101820 89DCEB"),
    dark: side("Glacier Dark", "13181C 1E2328 E5ECF3 89DCEB") },
  { id: "catppuccin", name: "Catppuccin",
    light: side("Catppuccin Latte", "DCE0E8 EFF1F5 4C4F69 8839EF C80034 1B7300 8F5600 1E66F5 EA76CB 179299 FE640B 5F6275 812FE7 1B7300 AD4000 0D57E5 8F5600"),
    dark: side("Catppuccin Mocha", "11111B 1E1E2E CDD6F4 CBA6F7 F38BA8 A6E3A1 F9E2AF 89B4FA F5C2E7 94E2D5 FAB387 9399B2 CBA6F7 A6E3A1 FAB387 89B4FA F9E2AF") },
  { id: "catppuccin-frappe", name: "Catppuccin Frappé",
    dark: side("Catppuccin Frappé", "232634 303446 C6D0F5 CA9EE6 F89193 A6D189 E5C890 8CAAEE F4B8E4 81C8BE EF9F76 9BA3C3 CA9EE6 A6D189 EF9F76 8CAAEE E5C890") },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato",
    dark: side("Catppuccin Macchiato", "181926 24273A CAD3F5 C6A0F6 ED8796 A6DA95 EED49F 8AADF4 F5BDE6 8BD5CA F5A97F 939AB7 C6A0F6 A6DA95 F5A97F 8AADF4 EED49F") },
  { id: "dracula", name: "Dracula",
    light: side("Alucard", "EFEDDC FFFBEB 1F1F1F 644AC9 C53425 14710A 7F690C 036A96 A3144D 036A96 A34D14 6C664B A3144D 7F690C 644AC9 14710A 036A96"),
    dark: side("Dracula", "21222C 282A36 F8F8F2 BD93F9 FF7570 50FA7B F1FA8C 6272A4 FF79C6 8BE9FD FFB86C 8799CD FF79C6 F1FA8C BD93F9 50FA7B 8BE9FD") },
  { id: "nord", name: "Nord",
    dark: side("Nord", "292E39 2E3440 ECEFF4 88C0D0 F49198 A3BE8C EBCB8B 5E81AC B48EAD 88C0D0 D08770 97A5C1 88A8C9 A3BE8C C099B8 88C0D0 8FBCBB") },
  { id: "gruvbox", name: "Gruvbox",
    light: side("Gruvbox Light", "EBDBB2 FBF1C7 3C3836 076678 9D0006 676200 895600 076678 8F3F71 427B58 AF3A03 6C5E50 9D0006 676200 8F3F71 895600 336C4A"),
    dark: side("Gruvbox Dark", "1D2021 282828 EBDBB2 83A598 FF705B B8BB26 FABD2F 83A598 D3869B 8EC07C FE8019 A39485 FF624C B8BB26 D3869B FABD2F 8EC07C") },
  { id: "solarized", name: "Solarized",
    light: side("Solarized Light", "EEE8D5 FDF6E3 52686F 268BD2 CB1B1F 606F00 846300 268BD2 D33682 2AA198 CB4B16 5E6B6B 606F00 01746D C22274 006CAD 846300"),
    dark: side("Solarized Dark", "002B36 073642 A1AFAF 268BD2 FE7F73 9EB433 CDA130 268BD2 D33682 2AA198 CB4B16 8BA3AA 93A823 3DAFA6 FE6AAA 46A5EE CDA130") },
  { id: "tokyo-night", name: "Tokyo Night",
    light: side("Tokyo Night Light", "D5D6DB E6E7ED 343B58 34548A 8C4351 485E30 835300 34548A 5A4A78 0F4B6E 965027 5A5D66 5A4A78 485E30 904A21 34548A 146674"),
    dark: side("Tokyo Night", "16161E 1A1B26 A9B1D6 7AA2F7 F7768E 73DACA E0AF68 7AA2F7 BB9AF7 7DCFFF FF9E64 7E88AE BB9AF7 9ECE6A FF9E64 7AA2F7 0DB9D7") },
  { id: "tokyo-night-storm", name: "Tokyo Night Storm",
    dark: side("Tokyo Night Storm", "1F2335 24283B C0CAF5 7AA2F7 F7768E 9ECE6A E0AF68 7AA2F7 BB9AF7 7DCFFF FF9E64 8A94C2 BB9AF7 9ECE6A FF9E64 7AA2F7 2AC3DE") },
  { id: "one", name: "One",
    light: side("One Light", "EAEAEB FAFAFA 383A42 4078F2 C2352C 257827 8F6000 4078F2 A626A4 0184BC 986801 68696F A626A4 257827 8E6000 2D62DA 0070A1"),
    dark: side("One Dark", "21252B 282C34 ABB2BF 61AFEF F57F87 98C379 E5C07B 61AFEF C678DD 56B6C2 D19A66 9399A3 C97AE0 98C379 D19A66 61AFEF 56B6C2") },
  { id: "rose-pine", name: "Rosé Pine",
    light: side("Rosé Pine Dawn", "F2E9E1 FAF4ED 575279 907AA9 9E4F66 286983 935C00 56949F 907AA9 56949F D7827E 6C6778 286983 945D02 A25250 A05169 32717C"),
    dark: side("Rosé Pine", "191724 1F1D2E E0DEF4 C4A7E7 EB6F92 5A9CB8 F6C177 9CCFD8 C4A7E7 9CCFD8 EBBCBA 8E8AA7 5496B2 F6C177 EBBCBA EB6F92 9CCFD8") },
  { id: "rose-pine-moon", name: "Rosé Pine Moon",
    dark: side("Rosé Pine Moon", "232136 2A273F E0DEF4 C4A7E7 F5789B 5BAACC F6C177 9CCFD8 C4A7E7 9CCFD8 EA9A97 9995B2 52A2C3 F6C177 EA9A97 EC7093 9CCFD8") },
  { id: "everforest", name: "Everforest",
    light: side("Everforest Light", "F4F0D9 FDF6E3 5B6971 8DA101 C8222A 617000 8A6100 3A94C5 DF69BA 35A77C F57D26 657063 CF2B30 8E6500 B23F91 647300 006E9D"),
    dark: side("Everforest Dark", "232A2E 2D353B D3C6AA A7C080 F98F91 A7C080 DBBC7F 7FBBB3 D699B6 83C092 E69875 9AA79E EE8587 DBBC7F D699B6 A7C080 7FBBB3") },
  { id: "monokai", name: "Monokai",
    dark: side("Monokai", "1E1F1C 272822 F8F8F2 A6E22E FE6A8F A6E22E E6DB74 66D9EF AE81FF 66D9EF FD971F 9B9782 FE5E89 E6DB74 AE81FF A6E22E 66D9EF") },
  { id: "github", name: "GitHub",
    light: side("GitHub Light", "F6F8FA FFFFFF 1F2328 0969DA D1242F 187E36 966400 0969DA 8250DF 1B7C83 BC4C00 59636E CF222E 0A3069 0550AE 6639BA 116329"),
    dark: side("GitHub Dark", "010409 0D1117 F0F6FC 4493F8 F85149 3FB950 D29922 58A6FF BE8FFF 39C5CF DB6D28 9198A1 FF7B72 A5D6FF 79C0FF D2A8FF 7EE787") },
  { id: "github-dimmed", name: "GitHub Dark Dimmed",
    dark: side("GitHub Dark Dimmed", "151B23 212830 D1D7E0 478BE6 FF6B60 5BAF5E CA942B 539BF5 B083F0 39C5CF CC6B2C 9198A1 F47067 96D0FF 6CB6FF DCBDFB 8DDB8C") },
  { id: "ayu", name: "Ayu",
    light: side("Ayu Light", "F8F9FA FCFCFC 5C6166 F29718 C83238 367B00 916300 21A1E2 A37ACC 55B4D4 FA8532 707073 B55701 5C7C01 8860AF 986902 007693"),
    dark: side("Ayu Dark", "0D1017 10141C BFBDB6 E6B450 E05D5D 70BF56 FFB454 4FBFFF D2A6FF 39BAE6 FF8F40 788492 FF8F40 AAD94C D2A6FF FFB454 39BAE6") },
  { id: "ayu-mirage", name: "Ayu Mirage",
    dark: side("Ayu Mirage", "1F2430 242936 CCCAC2 FFCC66 FE6F6D 87D96C FFCD66 6ACDFF DFBFFF 5CCFE6 FFA659 8998AB FFA659 D5FF80 DFBFFF FFCD66 5CCFE6") },
  { id: "kanagawa", name: "Kanagawa",
    light: side("Kanagawa Lotus", "E7DBA0 F2ECBC 545464 4D699B B32B42 4E672D 67612F 4D699B B35B79 597B75 CC6D00 636054 624C83 4E672D 974261 446091 456660"),
    dark: side("Kanagawa Wave", "16161D 1F1F28 DCD7BA 7E9CD8 EF6867 7E9D72 E6C384 7E9CD8 957FB8 7AA89F FFA066 908F86 9983BC 98BB6C D27E99 7E9CD8 7AA89F") },
  { id: "kanagawa-dragon", name: "Kanagawa Dragon",
    dark: side("Kanagawa Dragon", "0D0C0C 181616 C5C9C5 8BA4B0 C5756F 8A9A7B C4B28A 8BA4B0 A292A3 8EA4A2 B6927B 7E877E 8992A7 8A9A7B A292A3 8BA4B0 8EA4A2") },
  { id: "night-owl", name: "Night Owl",
    light: side("Light Owl", "F0F0F0 FBFBFB 403F53 2AA298 CB282B 007A58 876800 288ED7 D6438A 2AA298 C96765 666D7E 9749C0 3C68C7 AA0982 3C68C7 006FB1"),
    dark: side("Night Owl", "010E1A 011627 D6DEEB 82AAFF EF5350 22DA6E C5E478 82AAFF C792EA 21C7A8 F78C6C 738888 C792EA ECC48D F78C6C 82AAFF C5E478") },
  { id: "material", name: "Material",
    light: side("Material Lighter", "EEEEEE FAFAFA 536D79 39ADB5 CF1D21 53760C 965E02 6182B8 9C3EDA 39ADB5 F76D47 5C6F79 00787E 53760C C33C11 4D6DA1 965E02"),
    dark: side("Material Oceanic", "1E272C 263238 EEFFFF 80CBC4 FE8086 C3E88D FFCB6B 82AAFF C792EA 89DDFF F78C6C 8AA5B2 89DDFF C3E88D F78C6C 82AAFF FFCB6B") },
  { id: "material-palenight", name: "Material Palenight",
    dark: side("Material Palenight", "1B1E2B 292D3E BABED8 C792EA FD7C83 C3E88D FFCB6B 82AAFF C792EA 89DDFF F78C6C 929AC4 89DDFF C3E88D F78C6C 82AAFF FFCB6B") },
  { id: "material-ocean", name: "Material Deep Ocean",
    dark: side("Material Deep Ocean", "090B10 0F111A BABED8 80CBC4 F07178 C3E88D FFCB6B 82AAFF C792EA 89DDFF F78C6C 7B8094 89DDFF C3E88D F78C6C 82AAFF FFCB6B") },
  { id: "flexoki", name: "Flexoki",
    light: side("Flexoki Light", "F2F0E5 FFFCF0 100F0F 24837B AF3029 5C7500 896701 205EA6 A02F6F 24837B BC5215 6E6D68 5D7600 157972 5E409D B74D0C 896701"),
    dark: side("Flexoki Dark", "100F0F 1C1B1A CECDC3 3AA99F EA6456 879A39 D0A215 4385BE CE5D97 3AA99F DA702C 8B8984 879A39 3AA99F 8C7FC9 DA702C D0A215") },
  { id: "zenburn", name: "Zenburn",
    dark: side("Zenburn", "353535 3F3F3F DCDCCC F0DFAF FFA7A3 A6C7A6 F0DFAF 8CD0D3 DCA3A3 9FAFAF DFAF8F 9ABB9A F0DFAF DFA4A4 8CD0D3 EFEF8F DFDFBF") },
  { id: "poimandres", name: "Poimandres",
    dark: side("Poimandres", "171922 1B1E28 E4F0FB ADD7FF DA70A6 5FB3A1 FFFAC2 89DDFF F087BD 5DE4C7 D0679D 858CAD A6ACCD 5DE4C7 5DE4C7 ADD7FF 89DDFF") },
  { id: "synthwave", name: "SynthWave '84",
    dark: side("SynthWave '84", "171520 262335 FFFFFF FF7EDB FE6A6B 72F1B8 FEDE5D 03EDF9 FF7EDB 36F9F6 F97E72 8B92C5 FEDE5D FF8B39 F97E72 36F9F6 72F1B8") },
  { id: "vesper", name: "Vesper",
    dark: side("Vesper", "0B0B0B 101010 FFFFFF FFC799 FF8080 99FFE4 FFC799 A0A0A0 FF8080 99FFE4 FFC799 8B8B8B A0A0A0 99FFE4 FFC799 FFC799 FFC799") },
  { id: "oxocarbon", name: "Oxocarbon",
    light: side("Oxocarbon Light", "F4F4F4 FFFFFF 393939 0F62FE D61624 157E36 8D6900 0F62FE D02670 007D79 BA4E00 525252 0F62FE 6929C4 0072C3 D02670 027A76"),
    dark: side("Oxocarbon Dark", "161616 262626 F4F4F4 78A9FF FE62A4 42BE65 F1C21B 33B1FF FF7EB6 3DDBD9 FF832B 959595 78A9FF BE95FF 82CFFF FF7EB6 08BDBA") },
  { id: "modus", name: "Modus",
    light: side("Modus Operandi", "F2F2F2 FFFFFF 000000 0031A9 A60000 006800 6F5500 0031A9 721045 005E8B 884900 595959 531AB6 3548CF 0000B0 721045 005F5F"),
    dark: side("Modus Vivendi", "000000 1E1E1E FFFFFF 2FAFFF FF5F59 44BC44 D0BC00 2FAFFF FEACD0 00D3D0 FEC43F 989898 B6A0FF 79A8FF 00BCFF FEACD0 6AE4B9") },
  { id: "modus-tinted", name: "Modus Tinted",
    light: side("Modus Operandi Tinted", "EFE9DD FBF7F0 000000 0031A9 A60000 006300 6D5000 0031A9 721045 00598B 894000 595959 0031A9 00598B 531AB6 721045 005F5F"),
    dark: side("Modus Vivendi Tinted", "0D0E1C 1D2235 FFFFFF 2FAFFF FF5F59 44BC44 D0BC00 2FAFFF FEACD0 00D3D0 FEC43F 989898 79A8FF 00D3D0 B6A0FF F78FE7 6AE4B9") },
  { id: "vitesse", name: "Vitesse",
    light: side("Vitesse Light", "F7F7F7 FFFFFF 393A34 1C6B48 A75556 1E754F 816D01 296AA3 A13865 2993A3 B56959 697569 1E754F A85D4E 2F798A 507D30 017988"),
    dark: side("Vitesse Dark", "000000 121212 DBD7CA 4D9375 CB7676 4E9476 E6CC77 6394BF D9739F 5EAAB5 C98A7D 768676 4D9375 C98A7D 4C9A91 80A665 5EAAB5") },
  { id: "houston", name: "Houston",
    dark: side("Houston", "17191E 23262D EEF0F9 4BF3C8 FE6588 4BF3C8 FFC368 54B9FF AD5DCA 00DAEF FFD493 9EA0A8 54B9FF FFD493 FFD493 00DAEF ACAFFF") },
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
  /** An id from THEMES for both modes; missing means "default". */
  theme?: string;
  /** An id from THEMES for one mode; empty follows `theme`. */
  lightTheme?: string;
  darkTheme?: string;
  /** An id from ACCENTS, "theme" for the scheme's own, or #RRGGBB. */
  accent: string;
  /** An id from CANVASES, "theme" for the scheme's own, or #RRGGBB. */
  canvas: string;
  shadows: boolean;
  bodySize: number;
  lineWidth: number;
};

const mix = (a: string, share: number, b: string) => `color-mix(in oklab, ${a} ${share}%, ${b})`;

const channels = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));

function luminance(color: string) {
  const [r, g, b] = channels(color).map((value) => value / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

const contrastInk = (color: string) => luminance(color) >= 0.1791 ? "black" : "white";

export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `share` percent of a in b, as a plain color. */
function blend(a: string, share: number, b: string): string {
  const under = channels(b);
  return `#${channels(a).map((value, at) => Math.round((value * share + under[at] * (100 - share)) / 100).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** The least of `ink` mixed into `color`, from `share` percent on, that reaches `ratio` on every background. */
function strong(color: string, share: number, ink: string, backs: string[], ratio: number): string {
  for (let part = share; part < 100; part += 2) {
    const mixed = blend(ink, part, color);
    if (backs.every((back) => contrast(mixed, back) >= ratio)) return mixed;
  }
  return ink;
}

/** The theme side in use, or null for Glacier: also when the chosen theme has no such side. */
export function themeFor(settings: Pick<ThemeSettings, "theme" | "lightTheme" | "darkTheme">, dark: boolean): { id: string; colors: Palette } | null {
  const id = (dark ? settings.darkTheme : settings.lightTheme) || settings.theme;
  const colors = id === "default" ? undefined : THEMES.find((theme) => theme.id === id)?.[dark ? "dark" : "light"];
  return id && colors ? { id, colors } : null;
}

/** Every color role of themes/contract.json for one side of a theme, and the colors of graphs and canvas cards. */
export function themeRoles(base: Palette, dark: boolean): Record<string, string> {
  const { canvas, panel, ink, accent, red, green, yellow } = base;
  const deep = dark ? blend("#000000", 25, canvas) : blend(ink, 3, canvas);
  const [two, three, four] = (dark ? [4, 8, 13] : [3, 6, 10]).map((share) => blend(ink, share, panel));
  const soft = (color: string, share = dark ? 12 : 9) => blend(color, share, panel);
  const backs = [deep, canvas, panel, two, three, four, soft(accent, 17)];
  const accentInk = strong(accent, 0, ink, backs, 4.5);
  const quiet = (share: number) => strong(panel, share, ink, backs, 4.5);
  const onAccent = contrastInk(accent) === "black" ? "#000000" : "#FFFFFF";
  // Away from the label's color, so that it stays readable.
  const press = (share: number) => blend(onAccent === "#000000" ? "#FFFFFF" : "#000000", share, accent);
  const slate = strong(base.blue, 50, ink, backs, 4.5);
  const roles: Record<string, string> = {
    canvas, "canvas-deep": deep, surface: panel, "surface-2": two, "surface-3": three, "surface-4": four,
    text: ink, "text-secondary": quiet(90), "text-muted": quiet(78), "text-faint": quiet(70),
    border: blend(ink, 17, panel), "border-strong": strong(panel, 40, ink, [canvas, panel, two], 3),
    accent, "accent-hover": press(12), "accent-pressed": press(22), "accent-strong": accentInk, "accent-ink": accentInk,
    "accent-soft": soft(accent, 17), "accent-softer": soft(accent, 10), "on-accent": onAccent, focus: accentInk,
    success: green, "success-soft": soft(green), danger: red, "danger-soft": soft(red), warning: yellow, "warning-soft": soft(yellow),
    moss: base.type, "moss-soft": soft(base.type), slate, "slate-soft": soft(slate, 7),
    frost: accentInk, snow: accentInk, sky: deep, "sky-2": panel,
    "code-keyword": base.keyword, "code-string": base.string, "code-number": base.number, "code-comment": base.comment, "code-function": base.func,
  };
  // Template variables: one color in every theme, that nothing else has.
  roles["variable-soft"] = soft("#D42FBC", dark ? 24 : 14);
  roles.variable = strong(dark ? "#FF9FEC" : "#9B1C86", 0, ink, [roles["variable-soft"], panel], 4.5);
  const vars = Object.fromEntries(Object.entries(roles).map(([role, color]) => [`--color-${role}`, color]));
  // Colors people tell things apart by. A theme that uses one twice gets a paler second one.
  const taken: string[] = [];
  const apart = (color: string) => {
    let own = color;
    for (let share = 35; share < 90 && taken.some((other) => channels(other).reduce((sum, value, at) => sum + Math.abs(value - channels(own)[at]), 0) < 45); share += 18) own = blend(ink, share, color);
    taken.push(own);
    return own;
  };
  ([["red", red], ["orange", base.orange], ["yellow", yellow], ["green", green], ["cyan", base.cyan], ["purple", base.magenta], ["blue", base.blue], ["other", accent]] as const)
    .forEach(([name, color]) => { vars[`--hue-${name}`] = apart(strong(color, 0, ink, [two], 3)); });
  vars["--hue-plain"] = quiet(60);
  vars["--hue-selection"] = accentInk;
  return vars;
}

/** The CSS variables a choice of colors sets, for one mode. */
export function themeVariables(settings: ThemeSettings, dark: boolean): Record<string, string> {
  const base = themeFor(settings, dark)?.colors;
  const vars: Record<string, string> = base ? themeRoles(base, dark) : {};

  // Accent: a swatch or a custom color instead of the theme's own.
  const swatch = ACCENTS.find((accent) => accent.id === settings.accent);
  let accent: string | null = null;
  let exact = true;
  if (swatch && !(swatch.id === "frost" && !base)) accent = dark ? swatch.dark : swatch.light;
  else if (HEX.test(settings.accent)) { accent = settings.accent; exact = false; }
  if (accent) {
    if (dark) {
      // A custom color is lifted for contrast on dark panels.
      const lifted = exact ? accent : mix(accent, 40, "white");
      vars["--color-accent"] = lifted;
      vars["--color-accent-ink"] = mix(lifted, 62, "white");
      vars["--color-on-accent"] = exact ? contrastInk(accent) : "black";
    } else {
      vars["--color-accent"] = accent;
      vars["--color-accent-ink"] = mix(accent, 78, "black");
      vars["--color-on-accent"] = contrastInk(accent);
    }
    const fill = vars["--color-accent"];
    vars["--color-accent-hover"] = mix(fill, 90, dark ? "white" : "black");
    vars["--color-accent-pressed"] = mix(fill, 80, dark ? "white" : "black");
    vars["--color-accent-soft"] = mix(fill, 22, "var(--color-surface)");
    vars["--color-accent-softer"] = mix(fill, 12, "var(--color-surface)");
    vars["--color-accent-strong"] = vars["--color-accent-ink"];
    vars["--color-focus"] = vars["--color-accent-ink"];
  }

  // Canvas and panels: a swatch or custom color tints the panels.
  const canvasSwatch = CANVASES.find((canvas) => canvas.id === settings.canvas);
  const custom = HEX.test(settings.canvas) ? settings.canvas : null;
  if (settings.canvas !== "dirty" && (canvasSwatch || custom)) {
    const color = canvasSwatch ? (dark ? canvasSwatch.dark : canvasSwatch.light)
      : dark ? mix(custom!, 14, "#141516") : custom!;
    vars["--color-canvas"] = color;
    if (dark) {
      vars["--color-surface"] = mix(color, 86, "white");
      vars["--color-surface-2"] = mix(color, 81, "white");
      vars["--color-surface-3"] = mix(color, 75, "white");
    } else {
      vars["--color-surface"] = mix(color, 12, "white");
      vars["--color-surface-2"] = mix(color, 30, "white");
      vars["--color-surface-3"] = mix(color, 45, "white");
    }
  }

  if (!settings.shadows) {
    vars["--elevation-panel"] = "none";
    vars["--elevation-dialog"] = "none";
  }
  vars["--body-size"] = `${settings.bodySize}px`;
  vars["--line-width"] = `${settings.lineWidth}px`;
  return vars;
}
