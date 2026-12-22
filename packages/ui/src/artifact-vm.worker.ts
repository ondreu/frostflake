import { QJS } from "./artifact-vendor/quickjs-emscripten.global.mjs";
import type { ArtifactDomNode, ArtifactRuntimeEvent } from "./artifact-vm-types";

const MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const STACK_LIMIT_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_PENDING_REQUESTS = 16;
const MAX_REQUEST_BYTES = 272 * 1024;
const EXECUTION_LIMIT_MS = 5_000;

const scope = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

const DOM_SHIM = String.raw`
(() => {
  const pending = new Map();
  const listeners = new Map();
  let nextRequestId = 0;
  let nextNodeId = 0;
  let currentEventId = null;
  let root = null;
  const keyFor = (id, type) => id + "\u0000" + type;
  const request = (method, args) => new Promise((resolve, reject) => {
    const id = ++nextRequestId;
    pending.set(id, { resolve, reject });
    __ff_send(id, method, JSON.stringify(args), currentEventId || "");
  });
  class VNode {
    constructor(data = {}, parent = null) {
      Object.defineProperty(this, "_nodeId", { value: String(data.id || "n" + (++nextNodeId)), enumerable: false });
      this.tag = String(data.tag || "div").toLowerCase();
      this.attrs = Object.assign(Object.create(null), data.attrs || {});
      this.parentNode = parent;
      this.children = [];
      this._text = String(data.text || "");
      this.nodeType = this.tag === "#text" ? 3 : 1;
      this.nodeName = this.tag === "#text" ? "#text" : this.tag.toUpperCase();
      this.tagName = this.nodeType === 1 ? this.nodeName : undefined;
      this.localName = this.nodeType === 1 ? this.tag : undefined;
      this.namespaceURI = data.namespaceURI || "http://www.w3.org/1999/xhtml";
      this._listeners = Object.create(null);
      this._style = Object.create(null);
      this._loadStyle(this.attrs.style || "");
      if (Array.isArray(data.children)) {
        for (const child of data.children) this.appendChild(new VNode(child, this));
      } else if (this.nodeType === 1 && this._text) {
        this.appendChild(new VNode({ tag: "#text", text: this._text }, this));
        this._text = "";
      }
      this.classList = {
        add: (...names) => this._setClass([...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])]),
        remove: (...names) => this._setClass(this.className.split(/\s+/).filter(name => name && !names.includes(name))),
        contains: name => this.className.split(/\s+/).includes(name),
        toggle: (name, force) => {
          const exists = this.className.split(/\s+/).includes(name);
          const add = force === undefined ? !exists : Boolean(force);
          this.classList[add ? "add" : "remove"](name);
          return add;
        },
      };
      this.style = new Proxy(this._style, {
        set: (_target, name, value) => {
          this._style[name] = String(value);
          this._saveStyle();
          return true;
        },
      });
      this.style.setProperty = (name, value) => { this.style[name] = value; };
      this.style.removeProperty = name => { delete this._style[name]; this._saveStyle(); };
    }
    _loadStyle(value) {
      for (const part of String(value).split(";")) {
        const index = part.indexOf(":");
        if (index > 0) this._style[part.slice(0, index).trim()] = part.slice(index + 1).trim();
      }
    }
    _saveStyle() {
      this.attrs.style = Object.entries(this._style).filter(([, value]) => typeof value === "string")
        .map(([name, value]) => name.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()) + ":" + value).join(";");
    }
    _setClass(names) { this.attrs.class = [...new Set(names)].join(" "); }
    get idAttr() { return this.attrs.id || ""; }
    set idAttr(value) { this.attrs.id = String(value); }
    get id() { return this.idAttr; }
    set id(value) { this.idAttr = value; }
    get className() { return this.attrs.class || ""; }
    set className(value) { this.attrs.class = String(value); }
    get value() { return this.attrs.value || ""; }
    set value(value) { this.attrs.value = String(value); }
    get checked() { return this.attrs.checked === "true" || this.attrs.checked === ""; }
    set checked(value) { this.attrs.checked = value ? "true" : "false"; }
    get childNodes() { return this.children; }
    get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
    get data() { return this.nodeType === 3 ? this._text : undefined; }
    set data(value) { if (this.nodeType === 3) this._text = String(value); }
    get nextSibling() {
      if (!this.parentNode) return null;
      const siblings = this.parentNode.children;
      return siblings[siblings.indexOf(this) + 1] || null;
    }
    get childrenElements() { return this.children.filter(child => child.nodeType === 1); }
    get firstChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    get textContent() { return this.nodeType === 3 ? this._text : this.children.map(child => child.textContent).join(""); }
    set textContent(value) {
      if (this.nodeType === 3) { this._text = String(value); return; }
      this.children = [];
      const text = String(value);
      if (text) this.appendChild(new VNode({ tag: "#text", text }, this));
    }
    get innerText() { return this.textContent; }
    set innerText(value) { this.textContent = value; }
    get innerHTML() { return this.textContent; }
    set innerHTML(value) { this.textContent = value; }
    getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
    hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
    setAttribute(name, value) { this.attrs[String(name).toLowerCase()] = String(value); }
    removeAttribute(name) { delete this.attrs[String(name).toLowerCase()]; }
    appendChild(child) {
      if (!(child instanceof VNode)) child = new VNode({ tag: "#text", text: String(child) });
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, before) {
      if (child === before) return child;
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const index = this.children.indexOf(before);
      child.parentNode = this;
      this.children.splice(index < 0 ? this.children.length : index, 0, child);
      return child;
    }
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      child.parentNode = null;
      return child;
    }
    replaceChild(child, old) { this.insertBefore(child, old); this.removeChild(old); return old; }
    addEventListener(type, callback) {
      if (typeof callback !== "function") return;
      const key = keyFor(this._nodeId, String(type));
      (listeners.get(key) || (listeners.set(key, []), listeners.get(key))).push(callback);
    }
    removeEventListener(type, callback) {
      const key = keyFor(this._nodeId, String(type));
      listeners.set(key, (listeners.get(key) || []).filter(item => item !== callback));
    }
    set onclick(callback) { this.addEventListener("click", callback); }
    set onchange(callback) { this.addEventListener("change", callback); }
    set oninput(callback) { this.addEventListener("input", callback); }
    querySelector(selector) { return find(this, selector, false); }
    querySelectorAll(selector) { return find(this, selector, true); }
  }
  function find(start, selector, all) {
    const result = [];
    const test = selector[0] === "#" ? node => node.id === selector.slice(1)
      : selector[0] === "." ? node => node.classList.contains(selector.slice(1))
      : node => node.tag === selector.toLowerCase();
    const walk = node => {
      for (const child of node.children) {
        if (child.nodeType === 1 && test(child)) { result.push(child); if (!all) return true; }
        if (walk(child) && !all) return true;
      }
      return false;
    };
    walk(start);
    return all ? result : result[0] || null;
  }
  const snapshot = node => {
    if (++snapshotCount > 20000) throw new Error("Artifact created too many DOM nodes.");
    const result = { id: node._nodeId, tag: node.tag, attrs: Object.assign({}, node.attrs) };
    if (node.nodeType === 3) result.text = node._text;
    else result.children = node.children.map(snapshot);
    return result;
  };
  let snapshotCount = 0;
  const document = {
    body: null,
    documentElement: null,
    getElementById(id) { return findById(root, String(id)); },
    querySelector(selector) { return root.querySelector(String(selector)); },
    querySelectorAll(selector) { return root.querySelectorAll(String(selector)); },
    createElement(tag) { return new VNode({ tag: String(tag) }); },
    createElementNS(namespaceURI, tag) { return new VNode({ tag: String(tag), namespaceURI }); },
    createTextNode(text) { return new VNode({ tag: "#text", text: String(text) }); },
    addEventListener(type, callback) {
      const key = keyFor(root._nodeId, String(type));
      (listeners.get(key) || (listeners.set(key, []), listeners.get(key))).push(callback);
    },
  };
  function findById(node, id) {
    if (node.id === id) return node;
    for (const child of node.children) { const result = findById(child, id); if (result) return result; }
    return null;
  }
  function findByHostId(node, id) {
    if (node._nodeId === id) return node;
    for (const child of node.children) { const result = findByHostId(child, id); if (result) return result; }
    return null;
  }
  function dispatch(input) {
    const target = findByHostId(root, String(input.targetId));
    if (!target) return;
    if (input.value !== undefined) target.value = input.value;
    if (input.checked !== undefined) target.checked = input.checked;
    currentEventId = input.gesture ? String(input.eventId || "") : "";
    const event = {
      type: String(input.type), target, currentTarget: target, isTrusted: Boolean(input.gesture),
      value: input.value, checked: input.checked, key: input.key,
      defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };
    let node = target;
    while (node) {
      event.currentTarget = node;
      for (const callback of [...(node._listeners[String(input.type)] || []), ...(listeners.get(keyFor(node._nodeId, String(input.type))) || [])]) callback(event);
      if (event.propagationStopped) break;
      node = node.parentNode;
    }
    currentEventId = null;
  }
  function install(data) {
    root = new VNode(data);
    document.body = root;
    document.documentElement = root;
  }
  globalThis.document = document;
  globalThis.window = globalThis;
  globalThis.__ff_install = install;
  globalThis.__ff_dispatch = dispatch;
  globalThis.__ff_snapshot = () => { snapshotCount = 0; return JSON.stringify(snapshot(root)); };
  globalThis.__ff_resolve = response => {
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.error) request.reject(Object.assign(new Error(response.error.code || "Artifact request failed"), response.error));
    else request.resolve(response.result);
  };
  const state = {
    onchange: null,
    get: () => request("state.get", []).then(value => {
      if (value && typeof value.revision === "string") stateRevision = value.revision;
      return value.records;
    }),
    append: value => request("state.append", [value]).then(result => {
      const { revision, ...record } = result;
      if (typeof revision === "string") stateRevision = revision;
      return record;
    }),
    replace: (values, revision = stateRevision) => request("state.replace", [values, revision]).then(result => {
      if (result && typeof result.revision === "string") stateRevision = result.revision;
      return result;
    }),
  };
  globalThis.__ff_stateChanged = () => {
    if (typeof state.onchange === "function") state.get().then(records => state.onchange(records), () => {});
  };
  globalThis.frostflake = {
    request,
    state,
    host: { canWrite: () => request("host.can-write", []) },
    network: { get: url => request("network.get", [url]) },
    query: {
      tasks: args => request("query.tasks", [args || {}]),
      search: args => request("query.search", [args || {}]),
      recentNotes: args => request("query.recent-notes", [args || {}]),
      frequentNotes: args => request("query.frequent-notes", [args || {}]),
      pinnedNotes: args => request("query.pinned-notes", [args || {}]),
      selectedNote: args => request("query.selected-note", [args || {}]),
      dailyNote: args => request("query.daily-note", [args || {}]),
      dailyNotes: args => request("query.daily-notes", [args || {}]),
      notePreview: args => request("query.note-preview", [args || {}]),
      resurfaceNote: args => request("query.resurface-note", [args || {}]),
      frontmatter: args => request("query.frontmatter", [args || {}]),
      base: args => request("query.base", [args || {}]),
      dailyProperties: args => request("query.daily-properties", [args || {}]),
      csvRows: args => request("query.csv-rows", [args || {}]),
    },
    action: {
      appendDaily: args => request("action.append-daily", [args]),
      toggleTask: args => request("action.toggle-task", [args]),
      createFromTemplate: args => request("action.create-from-template", [args]),
      openNote: args => request("action.open-note", [args]),
      openDaily: args => request("action.open-daily", [args || {}]),
      createDaily: args => request("action.create-daily", [args || {}]),
      captureInbox: args => request("action.capture-inbox", [args]),
      openTasks: args => request("action.open-tasks", [args || {}]),
      setDailyProperty: args => request("action.set-daily-property", [args || {}]),
      upsertCsvRow: args => request("action.upsert-csv-row", [args || {}]),
    },
  };
})();
`;

