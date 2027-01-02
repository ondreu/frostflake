// A test run of an artifact before the user sees it: the same sandbox and the
// same drawing code as the real one, off screen, with made-up data. It reads
// nothing of the vault and writes nothing. The look is measured on the drawn
// elements at two widths; it is not a picture judged by a model.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ArtifactReport, CardTrier } from "./ai-artifact-rules.ts";
import { previewData } from "./ai-card.ts";
import { allowedAsks, hasArtifactPermission, hasVaultArtifactPermission, type ArtifactCapability } from "./artifact-permissions.ts";
import { artifactAsks, describeAsks, newAsks } from "./artifact-asks.ts";
import { callName, CLICK_LIFETIME_MS, clickRefusal, createClickPass, noteToOpen, usesClick } from "./artifact-gesture.ts";
import { VAULT_CHANGE, VAULT_READ, vaultAccess } from "./artifact-vault-names.ts";
import { runVault } from "./artifact-runs.ts";
import { createArtifactBridgeGuard } from "./hearth-bridge-guard.ts";
import { builtInMay } from "./hearth-builtin-access.ts";
import { hearthUsage } from "./hearth-history.ts";
import { isTrustedHearthTemplate, loadHearthTemplate, normalizeHearthTemplateSource } from "./hearth-templates.ts";
import { cities, clock } from "./artifact-clock.ts";
import { shownName } from "./note-names.ts";
import { artifactBusy, artifactDomElements, droppedStyles, parseArtifactHtml } from "./artifact-dom";
import { loadArtifactProfile } from "./artifact-profile";
import { startArtifactVm } from "./artifact-vm";
import type { ArtifactDomElementNode, ArtifactDomNode } from "./artifact-vm-types";
import "./hearth-cards.css";
import "./artifact-motion.css";

const WIDTHS = [640, 360];
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const name = (element: Element) => {
  const words = (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return `<${element.localName}>${words ? ` “${words}”` : ""}`;
};

type Answer = (request: { method: string; args: unknown[] }) => Promise<unknown>;

/**
 * Nobody clicks here. A button is pressed only inside the sandbox, by an event
 * that is not trusted, and what its handler wants to do is named, never done.
 */
export async function checkArtifact(source: string, signal?: AbortSignal, answer?: Answer): Promise<ArtifactReport> {
  const parsed = parseArtifactHtml(source);
  const problems = new Set<string>(parsed.dropped);
  const logs: string[] = [];
  let during = "";
  let latest: ArtifactDomNode = parsed.dom;
  let stopped = false, drawn = false;
  const sample = previewData();
  const data = answer ?? sample;
  const clicks = new Set<string>();
  const press = createClickPass();
  const known = new Set<string>();
  let pressed = "", open = 0;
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
      const { method, args } = request;
      const refuse = (code: string) => vm.respond(request.id, undefined, { code });
      const click = press.take(method, request.eventId);
      const acts = usesClick(method) && !method.startsWith("network.");
      if (acts && !click.gesture) {
        const text = clickRefusal(method, click.refusal);
        problems.add(during ? `Error${during}: ${text}` : text);
        refuse(text);
        return;
      }
      if (acts) clicks.add(`${pressed} calls ${callName(method)}`);
      open++;
      // An action is answered as if it had worked, so that what follows is tried too.
      void (acts ? sample : data)({ method, args }).then((result) => {
        for (const [, token] of JSON.stringify(result ?? null).matchAll(/"(?:token|path|project)":("(?:[^"\\]|\\.)*")/g)) known.add(JSON.parse(token));
        if (click.gesture) press.answered(method, request.eventId);
        vm.respond(request.id, result);
      }, (error: unknown) => refuse((error as Error)?.message ?? "request_failed")).finally(() => { open--; });
    },
  });
  /** After a press: until its handler is through, as long as a click counts. */
  const slow = /setTimeout|setInterval|requestAnimationFrame/.test(source) ? 300 : 120;
  const handled = async () => {
    const start = performance.now();
    let quiet = start;
    while (!stopped && !signal?.aborted && performance.now() - quiet < slow && performance.now() - start < CLICK_LIFETIME_MS) {
      await pause(20);
      if (open) quiet = performance.now();
    }
  };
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
        if (noteToOpen(latest, button.id) !== null) continue;
        pressed = `“${label || "a button without a name"}”`;
        const eventId = `check-${button.id}`;
        press.begin(eventId);
        vm.dispatch({ type: "click", targetId: button.id, eventId, gesture: false, trial: true });
        await handled();
      }
      const links = nodesOf(latest).filter((node) => node.attrs["data-open-note"] !== undefined);
      if (links.length) clicks.add(`${links.length === 1 ? "1 element opens its note" : `${links.length} elements open their note`} by data-open-note, such as “${textOf(links[0]!).trim().slice(0, 40)}”`);
      const lost = links.find((node) => !known.has(node.attrs["data-open-note"]!));
      if (lost) problems.add(`data-open-note="${lost.attrs["data-open-note"]!.slice(0, 40)}" is neither a token a query returned nor the path of a note from frostflake.vault, so it opens nothing. For a task it is task.note.token, or task.path with frostflake.vault.`);
      draw(root, box, inner, latest, problems, during);
    }
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    return { problems: distinct([...problems]).slice(0, 12), logs, clicks: [...clicks].slice(0, 12), look };
  } finally {
    vm.terminate();
    root.unmount();
    box.remove();
  }
}

