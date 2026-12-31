// Web server mode's page (`?mode=server`): server-pages.tsx draws each state
// of the session. The storage guard is already installed by entry.ts. `window.frostflakeServer` is a test hook and holds no secret.

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { AtRestSection, webAtRest } from "../../../packages/ui/src/at-rest.tsx";
import { keepAiKeyInMemory } from "../../../packages/ui/src/ai-config.ts";
import { closeCopiesEndWithTab } from "../../../packages/ui/src/draft-store.ts";
import type { NoteHost } from "../../../packages/ui/src/host.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { handOver, typedNotTaken, watchTyping } from "../../../packages/ui/src/leave-safely.ts";
import { PrivatePage } from "../../../packages/ui/src/private-session.tsx";
import { SettingsProvider } from "../../../packages/ui/src/settings.tsx";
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
import { loadCore, type Core } from "./core.ts";
import { ServerBar, ServerOver, ServerStart, ServerTooLarge, ServerWait, type Extend } from "./server-pages.tsx";
import { COPY, ServerSession, type ServerState } from "./server-session.ts";
import { storageProblem } from "./storage-guard.ts";
import { TIMING } from "./sync.ts";

// No-trace mode: the AI key stays in this tab's memory; IndexedDB is never tried.
keepAiKeyInMemory();
closeCopiesEndWithTab();
watchTyping(document);

const params = new URLSearchParams(location.search);
// Test hooks that can only make things stricter or faster: a lower memory
// budget, and a shorter retry backoff for the connection-loss check.
// From the private session of the app itself, so on an address that is not only for sessions.
const shared = params.get("shared") === "1";
const budget = Number(params.get("budget")) || null;
const fast = params.get("fast") === "1";
const core = await loadCore();
const session = new ServerSession({
  core, budget,
  timing: fast ? { ...TIMING, intervalMs: 2000, minBackoffMs: 200, maxBackoffMs: 1000, pollSeconds: 2 } : TIMING,
});

/** What is typed in any field, on its way to the server. */
const takeOver = (): Promise<boolean> => handOver(() => session.pending().join("\n"));

/** One tab per browser holds a session (design section 4). */
async function holdTabLock(): Promise<boolean> {
  if (!("locks" in navigator)) return true;
  return new Promise((resolve) => {
    void navigator.locks.request("frostflake-server-mode", { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock ? new Promise<void>(() => {}) : undefined;
    });
  });
}

const problem = (await storageProblem(undefined, shared)) ?? ((await holdTabLock()) ? null : COPY.privateProblem);
if (problem) session.problem(problem);

// Leaving the page ends the session in this tab: a page restored from the
// back/forward cache must not show the vault again.
askBeforeClose(() => !leaving && (session.hasUnsent() || (session.state.kind === "ready" && typedNotTaken())));
addEventListener("pagehide", () => void session.wipe());
addEventListener("pageshow", (event) => {
  if (event.persisted) location.replace(location.href);
});
document.addEventListener("visibilitychange", () => {
  document.body.dataset.curtain = document.hidden ? "on" : "off";
});

function useSessionState(): ServerState {
  return useSyncExternalStore((listener) => session.subscribe(listener), () => session.state);
}

/** The page goes on its own way now: nobody is asked again. */
let leaving = false;
const go = (url: string) => { leaving = true; void session.wipe(); location.assign(url); };
const again = () => { leaving = true; void session.wipe(); location.reload(); };
/** The link typed last, for another try; the code works only once. */
const kept = { link: "" };
const copyChanges = async () => navigator.clipboard.writeText(await session.changesText());
const extend: Extend = async (link, code) => {
  const result = await session.extend(link, code);
  return result.ok ? null : result.problem;
};

function Ready({ state, host }: { state: Extract<ServerState, { kind: "ready" }>; host: NoteHost }) {
  return (
    <Editor host={host} subtitle={COPY.title} syncedVault titleBarSaysSaved
      titleBar={<ServerBar state={state} pending={session.pending().length} onSave={takeOver} onRetry={() => session.retryNow()}
        onExtend={extend} onCopy={copyChanges} onEnd={() => { leaving = true; void session.logout(true); }} />}
      settings={() => [{
        id: "vault", name: COPY.title, icon: "shield" as const,
        render: () => (
          <section className="vault-settings-view" aria-label={COPY.title}>
            <section className="vault-about">
              <h3>{COPY.title}</h3>
              <p className="instruction">{t("server.about", "The notes are on your server. This tab holds them in its memory, and nothing is kept in this browser.")}</p>
            </section>
            <AtRestSection status={webAtRest()} vaultKey="server-session" />
          </section>
        ),
      }]} />
  );
}