type QuickJsHandle = { dispose(): void };
type QuickJsResult<T> = { value?: T; error?: QuickJsHandle };
type QuickJsContext = {
  global: QuickJsHandle;
  undefined: QuickJsHandle;
  newFunction(name: string, callback: (...args: QuickJsHandle[]) => QuickJsHandle): QuickJsHandle;
  newString(value: string): QuickJsHandle;
  setProp(object: QuickJsHandle, key: string, value: QuickJsHandle): void;
  getString(handle: QuickJsHandle): string;
  dump(handle: QuickJsHandle): unknown;
  evalCode(code: string): QuickJsResult<QuickJsHandle>;
  dispose(): void;
};
type QuickJsRuntime = {
  newContext(): QuickJsContext;
  setMemoryLimit(bytes: number): void;
  setMaxStackSize(bytes: number): void;
  setInterruptHandler(callback: () => boolean): void;
  hasPendingJob(): boolean;
  executePendingJobs(maxJobs?: number): { value?: number; error?: QuickJsHandle };
  dispose(): void;
};

let runtime: QuickJsRuntime | undefined;
let context: QuickJsContext | undefined;
let deadline = 0;
let eventId: string | null = null;
let ready = false;
const pendingRequests = new Set<number>();

scope.onmessage = event => {
  const message = event.data as Record<string, unknown>;
  if (message.type === "start" && !ready) {
    void start(message);
  } else if (message.type === "dispatch" && ready) {
    const input = message.event as ArtifactRuntimeEvent;
    eventId = input.gesture ? input.eventId : null;
    try {
      execute(() => evalGuest(input.type === "statechange"
        ? "__ff_stateChanged()"
        : `__ff_dispatch(JSON.parse(${JSON.stringify(JSON.stringify(input))}))`));
    } finally {
      eventId = null;
    }
  } else if (message.type === "respond" && ready) {
    if (typeof message.id !== "number" || !pendingRequests.delete(message.id)) return;
    const response = { id: message.id, result: message.result, error: message.error };
    execute(() => evalGuest(`__ff_resolve(JSON.parse(${JSON.stringify(JSON.stringify(response))}))`));
  }
};

