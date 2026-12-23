// A test run of an artifact before the user sees it: the same sandbox and the
// same drawing code as the real one, off screen, with made-up data. It reads
// nothing of the vault and writes nothing. The look is measured on the drawn
// elements at two widths; it is not a picture judged by a model.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ArtifactReport } from "./ai-artifact-rules.ts";
import { previewData } from "./ai-card.ts";
import { artifactBusy, artifactDomElements, droppedStyles, parseArtifactHtml } from "./artifact-dom";
import { loadArtifactProfile } from "./artifact-profile";
import { startArtifactVm } from "./artifact-vm";
import type { ArtifactDomElementNode, ArtifactDomNode } from "./artifact-vm-types";
import "./hearth-cards.css";

const WIDTHS = [640, 360];
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const name = (element: Element) => {
  const words = (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return `<${element.localName}>${words ? ` “${words}”` : ""}`;
};

export async function checkArtifact(source: string, signal?: AbortSignal): Promise<ArtifactReport> {
  const parsed = parseArtifactHtml(source);
  const problems = new Set<string>(parsed.dropped);
  const logs: string[] = [];
  let during = "";
  let latest: ArtifactDomNode = parsed.dom;
  let stopped = false, drawn = false;
  const data = previewData();
  const box = document.createElement("div");
  box.className = "artifact-runner";
  box.setAttribute("aria-hidden", "true");
  box.inert = true;
  box.style.cssText = "position:fixed;left:-20000px;top:0;opacity:0;pointer-events:none;overflow:hidden;font-family:var(--font-ui);color:var(--color-text);background:var(--color-surface)";
  const inner = document.createElement("div");
  inner.style.cssText = "position:relative;overflow:auto";
  box.append(inner);
  document.body.append(box);
  const root = createRoot(inner);
  const profileSource = await loadArtifactProfile(parsed.profile);
  const vm = startArtifactVm(parsed.scripts.join("\n;\n"), {
    initialDom: parsed.dom, profileSource,
    onSnapshot: (tree) => { latest = tree; drawn = true; },
    onError: (_reason, message) => { stopped = true; problems.add(`The script stopped${during}: ${message}`); },
    onLog: ({ level, text }) => {
      if (level === "error") problems.add(`Error${during}: ${text}`);
      else if (level === "warn") problems.add(text);
      else if (logs.length < 20) logs.push(text.slice(0, 300));
    },
    onRequest: (request) => {
      void data({ method: request.method, args: request.args }).then((result) => vm.respond(request.id, result), (error: unknown) => {
        vm.respond(request.id, undefined, { code: (error as Error)?.message ?? "request_failed" });
      });
    },
  });
  const settle = async (most: number) => {
    const end = performance.now() + most;
    while (performance.now() < end && !stopped && !signal?.aborted && (!drawn || artifactBusy(latest))) await pause(40);
    await pause(200);
  };
  try {
    await settle(5_500);
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    if (!stopped && artifactBusy(latest)) problems.add('It is still loading after 5 seconds: aria-busy was never set to "false".');
    const look = draw(root, box, inner, latest, problems);
    if (!stopped) {
      const buttons = nodesOf(latest).filter((node) => node.tag === "button" && node.attrs.disabled === undefined && node.attrs.hidden === undefined).slice(0, 8);
      for (const button of buttons) {
        if (stopped || signal?.aborted) break;
        const label = (button.attrs["aria-label"] ?? textOf(button)).trim().slice(0, 40);
        // A press can redraw the rest; what is gone is not pressed.
        if (!nodesOf(latest).some((node) => node.id === button.id)) continue;
        during = ` after pressing “${label || "a button without a name"}”`;
        if (!label) problems.add("A button has no text and no aria-label.");
        vm.dispatch({ type: "click", targetId: button.id, eventId: `check-${button.id}`, gesture: true });
        await pause(120);
      }
      draw(root, box, inner, latest, problems, during);
    }
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    return { problems: [...problems].slice(0, 12), logs, look };
  } finally {
    vm.terminate();
    root.unmount();
    box.remove();
  }
}

const nodesOf = (node: ArtifactDomNode): ArtifactDomElementNode[] => node.tag === "#text" ? [] : [node as ArtifactDomElementNode, ...(node as ArtifactDomElementNode).children.flatMap(nodesOf)];
const textOf = (node: ArtifactDomNode): string => node.tag === "#text" ? node.text ?? "" : (node as ArtifactDomElementNode).children.map(textOf).join("");

/** Draws the tree at both widths, adds what looks wrong, and returns the texts with their places. */
function draw(root: ReturnType<typeof createRoot>, box: HTMLElement, inner: HTMLElement, tree: ArtifactDomNode, problems: Set<string>, when = ""): string {
  const lost = new Set(nodesOf(tree).flatMap((node) => droppedStyles(node.attrs.style ?? "")));
  if (lost.size) problems.add(`These inline styles have no effect: ${[...lost].slice(0, 6).join("; ")}`);
  let look = "";
  for (const width of WIDTHS) {
    box.style.width = `${width}px`;
    flushSync(() => root.render(artifactDomElements(tree, () => {})));
    const all = Array.from(inner.querySelectorAll<HTMLElement>("*"));
    const shown = all.filter((element) => { const { width: w, height } = element.getBoundingClientRect(); return w > 0 && height > 0 && getComputedStyle(element).visibility !== "hidden"; });
    const said = shown.filter((element) => Array.from(element.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()));
    if (!said.length && !shown.some((element) => /^(svg|img|input|textarea|select|button)$/.test(element.localName))) {
      problems.add(`Nothing is visible${when}.`);
      return "";
    }
    const at = ` at ${width} px wide${when}`;
    const edge = inner.getBoundingClientRect();
    if (inner.scrollWidth > inner.clientWidth + 2) {
      const wide = shown.filter((element) => element.getBoundingClientRect().right > edge.right + 2 && !shown.some((other) => other !== element && element.contains(other) && other.getBoundingClientRect().right > edge.right + 2));
      problems.add(`It is ${inner.scrollWidth} px wide${at}, so it scrolls sideways${wide.length ? `. Too wide: ${wide.slice(0, 3).map(name).join(", ")}` : ""}.`);
    }
    for (const element of shown) {
      const style = getComputedStyle(element);
      if (element instanceof SVGElement || /^(textarea|input|select)$/.test(element.localName)) continue;
      const cutX = style.overflowX === "hidden" && style.textOverflow !== "ellipsis" && element.scrollWidth > element.clientWidth + 2;
      const cutY = style.overflowY === "hidden" && element.scrollHeight > element.clientHeight + 4;
      if ((cutX || cutY) && element.textContent?.trim()) { problems.add(`Text is cut off in ${name(element)}${at}.`); break; }
    }
    const pale = said.filter((element) => !(element instanceof SVGElement) && !element.matches(":disabled") && contrast(element) < 2.8);
    if (pale.length) problems.add(`Text is hard to read against its background: ${pale.slice(0, 3).map(name).join(", ")}. Use the app's color variables.`);
    if (width === WIDTHS[0]) look = [`${Math.round(inner.scrollWidth)} × ${Math.round(inner.scrollHeight)} px`, ...said.slice(0, 25).map((element) => {
      const place = element.getBoundingClientRect();
      return `[${Math.round(place.left - edge.left)}, ${Math.round(place.top - edge.top)}, ${Math.round(place.width)} × ${Math.round(place.height)}] ${name(element)}`;
    })].join("\n");
  }
  return look;
}

let ink: CanvasRenderingContext2D | null | undefined;
function rgba(color: string): [number, number, number, number] {
  ink ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ink) return [0, 0, 0, 0];
  ink.clearRect(0, 0, 1, 1);
  ink.fillStyle = "#000";
  ink.fillStyle = color;
  ink.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a! / 255];
}

/** The contrast of an element's text with what is behind it; high where a picture or gradient makes it unknown. */
function contrast(element: Element): number {
  let behind: [number, number, number, number] | null = null;
  for (let node: Element | null = element; node && !behind; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.backgroundImage !== "none") return 21;
    const color = rgba(style.backgroundColor);
    if (color[3] > 0.9) behind = color;
    else if (color[3] > 0.1) return 21;
  }
  const front = rgba(getComputedStyle(element).color);
  if (!behind || front[3] < 0.9) return 21;
  const light = (color: number[]) => {
    const [r, g, b] = color.slice(0, 3).map((part) => { const value = part / 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [high, low] = [light(front), light(behind)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}
