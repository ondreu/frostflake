import { createElement, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";

import type { DragStep } from "./artifact-drag.ts";
import { CONTROLS } from "./artifact-gesture.ts";
import type { ArtifactDomNode, ArtifactDomElementNode } from "./artifact-vm-types";

export type ArtifactDomEvent = {
  type: "click" | "input" | "change" | "submit" | "keydown" | DragStep["type"];
  targetId: string;
  value?: string;
  checked?: boolean;
  /** Text was typed, or left: no choice and no press. */
  typed?: boolean;
  key?: string;
  shiftKey?: boolean;
  /** A key that is held down says it again and again: that is no new press. */
  repeat?: boolean;
  /** Where in the page a dragged thing is. */
  x?: number;
  y?: number;
};

const TAGS = new Set((
  "a abbr address article aside b blockquote br button caption cite code col colgroup dd details dfn div dl dt em fieldset figcaption figure footer form " +
  "h1 h2 h3 h4 h5 h6 header hr i img input kbd label legend li main mark menu meter nav ol optgroup option output p pre progress q " +
  "s samp search section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var"
).split(" "));
/** Shown as another element: a form sends nothing by itself, and a link leads nowhere. */
const SHOWN_AS: Record<string, string> = { form: "div", a: "span", search: "div" };
/** Drawing inside <svg>: shapes and text with fixed attributes; no links, images, scripts or references. */
const SVG_TAGS: Record<string, string> = { svg: "svg", g: "g", path: "path", rect: "rect", circle: "circle", ellipse: "ellipse", line: "line", polyline: "polyline", polygon: "polygon", text: "text", tspan: "tspan" };
const SVG_ATTRS: Record<string, string> = {
  viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", width: "width", height: "height", x: "x", y: "y", x1: "x1", y1: "y1", x2: "x2", y2: "y2", dx: "dx", dy: "dy",
  d: "d", points: "points", cx: "cx", cy: "cy", r: "r", rx: "rx", ry: "ry", transform: "transform", fill: "fill", "fill-opacity": "fillOpacity", "fill-rule": "fillRule", stroke: "stroke",
  "stroke-width": "strokeWidth", "stroke-linecap": "strokeLinecap", "stroke-linejoin": "strokeLinejoin", "stroke-dasharray": "strokeDasharray", "stroke-dashoffset": "strokeDashoffset",
  "stroke-opacity": "strokeOpacity", opacity: "opacity", "text-anchor": "textAnchor", "dominant-baseline": "dominantBaseline", "font-size": "fontSize", "font-weight": "fontWeight",
  "vector-effect": "vectorEffect",
};
const DROP_CONTENT = new Set(["script", "style", "template", "iframe", "object", "embed", "audio", "video", "canvas", "head", "title", "math"]);
const MAX_NODES = 2500;
const MAX_DEPTH = 48;
const MAX_TEXT = 256 * 1024;
const VOID = new Set(["br", "col", "hr", "img", "input"]);
const INPUT_TYPES = new Set(["checkbox", "color", "date", "email", "month", "number", "radio", "range", "search", "tel", "text", "time", "url", "week"]);
const SIDES = ["", "-top", "-right", "-bottom", "-left", "-inline", "-inline-start", "-inline-end", "-block", "-block-start", "-block-end"];
const STYLES = new Set([
  ...("color background background-color opacity border-radius border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius border-collapse border-spacing box-shadow " +
  "display visibility position top right bottom left inset z-index float clear box-sizing width height min-width min-height max-width max-height aspect-ratio overflow overflow-x overflow-y " +
  "flex flex-grow flex-shrink flex-basis flex-direction flex-wrap flex-flow order align-items align-content align-self justify-content justify-items justify-self place-content place-items place-self " +
  "gap row-gap column-gap grid grid-template grid-template-columns grid-template-rows grid-template-areas grid-column grid-column-start grid-column-end grid-row grid-row-start grid-row-end grid-area " +
  "grid-auto-flow grid-auto-columns grid-auto-rows columns column-count table-layout vertical-align " +
  "font-size font-weight font-style font-family font-variant-numeric line-height letter-spacing text-align text-decoration text-transform text-overflow text-indent white-space word-break overflow-wrap hyphens " +
  "list-style list-style-type cursor touch-action user-select object-fit transform transform-origin transition fill stroke stroke-width accent-color").split(" "),
  ...SIDES.flatMap((side) => [`margin${side}`, `padding${side}`, `border${side}`, `border${side}-color`, `border${side}-style`, `border${side}-width`]),
]);
/** Nothing may leave the artifact's own box. */
const POSITIONS = new Set(["static", "relative", "absolute", "sticky"]);

/**
 * The parts an artifact may name with `data-ui`. The host styles them with the
 * app's own tokens, so a card looks native without shipping CSS. Any other
 * value is dropped; none of them carries behaviour.
 */
const PARTS = new Set((
  "actions big check chip chips date day dot empty entry field habit lead link list meta month nav note primary row scene " +
  "shelf spacer spot stack streak tick title week"
).split(" "));
/**
 * Movements an artifact may name with `data-motion`. The app runs them, by
 * place, size and opacity alone (artifact-motion.css), and stops them when
 * nobody can see them. The first line goes on, the second happens once.
 */
const MOTIONS = new Set((
  "drift fall rise sway turn twinkle " +
  "appear close grow open shake swirl"
).split(" "));
/** Each is a picture of its own for the graphics card. */
const MAX_MOTIONS = 80;
const TONES = new Set(["done", "due", "late", "on", "today"]);
const STATES: Record<string, readonly string[]> = {
  "aria-busy": ["true", "false"], "aria-pressed": ["true", "false"],
  "aria-current": ["true", "false", "date"], "aria-hidden": ["true", "false"],
};

/** True while a card says it is still loading its first content. */
export function artifactBusy(tree: unknown): boolean {
  const root = tree as Partial<ArtifactDomElementNode> | null;
  return Boolean(root && Array.isArray(root.children)
    && root.children.some((node) => (node as Partial<ArtifactDomElementNode>).tag === "main" && node.attrs?.["aria-busy"] === "true"));
}

/** What the page's code listens for beyond presses: "drag", "drop" and "keydown"; `whole` for listeners on the whole document. */
export function artifactHears(tree: unknown, whole = false): Set<string> {
  const said = (tree as Partial<ArtifactDomElementNode> | null)?.attrs?.[whole ? "data-hears" : "data-uses"];
  return new Set(typeof said === "string" ? said.split(" ").filter(Boolean) : []);
}

/** The text a card's own fields hold, by the field's `id`. */
export function artifactFields(tree: unknown): { nodeId: string; name: string; value: string }[] {
  const found: { nodeId: string; name: string; value: string }[] = [];
  const walk = (node: ArtifactDomNode, depth: number) => {
    if (depth > MAX_DEPTH || found.length > 40 || !node || typeof node !== "object") return;
    if (node.tag === "#text") return;
    if ((node.tag === "textarea" || node.tag === "input") && node.attrs?.id) {
      found.push({ nodeId: node.id, name: node.attrs.id, value: node.attrs.value ?? "" });
    }
    for (const child of (node as ArtifactDomElementNode).children ?? []) walk(child, depth + 1);
  };
  walk(tree as ArtifactDomNode, 0);
  return found;
}

/**
 * A text field of a card. The card runs in a worker, so its answer to a key
 * press arrives later: the field keeps what the person typed and takes the
 * card's value only when the card changed it itself (cleared it, say).
 */
function GuestField({ tag, value, fieldProps, onEdit, onSubmit }: {
  tag: "input" | "textarea"; value: string; fieldProps: Record<string, unknown>;
  onEdit(event: SyntheticEvent<HTMLElement>, type: "input" | "change"): void; onSubmit(event: SyntheticEvent<HTMLElement>): void;
}) {
  const [shown, setShown] = useState(value);
  const [guest, setGuest] = useState(value);
  const echoes = useRef<string[]>([]);
  // Typed text says "change" when the field is left; a picked value says it at once.
  const typed = tag === "textarea" || ["email", "number", "search", "tel", "text", "url"].includes(String(fieldProps.type));
  const edited = useRef(false);
  if (value !== guest) {
    setGuest(value);
    const at = echoes.current.lastIndexOf(value);
    if (at >= 0) echoes.current = echoes.current.slice(at + 1);
    else { echoes.current = []; setShown(value); }
  }
  return createElement(tag, {
    ...fieldProps, value: shown,
    onChange: (event: SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = event.currentTarget.value.slice(0, 4096);
      echoes.current = [...echoes.current, next].slice(-200);
      setShown(next);
      onEdit(event, "input");
      if (typed) edited.current = true; else onEdit(event, "change");
    },
    onBlur: (event: SyntheticEvent<HTMLElement>) => { if (edited.current) { edited.current = false; onEdit(event, "change"); } },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
      if (tag === "textarea" && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (edited.current) { edited.current = false; onEdit(event, "change"); }
      onSubmit(event);
    },
  });
}

/** A tick box or radio button: it shows the person's choice at once, and the card's own changes when they come. */
function GuestCheck({ checked, fieldProps, onEdit }: { checked: boolean; fieldProps: Record<string, unknown>; onEdit(event: SyntheticEvent<HTMLElement>, type: "input" | "change"): void }) {
  const [shown, setShown] = useState(checked);
  const [guest, setGuest] = useState(checked);
  if (checked !== guest) { setGuest(checked); setShown(checked); }
  return createElement("input", { ...fieldProps, checked: shown, onChange: (event: SyntheticEvent<HTMLInputElement>) => {
    setShown(event.currentTarget.checked);
    onEdit(event, "input");
    onEdit(event, "change");
  } });
}

/** Properties of an inline style that the artifact's box does not take, for whoever wrote it. */
export function droppedStyles(value: string): string[] {
  return value.split(";").flatMap((entry) => {
    const name = entry.slice(0, entry.indexOf(":")).trim().toLowerCase();
    return entry.includes(":") && !name.startsWith("--") && !Object.keys(safeStyle(entry)).length ? [entry.trim().slice(0, 80)] : [];
  });
}

export function parseArtifactHtml(source: string): { dom: ArtifactDomElementNode; scripts: string[]; profile?: "preact-htm"; dropped: string[] } {
  // Template content is inert while parsed. No stage attaches original markup.
  const template = document.createElement("template");
  template.innerHTML = source;
  const scripts: string[] = [];
  /** What the document holds that will not be shown or run. */
  const dropped = new Set<string>();
  const profileName = template.content.querySelector('meta[name="frostflake-profile"]')?.getAttribute("content");
  const profile = profileName === "preact-htm" || profileName === "preact-htm@1" ? "preact-htm" : undefined;
  let nodes = 0;
  let text = 0;
  function collect(children: NodeListOf<ChildNode>, depth: number): ArtifactDomNode[] {
    if (depth >= MAX_DEPTH) return [];
    const output: ArtifactDomNode[] = [];
    for (const child of Array.from(children)) {
      if (++nodes > MAX_NODES || text > MAX_TEXT) break;
      if (child.nodeType === Node.TEXT_NODE) {
        const value = child.textContent ?? "";
        text += value.length;
        output.push({ id: String(nodes), tag: "#text", attrs: {}, text: value.slice(0, MAX_TEXT) });
      } else if (child instanceof Element) {
        const tag = child.localName;
        if (tag === "script") {
          const type = (child.getAttribute("type") ?? "").trim().toLowerCase();
          if (!child.hasAttribute("src") && ["", "text/javascript", "application/javascript"].includes(type)) {
            scripts.push(child.textContent ?? "");
          } else if (!child.hasAttribute("src") && type === "module" && !/^\s*(?:import|export)\b/m.test(child.textContent ?? "")) {
            // On one line with its first, so that line numbers stay.
            scripts.push(`__ff_watch((async () => {${child.textContent ?? ""}\n})())`);
          } else if (child.hasAttribute("src") || type === "module") {
            dropped.add("A script from a file or with import is not loaded. Put all code in one inline <script>.");
          }
          continue;
        }
        if (DROP_CONTENT.has(tag)) {
          if (!["head", "title", "template"].includes(tag)) dropped.add(tag === "style" ? "The <style> block has no effect. Use data-ui parts and inline style." : `<${tag}> is not shown.`);
          continue;
        }
        if (tag === "link") dropped.add("<link> has no effect. Nothing outside the document is loaded.");
        const svg = child.namespaceURI === "http://www.w3.org/2000/svg";
        if (svg && !Object.hasOwn(SVG_TAGS, tag)) { if (!["title", "desc", "defs"].includes(tag)) dropped.add(`<${tag}> inside <svg> is not shown.`); continue; }
        if (!svg && !TAGS.has(tag)) {
          output.push(...collect(child.childNodes, depth + 1));
          continue;
        }
        const id = String(nodes);
        const attributes = Object.fromEntries(Array.from(child.attributes)
          .filter(({ name, value }) => name.length <= 60 && value.length <= 96 * 1024)
          .map(({ name, value }) => [name, value]));
        const nested = collect(child.childNodes, depth + 1);
        output.push({ id, tag, attrs: attributes, children: nested });
      }
    }
    return output;
  }
  return { dom: { id: "root", tag: "body", attrs: {}, children: collect(template.content.childNodes, 0) }, scripts, profile, dropped: [...dropped] };
}

function safeStyle(value: string): CSSProperties {
  const output: Record<string, string> = {};
  for (const entry of value.slice(0, 2048).split(";")) {
    const stop = entry.indexOf(":");
    if (stop < 1) continue;
    const name = entry.slice(0, stop).trim().toLowerCase();
    const text = entry.slice(stop + 1).trim().replace(/\s*!important$/i, "");
    if (name === "position" && !POSITIONS.has(text.toLowerCase())) continue;
    // A name of this artifact's own; the app's names stay the app's.
    if (/^--(?!moves$|color-|space-|radius-|type-|font-|ui-|pad-)[\w-]{1,40}$/.test(name) && /^[a-z0-9\s.,#%()+/*_-]+$/i.test(text) && !/(?:url|expression)\s*\(/i.test(text)) { output[name] = text; continue; }
    if (STYLES.has(name) && /^[a-z0-9\s.,#%()+/*_"'-]+$/i.test(text) && !/(?:url|image|image-set|expression|element|src)\s*\(/i.test(text)) {
      output[name.replace(/-([a-z])/g, (_, next: string) => next.toUpperCase())] = text;
    }
  }
  return output;
}

/** Convert the guest's data to React elements by constructing a fixed set of
 * safe tags and properties. Guest strings never reach an HTML parser here. */
export function artifactDomElements(
  tree: unknown, dispatch: (event: ArtifactDomEvent) => void,
): ReactNode {
  let nodes = 0;
  let text = 0;
  let motions = 0;
  const ids = new Set<string>();
  // Names in the page for the pointer and the keys, where it uses them.
  const marked = artifactHears(tree).size > 0;
  function render(input: unknown, index: number, depth: number, inSvg = false): ReactNode {
    if (++nodes > MAX_NODES || depth >= MAX_DEPTH || text >= MAX_TEXT) return null;
    if (!input || typeof input !== "object") return null;
    const node = input as Partial<ArtifactDomElementNode>;
    const { id, tag, attrs: attributes, children } = node;
    if (tag === "#text" && typeof node.text === "string") {
      const shown = node.text.slice(0, MAX_TEXT - text);
      text += shown.length;
      return shown;
    }
    const svg = typeof tag === "string" && (inSvg || tag === "svg") && Object.hasOwn(SVG_TAGS, tag);
    if (typeof tag !== "string" || !(svg || !inSvg && TAGS.has(tag)) || typeof id !== "string" || !/^[-\w]{1,32}$/.test(id)
      || ids.has(id) || !Array.isArray(children) || !attributes || typeof attributes !== "object") return null;
    ids.add(id);
    const props: Record<string, unknown> = { key: `${id}:${index}` };
    const get = (name: string) => {
      const value = Object.hasOwn(attributes, name) ? attributes[name] : null;
      return typeof value === "string" ? value : null;
    };
    if (marked) props["data-node"] = id;
    if (get("draggable") === "true") props["data-drags"] = "";
    const listens = get("data-hears")?.split(" ") ?? [];
    if (listens.includes("drop")) props["data-drops"] = "";
    if (listens.includes("keydown")) props["data-keys"] = "";
    if (/^(0|-1)$/.test(get("tabindex") ?? "")) props.tabIndex = Number(get("tabindex"));
    for (const name of ["alt", "title", "placeholder", "aria-label", "aria-describedby", "aria-live", "role", "min", "max", "step"]) {
      const value = get(name);
      if (value !== null) props[name] = value.slice(0, 512);
    }
    // A whole drawing moves as one picture; a shape inside it would be drawn anew for every frame.
    const motion = !svg || tag === "svg" ? get("data-motion") : null;
    if (motion !== null && MOTIONS.has(motion) && ++motions <= MAX_MOTIONS) props["data-moves"] = motion;
    if (svg) {
      for (const [name, value] of Object.entries(attributes)) {
        const known = Object.hasOwn(SVG_ATTRS, name.toLowerCase()) ? SVG_ATTRS[name.toLowerCase()] : undefined;
        if (known && typeof value === "string" && value.length <= 32 * 1024 && /^[\w\s.,#%()+-]*$/.test(value) && !/url\s*\(/i.test(value)) props[known] = value;
      }
      const drawn = get("style");
      if (drawn) props.style = safeStyle(drawn);
      props.onClick = (event: SyntheticEvent<Element>) => {
        if (!event.nativeEvent.isTrusted) return;
        event.stopPropagation();
        dispatch({ type: "click", targetId: id });
      };
      return createElement(SVG_TAGS[tag]!, props, ...children.slice(0, MAX_NODES).map((child, position) => render(child, position, depth + 1, true)));
    }
    const part = get("data-ui"), tone = get("data-tone");
    if (part !== null && PARTS.has(part)) props["data-ui"] = part;
    if (tone !== null && TONES.has(tone)) props["data-tone"] = tone;
    for (const [name, values] of Object.entries(STATES)) {
      const value = get(name);
      if (value !== null && values.includes(value)) props[name] = value;
    }
    if (get("hidden") !== null) props.hidden = true;
    const style = get("style");
    if (style) props.style = safeStyle(style);
    if (tag === "img") {
      const src = get("src");
      if (src && src.length <= 96 * 1024 && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(src)) props.src = src;
    }
    for (const [name, prop] of [["colspan", "colSpan"], ["rowspan", "rowSpan"], ["span", "span"], ["rows", "rows"], ["cols", "cols"], ["maxlength", "maxLength"]] as const) {
      const count = Number(get(name));
      if (get(name) !== null && Number.isInteger(count) && count > 0 && count <= 10_000) props[prop] = count;
    }
    if (tag === "optgroup") props.label = get("label")?.slice(0, 512);
    if ((tag === "progress" || tag === "meter") && get("value") !== null && Number.isFinite(Number(get("value")))) props.value = Number(get("value"));
    if (tag === "details") props.open = get("open") !== null || undefined;
    if (tag === "button") props.type = "button";
    if (tag === "input") {
      const type = get("type") ?? "text";
      props.type = INPUT_TYPES.has(type) ? type : "text";
    }
    if (tag === "option") props.value = get("value")?.slice(0, 512);
    if (["button", "fieldset", "input", "select", "textarea"].includes(tag)) props.disabled = get("disabled") !== null;
    if (["input", "select", "textarea"].includes(tag)) props.value = get("value")?.slice(0, 4096) ?? "";
    const forward = (type: ArtifactDomEvent["type"], event: SyntheticEvent<HTMLElement>) => {
      if (!event.nativeEvent.isTrusted) return;
      event.stopPropagation();
      const element = event.currentTarget;
      const value = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement
        ? element.value.slice(0, 4096) : undefined;
      const checked = element instanceof HTMLInputElement && /^(checkbox|radio)$/.test(element.type) ? element.checked : undefined;
      const typed = (type === "input" || type === "change") && checked === undefined && !(element instanceof HTMLSelectElement);
      dispatch({ type, targetId: id, value, checked, typed });
    };
    props.onClick = (event: SyntheticEvent<HTMLElement>) => forward("click", event);
    if (get("data-open-note")) {
      props["data-opens"] = "note";
      if (!CONTROLS.has(tag)) {
        // Reachable and pressed like a link.
        props.role ??= "link";
        props.tabIndex = 0;
        props.onKeyDown = (event: KeyboardEvent<HTMLElement>) => { if (event.key === "Enter" && event.target === event.currentTarget) forward("click", event); };
      }
    }
    if (["input", "select", "textarea"].includes(tag)) {
      props.onInput = (event: SyntheticEvent<HTMLElement>) => forward("input", event);
      props.onChange = (event: SyntheticEvent<HTMLElement>) => forward("change", event);
    }
    if (tag === "input" && ["checkbox", "radio"].includes(String(props.type))) {
      const { onInput: _input, onChange: _change, key, ...fieldProps } = props;
      return createElement(GuestCheck, { key: key as string, checked: get("checked") !== null && get("checked") !== "false", fieldProps,
        onEdit: (event: SyntheticEvent<HTMLElement>, type: "input" | "change") => forward(type, event) });
    }
    if (tag === "textarea" || tag === "input") {
      const { value, onInput: _input, onChange: _change, key, ...fieldProps } = props;
      return createElement(GuestField, { key: key as string, tag, value: String(value ?? ""), fieldProps,
        onEdit: (event: SyntheticEvent<HTMLElement>, type: "input" | "change") => forward(type, event),
        onSubmit: (event: SyntheticEvent<HTMLElement>) => forward("submit", event) });
    }
    const items = VOID.has(tag) || tag === "textarea" ? [] : children.slice(0, MAX_NODES)
      .map((child, position) => render(child, position, depth + 1));
    return createElement(SHOWN_AS[tag] ?? tag, props, ...items);
  }
  if (!tree || typeof tree !== "object") return null;
  const root = tree as Partial<ArtifactDomElementNode>;
  if (root.tag !== "body" || !Array.isArray(root.children)) return null;
  return root.children.slice(0, MAX_NODES).map((child, index) => render(child, index, 0));
}