scope.postMessage({ type: "ready" });

async function start(message: Record<string, unknown>) {
  try {
    const qjs = await QJS.newQuickJSWASMModule();
    runtime = qjs.newRuntime() as unknown as QuickJsRuntime;
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(STACK_LIMIT_BYTES);
    deadline = Date.now() + EXECUTION_LIMIT_MS;
    runtime.setInterruptHandler(() => Date.now() > deadline);
    const guest = runtime.newContext();
    context = guest;
    const installBridge = guest.newFunction("__ff_send", (idHandle, methodHandle, argsHandle, eventHandle) => {
      const id = guest.dump(idHandle);
      const method = guest.getString(methodHandle);
      const argsText = guest.getString(argsHandle);
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || pendingRequests.has(id)
        || pendingRequests.size >= MAX_PENDING_REQUESTS || method.length > 100
        || new TextEncoder().encode(argsText).byteLength > MAX_REQUEST_BYTES) {
        throw new Error("Artifact request exceeds runtime limits.");
      }
      const args: unknown = JSON.parse(argsText);
      if (!Array.isArray(args)) throw new Error("Invalid artifact request arguments.");
      const gesture = eventId !== null && guest.getString(eventHandle) === eventId;
      pendingRequests.add(id);
      scope.postMessage({ type: "request", request: { id, method, args, gesture, eventId: gesture ? eventId : null } });
      return guest.undefined;
    });
    try {
      guest.setProp(guest.global, "__ff_send", installBridge);
    } finally {
      installBridge.dispose();
    }
    evalGuest(DOM_SHIM);
    const initialDom = message.initialDom as ArtifactDomNode;
    evalGuest(`__ff_install(JSON.parse(${JSON.stringify(JSON.stringify(initialDom))}))`);
    const profileSource = String(message.profileSource || "");
    if (profileSource) evalGuest(profileSource);
    evalGuest(String(message.source || ""));
    flushJobs();
    ready = true;
    emitSnapshot();
  } catch (error) {
    fail(error);
  }
}

