// The page of a private session (`?mode=private`, docs/private-session.md).
// entry.ts has put the storage guard in place before this loads: neither this
// page nor the shared UI can reach the browser's storage, where a notebook of
// this browser's owner may be.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { keepAiKeyInMemory } from "../../../packages/ui/src/ai-config.ts";
import { closeCopiesEndWithTab } from "../../../packages/ui/src/draft-store.ts";
import type { NoteHost } from "../../../packages/ui/src/host.ts";
import { handOver, typedNotTaken, watchTyping } from "../../../packages/ui/src/leave-safely.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { keepScreensInPage } from "../../../packages/ui/src/phone-history.ts";
import { LinkStartView, PrivateBar, PrivateOver, PrivatePage, PrivateProblem, PrivateStartView, type PrivateStart } from "../../../packages/ui/src/private-session.tsx";
import { SettingsProvider } from "../../../packages/ui/src/settings.tsx";
import { changeSettings } from "../../../packages/ui/src/settings-store.ts";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/phone.css";
import "../../../packages/ui/src/motion.css";
import "../../../packages/ui/src/movement.ts";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";
import { askBeforeClose } from "./ask-before-close.ts";
import { WELCOME_URL } from "./boot-choice.ts";
import { browserHost } from "./browser-host.ts";
import { loadCore } from "./core.ts";
import { GuestSession, type GuestView } from "./guest-session.ts";
import type { GuestNotice } from "./guest-store.ts";
import type { GuestRequest } from "./guest-types.ts";
import { openAgain, taken } from "./link-address.ts";

keepAiKeyInMemory();
closeCopiesEndWithTab();
watchTyping(document);
// The entries of a history outlive the page, and a phone's would name the open notes.
const screens = keepScreensInPage();
// A picture from the web would stay in the cache of this browser. The person can turn it on.
changeSettings({ loadRemote: false });

/** The link this tab was opened with, if it was one. */
const { link } = taken;
const params = new URLSearchParams(location.search);
const core = await loadCore();

/** What the other device calls this browser. */
function browserName(): string {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\/|FxiOS/.test(agent) ? "Firefox"
    : /Chrome\/|CriOS/.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : t("sync.browserName", "Browser");
  const system = /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Windows/.test(agent) ? "Windows"
    : /Mac OS X/.test(agent) ? "Mac" : /CrOS/.test(agent) ? "ChromeOS" : /Linux/.test(agent) ? "Linux" : null;
  return system ? t("private.browser", "{browser} on {system}", { browser, system }) : browser;
}

const able = "crypto" in globalThis && !!crypto.subtle && typeof Worker === "function" && typeof WebSocket === "function";
// `notes` (a test hook) can only lower how many bytes of notes are read ahead.
const session = able && link?.address !== "" ? new GuestSession(core, browserName(), () => takeOver(), Number(params.get("notes")) || undefined, link?.address) : null;
/** What is typed in any field, on its way to the devices. */
const takeOver = (): Promise<boolean> => handOver(() => session!.store.pending().join("\n"));
session?.start();

/** The page goes on its own way now: nobody is asked again. */
let leaving = false;
const go = (url: string) => { leaving = true; session?.leave(); screens.forget(); location.assign(url); };
const again = () => {
  if (!link) return go("?mode=private");
  leaving = true;
  session?.leave();
  screens.forget();
  openAgain(link.address, location, history);
};
const home = () => go(WELCOME_URL);

askBeforeClose(() => !leaving && !!session && (session.hasUnsent() || (session.current().state === "ready" && typedNotTaken())));
addEventListener("pagehide", () => { session?.leave(); screens.forget(); });
// A page out of the browser's back/forward cache has no session any more.
addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
addEventListener("online", () => session?.online());
document.addEventListener("visibilitychange", () => { if (!document.hidden) session?.online(); });

const copy = () => navigator.clipboard.writeText(session!.store.changesText()).then(() => session!.store.copied());

/** What makes, moves and deletes files, and what the app keeps beside the notes: not there for the guest of a shared note. */
const MAKES = ["moveNote", "deleteNote", "moveFolder", "deleteFolder", "deleteForever", "restoreFromTrash", "createNote", "createObject", "createObjectType",
  "createTypeTemplate", "createBaseFile", "createDrawing", "createCompanion", "importAttachment", "recordings", "importPaths", "importFolder", "pin", "unpin", "movePinned",
  "captureNote", "addTask", "hearthWrite", "hearthCardWrite", "hearthArtifactWrite", "previewTypeChange", "previewBulkChange"] as const satisfies readonly (keyof NoteHost)[];

function sessionHost(readOnly: boolean, textOnly: boolean): NoteHost {
  const { store } = session!;
  const host = browserHost(core, store, () => {}, {
    objectUrl: (path, type) => session!.objectUrl(path, type),
    releaseUrl: (url) => session!.releaseUrl(url),
  }, () => null, null, readOnly);
  return {
    ...host,
    ...(textOnly ? Object.fromEntries(MAKES.map((name) => [name, undefined])) : {}),
    capabilities: async () => ({ ...await host.capabilities(), write: !readOnly, batch: false, recover: false, textOnly }),
  };
}

