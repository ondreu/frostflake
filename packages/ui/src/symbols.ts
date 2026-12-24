// Symbols a keyboard lacks, with the everyday words people look for them by,
// and what each is in LaTeX. Pure, so `node --test` runs it.

export type Symbol = { char: string; tex: string; names: string; group: SymbolGroup };
export type SymbolGroup = "Common" | "Arrows" | "Maths" | "Greek" | "Units and money" | "Marks";

// char, LaTeX (empty: none), words. The first words are what the symbol is called.
const TABLE: Record<SymbolGroup, string> = {
  Common: `
→|\\to|arrow right, to, next, šipka doprava
←|\\leftarrow|arrow left, back, šipka doleva
↔|\\leftrightarrow|arrow both ways, left right, šipka
✓||check mark, tick, yes, done, fajfka, hotovo
✗||cross mark, no, wrong, x, křížek
•|\\bullet|bullet, dot, odrážka, puntík
…|\\dots|ellipsis, three dots, tři tečky
–||en dash, range, from to, pomlčka
—||em dash, long dash, dlouhá pomlčka
°|^\\circ|degree, temperature, angle, stupeň
×|\\times|times, multiply, by, size, krát
÷|\\div|divide, division, děleno
±|\\pm|plus minus, tolerance, plus mínus
≈|\\approx|almost equal, about, roughly, přibližně
≠|\\neq|not equal, different, nerovná se
≤|\\le|less than or equal, at most, menší nebo rovno
≥|\\ge|greater than or equal, at least, větší nebo rovno
∞|\\infty|infinity, endless, nekonečno
§|\\S|section, paragraph, law, paragraf
€||euro, money
©||copyright
™||trademark
★|\\bigstar|star, favourite, favorite, hvězda
♥|\\heartsuit|heart, love, srdce`,
  Arrows: `
↑|\\uparrow|arrow up, šipka nahoru
↓|\\downarrow|arrow down, šipka dolů
↕|\\updownarrow|arrow up and down
⇒|\\Rightarrow|double arrow right, implies, therefore, plyne
⇐|\\Leftarrow|double arrow left
⇔|\\Leftrightarrow|double arrow both ways, if and only if, equivalent, právě když
↗|\\nearrow|arrow up right, growing, rise
↘|\\searrow|arrow down right, falling
↙|\\swarrow|arrow down left
↖|\\nwarrow|arrow up left
↩|\\hookleftarrow|return arrow, enter, back, reply
↪|\\hookrightarrow|hook arrow right, forward
↻|\\circlearrowright|clockwise, reload, refresh, repeat, rotate
↺|\\circlearrowleft|anticlockwise, counterclockwise, undo, rotate
⟶|\\longrightarrow|long arrow right
↦|\\mapsto|maps to
⇄|\\rightleftarrows|exchange, swap, back and forth
⇌|\\rightleftharpoons|equilibrium, chemistry, reversible, rovnováha
▶|\\blacktriangleright|play, triangle right
◀|\\blacktriangleleft|triangle left, reverse
▲|\\blacktriangle|triangle up, trojúhelník
▼|\\blacktriangledown|triangle down`,
  Maths: `
√|\\surd|square root, root, odmocnina
∑|\\sum|sum, total, sigma, součet
∏|\\prod|product, součin
∫|\\int|integral
∮|\\oint|closed integral, contour
∂|\\partial|partial derivative, derivace
∇|\\nabla|nabla, gradient, del
∆|\\Delta|change, difference, delta, rozdíl
·|\\cdot|middle dot, multiply, times, krát
∓|\\mp|minus plus
≡|\\equiv|identical, congruent, equivalent
∼|\\sim|similar, tilde, about
∝|\\propto|proportional, úměrné
≪|\\ll|much less than
≫|\\gg|much greater than
∈|\\in|element of, in, belongs to, member, patří do
∉|\\notin|not element of, not in, nepatří do
⊂|\\subset|subset, part of, podmnožina
⊆|\\subseteq|subset or equal
⊃|\\supset|superset, contains
∪|\\cup|union, or, sjednocení
∩|\\cap|intersection, and, průnik
∅|\\emptyset|empty set, nothing, none, prázdná množina
∖|\\setminus|set minus, without
∀|\\forall|for all, every, pro všechna
∃|\\exists|there exists, existuje
∄|\\nexists|there does not exist
∧|\\land|and, logic, a zároveň
∨|\\lor|or, logic, nebo
¬|\\neg|not, negation, negace
⊕|\\oplus|xor, circled plus, direct sum
⊗|\\otimes|tensor, circled times
∴|\\therefore|therefore, so, tedy
∵|\\because|because, protože
∠|\\angle|angle, corner, úhel
⊥|\\perp|perpendicular, right angle, kolmé
∥|\\parallel|parallel, rovnoběžné
⌀|\\varnothing|diameter, průměr
ℕ|\\mathbb{N}|natural numbers, přirozená čísla
ℤ|\\mathbb{Z}|integers, whole numbers, celá čísla
ℚ|\\mathbb{Q}|rational numbers, fractions
ℝ|\\mathbb{R}|real numbers, reálná čísla
ℂ|\\mathbb{C}|complex numbers
½|\\tfrac{1}{2}|half, one half, fraction, půl
⅓|\\tfrac{1}{3}|one third, fraction, třetina
¼|\\tfrac{1}{4}|quarter, one quarter, fraction, čtvrt
¾|\\tfrac{3}{4}|three quarters, fraction
⁰|^0|superscript zero
¹|^1|superscript one, power
²|^2|squared, superscript two, power, square metre, na druhou
³|^3|cubed, superscript three, power, na třetí
ⁿ|^n|superscript n, power
₀|_0|subscript zero
₁|_1|subscript one
₂|_2|subscript two, co2, water, dolní index
₃|_3|subscript three`,
  Greek: `
α|\\alpha|alpha, alfa
β|\\beta|beta
γ|\\gamma|gamma
δ|\\delta|delta
ε|\\varepsilon|epsilon
ζ|\\zeta|zeta
η|\\eta|eta
θ|\\theta|theta, angle
κ|\\kappa|kappa
λ|\\lambda|lambda, wavelength
μ|\\mu|mu, micro, mí, mikro
ν|\\nu|nu, frequency
ξ|\\xi|xi
π|\\pi|pi, circle
ρ|\\rho|rho, density
σ|\\sigma|sigma, deviation
τ|\\tau|tau
φ|\\varphi|phi, golden ratio, fí
χ|\\chi|chi
ψ|\\psi|psi
ω|\\omega|omega
Γ|\\Gamma|capital gamma
Θ|\\Theta|capital theta
Λ|\\Lambda|capital lambda
Ξ|\\Xi|capital xi
Π|\\Pi|capital pi
Σ|\\Sigma|capital sigma, sum
Φ|\\Phi|capital phi, flux
Ψ|\\Psi|capital psi
Ω|\\Omega|capital omega, ohm, resistance, odpor`,
  "Units and money": `
℃|^\\circ\\mathrm{C}|celsius, degrees, temperature, teplota
℉|^\\circ\\mathrm{F}|fahrenheit, degrees, temperature
Å|\\mathring{A}|angstrom
‰||per mille, per thousand, promile
′|'|prime, minutes, feet, minuty
″|''|double prime, seconds, inches, palce
£||pound, money, libra
¥||yen, yuan, money
$|\\$|dollar, money
¢||cent, money
₿||bitcoin, money
₹||rupee, money
₽||rouble, ruble, money
₴||hryvnia, money
¤||currency, money
№||number, numero, číslo`,
  Marks: `
☐|\\square|empty box, checkbox, square, čtvereček
☑||ticked box, checkbox, done
☒||crossed box, checkbox
☆||empty star, outline star
♦|\\diamondsuit|diamond, cards, káry
♣|\\clubsuit|club, cards, kříže
♠|\\spadesuit|spade, cards, piky
♪||note, music, song, nota
♫||notes, music
☀||sun, weather, day, slunce
☁||cloud, weather, mrak
☂||umbrella, rain, déšť
❄||snowflake, snow, winter, vločka, sníh
⚠||warning, danger, caution, attention, pozor, výstraha
⚡||lightning, electricity, power, blesk, elektřina
☎||phone, telephone, telefon
✉||letter, envelope, mail, obálka
✎||pencil, write, edit, tužka
✂||scissors, cut, nůžky
⚙||gear, settings, cog, ozubené kolo
☺||smile, happy, face, úsměv
☹||sad, face, smutný
■|\\blacksquare|black square, filled box, čtverec
□|\\square|white square, box
●||black circle, filled dot, kruh
○|\\bigcirc|white circle, ring, kruh
◆|\\blacklozenge|black diamond, rhombus
◇|\\Diamond|white diamond, rhombus
†|\\dagger|dagger, died, cross, footnote, křížek
‡|\\ddagger|double dagger, footnote
¶|\\P|pilcrow, paragraph mark, odstavec
®||registered
„||low quote, opening quote, uvozovky dole
“||left quote, opening quote, closing Czech quote, uvozovky nahoře
”||right quote, closing quote, uvozovky
‚||low single quote
‘||left single quote
’||apostrophe, right single quote, apostrof
«||left guillemet, angle quote
»||right guillemet, angle quote
¿||inverted question mark, spanish
¡||inverted exclamation mark, spanish
‽||interrobang`,
};

