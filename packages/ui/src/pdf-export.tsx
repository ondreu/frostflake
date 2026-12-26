import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./pdf-export.css";
import katexAms from "katex/dist/fonts/KaTeX_AMS-Regular.woff?url";
import katexCalB from "katex/dist/fonts/KaTeX_Caligraphic-Bold.woff?url";
import katexCal from "katex/dist/fonts/KaTeX_Caligraphic-Regular.woff?url";
import katexFrakB from "katex/dist/fonts/KaTeX_Fraktur-Bold.woff?url";
import katexFrak from "katex/dist/fonts/KaTeX_Fraktur-Regular.woff?url";
import katexMainB from "katex/dist/fonts/KaTeX_Main-Bold.woff?url";
import katexMainBI from "katex/dist/fonts/KaTeX_Main-BoldItalic.woff?url";
import katexMainI from "katex/dist/fonts/KaTeX_Main-Italic.woff?url";
import katexMain from "katex/dist/fonts/KaTeX_Main-Regular.woff?url";
import katexMathBI from "katex/dist/fonts/KaTeX_Math-BoldItalic.woff?url";
import katexMathI from "katex/dist/fonts/KaTeX_Math-Italic.woff?url";
import katexSansB from "katex/dist/fonts/KaTeX_SansSerif-Bold.woff?url";
import katexSansI from "katex/dist/fonts/KaTeX_SansSerif-Italic.woff?url";
import katexSans from "katex/dist/fonts/KaTeX_SansSerif-Regular.woff?url";
import katexScript from "katex/dist/fonts/KaTeX_Script-Regular.woff?url";
import katex1 from "katex/dist/fonts/KaTeX_Size1-Regular.woff?url";
import katex2 from "katex/dist/fonts/KaTeX_Size2-Regular.woff?url";
import katex3 from "katex/dist/fonts/KaTeX_Size3-Regular.woff?url";
import katex4 from "katex/dist/fonts/KaTeX_Size4-Regular.woff?url";
import katexType from "katex/dist/fonts/KaTeX_Typewriter-Regular.woff?url";
import interBold from "../fonts/PrintInter-SemiBold.woff?url";
import interBoldItalic from "../fonts/PrintInter-SemiBoldItalic.woff?url";
import interItalic from "../fonts/PrintInter-Italic.woff?url";
import inter from "../fonts/PrintInter-Regular.woff?url";
import display from "../fonts/PrintInterDisplay-SemiBold.woff?url";
import mono from "../fonts/PrintMono-Regular.woff?url";
import { FullScreen } from "./fullscreen";
import { downloadBytes } from "./grid-controls";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { fileStem } from "./note-names.ts";
import { piecesOf, PdfDocument, type PdfSource } from "./pdf-document";
import { Faces, headingName, PageWriter, type FaceSource } from "./pdf-draw";
import { PdfFile } from "./pdf-file";
import { breakAt, buildPage, cutFor, downColumn, measure, onPage, paperStyle, sheetOf, type Column, type Stills } from "./pdf-measure";
import { geometry, pdfName, readBreaks, readOptions, sameBreak, type Break, type Breaks, type Geometry, type Paper, type PdfOptions } from "./pdf-options";
import { limitOf, planPages, type Cut, type Page } from "./pdf-pages";
import { chooseZoom, layoutZoom } from "./pdf-zoom";
import { useSettings } from "./settings";
import { useTaskStore } from "./task-parts";
import { attachTasks } from "./tasks-model";

// The window a note is saved as a PDF from: its real pages, where they end, and
// how they look. The note is only read. What the user chooses here is kept on
// this device, never in the note.

