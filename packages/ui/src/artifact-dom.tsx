import { createElement, type CSSProperties, type ReactNode, type SyntheticEvent } from "react";

import type { ArtifactDomNode, ArtifactDomElementNode } from "./artifact-vm-types";

export type ArtifactDomEvent = {
  type: "click" | "input" | "change";
  targetId: string;
  value?: string;
  checked?: boolean;
};

const TAGS = new Set((
  "article aside blockquote br button caption code dd details div dl dt em fieldset figcaption figure footer " +
  "h1 h2 h3 h4 h5 h6 header hr img input label legend li main mark meter ol option output p pre progress " +
  "s section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr ul"
).split(" "));
const DROP_CONTENT = new Set(["script", "style", "template", "iframe", "object", "embed", "audio", "video", "head", "title", "svg", "math"]);
const MAX_NODES = 2500;
const MAX_DEPTH = 48;
const MAX_TEXT = 256 * 1024;
const VOID = new Set(["br", "hr", "img", "input"]);
const INPUT_TYPES = new Set(["checkbox", "number", "radio", "range", "search", "text"]);
const STYLES = new Set([
  "color", "background-color", "border-color", "border-radius", "border-style", "border-width",
  "display", "font-size", "font-weight", "gap", "grid-template-columns", "height", "line-height",
  "margin", "max-height", "max-width", "min-height", "min-width", "opacity", "padding",
  "text-align", "vertical-align", "white-space", "width",
]);

export function parseArtifactHtml(source: string): { dom: ArtifactDomElementNode; scripts: string[]; profile?: "preact-htm" } {
  // Template content is inert while parsed. No stage attaches original markup.
  const template = document.createElement("template");
  template.innerHTML = source;
  const scripts: string[] = [];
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
          }
          continue;
        }
        if (DROP_CONTENT.has(tag)) continue;
        if (!TAGS.has(tag)) {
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
  return { dom: { id: "root", tag: "body", attrs: {}, children: collect(template.content.childNodes, 0) }, scripts, profile };
}

function safeStyle(value: string): CSSProperties {
  const output: Record<string, string> = {};
  for (const entry of value.slice(0, 2048).split(";")) {
    const stop = entry.indexOf(":");
    if (stop < 1) continue;
    const name = entry.slice(0, stop).trim();
    const text = entry.slice(stop + 1).trim();
    if (STYLES.has(name) && /^[a-z0-9\s.,#%()+/-]+$/i.test(text) && !/(?:url|expression)\s*\(/i.test(text)) {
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
  const ids = new Set<string>();
  function render(input: unknown, index: number, depth: number): ReactNode {
    if (++nodes > MAX_NODES || depth >= MAX_DEPTH || text >= MAX_TEXT) return null;
    if (!input || typeof input !== "object") return null;
    const node = input as Partial<ArtifactDomElementNode>;
    const { id, tag, attrs: attributes, children } = node;
    if (tag === "#text" && typeof node.text === "string") {
      const shown = node.text.slice(0, MAX_TEXT - text);
      text += shown.length;
      return shown;
    }
    if (typeof tag !== "string" || !TAGS.has(tag) || typeof id !== "string" || !/^[-\w]{1,32}$/.test(id)
      || ids.has(id) || !Array.isArray(children) || !attributes || typeof attributes !== "object") return null;
    ids.add(id);
    const props: Record<string, unknown> = { key: `${id}:${index}` };
    const get = (name: string) => {
      const value = Object.hasOwn(attributes, name) ? attributes[name] : null;
      return typeof value === "string" ? value : null;
    };
    for (const name of ["alt", "title", "placeholder", "aria-label", "aria-describedby", "aria-live", "role", "min", "max", "step"]) {
      const value = get(name);
      if (value !== null) props[name] = value.slice(0, 512);
    }
    const style = get("style");
    if (style) props.style = safeStyle(style);
    if (tag === "img") {
      const src = get("src");
      if (src && src.length <= 96 * 1024 && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(src)) props.src = src;
    }
    if (tag === "button") props.type = "button";
    if (tag === "input") {
      const type = get("type") ?? "text";
      props.type = INPUT_TYPES.has(type) ? type : "text";
      if (get("checked") !== null) props.defaultChecked = get("checked") !== "false";
    }
    if (tag === "option") props.value = get("value")?.slice(0, 512);
    if (["button", "input", "select", "textarea"].includes(tag)) props.disabled = get("disabled") !== null;
    if (["input", "select", "textarea"].includes(tag)) props.defaultValue = get("value")?.slice(0, 4096);
    const forward = (type: ArtifactDomEvent["type"], event: SyntheticEvent<HTMLElement>) => {
      if (!event.nativeEvent.isTrusted) return;
      event.stopPropagation();
      const element = event.currentTarget;
      const value = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement
        ? element.value.slice(0, 4096) : undefined;
      const checked = element instanceof HTMLInputElement && /^(checkbox|radio)$/.test(element.type) ? element.checked : undefined;
      dispatch({ type, targetId: id, value, checked });
    };
    props.onClick = (event: SyntheticEvent<HTMLElement>) => forward("click", event);
    if (["input", "select", "textarea"].includes(tag)) {
      props.onInput = (event: SyntheticEvent<HTMLElement>) => forward("input", event);
      props.onChange = (event: SyntheticEvent<HTMLElement>) => forward("change", event);
    }
    const items = VOID.has(tag) || tag === "textarea" ? [] : children.slice(0, MAX_NODES)
      .map((child, position) => render(child, position, depth + 1));
    return createElement(tag, props, ...items);
  }
  if (!tree || typeof tree !== "object") return null;
  const root = tree as Partial<ArtifactDomElementNode>;
  if (root.tag !== "body" || !Array.isArray(root.children)) return null;
  return root.children.slice(0, MAX_NODES).map((child, index) => render(child, index, 0));
}