export const SYMBOL_GROUPS = Object.keys(TABLE) as SymbolGroup[];
export const SYMBOLS: Symbol[] = SYMBOL_GROUPS.flatMap((group) => TABLE[group].trim().split("\n").map((line) => {
  const [char, tex, names] = line.split("|");
  return { char, tex, names, group };
}));

/** Whole pieces of a formula; `{}` is a place to fill in. */
export type TexPiece = { tex: string; show: string; names: string };
export const TEX_PIECES: TexPiece[] = ([
  ["\\frac{}{}", "\\frac{a}{b}", "fraction, divide, over, zlomek"],
  ["^{}", "x^{2}", "power, superscript, exponent, squared, mocnina, horní index"],
  ["_{}", "x_{1}", "subscript, index, dolní index"],
  ["\\sqrt{}", "\\sqrt{x}", "square root, odmocnina"],
  ["\\sqrt[3]{}", "\\sqrt[3]{x}", "cube root, nth root, třetí odmocnina"],
  ["\\sum_{}^{}", "\\sum_{i=1}^{n}", "sum, total, sigma, suma, součet"],
  ["\\int_{}^{}", "\\int_{a}^{b}", "integral"],
  ["\\lim_{ \\to }", "\\lim_{x \\to 0}", "limit, limita"],
  ["\\left( {} \\right)", "\\left(\\frac{a}{b}\\right)", "brackets, parentheses, tall, závorky"],
  ["\\begin{pmatrix} {} & {} \\\\ {} & {} \\end{pmatrix}", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "matrix, table, matice"],
  ["\\begin{cases} {} & {} \\\\ {} & {} \\end{cases}", "\\begin{cases} a & x > 0 \\\\ b & x \\le 0 \\end{cases}", "cases, if, system, otherwise, soustava"],
  ["\\vec{}", "\\vec{v}", "vector, arrow over, vektor"],
  ["\\overline{}", "\\overline{x}", "line over, average, mean, průměr, pruh"],
  ["\\hat{}", "\\hat{x}", "hat, estimate"],
  ["\\left| {} \\right|", "\\left|x\\right|", "absolute value, size, absolutní hodnota"],
  ["\\log_{} ", "\\log_{10}", "logarithm, log"],
  ["\\sin ", "\\sin", "sine, sinus"],
  ["\\cos ", "\\cos", "cosine, kosinus"],
  ["\\text{}", "\\text{text}", "words, text, unit, slova"],
] as const).map(([tex, show, names]) => ({ tex, show, names }));

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** How well words fit: the start of a name first, then the start of a word in it, then anywhere. */
function fit(names: string, query: string): number {
  const all = plain(names).split(",").map((name) => name.trim());
  if (all.some((name) => name === query)) return 0;
  if (all[0].startsWith(query)) return 1;
  if (all.some((name) => name.startsWith(query))) return 2;
  if (all.some((name) => name.split(" ").some((word) => word.startsWith(query)))) return 3;
  const words = query.split(/\s+/);
  return words.every((word) => all.some((name) => name.split(" ").some((each) => each.startsWith(word)))) ? 4 : -1;
}