const face = (family: string, url: string, bold = false, italic = false): FaceSource => ({ family, url, bold, italic });
const FACES: FaceSource[] = [
  face("Frostflake Print", inter), face("Frostflake Print", interItalic, false, true), face("Frostflake Print", interBold, true), face("Frostflake Print", interBoldItalic, true, true),
  face("Frostflake Print Display", display, true), face("Frostflake Print Mono", mono),
  face("KaTeX_AMS", katexAms), face("KaTeX_Caligraphic", katexCal), face("KaTeX_Caligraphic", katexCalB, true), face("KaTeX_Fraktur", katexFrak), face("KaTeX_Fraktur", katexFrakB, true),
  face("KaTeX_Main", katexMain), face("KaTeX_Main", katexMainB, true), face("KaTeX_Main", katexMainI, false, true), face("KaTeX_Main", katexMainBI, true, true),
  face("KaTeX_Math", katexMathI, false, true), face("KaTeX_Math", katexMathBI, true, true), face("KaTeX_SansSerif", katexSans), face("KaTeX_SansSerif", katexSansB, true), face("KaTeX_SansSerif", katexSansI, false, true),
  face("KaTeX_Script", katexScript), face("KaTeX_Size1", katex1), face("KaTeX_Size2", katex2), face("KaTeX_Size3", katex3), face("KaTeX_Size4", katex4), face("KaTeX_Typewriter", katexType),
];

const OPTIONS_KEY = "frostflake.pdf";
const keep = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* only for this time, then */ } };
const kept = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

const later = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));
const frame = () => new Promise<void>((done) => { let once = () => { once = () => {}; done(); }; requestAnimationFrame(() => once()); window.setTimeout(() => once(), 60); });

/** Waits until nothing in the column is being read or drawn any more. */
async function settled(root: HTMLElement, live: () => boolean): Promise<void> {
  const waiting = '[aria-busy="true"], .att-pending, .u-math-pending, .pdf-room:empty, .drawing-picture[hidden], .instruction';
  let changed = Date.now();
  const watch = new MutationObserver(() => { changed = Date.now(); });
  watch.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  const began = Date.now();
  try {
    while (live()) {
      for (const image of root.querySelectorAll<HTMLImageElement>('img[loading="lazy"]')) image.loading = "eager";
      const quiet = Date.now() - changed, waited = Date.now() - began;
      const busy = root.querySelector(waiting) !== null || [...root.querySelectorAll("img")].some((image) => !image.complete);
      if ((!busy && quiet > 220) || waited > 20_000) break;
      await later(60);
    }
  } finally { watch.disconnect(); }
  await document.fonts.ready;
}

/** Makes what is wider than the page fit: smaller letters first, broken words last. */
function fit(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLElement>("table")) {
    table.style.fontSize = "";
    table.classList.remove("pdf-tight");
    const room = table.parentElement!.clientWidth;
    for (const size of [.84, .78, .72]) { if (table.scrollWidth <= room + 1) break; table.style.fontSize = `${size}em`; }
    if (table.scrollWidth > room + 1) table.classList.add("pdf-tight");
  }
  // A drawing's own size is an attribute, which not every engine magnifies with the paper.
  for (const drawing of root.querySelectorAll<SVGSVGElement>(".drawing-picture > svg")) {
    const { width, height } = drawing.viewBox.baseVal, own = parseFloat(drawing.getAttribute("width") ?? "") || width;
    if (width && height) drawing.style.width = `min(100%, ${own}px, calc(var(--pdf-room) * ${width / height}))`;
  }
  for (const math of root.querySelectorAll<HTMLElement>(".u-math-display")) {
    math.style.fontSize = "";
    if (math.scrollWidth > math.clientWidth + 1) math.style.fontSize = `${Math.max(.4, math.clientWidth / math.scrollWidth * .98)}em`;
  }
}

function stillsOf(root: HTMLElement): Stills {
  const out: Stills = new Map();
  for (const canvas of root.querySelectorAll("canvas")) try { out.set(canvas, canvas.toDataURL("image/png")); } catch { /* one that may not be read is left empty */ }
  return out;
}

/** Links to a place in this note can be followed in the PDF too. */
function linkInside(root: HTMLElement, path: string): void {
  const own = fileStem(path).toLowerCase();
  for (const link of root.querySelectorAll<HTMLElement>("button.wikilink[data-menu-link]")) {
    const [target, ...headings] = link.dataset.menuLink!.split("#"), heading = headings[headings.length - 1];
    if (!heading || heading.startsWith("^") || (target && target.split("/").pop()!.replace(/\.md$/i, "").toLowerCase() !== own)) continue;
    const name = headingName(heading);
    if ([...root.querySelectorAll<HTMLElement>("[data-heading]")].some((each) => headingName(each.dataset.heading!) === name)) link.dataset.pdfLink = name;
  }
}