function sessionHost(coreModule: Core, readOnly: boolean): NoteHost {
  const host = browserHost(coreModule, session.store, () => {}, {
    objectUrl: (path, type) => session.objectUrl(path, type),
    releaseUrl: (url) => session.releaseUrl(url),
  });
  return {
    ...host,
    async capabilities() {
      return { write: !readOnly, batch: false, recover: false, search: true };
    },
    search: (query, criteria, cursor, recent) => session.search(query, criteria ?? null, cursor ?? null, recent),
    searchChoices: () => session.searchChoices(),
    async writeConfig(path, text) {
      if (readOnly) throw { kind: "failed", code: "read_only", message: "This session cannot change settings." };
      await host.writeConfig(path, text);
    },
  };
}

function App() {
  const state = useSessionState();
  // The notes stay open while another device allows a longer session.
  const open = useRef<Extract<ServerState, { kind: "ready" }> | null>(null);
  if (state.kind === "ready") open.current = state;
  else if (state.kind !== "extending") open.current = null;
  const ready = open.current;
  const readOnly = ready !== null && ready.readOnly;
  const host = useMemo(() => (ready ? sessionHost(core, readOnly) : null),
    // One host for the whole session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready !== null, readOnly]);
  useEffect(() => { document.title = t("private.pageTitle", "Private session – Frostflake"); }, []);
  useEffect(() => {
    // The signed-out page carries Clear-Site-Data from the session origin.
    if (state.kind === "logged_out" && !shared) location.replace(new URL("signed-out.html", location.href).href);
  }, [state.kind]);
  return ready && host ? <Ready state={ready} host={host} /> : <PrivatePage><Page state={state} /></PrivatePage>;
}

function Page({ state }: { state: ServerState }) {
  const over = (why: "expired" | "removed" | "ended", pending: string[], busy = false) =>
    <ServerOver why={why} pending={pending} busy={busy} onExtend={why === "expired" ? extend : null} onCopy={copyChanges} onDiscard={() => void session.discard()}
      onAgain={again} onHome={shared ? () => go(WELCOME_URL) : null} />;
  switch (state.kind) {
    case "login": return <ServerStart problem={state.problem} kept={kept} onBack={shared ? () => go("?mode=private") : null}
      // A session that ended before the notes came takes a new page to start again.
      onStart={(link, code) => void session.start(link, code).catch(again)} />;
    case "pairing": case "estimating": case "bootstrapping": return <ServerWait state={state} onCancel={again} />;
    case "too_large": return <ServerTooLarge onAgain={again} />;
    case "extending": return over("expired", state.pending, true);
    case "expired": case "removed": return over(state.kind, state.pending);
    case "logged_out": return over("ended", []);
    default: return null;
  }
}

createRoot(document.getElementById("root")!).render(
  // Server mode keeps remote content off until the user turns it on: each session starts fresh.
  <SettingsProvider defaults={{ loadRemote: false }}>
    <App />
  </SettingsProvider>,
);

// Test hook: the session's public facts and actions, never a key or token.
Object.assign(window, {
  frostflakeServer: {
    state: () => session.state,
    grant: () => (session.grant ? { device_id: session.grant.device_id, expires_at: session.grant.expires_at,
      read_only: session.grant.read_only } : null),
    start: (address: string, code: string) => session.start(address, code),
    extend: (address: string, code: string) => session.extend(address, code),
    logout: (force = false) => session.logout(force),
    discard: () => session.discard(),
    retryNow: () => session.retryNow(),
    pending: () => session.pending(),
    changesText: () => session.changesText(),
    search: (query: string, criteria?: Parameters<typeof session.search>[1]) => session.search(query, criteria ?? null),
    store: session.store,
    objectUrl: (path: string, type: string) => session.objectUrl(path, type),
  },
});
