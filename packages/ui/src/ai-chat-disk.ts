// Where the chats with the AI are kept on this device. localStorage holds about
// 5 MB for the whole app, which a few long chats fill; the app's own pages
// keep them in IndexedDB instead (`openChatDisk`). Everything is read once into
// memory, so the chat store goes on reading and writing at once, and the texts
// go to the disk behind it. A page that may keep nothing (a private session)
// never opens it and stays with localStorage, which is only memory there.

export const CHATS_KEY = "pkm-ai-chats";
const ours = (key: string) => key === CHATS_KEY || key.startsWith(`${CHATS_KEY}:`);

export type DiskNews = {
  /** The texts are here, or it is known that they cannot be. */
  ready(): void;
  /** Another window wrote this text. */
  changed(key: string): void;
  /** Another window wrote it at the same time: its text is here now, and `base` is what both began from. */
  crossed(key: string, base: string | null): void;
  /** Whether the last texts for these keys are on the disk. */
  kept(keys: string[], ok: boolean): void;
};

type Held = { text: string | null; mark: string | null };
let db: IDBDatabase | null = null;
let channel: BroadcastChannel | null = null;
let news: DiskNews | null = null;
let opening: Promise<void> | null = null;
/** What this window shows, what it knows to be on the disk, and what is still on its way there. */
const texts = new Map<string, string>();
const onDisk = new Map<string, Held>();
let waiting = new Map<string, string>();
let writing: Map<string, string> | null = null;

export const listenToChatDisk = (to: DiskNews) => { news = to; };
/** Whether the chats are still being read: until then nothing is known and nothing is written. */
export const chatDiskWaits = () => !!opening && !db;
export const chatsOnDisk = () => !!db;
export const whenChatsRead = () => opening ?? Promise.resolve();

export function readChats(key: string): string | null {
  if (db) return texts.get(key) ?? null;
  return opening ? null : globalThis.localStorage?.getItem(key) ?? null;
}

/** Keeps all of these texts or none of them. Throws where that is known at once. */
export function keepChats(changes: [key: string, text: string][]) {
  if (opening && !db) throw new Error("The chats are still being read.");
  if (!db) {
    for (const [key, text] of changes) {
      globalThis.localStorage?.setItem(key, text);
      if (globalThis.localStorage && globalThis.localStorage.getItem(key) !== text) throw new Error("A chat was not kept.");
    }
    return;
  }
  for (const [key, text] of changes) { texts.set(key, text); waiting.set(key, text); }
  if (!writing) void write();
}

const newMark = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** One write at a time; what comes meanwhile goes together with the next. */
async function write() {
  while (waiting.size && db) {
    const now = writing = waiting;
    waiting = new Map();
    const marks = new Map([...now.keys()].map((key) => [key, newMark()]));
    const crossed = new Map<string, Held>();
    let ok = true;
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db!.transaction(["texts", "marks"], "readwrite");
        const store = { texts: tx.objectStore("texts"), marks: tx.objectStore("marks") };
        let left = now.size;
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
        for (const key of now.keys()) {
          const mark = store.marks.get(key);
          mark.onsuccess = () => {
            const settled = () => {
              if (--left || crossed.size) return;
              try { for (const [name, text] of now) { store.texts.put(text, name); store.marks.put(marks.get(name), name); } } catch { tx.abort(); }
            };
            if ((mark.result ?? null) === (onDisk.get(key)?.mark ?? null)) { settled(); return; }
            const text = store.texts.get(key);
            text.onsuccess = () => { crossed.set(key, { text: text.result ?? null, mark: mark.result ?? null }); settled(); };
          };
        }
      });
    } catch { ok = false; }
    writing = null;
    if (!ok) { news?.kept([...now.keys()], false); continue; }
    if (!crossed.size) {
      for (const [key, text] of now) onDisk.set(key, { text, mark: marks.get(key)! });
      channel?.postMessage([...now.keys()]);
      news?.kept([...now.keys()], true);
      continue;
    }
    // None of them was written. What did not cross goes again; the rest is put together with the other window's first.
    for (const [key, text] of now) {
      const theirs = crossed.get(key);
      if (!theirs) { if (!waiting.has(key)) waiting.set(key, text); continue; }
      const base = onDisk.get(key)?.text ?? null;
      onDisk.set(key, theirs);
      waiting.delete(key);
      if (theirs.text === null) texts.delete(key); else texts.set(key, theirs.text);
      news?.crossed(key, base);
    }
  }
}