type Layout = { column: Column; stills: Stills; pages: Page[]; chosen: Map<Cut, { break: Break } | { note: string }>; geometry: Geometry; cover: string | null };

export default function PdfExport({ host, note, vaultKey, phone, onClose }: {
  host: NoteHost;
  /** The open note; read again when it is saved anew. */
  note: Pick<Snapshot, "path" | "revision">; vaultKey?: string; phone: boolean; onClose: () => void;
}) {
  const { path, revision } = note;
  const { settings } = useSettings();
  const filter = useTaskStore()?.filter ?? null;
  const breaksKey = `frostflake.pdf-breaks.${vaultKey ?? ""}.${path}`;
  const [options, setOptions] = useState(() => readOptions(kept(OPTIONS_KEY), navigator.language));
  const [breaks, setBreaks] = useState<Breaks>(() => readBreaks(kept(breaksKey)));
  const [read, setRead] = useState<{ note: PdfSource; breaks: string[] } | null>(null);
  const [ready, setReady] = useState(0);
  const [drawn, setDrawn] = useState<{ column: Column; stills: Stills; geometry: Geometry; cover: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState<{ page: number; total: number } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const press = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const found = await host.readNote(path), units = await attachTasks(host, await host.blocks(found.source), found.source, path, found.revision, filter);
      const { pieces, breaks } = piecesOf(units, found.source);
      if (live) { setRead({ note: { units, source: found.source, path, revision: found.revision, pieces }, breaks }); setProblem(null); }
    })().catch((error) => { if (live) setProblem(errorMessage(error)); });
    return () => { live = false; };
  }, [host, path, revision, filter]);

  // The first big heading of a note is its title, whatever the file is called.
  const first = read?.note.pieces[0], own = first?.heading?.level === 1 ? first.heading.text : null;
  const title = own ?? fileStem(path);
  const shown = useMemo((): PdfSource | null => read && { ...read.note, pieces: own !== null && options.title === "cover" ? read.note.pieces.slice(1) : read.note.pieces }, [read, own, options.title]);
  const size = useMemo(() => geometry(options), [options]);

  // Everything the note shows has to be there before it is measured.
  useEffect(() => {
    if (!shown || !stage.current) return;
    let live = true;
    void Promise.all(['400 16px "Frostflake Print"', 'italic 400 16px "Frostflake Print"', '600 16px "Frostflake Print"', '600 16px "Frostflake Print Display"', '400 16px "Frostflake Print Mono"'].map((font) => document.fonts.load(font, "Aa")))
      .catch(() => {}).then(() => { chooseZoom(); stage.current?.style.setProperty("zoom", `${layoutZoom()}`); }).then(() => live ? settled(stage.current!, () => live) : undefined).then(() => { if (live) { linkInside(stage.current!, path); setReady((count) => count + 1); } });
    return () => { live = false; };
  }, [shown, path]);

  useLayoutEffect(() => {
    const root = stage.current;
    if (!ready || !root) return;
    let live = true;
    void (async () => {
      // A letter size nobody used yet can still bring a font with it.
      await frame();
      await document.fonts.ready;
      if (!live) return;
      fit(root);
      setDrawn({ column: measure(root, size.room), stills: stillsOf(root), geometry: size, cover: options.title === "cover" ? title : null });
    })();
    return () => { live = false; };
  }, [ready, size, options.title, title]);

  const layout = useMemo((): Layout | null => {
    if (!drawn) return null;
    const { column } = drawn, chosen: Layout["chosen"] = new Map();
    for (const key of read?.breaks ?? []) {
      const cut = breaks.skipped.includes(key) ? null : cutFor(column, { key, offset: 0, nth: 0 });
      if (cut) chosen.set(cut, { note: key });
    }
    for (const each of breaks.added) { const cut = cutFor(column, each); if (cut) chosen.set(cut, { break: each }); }
    const pages = column.blocks.length ? planPages(column.cuts, drawn.geometry.room.height, new Set(chosen.keys())) : [];
    return { ...drawn, pages, chosen };
  }, [drawn, breaks, read]);

  function choose<K extends keyof PdfOptions>(name: K, value: PdfOptions[K]) {
    const next = { ...options, [name]: value };
    setOptions(next);
    setSaid(null);
    keep(OPTIONS_KEY, next);
  }
  const change = useCallback((next: Breaks) => { setBreaks(next); setSaid(null); keep(breaksKey, next); }, [breaksKey]);

  /** Takes a break away, sets one, or both: that moves it. */
  const move = useCallback((from: Cut | null, to: Cut | null) => {
    if (!layout || from === to) return;
    const was = from && layout.chosen.get(from), made = to && breakAt(layout.column, to);
    let { added, skipped } = breaks;
    if (was) { if ("note" in was) skipped = [...skipped, was.note]; else added = added.filter((each) => !sameBreak(each, was.break)); }
    if (made) {
      if (skipped.includes(made.key) && !made.offset && read?.breaks.includes(made.key)) skipped = skipped.filter((key) => key !== made.key);
      else if (!added.some((each) => sameBreak(each, made))) added = [...added, made];
    }
    change({ added, skipped });
  }, [layout, breaks, read, change]);

  const folio = useCallback((index: number) => options.numbers && layout ? `${index + 1}` : null, [options.numbers, layout]);

  async function save() {
    if (!layout || !press.current || saving) return;
    const total = layout.pages.length + (layout.cover === null ? 0 : 1);
    setSaid(null); setProblem(null); setSaving({ page: 1, total });
    try {
      const pdf = new PdfFile(), writer = new PageWriter(pdf, new Faces(FACES));
      for (let index = 0; index < total; index++) {
        setSaving({ page: index + 1, total });
        await frame();
        const at = index - (layout.cover === null ? 0 : 1);
        const sheet = at < 0 ? coverPage(layout) : buildPage(layout.column, layout.pages[at], layout.geometry, folio(at), layout.stills);
        press.current.append(sheet);
        await Promise.all([...sheet.querySelectorAll("img")].map((image) => image.decode().catch(() => {})));
        await writer.write(sheet, index);
        sheet.remove();
      }
      const bytes = await pdf.bytes({ title, lang: navigator.language, made: new Date() }), name = pdfName(title);
      const saved = host.saveFile ? await host.saveFile(name, bytes) : (downloadBytes(name, bytes, "application/pdf"), true);
      const lost = writer.missing.pictures;
      if (saved) setSaid([host.saveFile ? t("pdf.saved", "The PDF is saved.") : t("pdf.downloaded", "{name} is in your downloads.", { name }),
        lost ? t("pdf.lost", "Pictures that could not be read, shown as an empty frame: {count}.", { count: lost }) : ""].filter(Boolean).join(" "));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      press.current?.replaceChildren();
      setSaving(null);
    }
  }

  /** Adds a break in the middle of the page in sight, ready to be moved with the arrow keys. */
  function addBreak() {
    if (!layout || !scroll.current) return;
    const middle = scroll.current.getBoundingClientRect(), views = [...scroll.current.querySelectorAll<HTMLElement>("[data-pdf-page-view]")];
    const near = views.map((view) => ({ view, box: view.getBoundingClientRect() })).reduce((a, b) => overlap(b.box, middle) > overlap(a.box, middle) ? b : a, { view: views[0], box: views[0].getBoundingClientRect() });
    const page = layout.pages[Number(near.view.dataset.pdfPageView)];
    const inside = layout.column.cuts.filter((cut) => cut.y > page.start.next + 1 && cut.y < page.end.y - 1), aim = (page.start.next + page.end.y) / 2;
    if (!inside.length) return;
    const cut = inside.reduce((a, b) => Math.abs(b.y - aim) + b.cost * 20 < Math.abs(a.y - aim) + a.cost * 20 ? b : a);
    held.current = cut;
    move(null, cut);
  }
  const held = useRef<Cut | null>(null);
  useEffect(() => {
    if (!held.current || !layout) return;
    const index = layout.pages.findIndex(({ end }) => end === held.current);
    held.current = null;
    scroll.current?.querySelector<HTMLElement>(`[data-pdf-gap="${index}"] .pdf-grab`)?.focus();
  }, [layout]);

  const count = layout ? layout.pages.length + (layout.cover === null ? 0 : 1) : 0, mine = breaks.added.length > 0 || breaks.skipped.length > 0;
  const segments = <K extends "margins" | "text" | "title">(name: K, label: string, choices: [PdfOptions[K], string][]) =>
    <fieldset className="pdf-field"><span>{label}</span><div className="seg" role="group" aria-label={label}>
      {choices.map(([value, words]) => <button key={value} type="button" data-pdf-option={`${name}:${value}`} aria-pressed={options[name] === value} onClick={() => choose(name, value)}>{words}</button>)}
    </div></fieldset>;

  return <>
    <FullScreen title={t("pdf.title", "Export to PDF")} onClose={onClose} window>
      <div className="pdf-export">
        <div className="pdf-scroll" ref={scroll} tabIndex={0} role="region" aria-label={t("pdf.preview", "Pages")} aria-busy={!layout}>
          {layout ? count ? <Pages layout={layout} folio={folio} phone={phone} move={move} hold={(cut) => { held.current = cut; }} />
            : <p className="pdf-waiting">{t("pdf.empty", "This note has nothing to show yet.")}</p>
            : <p className="pdf-waiting" role="status">{problem ?? t("pdf.preparing", "Preparing the pages…")}</p>}
        </div>
        <div className="pdf-side" data-open={open || undefined}>
          <label className="pdf-field">{t("pdf.paper", "Paper")}
            <select value={options.paper} onChange={(event) => choose("paper", event.target.value as Paper)}>
              <option value="a4">A4</option><option value="a5">A5</option><option value="letter">{t("pdf.letter", "Letter")}</option><option value="legal">{t("pdf.legal", "Legal")}</option>
            </select></label>
          {segments("margins", t("pdf.margins", "Margins"), [["narrow", t("pdf.narrow", "Narrow")], ["normal", t("pdf.normal", "Normal")], ["wide", t("pdf.wide", "Wide")]])}
          {segments("text", t("pdf.text", "Text size"), [["small", t("pdf.small", "Small")], ["normal", t("pdf.normal", "Normal")], ["large", t("pdf.large", "Large")]])}
          {segments("title", t("pdf.titleOption", "Title"), [["none", t("pdf.none", "None")], ["top", t("pdf.top", "On top")], ["cover", t("pdf.cover", "Cover")]])}
          <div className="pdf-check">{t("pdf.numbers", "Page numbers")}
            <button type="button" role="switch" className="toggle" aria-checked={options.numbers} aria-label={t("pdf.numbers", "Page numbers")} onClick={() => choose("numbers", !options.numbers)}><i aria-hidden="true" /></button></div>
          <div className="pdf-breaks">
            <p>{phone ? t("pdf.breaksTouch", "Tap a page where a new one should start. Drag a break to move it.") : t("pdf.breaksMouse", "Click between two lines to start a new page there. Drag a break to move it.")}</p>
            <button type="button" className="secondary" disabled={!layout?.pages.length} onClick={addBreak}><Icon name="plus" />{t("pdf.addBreak", "Add page break")}</button>
            {mine && <button type="button" className="ghost" data-pdf-reset onClick={() => change({ added: [], skipped: [] })}>{t("pdf.reset", "Remove my changes to the breaks")}</button>}
          </div>
          <div className="pdf-save">
            <p role={problem ? "alert" : "status"} data-pdf-status>{problem ?? said ?? (saving ? t("pdf.writing", "Writing page {page} of {total}…", saving)
              : count === 1 ? t("pdf.onePage", "1 page") : count ? t("pdf.pages", "{count} pages", { count }) : "")}</p>
            <button type="button" className="secondary pdf-open-side" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="gear" />{t("pdf.options", "Options")}</button>
            <button type="button" className="primary" data-pdf-save disabled={!count || !!saving} onClick={() => void save()}><Icon name="download" />{t("pdf.save", "Save PDF")}</button>
          </div>
        </div>
      </div>
    </FullScreen>
    {createPortal(<div className="pdf-press" aria-hidden="true" inert>
      <div ref={stage} className="pdf-column pdf-paper" style={{ width: size.room.width, ...paperStyle(size) } as CSSProperties}>
        {shown && <PdfDocument host={host} note={shown} title={options.title === "top" && own === null ? title : null} bigFirst={options.title === "top" && own !== null}
          loadRemote={settings.loadRemote} relativeDates={settings.relativeDates} />}
      </div>
      <div ref={press} />
    </div>, document.body)}
  </>;
}