/** What is meant by some words, by the symbol itself or by its LaTeX name; the best first. No words: everything. */
export function findSymbols<T extends { names: string; tex: string; char?: string }>(all: readonly T[], words: string): T[] {
  const query = plain(words.trim());
  if (!query) return [...all];
  return all.map((item, at) => ({ item, at, rank: item.char === words.trim() || plain(item.tex).replace(/^\\/, "") === query.replace(/^\\/, "") ? 0 : fit(item.names, query) }))
    .filter(({ rank }) => rank >= 0).sort((a, b) => a.rank - b.rank || a.at - b.at).map(({ item }) => item);
}

/** The first name of a symbol, for a label. */
export const nameOf = ({ names }: { names: string }): string => names.split(",")[0];

/**
 * A formula with a piece put in: selected text fills its first place. The caret
 * goes to the next place to fill in, or behind the piece.
 */
export function insertTex(value: string, from: number, to: number, piece: string): { value: string; at: number } {
  const chosen = value.slice(from, to);
  const hole = piece.indexOf("{}");
  let text = piece;
  if (chosen && hole >= 0) text = `${piece.slice(0, hole + 1)}${chosen}${piece.slice(hole + 1)}`;
  else if (chosen) text = chosen + piece;
  // A command runs on into a letter after it.
  if (/\\[a-zA-Z]+$/.test(text)) text += " ";
  const next = text.indexOf("{}", chosen && hole >= 0 ? hole + chosen.length + 1 : 0);
  return { value: value.slice(0, from) + text + value.slice(to), at: from + (next >= 0 ? next + 1 : text.length) };
}

/** The next empty `{}` after the caret, for Tab. */
export function nextHole(value: string, at: number): number | null {
  const found = value.indexOf("{}", at);
  return found < 0 ? null : found + 1;
}
