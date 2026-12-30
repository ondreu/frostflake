// Web server mode's page (`?mode=server`). The elements are bare and
// unstyled: the redesign provides the visuals (see "UI hooks" in
// docs/web-server-mode.md). The storage guard is already installed by
// entry.ts. `window.frostflakeServer` is a test hook and holds no secret.

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Editor } from "../../../packages/ui/src/editor.tsx";
import { AtRestSection, webAtRest } from "../../../packages/ui/src/at-rest.tsx";
import { keepAiKeyInMemory } from "../../../packages/ui/src/ai-config.ts";
import { closeCopiesEndWithTab } from "../../../packages/ui/src/draft-store.ts";
import type { NoteHost } from "../../../packages/ui/src/host.ts";
import { PrivatePage } from "../../../packages/ui/src/private-session.tsx";
import { SettingsProvider } from "../../../packages/ui/src/settings.tsx";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/phone.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";
import { askBeforeClose } from "./ask-before-close.ts";
import { browserHost } from "./browser-host.ts";
import { loadCore, type Core } from "./core.ts";
import { COPY, ServerSession, type ServerState } from "./server-session.ts";
import { storageProblem } from "./storage-guard.ts";
import { TIMING } from "./sync.ts";

// No-trace mode: the AI key stays in this tab's memory; IndexedDB is never tried.
keepAiKeyInMemory();
closeCopiesEndWithTab();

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
askBeforeClose(() => session.hasUnsent());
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

function Login({ problemText }: { problemText: string | null }) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  return (
    <form data-testid="server-login" onSubmit={(event) => {
      event.preventDefault();
      void session.start(address.trim(), code.trim());
    }}>
      <h1>{COPY.loginTitle}</h1>
      <p>{COPY.loginBody}</p>
      <label>Pairing link <input name="address" value={address} onChange={(event) => setAddress(event.target.value)}
        autoComplete="off" /></label>
      <p>{COPY.enterCode}</p>
      <label>Code <input name="code" value={code} onChange={(event) => setCode(event.target.value)}
        autoComplete="off" inputMode="numeric" /></label>
      <button type="submit">{COPY.loginAction}</button>
      {problemText && <p role="alert" data-testid="server-problem">{problemText}</p>}
      <p>{COPY.loginHelp}</p>
      {shared && <p><a href="?mode=private">Back to private session</a></p>}
    </form>
  );
}

function Ended({ title, pending }: { title: string; pending: string[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <section data-testid="server-ended" role="alertdialog">
      <p>{title}</p>
      {pending.length > 0 && (
        <>
          <ul data-testid="server-pending">{pending.map((path) => <li key={path}>{path}</li>)}</ul>
          <p>Copying the changes puts them on the clipboard, which leaves this browser.</p>
          <button onClick={async () => {
            await navigator.clipboard.writeText(await session.changesText());
            setCopied(true);
          }}>Copy changes</button>
          <button onClick={() => void session.discard()}>Discard and end</button>
          {copied && <p>Copied.</p>}
        </>
      )}
    </section>
  );
}

function Countdown({ secondsLeft }: { secondsLeft: number }) {
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = String(secondsLeft % 60).padStart(2, "0");
  return <span data-testid="server-countdown">{minutes}:{seconds}</span>;
}

function Ready({ state, host }: { state: Extract<ServerState, { kind: "ready" }>; host: NoteHost }) {
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const save = state.save === "saved" ? COPY.saved : state.save === "saving" ? COPY.saving : COPY.notSaved;
  return (
    <>
      <header data-testid="server-bar">
        <span data-testid="server-save" data-state={state.save}>{save}</span>{" "}
        <Countdown secondsLeft={state.secondsLeft} />{" "}
        {state.readOnly && <span>Read-only</span>}{" "}
        <span data-testid="server-search" data-ready={String(state.searchReady)}>
          {state.searchReady ? "Search ready" : "Building search index…"}
        </span>{" "}
        <button data-testid="server-logout" onClick={async () => {
          const result = await session.logout(false);
          if (!result.ended) setConfirming(result.pending);
        }}>End session</button>
      </header>
      {state.warning !== null && (
        <p role="status" data-testid="server-warning" data-minutes={state.warning}>
          {state.warning === 5 ? COPY.warning5 : COPY.warning15}
        </p>
      )}
      {state.connection === "disconnected" && (
        <div role="alertdialog" data-testid="server-disconnected">
          <p>{COPY.disconnected}</p>
          <button onClick={() => session.retryNow()}>Retry now</button>
        </div>
      )}
      {confirming && (
        <div role="alertdialog" data-testid="server-logout-confirm">
          <p>{confirming.length ? COPY.logoutPending : COPY.logoutTitle}</p>
          {!confirming.length && <p>{COPY.logoutBody}</p>}
          {confirming.length > 0 && (
            <button onClick={async () => navigator.clipboard.writeText(await session.changesText())}>Copy changes</button>
          )}
          <button onClick={() => void session.logout(true)}>
            {confirming.length ? "End and lose changes" : "End session"}
          </button>
          <button onClick={() => setConfirming(null)}>Keep working</button>
        </div>
      )}
      <Editor host={host} subtitle="Web session"
        settings={() => [{
          id: "vault", name: "Vault", icon: "folder" as const,
          render: () => (
            <section className="vault-settings-view" aria-label="Vault">
              <section className="vault-about">
                <h3>Web session</h3>
                <p className="instruction">Nothing is kept on this computer.</p>
              </section>
              <AtRestSection status={webAtRest()} vaultKey="server-session" />
            </section>
          ),
        }]} />
    </>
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
  const readOnly = state.kind === "ready" && state.readOnly;
  const host = useMemo(() => (state.kind === "ready" ? sessionHost(core, readOnly) : null),
    // One host for the whole session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.kind === "ready", readOnly]);
  useEffect(() => {
    document.title = state.kind === "ready" ? "Web session – Frostflake" : "Frostflake";
  }, [state.kind]);
  useEffect(() => {
    // The signed-out page carries Clear-Site-Data from the session origin.
    if (state.kind === "logged_out" && !shared) location.replace(new URL("signed-out.html", location.href).href);
  }, [state.kind]);
  // Beside the app, its pages look like the app's own private session.
  return shared && state.kind !== "ready"
    ? <PrivatePage><div className="private-start server-start">{page(state, host)}</div></PrivatePage> : page(state, host);
}

function page(state: ServerState, host: NoteHost | null) {
  switch (state.kind) {
    case "login": return <Login problemText={state.problem} />;
    case "pairing": return <p data-testid="server-pairing">{COPY.enterCode}</p>;
    case "extending": return <p data-testid="server-extending">{COPY.enterCode}</p>;
    case "estimating": return <p data-testid="server-estimating">Checking the vault size…</p>;
    case "too_large": return <p role="alert" data-testid="server-too-large">{COPY.tooLarge}</p>;
    case "bootstrapping":
      return <p data-testid="server-bootstrapping">Opening the vault: {state.received} of {state.expected} files…</p>;
    case "ready": return host ? <Ready state={state} host={host} /> : null;
    case "expired": return <Ended title={state.pending.length ? COPY.expiredPending : COPY.expired} pending={state.pending} />;
    case "removed": return <Ended title={COPY.removed} pending={state.pending} />;
    case "logged_out": return <p data-testid="server-logged-out">{COPY.loggedOut}</p>;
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