function noticeText({ path, what, copy: beside }: GuestNotice): string {
  const name = path.replace(/\.md$/i, "");
  switch (what) {
    case "differs": return t("link.notice.differs", "{name} was changed by somebody else in the same place. You see their version; yours is not saved. Copy it if you need it.", { name });
    case "gone": return t("link.notice.gone", "{name} was renamed or deleted, or is not shared any more. What you wrote last is not saved. Copy it if you need it.", { name });
    case "copy": return t("private.notice.copy", "{name} was changed on another device at the same time. Your version is kept beside it, as {copy}.", { name, copy: beside!.replace(/\.md$/i, "") });
    case "kept": return t("private.notice.kept", "{name} was changed on another device meanwhile, so it was not deleted.", { name });
    case "not_moved": return t("private.notice.notMoved", "{name} was not moved: it changed on another device meanwhile, or something is there already.", { name });
  }
}

function Ready({ view }: { view: Extract<GuestView, { state: "ready" }> }) {
  const [notice, setNotice] = useState<{ text: string; copy: boolean } | null>(null);
  const opener = useRef<((path: string) => Promise<void>) | null>(null);
  const [changes, setChanges] = useState(0);
  const reread = useMemo(() => ({ now: () => {} }), []);
  useEffect(() => session!.onNotice((one) => setNotice({ text: noticeText(one), copy: one.what === "differs" || one.what === "gone" })), []);
  // A link to a note opens that note.
  useEffect(() => {
    const first = session!.store.first();
    if (first) void opener.current?.(first);
  }, []);
  useEffect(() => {
    // Many files can come at once; the lists are made anew once for all of them.
    let timer = 0;
    const stop = session!.store.onChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { setChanges((count) => count + 1); reread.now(); }, 150);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [reread]);
  const host = useMemo(() => sessionHost(view.readOnly, view.notes), [view.readOnly, view.notes]);
  const { leftOut } = view;
  const name = view.link ? t("link.title", "Shared with you") : t("private.title", "Private session");
  return (
    <Editor host={host} subtitle={view.notebook} syncedVault titleBarSaysSaved syncChanges={changes}
      titleBar={<PrivateBar state={view} notice={notice} onNoticeClose={() => setNotice(null)} onSave={takeOver} onEnd={() => void session!.end()} onCopy={copy} />}
      status={(context) => { reread.now = context.reread; opener.current = context.openPath; return null; }}
      settings={() => [{
        id: "vault", name, icon: "shield" as const,
        render: () => (
          <section className="vault-settings-view" aria-label={name}>
            <section className="vault-about">
              <h3>{view.notebook}</h3>
              <p className="instruction">{view.link ? t("link.about", "These notes are on the devices of the person who sent you the link. This tab holds what it needs in its memory, and nothing is kept in this browser.") : t("private.about", "The notes are on your devices. This tab holds what it needs in its memory, and nothing is kept in this browser.")}</p>
              <p className="instruction">{t("private.aboutLimits", "Files up to 64 MB can be opened here. The search, links and tags read notes up to 256 MB together.")}</p>
              {leftOut > 0 && <p className="instruction">{t("private.leftOut", "This notebook is larger than that: {count} notes are found by their name only, and notes cannot be moved here.", { count: leftOut })}</p>}
            </section>
          </section>
        ),
      }]} />
  );
}

function App({ session }: { session: GuestSession }) {
  const view = useSyncExternalStore(session.subscribe, session.current);
  const { state } = view;
  useEffect(() => { document.title = link ? t("link.pageTitle", "Shared with you – Frostflake") : t("private.pageTitle", "Private session – Frostflake"); }, []);
  if (state === "ready") return <SettingsProvider><Ready view={view} /></SettingsProvider>;
  return (
    <SettingsProvider><PrivatePage>
      {state === "over" ? <PrivateOver link={!!link} why={view.why} here={view.here} pending={view.pending} onCopy={copy} onDiscard={() => session.discard()} onAgain={again} onBack={home} />
                : view.state === "looking" || view.state === "password" || view.state === "asking" || (link && view.state === "failed")
          ? <LinkStartView status={view} onPassword={(text) => session.password(text)} onAgain={again} onBack={home} />
        : <PrivateStartView status={view as PrivateStart} link={!!link} onBack={home} onAgain={again} onServer={() => go("?mode=server&shared=1")} />}
    </PrivatePage></SettingsProvider>
  );
}

createRoot(document.getElementById("root")!).render(session ? <App session={session} />
  : <SettingsProvider><PrivatePage><PrivateProblem link={!!link} onBack={home}
    text={able ? t("link.reloaded", "Open the link once more: this tab was loaded again, and the link is kept nowhere.") : t("private.cannot", "This browser cannot open a private session. Use a current version of Firefox, Chrome, Edge or Safari.")} /></PrivatePage></SettingsProvider>);

// For the checks: the vault and how it stands. The code is on the screen; no key is here.
Object.assign(window, { frostflakePrivate: session && { view: session.current, store: session.store, end: () => session.end(), /** Asks the devices as a guest would who changed this page. */ ask: (request: GuestRequest) => session.ask(request) } });