function evalGuest(code: string) {
  const result = context!.evalCode(code);
  if (result.error) {
    const detail = context!.dump(result.error);
    result.error.dispose();
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  result.value?.dispose();
}

function execute(run: () => void) {
  if (!ready || !context || !runtime) return;
  deadline = Date.now() + EXECUTION_LIMIT_MS;
  try {
    run();
    flushJobs();
    emitSnapshot();
  } catch (error) {
    fail(error);
  }
}

function flushJobs() {
  let jobs = 0;
  while (runtime!.hasPendingJob() && jobs < 10_000) {
    const result = runtime!.executePendingJobs(100);
    if (result.error) {
      const detail = context!.dump(result.error);
      result.error.dispose();
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    jobs += result.value ?? 0;
  }
  if (jobs >= 10_000 || Date.now() > deadline) throw Object.assign(new Error("Artifact exceeded its 5 second execution limit."), { code: "timeout" });
}

function emitSnapshot() {
  const result = context!.evalCode("__ff_snapshot()");
  if (result.error) {
    const detail = context!.dump(result.error);
    result.error.dispose();
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  const json = context!.getString(result.value!);
  result.value!.dispose();
  if (new TextEncoder().encode(json).byteLength > MAX_SNAPSHOT_BYTES) throw new Error("Artifact output exceeded the 512 KB limit.");
  const tree = JSON.parse(json) as ArtifactDomNode;
  scope.postMessage({ type: "snapshot", tree });
}

function fail(error: unknown) {
  const err = error as Error & { code?: string };
  scope.postMessage({ type: "error", code: err.code === "timeout" || Date.now() > deadline ? "timeout" : "runtime", message: err.message || "Artifact failed." });
  ready = false;
  // The host terminates the worker after receiving this terminal error.
}