/** Another window wrote these. What this window is writing itself meets them when it is written. */
async function reread(keys: string[]) {
  for (const key of keys) {
    if (!db || waiting.has(key) || writing?.has(key)) continue;
    const held = await stored(key).catch(() => null);
    if (!held || waiting.has(key) || writing?.has(key) || held.mark === onDisk.get(key)?.mark) continue;
    onDisk.set(key, held);
    if (held.text === null) texts.delete(key); else texts.set(key, held.text);
    news?.changed(key);
  }
}

function stored(key: string): Promise<Held> {
  return new Promise((resolve, reject) => {
    const tx = db!.transaction(["texts", "marks"]);
    const text = tx.objectStore("texts").get(key), mark = tx.objectStore("marks").get(key);
    tx.oncomplete = () => resolve({ text: text.result ?? null, mark: mark.result ?? null });
    tx.onabort = () => reject(tx.error);
  });
}

/** The chats of two texts; of one that is in both, the one written to last. */
function both(a: string, b: string | undefined): string {
  if (b === undefined) return a;
  type Chats = { conversations: { id: string; updated?: number }[]; currentId?: string | null };
  const read = (text: string): Chats | null => { try { const saved = JSON.parse(text); return Array.isArray(saved?.conversations) ? saved : null; } catch { return null; } };
  const one = read(a), two = read(b);
  if (!one || !two) return two ? b : a;
  const all = new Map(two.conversations.map((chat) => [chat.id, chat]));
  for (const chat of one.conversations) if ((chat.updated ?? 0) > (all.get(chat.id)?.updated ?? -1)) all.set(chat.id, chat);
  return JSON.stringify({ ...two, conversations: [...all.values()].sort((x, y) => (y.updated ?? 0) - (x.updated ?? 0)) });
}

/** Chats from before, in localStorage: they leave it only after they are on the disk. */
async function moveIn(base: IDBDatabase) {
  const storage = globalThis.localStorage;
  const old = new Map<string, string>();
  for (let index = 0; index < (storage?.length ?? 0); index++) {
    const key = storage.key(index)!;
    if (ours(key)) old.set(key, storage.getItem(key) ?? "");
  }
  if (!old.size) return;
  await new Promise<void>((resolve, reject) => {
    const tx = base.transaction(["texts", "marks"], "readwrite");
    const store = tx.objectStore("texts"), marks = tx.objectStore("marks");
    for (const [key, text] of old) {
      const there = store.get(key);
      there.onsuccess = () => { store.put(both(text, there.result), key); marks.put(newMark(), key); };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
  // Another window may have written there since; then it stays for the next start.
  for (const [key, text] of old) if (storage.getItem(key) === text) storage.removeItem(key);
}

async function start() {
  const base = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CHATS_KEY, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore("texts"); request.result.createObjectStore("marks"); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(request.error);
  });
  await moveIn(base);
  await new Promise<void>((resolve, reject) => {
    const tx = base.transaction(["texts", "marks"]);
    const names = tx.objectStore("texts").getAllKeys(), all = tx.objectStore("texts").getAll();
    const markNames = tx.objectStore("marks").getAllKeys(), marks = tx.objectStore("marks").getAll();
    tx.oncomplete = () => {
      const mark = new Map(markNames.result.map((name, index) => [String(name), String(marks.result[index])]));
      names.result.forEach((name, index) => {
        const key = String(name), text = String(all.result[index]);
        texts.set(key, text);
        onDisk.set(key, { text, mark: mark.get(key) ?? null });
      });
      resolve();
    };
    tx.onabort = () => reject(tx.error);
  });
  db = base;
  // A newer version of the app in another window, or cleared site data: this window lets go.
  base.onversionchange = () => base.close();
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHATS_KEY);
    channel.onmessage = ({ data }) => { if (Array.isArray(data)) void reread(data.filter((key) => typeof key === "string" && ours(key))); };
  }
}

/** Called once by a page of the app that may keep things on the device. Without IndexedDB, localStorage goes on. */
export function openChatDisk(): Promise<void> {
  return opening ??= start().catch(() => { texts.clear(); onDisk.clear(); opening = null; }).then(() => news?.ready());
}