const overlap = (a: DOMRect, b: DOMRect) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);

function coverPage({ cover, geometry }: Layout): HTMLElement {
  const { height, side, top, bottom, room } = geometry, sheet = sheetOf(geometry), body = Object.assign(document.createElement("div"), { className: "pdf-cover" });
  Object.assign(body.style, { left: `${side}px`, top: `${top}px`, width: `${room.width}px`, height: `${height - top - bottom - room.height * .3}px` });
  body.append(document.createElement("i"), Object.assign(document.createElement("h1"), { textContent: cover }),
    Object.assign(document.createElement("p"), { textContent: new Intl.DateTimeFormat(navigator.language, { dateStyle: "long" }).format(new Date()) }));
  sheet.append(body);
  return sheet;
}

type Spot = { page: number; cut: Cut; held: boolean };

function Pages({ layout, folio, phone, move, hold }: { layout: Layout; folio: (index: number) => string | null; phone: boolean; move: (from: Cut | null, to: Cut | null) => void; hold: (cut: Cut) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [room, setRoom] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const dragged = useRef<{ cut: Cut; to: Cut | null } | null>(null);
  const { geometry: size, pages, column } = layout, scale = room ? Math.min(1, room / size.width) : 0;
  useLayoutEffect(() => {
    const parent = list.current!.parentElement!;
    const look = () => { const style = getComputedStyle(parent); setRoom(parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)); };
    const watch = new ResizeObserver(look);
    watch.observe(parent);
    look();
    return () => watch.disconnect();
  }, []);
  useEffect(() => { setSpot(null); }, [layout]);

  /** The cut nearest to a place on the screen. */
  function nearest(x: number, y: number, reach: number): Spot | null {
    let best: { index: number; box: DOMRect } | null = null;
    for (const view of list.current!.querySelectorAll<HTMLElement>("[data-pdf-page-view]")) {
      const box = view.getBoundingClientRect(), away = Math.max(box.top - y, y - box.bottom, 0);
      if (away <= (best ? Math.max(best.box.top - y, y - best.box.bottom, 0) : Infinity)) best = { index: Number(view.dataset.pdfPageView), box };
    }
    if (!best) return null;
    const page = pages[best.index], at = downColumn(page, (y - best.box.top) / scale - size.top);
    let cut: Cut | null = null, distance = reach / scale;
    for (const each of column.cuts.slice(1, -1)) {
      if (each.y < page.start.next - 1 || each.y > page.end.y + 1) continue;
      const away = Math.abs((each.y + each.next) / 2 - at);
      if (away < distance) { cut = each; distance = away; }
    }
    return cut && { page: best.index, cut, held: false };
  }
  const free = (found: Spot | null) => found && found.cut !== pages[found.page].end && found.cut !== pages[found.page].start ? found : null;

  function drag(event: ReactPointerEvent<HTMLElement>, cut: Cut) {
    if (event.button) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragged.current = { cut, to: null };
  }
  function dragging(event: ReactPointerEvent<HTMLElement>) {
    if (!dragged.current) return;
    const scroller = list.current!.parentElement!, box = scroller.getBoundingClientRect();
    if (event.clientY < box.top + 48) scroller.scrollBy(0, -14); else if (event.clientY > box.bottom - 48) scroller.scrollBy(0, 14);
    const found = nearest(event.clientX, event.clientY, Infinity);
    dragged.current.to = found?.cut ?? null;
    setSpot(found && { ...found, held: true });
  }
  function dropped(keepIt: boolean) {
    const now = dragged.current;
    dragged.current = null;
    setSpot(null);
    if (keepIt && now?.to && now.to !== now.cut) { hold(now.to); move(now.cut, now.to); }
  }
  /** One line, row or block up or down. */
  function step(cut: Cut, by: 1 | -1, page: Page) {
    const at = column.cuts.indexOf(cut), next = column.cuts[at < 0 ? column.cuts.findIndex((each) => each.y > cut.y) : at + by];
    if (!next || next === column.cuts[0] || next === column.cuts[column.cuts.length - 1] || next.y <= page.start.next + 1) return;
    // Further down than the page is long, the page would still end where it does.
    if (by > 0 && next.y > limitOf(page.start, size.room.height)) return;
    hold(next);
    move(cut, next);
  }

  const view = (key: string, index: number, of: object, build: () => HTMLElement, label: string, extra?: ReactNode) =>
    <PageView key={key} index={index} of={of} folio={index < 0 ? null : folio(index)} width={size.width} height={size.height} scale={scale} label={label} build={build}
      onPointerMove={(event) => { if (event.pointerType === "mouse" && !dragged.current && index >= 0) setSpot(free(nearest(event.clientX, event.clientY, 40))); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse" && !dragged.current) setSpot(null); }}
      onClick={(event) => {
        if (index < 0) return;
        const found = free(nearest(event.clientX, event.clientY, 60)), touch = (event.nativeEvent as PointerEvent).pointerType !== "mouse";
        if (touch) setSpot(spot && found?.cut === spot.cut ? null : found); else if (found) move(null, found.cut);
      }}>{extra}</PageView>;

  return <ol className="pdf-pages" ref={list} style={scale ? { width: size.width * scale } : undefined}>
    {scale > 0 && layout.cover !== null && <li>{view("cover", -1, layout, () => coverPage(layout), t("pdf.cover", "Cover"))}<div className="pdf-gap" /></li>}
    {scale > 0 && pages.map((page, index) => {
      const chosen = layout.chosen.has(page.end), last = index === pages.length - 1;
      const mark = spot?.page === index ? spot : null;
      return <li key={index}>
        {view("page", index, page, () => buildPage(column, page, size, folio(index), layout.stills), t("pdf.page", "Page {page}", { page: index + 1 }),
          mark && <div className="pdf-spot" data-held={mark.held || undefined} style={{ top: (size.top + (onPage(page, mark.cut.y) + onPage(page, mark.cut.next)) / 2) * scale }}>
            {!mark.held && <button type="button" tabIndex={-1} data-pdf-add onClick={(event) => { event.stopPropagation(); move(null, mark.cut); }}><Icon name="plus" />{t("pdf.breakHere", "New page here")}</button>}
          </div>)}
        {!last && <div className="pdf-gap" data-pdf-gap={index} data-by={chosen ? "break" : "full"}>
          <button type="button" className="pdf-grab" aria-label={chosen ? t("pdf.moveMine", "Page break after page {page}. Move it with the up and down arrows; Delete removes it.", { page: index + 1 })
            : t("pdf.moveAuto", "End of page {page}. Move it with the up and down arrows.", { page: index + 1 })}
            onPointerDown={(event) => drag(event, page.end)} onPointerMove={dragging} onPointerUp={() => dropped(true)} onPointerCancel={() => dropped(false)}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); step(page.end, event.key === "ArrowUp" ? -1 : 1, page); }
              else if ((event.key === "Delete" || event.key === "Backspace") && chosen) { event.preventDefault(); move(page.end, null); }
            }}><Icon name="grip" />{chosen ? t("pdf.yourBreak", "Your page break") : t("pdf.pageEnd", "Page ends here")}</button>
          {chosen && <button type="button" className="icobtn" data-pdf-remove aria-label={t("pdf.removeBreak", "Remove this page break")} title={t("pdf.removeBreak", "Remove this page break")} onClick={() => move(page.end, null)}><Icon name="x" /></button>}
        </div>}
      </li>;
    })}
  </ol>;
}

/** One page of the preview; it is only drawn while it is near the part in sight. */
function PageView({ index, width, height, scale, label, of, folio, build, children, ...events }: {
  index: number; width: number; height: number; scale: number; label: string;
  /** What is drawn, and its number: drawn anew only when these change. */
  of: object; folio: string | null; build: () => HTMLElement; children?: ReactNode;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void; onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => void; onClick: (event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const box = useRef<HTMLDivElement>(null), paper = useRef<HTMLDivElement>(null), make = useRef(build);
  const [near, setNear] = useState(false);
  make.current = build;
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { root: box.current!.closest(".pdf-scroll"), rootMargin: "900px" });
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => { paper.current!.replaceChildren(...(near ? [make.current()] : [])); }, [near, of, folio]);
  return <div ref={box} className="pdf-view" role="img" aria-label={label} style={{ width: width * scale, height: height * scale }} {...(index >= 0 && { "data-pdf-page-view": index })} {...events}>
    <div ref={paper} className="pdf-scaled" inert style={{ transform: `scale(${scale / layoutZoom()})` }} />
    {children}
  </div>;
}