/** A card tried with the user's own data as far as it was allowed to read it, and made-up data for the rest. */
export const tryCard: CardTrier = async (host, card, signal) => {
  const instance = card.path ?? `hearth:${card.id}`, vaultKey = runVault();
  const saved = card.path ? await host.readArtifact!(card.path, { kind: "file" }) : await host.hearthArtifactRead!(card.id);
  await loadHearthTemplate(card.template).catch(() => undefined);
  const source = normalizeHearthTemplateSource(card.template, saved.source), hash = saved.trustRevision;
  const trusted = !card.path && isTrustedHearthTemplate(card.template, source);
  const allowed = allowedAsks(vaultKey, instance);
  const more = !allowed ? [] : trusted || allowed.contentHash === hash ? [] : newAsks(source, allowed.asks);
  const mayRun = !more.length && hasArtifactPermission(vaultKey, instance, "run", hash);
  const api = source.includes("application/frostflake-manifest+json") ? await import("./artifact-vault-api.ts") : null;
  const manifest = api?.parseVaultManifest(source) ?? null, digest = api && manifest ? await api.scopeDigest(manifest) : "";
  const may = (capability: ArtifactCapability): boolean => capability === "run" ? mayRun
    : builtInMay(card.template, trusted, mayRun, capability)
      || (api?.isVaultCapability(capability) ? hasVaultArtifactPermission(vaultKey, instance, capability, hash, digest) : hasArtifactPermission(vaultKey, instance, capability, hash));
  const usage = hearthUsage(vaultKey);
  const guard = createArtifactBridgeGuard({
    host, vaultKey, artifactId: instance, contentHash: () => hash, hasPermission: may, approveAction: async () => false,
    ...(api && manifest ? { vaultApi: { manifest, module: api } } : {}),
    recentNotes: async () => usage.recent.map((path) => ({ path, title: shownName(path) })), frequentNotes: usage.frequent,
  });
  const sample = previewData();
  const asked = new Set<string>();
  const changes = artifactAsks(source).includes(VAULT_CHANGE);
  let vault: import("./artifact-vault-calls.ts").VaultCalls | undefined;
  const report = await checkArtifact(source, signal, async (request) => {
    const [type, name = ""] = request.method.split(".");
    if (request.method === "state.get") return { records: saved.records, revision: saved.stateRevision ?? "" };
    if (request.method === "host.can-write") return (await host.capabilities()).write;
    if (request.method === "host.clock") return clock(request.args[0]);
    if (request.method === "host.cities") return cities(request.args[0]);
    if (type === "network") { asked.add(request.method); throw new Error("The trial does not use the internet."); }
    const access = vaultAccess(request.method);
    if (access) {
      if (!mayRun || !may(access)) asked.add(access);
      // Nothing is written in a trial: a page that changes the vault gets the made-up one, which remembers it.
      if (!mayRun || !may(VAULT_READ) || changes || access === VAULT_CHANGE) return sample(request);
      return (vault ??= (await import("./artifact-vault-calls.ts")).createVaultCalls(host)).read(request.method, request.args);
    }
    if (!mayRun || !may(`vault:${request.method.replace(".", ":")}` as ArtifactCapability)) { asked.add(request.method); return sample(request); }
    // Reading only, and never with a click: an action does not get here.
    const reply = await guard.dispatch({ type, name, args: request.args[0] ?? {} }, { trustedGesture: false });
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  });
  const network = artifactAsks(source).filter((ask) => ask.startsWith("network"));
  return {
    ...report, title: card.title, asks: describeAsks([...asked].flatMap((ask) => ask.startsWith("network") ? network : ask)).map((ask) => ask.text),
    ...(more.length ? { waits: `it was changed and now also asks for this: ${describeAsks(more).map((ask) => ask.text).join("; ")}. The user has to allow the new version on Hearth.` }
      : mayRun ? {} : { waits: "the user has to press Run on the card first." }),
  };
};

const nodesOf = (node: ArtifactDomNode): ArtifactDomElementNode[] => node.tag === "#text" ? [] : [node as ArtifactDomElementNode, ...(node as ArtifactDomElementNode).children.flatMap(nodesOf)];
const textOf = (node: ArtifactDomNode): string => node.tag === "#text" ? node.text ?? "" : (node as ArtifactDomElementNode).children.map(textOf).join("");

/** Draws the tree at both widths, adds what looks wrong, and returns the texts with their places. */
/** One mistake is seen by the call, by the console and by the promise nobody caught; it is told once, the first way. */
const distinct = (all: string[]) => {
  const core = (text: string) => text.replace(/^Error after pressing “[^”]*”: /, "").replace(/^(Not caught: |Error: )+/, "");
  return all.filter((text, at) => all.findIndex((other) => core(other) === core(text)) === at);
};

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
