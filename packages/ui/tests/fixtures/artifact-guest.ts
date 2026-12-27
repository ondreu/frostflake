// Runs an artifact's script in the app's own sandbox worker (QuickJS), in Node.
import { readFile } from "node:fs/promises";
import type { ArtifactDomNode } from "../../src/artifact-vm-types.ts";

const engine = readFile(new URL("../../src/artifact-vendor/emscripten-module.wasm", import.meta.url)).then((bytes) => WebAssembly.compile(bytes));

type Message = Record<string, any>;
let count = 0;

export type Guest = {
  tree(): ArtifactDomNode; text(): string; logs: string[]; error: string | null; snapshots: number; requests: Message[];
  /** The first node with this id attribute. */
  byId(id: string): any;
  send(id: string, type: string, more?: Message): Promise<void>;
  respond(id: number, result?: unknown, error?: { code: string }): Promise<void>;
  wait(ms: number): Promise<void>;
};

const el = (tag: string, attrs: Record<string, string> = {}, ...children: any[]) => ({ tag, attrs, children });
export { el };
let nextId = 0;
const withIds = (node: any): any => typeof node === "string" ? { id: `h${++nextId}`, tag: "#text", attrs: {}, text: node } : { id: `h${++nextId}`, tag: node.tag, attrs: node.attrs, children: node.children.map(withIds) };

export async function runGuest(source: string, body: any[] = [el("main", { id: "app" })], profileSource = "", /** How long the sandbox waits for its page. */ idle = 0): Promise<Guest> {
  const messages: Message[] = [];
  const scope: { postMessage(message: Message): void; onmessage?: (event: { data: Message }) => void } = { postMessage: (message) => { receive(message); } };
  const before = (globalThis as any).self;
  (globalThis as any).self = scope;
  let tree: any = null;
  const guest: Guest = {
    tree: () => tree, logs: [], error: null, snapshots: 0, requests: [],
    text: () => textOf(tree),
    byId: (id) => find(tree, id),
    async send(id, type, more = {}) {
      const target = id === "root" ? { id: "root" } : find(tree, id);
      if (!target) throw new Error(`No #${id}`);
      scope.onmessage!({ data: { type: "dispatch", event: { type, targetId: target.id, eventId: `e${++count}`, gesture: true, ...more } } });
      await tick();
    },
    async respond(id, result, error) { scope.onmessage!({ data: { type: "respond", id, result, error } }); await tick(); },
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  };
  function receive(message: Message) {
    messages.push(message);
    if (message.type === "snapshot") { tree = message.tree; guest.snapshots++; }
    if (message.type === "log") guest.logs.push(`${message.level}: ${message.text}`);
    if (message.type === "error") guest.error = message.message;
    if (message.type === "request") guest.requests.push(message.request);
  }
  await import(`../../src/artifact-vm.worker.ts?run=${++count}`);
  (globalThis as any).self = before;
  scope.onmessage!({ data: { type: "engine", module: await engine } });
  // As the host does: the page goes in once the sandbox says it is loaded.
  for (let turn = 0; turn < 400 && !messages.some(({ type }) => type === "ready"); turn++) await new Promise((done) => setTimeout(done, 5));
  if (idle) await new Promise((done) => setTimeout(done, idle));
  scope.onmessage!({ data: { type: "start", source, profileSource, initialDom: { id: "root", tag: "body", attrs: {}, children: body.map(withIds) } } });
  for (let turn = 0; turn < 400 && !tree && !guest.error; turn++) await new Promise((done) => setTimeout(done, 5));
  await tick();
  return guest;
}
const tick = () => new Promise<void>((done) => setTimeout(done, 5));
const textOf = (node: any): string => !node ? "" : node.tag === "#text" ? node.text : node.children.map(textOf).join("");
function find(node: any, id: string): any {
  if (!node || node.tag === "#text") return null;
  if (node.attrs.id === id) return node;
  for (const child of node.children) { const hit = find(child, id); if (hit) return hit; }
  return null;
}
