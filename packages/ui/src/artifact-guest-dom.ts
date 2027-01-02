// The document an artifact's script sees inside its sandbox. It is guest code:
// a string evaluated in QuickJS, never in the app's page. Everything it draws
// is data that the host turns into a fixed set of safe elements.
import { VAULT_CHANGE_CALLS, VAULT_READ_CALLS } from "./artifact-vault-names.ts";

export const GUEST_DOM = String.raw`
(() => {
  const pending = new Map();
  const timers = new Map();
  let nextRequestId = 0;
  let nextNodeId = 0;
  let nextTimer = 0;
  let currentEventId = null;
  let root = null;
  const MAX_TIMERS = 50;
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  const RAW = new Set(["script", "style", "title", "textarea"]);
  const NOT_SHOWN = {
    style: "<style> has no effect here. Use data-ui parts and inline style.",
    link: "<link> has no effect here. Nothing outside the document is loaded.",
    script: "A script added later is never run. Put the code in the document's own <script>.",
    iframe: "<iframe> is not shown here.",
    canvas: "<canvas> is not available here. Draw with inline SVG or with elements.",
    video: "<video> is not shown here.", audio: "<audio> is not available here.",
  };

  // What the code says, and what went wrong in it, for whoever wrote it.
  const show = (value, depth = 0) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return explain(value);
    if (value instanceof VNode) return value.outerHTML.slice(0, 200);
    if (value === null || typeof value !== "object" || depth > 0) return String(value);
    try { return JSON.stringify(value); } catch { return String(value); }
  };
  const explain = error => {
    if (!error || typeof error !== "object") return String(error);
    const line = /artifact\.js:(\d+)/.exec(String(error.stack || ""));
    return (error.name || "Error") + ": " + (error.message || "") + (line ? " (line " + line[1] + " of the script)" : "");
  };
  const log = (level, ...values) => __ff_log(level, values.map(value => show(value)).join(" ").slice(0, 1000));
  const watch = value => {
    if (value && typeof value === "object" && typeof value.then === "function") value.then(undefined, error => log("error", "Not caught: " + explain(error)));
    return value;
  };
  const guarded = (callback, self, ...args) => {
    try { return watch(callback.apply(self, args)); } catch (error) { log("error", explain(error)); }
  };
  const missing = (name, instead) => () => { throw new Error(name + " is not available in an artifact. " + instead); };

  // The sandbox takes 16 at a time; more wait here until one is answered.
  const MAX_OPEN = 16;
  const waiting = [];
  const send = item => {
    const id = ++nextRequestId;
    pending.set(id, item);
    try { __ff_send(id, item.method, item.args, item.eventId || ""); } catch (error) { pending.delete(id); item.reject(error); }
  };
  const request = (method, args) => new Promise((resolve, reject) => {
    const item = { resolve, reject, method, args: JSON.stringify(args), eventId: currentEventId };
    if (pending.size >= MAX_OPEN) waiting.push(item); else send(item);
  });
  const sendNext = () => {
    // One of the same handler first: its gesture is the one of this turn.
    const own = waiting.findIndex(item => (item.eventId || "") === (currentEventId || ""));
    if (waiting.length && pending.size < MAX_OPEN) send(waiting.splice(own < 0 ? 0 : own, 1)[0]);
  };

  const camel = name => name.startsWith("--") ? name : name.trim().replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  const kebab = name => name.startsWith("--") ? name : name.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", reg: "\u00ae", hellip: "\u2026", mdash: "\u2014", ndash: "\u2013",
    bull: "\u2022", middot: "\u00b7", times: "\u00d7", divide: "\u00f7", minus: "\u2212", deg: "\u00b0", rarr: "\u2192", larr: "\u2190", uarr: "\u2191", darr: "\u2193", check: "\u2713",
    laquo: "\u00ab", raquo: "\u00bb", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", euro: "\u20ac", pound: "\u00a3", plusmn: "\u00b1", infin: "\u221e", star: "\u2606", starf: "\u2605", hearts: "\u2665" };
  const decode = text => text.indexOf("&") < 0 ? text : text.replace(/&(#x[0-9a-f]+|#\d+|\w+);?/gi, (whole, name) => {
    if (name[0] !== "#") return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
  const encode = (text, quote) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(quote ? /"/g : /$^/g, "&quot;");

  const element = (tag, attrs) => new VNode({ tag, attrs });
  const textNode = text => new VNode({ tag: "#text", text: String(text) });
  const nodeOf = value => value instanceof VNode ? value : textNode(value);
  const fragment = () => new VNode({ tag: "#fragment" });

  /** Turns markup into nodes of this document; nothing here reaches a real page. */
  function parse(html) {
    const top = fragment();
    let open = top;
    const closes = { li: ["li"], p: ["p"], option: ["option"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"], dt: ["dt", "dd"], dd: ["dt", "dd"], tbody: ["tr", "td", "th", "thead"] };
    const holds = { li: ["ul", "ol"], option: ["select"], tr: ["table", "tbody", "thead", "tfoot"], td: ["tr"], th: ["tr"], dt: ["dl"], dd: ["dl"], tbody: ["table"], p: ["div", "section", "article", "main", "li", "td"] };
    const token = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/([a-z][\w:-]*)[^>]*>|<([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|</gi;
    let match;
    while ((match = token.exec(html))) {
      const closing = match[1], opening = match[2];
      if (closing) {
        const name = closing.toLowerCase();
        for (let node = open; node && node !== top; node = node.parentNode) if (node.tag === name) { open = node.parentNode; break; }
      } else if (opening) {
        const name = opening.toLowerCase();
        while (closes[name]) {
          let found = null;
          for (let node = open; node && node !== top && !(holds[name] || []).includes(node.tag); node = node.parentNode) if (closes[name].includes(node.tag)) { found = node; break; }
          if (!found) break;
          open = found.parentNode;
        }
        const attrs = Object.create(null);
        const attribute = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        let part;
        while ((part = attribute.exec(match[3] || ""))) attrs[part[1].toLowerCase()] = decode(part[2] ?? part[3] ?? part[4] ?? "");
        const node = element(name, attrs);
        open._put(node);
        if (RAW.has(name)) {
          const end = new RegExp("</" + name + "\\s*>", "i").exec(html.slice(token.lastIndex));
          const raw = end ? html.slice(token.lastIndex, token.lastIndex + end.index) : html.slice(token.lastIndex);
          token.lastIndex += raw.length + (end ? end[0].length : 0);
          if (raw) node._put(textNode(name === "textarea" || name === "title" ? decode(raw) : raw));
        } else if (!VOID.has(name) && !/\/\s*$/.test(match[3] || "")) open = node;
      } else if (!match[0].startsWith("<!")) open._put(textNode(decode(match[0])));
    }
    return top;
  }

  class VNode {
    constructor(data = {}, parent = null) {
      Object.defineProperty(this, "_nodeId", { value: String(data.id || "n" + (++nextNodeId)), enumerable: false });
      this.tag = String(data.tag || "div").toLowerCase();
      this.attrs = Object.assign(Object.create(null), data.attrs || {});
      this.parentNode = parent;
      this._kids = [];
      this._events = Object.create(null);
      this._text = String(data.text || "");
      this.nodeType = this.tag === "#text" ? 3 : this.tag === "#fragment" ? 11 : 1;
      this.nodeName = this.nodeType === 1 ? this.tag.toUpperCase() : this.nodeType === 3 ? "#text" : "#document-fragment";
      this.tagName = this.nodeType === 1 ? this.nodeName : undefined;
      this.localName = this.nodeType === 1 ? this.tag : undefined;
      this.namespaceURI = data.namespaceURI || "http://www.w3.org/1999/xhtml";
      this._listeners = Object.create(null);
      if (Array.isArray(data.children)) {
        for (const child of data.children) this._put(new VNode(child, this));
      } else if (this.nodeType === 1 && this._text) {
        this._put(new VNode({ tag: "#text", text: this._text }, this));
        this._text = "";
      }
      if (this.nodeType !== 1) return;
      this._style = Object.create(null);
      this._loadStyle(this.attrs.style || "");
      const names = () => this.className.split(/\s+/).filter(Boolean);
      const setNames = list => { this.attrs.class = [...new Set(list)].join(" "); };
      this.classList = {
        add: (...added) => setNames([...names(), ...added]),
        remove: (...removed) => setNames(names().filter(name => !removed.includes(name))),
        contains: name => names().includes(name),
        replace: (from, to) => setNames(names().map(name => name === from ? to : name)),
        toggle: (name, force) => {
          const add = force === undefined ? !names().includes(name) : Boolean(force);
          this.classList[add ? "add" : "remove"](name);
          return add;
        },
      };
      const node = this;
      const methods = {
        setProperty: (name, value) => { node.style[name] = value; },
        removeProperty: name => { delete node._style[camel(name)]; node._saveStyle(); },
        getPropertyValue: name => node._style[camel(name)] || "",
      };
      this.style = new Proxy(this._style, {
        get: (_target, name) => name === "cssText" ? node.attrs.style || "" : Object.hasOwn(methods, name) ? methods[name] : node._style[camel(String(name))] ?? "",
        set: (_target, name, value) => {
          if (name === "cssText") { node._loadStyle(String(value ?? "")); node._saveStyle(); return true; }
          if (value === null || value === undefined || value === "") delete node._style[camel(String(name))];
          else node._style[camel(String(name))] = String(value).replace(/\s*!important\s*$/, "");
          node._saveStyle();
          return true;
        },
      });
      this.dataset = new Proxy({}, {
        get: (_target, name) => node.attrs["data-" + kebab(String(name))],
        set: (_target, name, value) => { node.attrs["data-" + kebab(String(name))] = String(value); return true; },
        has: (_target, name) => Object.hasOwn(node.attrs, "data-" + kebab(String(name))),
        deleteProperty: (_target, name) => { delete node.attrs["data-" + kebab(String(name))]; return true; },
        ownKeys: () => Object.keys(node.attrs).filter(name => name.startsWith("data-")).map(name => camel(name.slice(5))),
        getOwnPropertyDescriptor: (_target, name) => ({ enumerable: true, configurable: true, value: node.attrs["data-" + kebab(String(name))] }),
      });
    }
    _loadStyle(value) {
      for (const name of Object.keys(this._style)) delete this._style[name];
      for (const part of String(value).split(";")) {
        const index = part.indexOf(":");
        if (index > 0) this._style[camel(part.slice(0, index).trim())] = part.slice(index + 1).trim();
      }
    }
    _saveStyle() { this.attrs.style = Object.entries(this._style).map(([name, value]) => kebab(name) + ":" + value).join(";"); }
    _put(child) { child.parentNode = this; this._kids.push(child); return child; }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    get ownerDocument() { return document; }
    get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node === root; }
    get className() { return this.attrs.class || ""; }
    set className(value) { this.attrs.class = String(value); }
    get options() { return this.querySelectorAll("option"); }
    get selectedOptions() { return this.options.filter(option => option.value === this.value); }
    get selectedIndex() { return this.options.findIndex(option => option.value === this.value); }
    set selectedIndex(index) { const option = this.options[index]; this.attrs.value = option ? option.value : ""; }
    get value() {
      if (this.attrs.value !== undefined) return this.attrs.value;
      if (this.tag === "option" || this.tag === "textarea") return this.textContent;
      if (this.tag === "select") { const options = this.options; const chosen = options.find(option => option.hasAttribute("selected")) || options[0]; return chosen ? chosen.value : ""; }
      return this.tag === "input" && /^(checkbox|radio)$/.test(this.attrs.type || "") ? "on" : "";
    }
    set value(value) { this.attrs.value = value === null || value === undefined ? "" : String(value); }
    get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
    get checked() { return Object.hasOwn(this.attrs, "checked") && this.attrs.checked !== "false"; }
    set checked(value) { if (value) this.attrs.checked = "true"; else if (this.attrs.checked !== undefined) this.attrs.checked = "false"; }
    get form() { return this.closest("form"); }
    get elements() { return this.querySelectorAll("input, select, textarea, button"); }
    get childNodes() { return this._kids; }
    get children() { return this._kids.filter(child => child.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get childrenElements() { return this.children; }
    get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
    get data() { return this.nodeType === 3 ? this._text : undefined; }
    set data(value) { if (this.nodeType === 3) this._text = String(value); }
    get nodeValue() { return this.nodeType === 3 ? this._text : null; }
    set nodeValue(value) { this.data = value; }
    _beside(step, elements) {
      if (!this.parentNode) return null;
      const siblings = elements ? this.parentNode.children : this.parentNode._kids;
      return siblings[siblings.indexOf(this) + step] || null;
    }
    get nextSibling() { return this._beside(1, false); }
    get previousSibling() { return this._beside(-1, false); }
    get nextElementSibling() { return this._beside(1, true); }
    get previousElementSibling() { return this._beside(-1, true); }
    get firstChild() { return this._kids[0] || null; }
    get lastChild() { return this._kids[this._kids.length - 1] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children.slice(-1)[0] || null; }
    hasChildNodes() { return this._kids.length > 0; }
    get textContent() { return this.nodeType === 3 ? this._text : this._kids.map(child => child.textContent).join(""); }
    set textContent(value) {
      if (this.nodeType === 3) { this._text = String(value); return; }
      this._empty();
      const text = value === null || value === undefined ? "" : String(value);
      if (text) this._put(textNode(text));
    }
    get innerText() { return this.textContent; }
    set innerText(value) { this.textContent = value; }
    get innerHTML() { return this._kids.map(child => child.outerHTML).join(""); }
    set innerHTML(value) { this._empty(); this.append(parse(String(value ?? ""))); }
    get outerHTML() {
      if (this.nodeType === 3) return encode(this._text);
      if (this.nodeType === 11) return this.innerHTML;
      const attrs = Object.entries(this.attrs).map(([name, value]) => " " + name + '="' + encode(String(value), true) + '"').join("");
      return "<" + this.tag + attrs + ">" + (VOID.has(this.tag) ? "" : this.innerHTML + "</" + this.tag + ">");
    }
    set outerHTML(value) { this.replaceWith(parse(String(value))); }
    _empty() { for (const child of this._kids) child.parentNode = null; this._kids = []; }
    getAttribute(name) { name = String(name).toLowerCase(); return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; }
    getAttributeNames() { return Object.keys(this.attrs); }
    hasAttribute(name) { return Object.hasOwn(this.attrs, String(name).toLowerCase()); }
    setAttribute(name, value) {
      name = String(name).toLowerCase();
      this.attrs[name] = String(value);
      if (name === "style" && this._style) this._loadStyle(this.attrs.style);
    }
    setAttributeNS(_namespace, name, value) { this.setAttribute(name, value); }
    removeAttribute(name) { name = String(name).toLowerCase(); delete this.attrs[name]; if (name === "style" && this._style) this._loadStyle(""); }
    removeAttributeNS(_namespace, name) { this.removeAttribute(name); }
    toggleAttribute(name, force) {
      const add = force === undefined ? !this.hasAttribute(name) : Boolean(force);
      if (add) this.setAttribute(name, ""); else this.removeAttribute(name);
      return add;
    }
    appendChild(child) { return this.insertBefore(child, null); }
    insertBefore(child, before) {
      child = nodeOf(child);
      if (child === before) return child;
      if (child.contains(this)) throw new Error("An element cannot be put inside itself.");
      const added = child.nodeType === 11 ? [...child._kids] : [child];
      for (const node of added) if (node.parentNode) node.parentNode.removeChild(node);
      const index = before ? this._kids.indexOf(before) : -1;
      this._kids.splice(index < 0 ? this._kids.length : index, 0, ...added);
      for (const node of added) node.parentNode = this;
      return child;
    }
    removeChild(child) {
      const index = this._kids.indexOf(child);
      if (index >= 0) this._kids.splice(index, 1);
      child.parentNode = null;
      return child;
    }
    replaceChild(child, old) { this.insertBefore(child, old); this.removeChild(old); return old; }
    append(...items) { for (const item of items) this.appendChild(nodeOf(item)); }
    prepend(...items) { const first = this.firstChild; for (const item of items) this.insertBefore(nodeOf(item), first); }
    replaceChildren(...items) { this._empty(); this.append(...items); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    before(...items) { if (this.parentNode) for (const item of items) this.parentNode.insertBefore(nodeOf(item), this); }
    after(...items) { const next = this.nextSibling; if (this.parentNode) for (const item of items) this.parentNode.insertBefore(nodeOf(item), next); }
    replaceWith(...items) { this.before(...items); this.remove(); }
    insertAdjacentElement(where, node) {
      const put = { beforebegin: "before", afterbegin: "prepend", beforeend: "append", afterend: "after" }[String(where).toLowerCase()];
      if (!put) throw new Error("insertAdjacent needs beforebegin, afterbegin, beforeend or afterend.");
      this[put](node);
      return node;
    }
    insertAdjacentHTML(where, html) { this.insertAdjacentElement(where, parse(String(html))); }
    insertAdjacentText(where, text) { this.insertAdjacentElement(where, textNode(text)); }
    cloneNode(deep) {
      const copy = new VNode({ tag: this.tag, attrs: Object.assign({}, this.attrs), text: this.nodeType === 3 ? this._text : "", namespaceURI: this.namespaceURI });
      if (deep) for (const child of this._kids) copy._put(child.cloneNode(true));
      return copy;
    }
    contains(other) { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
    matches(selector) { return this.nodeType === 1 && matcher(selector)(this); }
    closest(selector) { const test = matcher(selector); for (let node = this; node && node.nodeType === 1; node = node.parentNode) if (test(node)) return node; return null; }
    querySelector(selector) { return find(this, matcher(selector), false)[0] || null; }
    querySelectorAll(selector) { return find(this, matcher(selector), true); }
    getElementsByTagName(name) { return this.querySelectorAll(name); }
    getElementsByClassName(names) { return this.querySelectorAll(String(names).trim().split(/\s+/).map(name => "." + name).join("")); }
    addEventListener(type, callback, options) {
      if (/^(pointer(down|move|up)|mouse(down|move|up)|touch(start|move|end))$/.test(type)) log("warn", '"' + type + '" is not sent to an artifact. To drag, put draggable="true" on the element (an SVG shape or <g> too) and listen for dragstart on it and drop on the target; it works with mouse and touch.');
      const run = typeof callback === "function" ? callback : callback && typeof callback.handleEvent === "function" ? event => callback.handleEvent(event) : null;
      if (!run) return;
      const list = this._events[String(type)] || (this._events[String(type)] = []);
      if (!list.some(item => item.callback === callback)) list.push({ callback, run, once: Boolean(options && options.once) });
    }
    removeEventListener(type, callback) { this._events[String(type)] = (this._events[String(type)] || []).filter(item => item.callback !== callback); }
    dispatchEvent(event) { return fire(this, event); }
    click() { press(this, new Event("click", { bubbles: true, cancelable: true })); }
    submit() { fire(this, new Event("submit", { bubbles: true, cancelable: true })); }
    requestSubmit() { this.submit(); }
    reset() { for (const field of this.elements) { if (/^(checkbox|radio)$/.test(field.attrs.type || "")) field.checked = false; else if (field.tag !== "button") field.value = ""; } }
    focus() {} blur() {} select() {} setSelectionRange() {} scrollIntoView() {} scrollTo() {} setPointerCapture() {} animate() { return { finished: Promise.resolve(), cancel() {} }; }
    checkValidity() { return !(this.hasAttribute("required") && !this.value); }
    reportValidity() { return this.checkValidity(); }
    getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getContext() { throw new Error(NOT_SHOWN.canvas); }
  }
  const property = (name, attribute = name.toLowerCase()) => Object.defineProperty(VNode.prototype, name, { configurable: true,
    get() { return this.attrs[attribute] || ""; }, set(value) { if (value === null || value === undefined) delete this.attrs[attribute]; else this.attrs[attribute] = String(value); } });
  for (const name of ["id", "title", "type", "name", "placeholder", "alt", "src", "href", "min", "max", "step", "role", "rows", "cols", "tabIndex", "maxLength", "lang", "dir"]) property(name);
  property("htmlFor", "for");
  for (const name of ["Label", "Pressed", "Busy", "Current", "Hidden", "Live", "Expanded", "Selected", "Checked", "Disabled"]) property("aria" + name, "aria-" + name.toLowerCase());
  Object.defineProperty(VNode.prototype, "draggable", { configurable: true, get() { return this.attrs.draggable === "true"; }, set(value) { this.attrs.draggable = String(Boolean(value)); } });
  for (const name of ["hidden", "disabled", "selected", "multiple", "required", "open", "readOnly", "autofocus"]) {
    const attribute = name.toLowerCase();
    Object.defineProperty(VNode.prototype, name, { configurable: true, get() { return Object.hasOwn(this.attrs, attribute); },
      set(value) { if (value) this.attrs[attribute] = ""; else delete this.attrs[attribute]; } });
  }
  for (const type of ["click", "change", "input", "submit", "keydown", "keyup", "refresh", "dragstart", "drag", "dragenter", "dragover", "dragleave", "drop", "dragend"]) Object.defineProperty(VNode.prototype, "on" + type, { configurable: true,
    get() { return this["_on" + type] || null; }, set(callback) { Object.defineProperty(this, "_on" + type, { value: typeof callback === "function" ? callback : null, writable: true, configurable: true }); } });

  const MATCHERS = new Map();
  /** Selectors: a list of compound parts joined by a space, >, + or ~. */
  function matcher(selector) {
    selector = String(selector).trim();
    const known = MATCHERS.get(selector);
    if (known) return known;
    const bad = () => new Error("The selector \"" + selector + "\" is not supported here.");
    const compound = source => {
      const tests = [];
      const piece = /^(?:\*|([a-z][\w-]*)|#((?:\\.|[\w-])+)|\.((?:\\.|[\w-])+)|\[\s*([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*)?\]|:([\w-]+)(?:\(((?:[^()]|\([^()]*\))*)\))?)/i;
      let rest = source;
      while (rest) {
        const match = piece.exec(rest);
        if (!match) throw bad();
        rest = rest.slice(match[0].length);
        const [, tag, id, name, attribute, how, double, single, bare, pseudo, inner] = match;
        const plain = text => text.replace(/\\(.)/g, "$1");
        if (tag) tests.push(node => node.tag === tag.toLowerCase());
        else if (id) tests.push(node => node.attrs.id === plain(id));
        else if (name) tests.push(node => node.classList.contains(plain(name)));
        else if (attribute) {
          const wanted = double ?? single ?? bare ?? "";
          tests.push(node => {
            const value = node.getAttribute(attribute);
            if (value === null || !how) return value !== null;
            return how === "=" ? value === wanted : how === "^=" ? value.startsWith(wanted) : how === "$=" ? value.endsWith(wanted) : how === "*=" ? value.includes(wanted)
              : how === "~=" ? value.split(/\s+/).includes(wanted) : value === wanted || value.startsWith(wanted + "-");
          });
        } else if (pseudo) {
          const place = node => node.parentNode ? node.parentNode.children.indexOf(node) : 0;
          const rule = pseudo.toLowerCase();
          if (rule === "not" || rule === "is" || rule === "where") { const test = matcher(inner || ""); tests.push(node => test(node) === (rule !== "not")); }
          else if (rule === "first-child") tests.push(node => place(node) === 0);
          else if (rule === "last-child") tests.push(node => !node.nextElementSibling);
          else if (rule === "nth-child" && /^\s*\d+\s*$/.test(inner || "")) tests.push(node => place(node) === Number(inner) - 1);
          else if (rule === "checked") tests.push(node => node.tag === "option" ? node.closest("select")?.value === node.value : node.checked);
          else if (rule === "disabled") tests.push(node => node.disabled);
          else if (rule === "enabled") tests.push(node => !node.disabled);
          else if (rule === "empty") tests.push(node => !node._kids.length);
          else if (rule === "scope" || rule === "root") tests.push(node => node === root);
          else throw bad();
        }
      }
      return node => tests.every(test => test(node));
    };
    const parts = [];
    let depth = 0, from = 0;
    for (let at = 0; at <= selector.length; at++) {
      const letter = selector[at];
      if (letter === "(" || letter === "[") depth++;
      else if (letter === ")" || letter === "]") depth--;
      else if ((letter === "," && !depth) || at === selector.length) { parts.push(selector.slice(from, at).trim()); from = at + 1; }
    }
    if (parts.some(part => !part)) throw bad();
    const chains = parts.map(part => {
      const steps = part.replace(/\s*([>+~])\s*(?![^\[]*\])/g, " $1 ").match(/(?:\[[^\]]*\]|\((?:[^()]|\([^()]*\))*\)|[^\s\[(])+/g) || [];
      const chain = [];
      let how = " ";
      for (const step of steps) { if (/^[>+~]$/.test(step)) how = step; else { chain.push({ how, test: compound(step) }); how = " "; } }
      if (!chain.length) throw bad();
      return chain;
    });
    const fits = (node, chain, at) => {
      if (!node || node.nodeType !== 1 || !chain[at].test(node)) return false;
      if (at === 0) return true;
      const how = chain[at].how;
      if (how === ">") return fits(node.parentNode, chain, at - 1);
      if (how === "+") return fits(node.previousElementSibling, chain, at - 1);
      if (how === "~") { for (let other = node.previousElementSibling; other; other = other.previousElementSibling) if (fits(other, chain, at - 1)) return true; return false; }
      for (let other = node.parentNode; other; other = other.parentNode) if (fits(other, chain, at - 1)) return true;
      return false;
    };
    const test = node => chains.some(chain => fits(node, chain, chain.length - 1));
    if (MATCHERS.size > 500) MATCHERS.clear();
    MATCHERS.set(selector, test);
    return test;
  }
  function find(start, test, all) {
    const result = [];
    const walk = node => {
      for (const child of node._kids) {
        if (child.nodeType === 1 && test(child)) { result.push(child); if (!all) return true; }
        if (walk(child)) return true;
      }
      return false;
    };
    walk(start);
    return result;
  }

  class Event {
    constructor(type, options = {}) {
      this.type = String(type); this.target = null; this.currentTarget = null; this.isTrusted = false;
      this.bubbles = Boolean(options.bubbles); this.detail = options.detail ?? null; this.key = options.key;
      this.defaultPrevented = false; this.propagationStopped = false; this.stopped = false; this.timeStamp = Date.now();
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.propagationStopped = true; }
    stopImmediatePropagation() { this.propagationStopped = true; this.stopped = true; }
    composedPath() { const path = []; for (let node = this.target; node; node = node.parentNode) path.push(node); return path; }
  }
  const written = new Map();
  /** An on… attribute of the markup, as the function it stands for. */
  const inline = (node, type) => {
    const code = node.attrs && node.attrs["on" + type];
    if (typeof code !== "string" || !code.trim()) return null;
    if (!written.has(code)) written.set(code, new Function("event", code));
    return written.get(code);
  };
  function fire(target, event) {
    event.target = target;
    for (let node = target; node; node = node.parentNode) {
      event.currentTarget = node;
      let own = null;
      try { own = inline(node, event.type); } catch (error) { log("error", explain(error)); }
      const library = node._listeners[event.type];
      const calls = [own, node["_on" + event.type], ...(Array.isArray(library) ? library : [library])].filter(call => typeof call === "function").map(run => ({ run }));
      for (const item of [...calls, ...(node._events[event.type] || [])]) {
        if (item.once) node.removeEventListener(event.type, item.callback);
        if (guarded(item.run, node, event) === false && (item.run === own)) event.preventDefault();
        if (event.stopped) break;
      }
      if (event.propagationStopped || (!event.bubbles && node === target)) break;
    }
    return !event.defaultPrevented;
  }
  const heard = (node, type) => Boolean((node._events[type] || []).length || node["_on" + type] || node._listeners[type] || node.attrs["on" + type]);
  /** A click, and what a browser does after it: a form's button sends the form. */
  function press(target, event) {
    if (!fire(target, event)) return;
    const button = target.closest ? target.closest("button, input") : null;
    const form = button && button.closest("form");
    if (form && (button.tag === "button" ? !/^(button|reset)$/.test(button.attrs.type || "") : button.attrs.type === "submit")) fire(form, trusted("submit", event.isTrusted));
  }
  const trusted = (type, isTrusted, more) => Object.assign(new Event(type, { bubbles: true }), { isTrusted }, more);
  function dispatch(input) {
    const target = findByHostId(root, String(input.targetId));
    if (!target) return;
    const type = String(input.type);
    if (input.value !== undefined && target.tag !== "button" && !/^(checkbox|radio)$/.test(target.attrs.type || "")) target.value = input.value;
    if (input.checked !== undefined && /^(input|change)$/.test(type)) {
      if (input.checked && target.attrs.type === "radio" && target.name) {
        for (const other of (target.form || root).querySelectorAll("input")) if (other !== target && other.attrs.type === "radio" && other.name === target.name) other.checked = false;
      }
      if (input.checked) target.checked = true; else target.attrs.checked = "false";
    }
    // Kept until the next turn begins, so that it holds after an await too.
    currentEventId = input.gesture || input.trial ? String(input.eventId || "") : "";
    const more = { value: input.value, checked: input.checked, key: input.key, shiftKey: Boolean(input.shiftKey), repeat: Boolean(input.repeat) };
    if (type.startsWith("drag") || type === "drop") {
      if (type === "dragstart") dragged = transfer(target);
      Object.assign(more, { dataTransfer: dragged, clientX: input.x, clientY: input.y, offsetX: input.x, offsetY: input.y, pageX: input.x, pageY: input.y, x: input.x, y: input.y });
      const kept = dragged;
      if (type === "dragend") dragged = null;
      fire(target, trusted(type, Boolean(input.gesture), { ...more, dataTransfer: kept }));
      return;
    }
    if (type === "visibilitychange") {
      document.hidden = input.value === "hidden";
      document.visibilityState = document.hidden ? "hidden" : "visible";
      fire(root, trusted(type, false, {}));
      return;
    }
    if (type === "refresh") {
      fire(target, trusted(type, false, more));
      if (typeof vault.onchange === "function") guarded(vault.onchange, vault);
      return;
    }
    if (type === "click") press(target, trusted(type, Boolean(input.gesture), more));
    else if (type === "submit") {
      // Enter in a field: the key first, then the form it belongs to.
      const keys = { ...more, key: "Enter", code: "Enter", keyCode: 13 };
      if (fire(target, trusted("keydown", Boolean(input.gesture), keys))) {
        fire(target, trusted("keypress", Boolean(input.gesture), keys));
        const form = target.closest("form");
        fire(form && !heard(target, "submit") ? form : target, trusted("submit", Boolean(input.gesture), more));
      }
      fire(target, trusted("keyup", Boolean(input.gesture), keys));
    } else fire(target, trusted(type, Boolean(input.gesture), more));
  }

  /** What a dragged element carries from dragstart to drop. */
  let dragged = null;
  const transfer = () => {
    const data = Object.create(null);
    const kind = type => ({ text: "text/plain", url: "text/uri-list" })[String(type || "text").toLowerCase()] || String(type).toLowerCase();
    return { effectAllowed: "move", dropEffect: "move", files: [], items: [], get types() { return Object.keys(data); },
      setData(type, value) { data[kind(type)] = String(value); }, getData(type) { return data[kind(type)] ?? ""; }, clearData() { for (const type of Object.keys(data)) delete data[type]; }, setDragImage() {} };
  };

  let snapshotCount = 0;
  let uses = null;
  const snapshot = node => {
    if (++snapshotCount > 20000) throw new Error("Artifact created too many DOM nodes.");
    const attrs = Object.assign({}, node.attrs);
    for (const name of Object.keys(attrs)) if (name.startsWith("on")) delete attrs[name];
    if (node.tag === "select" || (node.tag === "textarea" && attrs.value === undefined)) attrs.value = node.value;
    if (node.tag === "option" && attrs.value === undefined) attrs.value = node.textContent;
    if (node.nodeType === 1) {
      const hears = ["drop", "keydown"].filter(type => heard(node, type));
      if (hears.length) attrs["data-hears"] = hears.join(" "); else delete attrs["data-hears"];
      for (const type of hears) uses.add(type);
      if (attrs.draggable === "true") uses.add("drag");
    }
    const result = { id: node._nodeId, tag: node.tag, attrs };
    if (node.nodeType === 3) result.text = node._text;
    else result.children = node._kids.map(snapshot);
    return result;
  };
  const document = {
    body: null, documentElement: null, head: element("head"), activeElement: null, readyState: "complete", hidden: false, visibilityState: "visible", title: "", cookie: "",
    getElementById(id) { return find(root, node => node.attrs.id === String(id), false)[0] || null; },
    querySelector(selector) { return matcher(selector)(root) ? root : root.querySelector(selector); },
    querySelectorAll(selector) { return root.querySelectorAll(selector); },
    getElementsByTagName(name) { return root.querySelectorAll(name); },
    getElementsByClassName(names) { return root.getElementsByClassName(names); },
    createElement(tag) {
      const name = String(tag).toLowerCase();
      if (Object.hasOwn(NOT_SHOWN, name)) log("warn", NOT_SHOWN[name]);
      return element(name);
    },
    createElementNS(namespaceURI, tag) { return new VNode({ tag: String(tag), namespaceURI }); },
    createTextNode: textNode,
    createDocumentFragment: fragment,
    createComment() { return textNode(""); },
    addEventListener(type, callback, options) {
      // The script runs after the document is there, so both have already happened.
      if (type === "DOMContentLoaded" || type === "load") { Promise.resolve().then(() => guarded(callback, document, trusted(type, false))); return; }
      root.addEventListener(type, callback, options);
    },
    removeEventListener(type, callback) { root.removeEventListener(type, callback); },
    dispatchEvent(event) { return fire(root, event); },
  };
  for (const type of ["DOMContentLoaded", "load"]) Object.defineProperty(document, "on" + type, { set(callback) { document.addEventListener(type, callback); } });
  function findByHostId(node, id) {
    if (node._nodeId === id) return node;
    for (const child of node._kids) { const result = findByHostId(child, id); if (result) return result; }
    return null;
  }
  function install(data) {
    root = new VNode(data);
    document.body = root;
    document.documentElement = root;
  }

  const timer = (callback, delay, args, repeat) => {
    if (typeof callback !== "function") throw new TypeError("A timer needs a function.");
    if (timers.size >= MAX_TIMERS) throw new Error("An artifact can have " + MAX_TIMERS + " timers at a time. Clear the ones it no longer needs.");
    const id = ++nextTimer;
    timers.set(id, { callback, args, repeat });
    __ff_timer(id, Math.max(0, Number(delay) || 0), repeat);
    return id;
  };
  const clear = id => { if (timers.delete(Number(id))) __ff_untimer(Number(id)); };
  // The page's clock starts with the page, not with the sandbox, which may have been ready before.
  let started = Date.now();
  const guest = {
    document, Event, CustomEvent: Event, Node: VNode, Element: VNode, HTMLElement: VNode,
    console: { log: (...values) => log("log", ...values), info: (...values) => log("log", ...values), debug: (...values) => log("log", ...values),
      warn: (...values) => log("warn", ...values), error: (...values) => log("error", ...values), table: (...values) => log("log", ...values), assert: (ok, ...values) => { if (!ok) log("error", "Assertion failed", ...values); },
      group() {}, groupEnd() {}, time() {}, timeEnd() {}, trace() {} },
    setTimeout: (callback, delay, ...args) => timer(callback, delay, args, false),
    setInterval: (callback, delay, ...args) => timer(callback, delay, args, true),
    clearTimeout: clear, clearInterval: clear, cancelAnimationFrame: clear,
    requestAnimationFrame: callback => timer(() => callback(Date.now() - started), 0, [], false),
    queueMicrotask: callback => { Promise.resolve().then(() => guarded(callback, undefined)); },
    performance: { now: () => Date.now() - started },
    structuredClone: value => JSON.parse(JSON.stringify(value)),
    getComputedStyle: node => node.style,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} }),
    addEventListener: document.addEventListener, removeEventListener: document.removeEventListener, dispatchEvent: document.dispatchEvent,
    innerWidth: 640, innerHeight: 480, devicePixelRatio: 1,
    navigator: { language: "en-US", languages: ["en-US"], onLine: true, userAgent: "Frostflake artifact" },
    location: { href: "about:artifact", hash: "", search: "", pathname: "/" },
    fetch: missing("fetch", "Use frostflake.network.get(url) in a click handler; the user is asked first."),
    alert: missing("alert", "Show the text in the artifact."), confirm: missing("confirm", "Ask with buttons in the artifact."), prompt: missing("prompt", "Use an input in the artifact."),
    open: missing("window.open", "Artifacts cannot open pages."),
    FormData: class {
      constructor(form) { this.list = form ? form.elements.filter(field => field.name && field.tag !== "button" && (!/^(checkbox|radio)$/.test(field.attrs.type || "") || field.checked)).map(field => [field.name, field.value]) : []; }
      get(name) { const found = this.list.find(item => item[0] === name); return found ? found[1] : null; }
      getAll(name) { return this.list.filter(item => item[0] === name).map(item => item[1]); }
      has(name) { return this.list.some(item => item[0] === name); }
      entries() { return this.list[Symbol.iterator](); }
      [Symbol.iterator]() { return this.list[Symbol.iterator](); }
    },
  };
  const kept = missing("Browser storage", "Keep small data with frostflake.state.get() and frostflake.state.append(record).");
  guest.localStorage = guest.sessionStorage = { getItem: kept, setItem: kept, removeItem: kept, clear: kept };
  Object.assign(globalThis, guest);
  globalThis.window = globalThis;
  for (const type of ["load", "DOMContentLoaded"]) Object.defineProperty(globalThis, "on" + type, { configurable: true, set(callback) { document.addEventListener(type, callback); } });
  globalThis.__ff_install = tree => { started = Date.now(); install(tree); };
  globalThis.__ff_dispatch = dispatch;
  globalThis.__ff_explain = explain;
  globalThis.__ff_watch = watch;
  globalThis.__ff_fire = id => {
    const item = timers.get(id);
    if (!item) return;
    if (!item.repeat) timers.delete(id);
    currentEventId = null;
    guarded(item.callback, undefined, ...item.args);
  };
  globalThis.__ff_snapshot = () => { snapshotCount = 0; uses = new Set(); const tree = snapshot(root); tree.attrs["data-uses"] = [...uses].join(" "); return JSON.stringify(tree); };
  globalThis.__ff_resolve = response => {
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    currentEventId = request.eventId;
    sendNext();
    if (response.error) {
      const said = response.error.code || "an error";
      log("warn", said.startsWith("frostflake.") ? said : (request.method.startsWith("vault.") ? "frostflake." + camel(request.method) + "()" : request.method) + " was answered with: " + said);
      request.reject(Object.assign(new Error(response.error.code || "Artifact request failed"), response.error));
    } else request.resolve(response.result);
  };
  let stateRevision;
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
    currentEventId = null;
    if (typeof state.onchange === "function") state.get().then(records => state.onchange(records), () => {});
  };
  // The vault, once the user allowed it: the calls by the names of the AI's own tools.
  const VAULT_CALLS = ${JSON.stringify([...VAULT_READ_CALLS, ...VAULT_CHANGE_CALLS])};
  const vaultCalls = { onchange: null, openNote: args => openNote(args) };
  for (const name of VAULT_CALLS) vaultCalls[name] = (...args) => request("vault." + kebab(name), args);
  const vault = new Proxy(vaultCalls, { get(target, name) {
    if (typeof name !== "string" || Object.hasOwn(target, name) || name === "then" || name === "toJSON") return target[name];
    throw new Error("frostflake.vault." + name + " is not a call. The calls are: " + Object.keys(target).join(", ") + ".");
  } });
  const openNote = args => request("action.open-note", [args && typeof args === "object" ? (typeof args.path === "string" ? { token: args.path } : args) : { token: args }]);
  globalThis.frostflake = {
    vault,
    request,
    state,
    host: {
      canWrite: () => request("host.can-write", []),
      clock: args => request("host.clock", [args || {}]),
      cities: args => request("host.cities", [args || {}]),
    },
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
      dueDays: args => request("query.due-days", [args || {}]),
      doneDays: args => request("query.done-days", [args || {}]),
      noteLinks: args => request("query.note-links", [args || {}]),
      checkboxes: args => request("query.checkboxes", [args || {}]),
      notePreview: args => request("query.note-preview", [args || {}]),
      resurfaceNote: args => request("query.resurface-note", [args || {}]),
      frontmatter: args => request("query.frontmatter", [args || {}]),
      base: args => request("query.base", [args || {}]),
      dailyProperties: args => request("query.daily-properties", [args || {}]),
      csvRows: args => request("query.csv-rows", [args || {}]),
    },
    action: {
      appendDaily: args => request("action.append-daily", [args]),
      appendNote: args => request("action.append-note", [args]),
      toggleTask: args => request("action.toggle-task", [args]),
      createFromTemplate: args => request("action.create-from-template", [args]),
      openNote,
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
