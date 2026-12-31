// What a session through the user's own server shows around the notes: its
// start, the wait, the bar above the notes, and its end. It looks and speaks as
// the app's other private session does (private-session.tsx in the shared UI).

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "../../../packages/ui/src/icons.tsx";
import { t } from "../../../packages/ui/src/i18n.ts";
import { shortTime } from "../../../packages/ui/src/private-copy.ts";
import { Back, CopyChanges } from "../../../packages/ui/src/private-session.tsx";
import { COPY, type ServerState } from "./server-rules.ts";

const Problem = ({ text }: { text: string }) =>
  <div className="pair-failure" role="alert" data-testid="server-problem"><p><Icon name="alert" />{text}</p></div>;

/** A link and a code from another device. `kept` holds the link for another try; the code works once. */
function LinkAndCode({ action, busy, problem, kept, onGo, onCancel }: {
  action: string; busy: boolean; problem: string | null; kept?: { link: string }; onGo: (link: string, code: string) => void; onCancel?: () => void;
}) {
  const [link, setLink] = useState(kept?.link ?? "");
  const [code, setCode] = useState("");
  return (
    <form className="sync-form server-form" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      if (kept) kept.link = link;
      onGo(link.trim(), code.replace(/\s/g, ""));
    }}>
      <label>{t("server.link", "Link")}
        <input name="address" value={link} onChange={(event) => setLink(event.target.value)} disabled={busy} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" /></label>
      <label>{t("server.code", "6-digit code")}
        <input name="code" className="server-code" value={code} onChange={(event) => setCode(event.target.value)} disabled={busy} autoComplete="off" inputMode="numeric" maxLength={7} /></label>
      {busy ? <p className="instruction pair-waiting" role="status" data-testid="server-extending">{COPY.waiting} {COPY.waitingHint}</p> : problem && <Problem text={problem} />}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={busy || !link.trim() || !code.trim()}>{action}</button>
        {onCancel && <button type="button" className="ghost" disabled={busy} onClick={onCancel}>{t("common.cancel", "Cancel")}</button>}
      </div>
    </form>
  );
}

/** Getting in: the link and the code, and what went wrong the last time. */
export function ServerStart({ problem, kept, onStart, onBack }: {
  problem: string | null; kept: { link: string }; onStart: (link: string, code: string) => void;
  /** To the private session of the app itself, where this page belongs to it. */
  onBack: (() => void) | null;
}) {
  return (
    <section className="private-start" aria-labelledby="private-title" data-testid="server-login">
      {onBack && <Back onBack={onBack} />}
      <h2 id="private-title">{COPY.title}</h2>
      <p className="private-lead">{COPY.lead}</p>
      <ol className="pair-guide"><li>{COPY.stepAllow}</li><li>{COPY.stepEnter}</li></ol>
      <LinkAndCode action={COPY.start} busy={false} problem={problem} kept={kept} onGo={onStart} />
      <p className="instruction">{COPY.honest}</p>
    </section>
  );
}

/** Between the code and the notes: the other device, the size, the files. */
export function ServerWait({ state, onCancel }: { state: Extract<ServerState, { kind: "pairing" | "estimating" | "bootstrapping" }>; onCancel: () => void }) {
  const opening = state.kind !== "pairing";
  const files = state.kind === "bootstrapping" ? state : null;
  return (
    <section className="private-start" aria-labelledby="private-title" data-testid={`server-${state.kind}`}>
      <div role="status"><h2 id="private-title">{opening ? t("server.opening", "Opening your notes…") : COPY.waiting}</h2></div>
      {!opening && <p className="private-lead">{COPY.waitingHint}</p>}
      {opening && <div className="server-progress">
        {/* Until the number of files is known it only says that something goes on. */}
        <progress aria-label={t("server.progress", "Files received")} {...(files?.expected ? { max: files.expected, value: Math.min(files.received, files.expected) } : {})} />
        <p className="instruction">{files?.error ? t("server.openingLost", "Your server cannot be reached. Trying again…")
          : files ? t("server.files", "{received} of {expected} files", { received: files.received.toLocaleString("en"), expected: files.expected.toLocaleString("en") }) : t("server.size", "Checking how much there is")}</p>
      </div>}
      <button type="button" className="secondary" onClick={onCancel}>{t("common.cancel", "Cancel")}</button>
    </section>
  );
}

export function ServerTooLarge({ onAgain }: { onAgain: () => void }) {
  return (
    <section className="private-start" aria-labelledby="private-title" data-testid="server-too-large">
      <div role="alert"><h2 id="private-title">{COPY.tooLargeTitle}</h2></div>
      <p className="private-lead">{COPY.tooLarge}</p>
      <p className="instruction">{COPY.clean}</p>
      <button type="button" className="secondary" onClick={onAgain}>{t("server.toStart", "Back to the start")}</button>
    </section>
  );
}

/** Another approval for the same notes. Says why it did not go through, or null. */
export type Extend = (link: string, code: string) => Promise<string | null>;

function StayLonger({ onExtend, onClose }: { onExtend: Extend; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="vault-permission private-question" aria-labelledby="server-longer" onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <h3 id="server-longer">{COPY.extend}</h3>
      <p>{COPY.extendBody}</p>
      <LinkAndCode action={COPY.extend} busy={busy} problem={problem} onCancel={onClose} onGo={(link, code) => {
        setBusy(true);
        setProblem(null);
        void onExtend(link, code).then((failed) => { if (failed === null) onClose(); else { setBusy(false); setProblem(failed); } });
      }} />
    </dialog>
  );
}

function EndQuestion({ pending, stuck, onCopy, onEnd, onClose }: { pending: number; stuck: boolean; onCopy: () => Promise<void>; onEnd: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ending, setEnding] = useState(false);
  const lose = pending > 0 || stuck;
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="vault-permission private-question" data-testid="server-logout-confirm" aria-labelledby="server-question" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h3 id="server-question">{lose ? t("private.endLose", "End the session and lose what is not saved?") : COPY.endAsk}</h3>
      <p>{stuck ? t("private.endStuck", "Something you wrote in the open note is not saved. Choose Keep working and look at the note.")
        : pending === 1 ? t("server.endOne", "The change to 1 file has not reached your server yet.")
          : pending ? t("server.endMany", "The changes to {count} files have not reached your server yet.", { count: pending }) : COPY.endHint}</p>
      <div className="vault-settings-actions">
        {pending > 0 && <CopyChanges onCopy={onCopy} />}
        <button type="button" className="ghost" disabled={ending} onClick={onClose}>{t("private.keep", "Keep working")}</button>
        <button type="button" className={lose ? "danger" : "primary"} autoFocus={!lose} disabled={ending} data-testid="server-end" onClick={() => { setEnding(true); onEnd(); }}>
          {lose ? t("private.endAnyway", "End and lose them") : t("private.end", "End session")}</button>
      </div>
    </dialog>
  );
}

/** Above the notes the whole time: what this is, whether it is saved, how long it lasts, and the way out. */
export function ServerBar({ state, pending, onSave, onRetry, onExtend, onCopy, onEnd }: {
  state: Extract<ServerState, { kind: "ready" }>; pending: number;
  /** Has the editors hand over what is typed; false when one could not. */
  onSave: () => Promise<boolean>;
  onRetry: () => void; onExtend: Extend; onCopy: () => Promise<void>; onEnd: () => void;
}) {
  const [asking, setAsking] = useState<"" | "saved" | "stuck">("");
  const [longer, setLonger] = useState(false);
  const lost = state.connection === "disconnected";
  const save = state.readOnly ? COPY.readOnly : state.save === "saved" ? COPY.saved : state.save === "saving" ? COPY.saving : COPY.notSaved;
  const tone = lost || state.save === "not_saved" ? "trouble" : state.save === "saving" ? "busy" : "ok";
  const ends = new Date(state.expiresAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <header className="private-bar" aria-label={COPY.title} data-tone={tone} data-testid="server-bar">
        <span className="private-bar-name"><Icon name="shield" /><b>{COPY.title}</b></span>
        <span className="private-bar-save" role="status" data-testid="server-save" data-state={state.save}>{save}</span>
        <span className="private-bar-note" data-testid="server-search" data-ready={String(state.searchReady)}>{state.searchReady ? "" : t("server.search", "Preparing search…")}</span>
        <span className="private-bar-left" data-testid="server-countdown" title={t("private.untilTitle", "Ends at {time}", { time: ends })}>{t("private.left", "{time} left", { time: shortTime(state.secondsLeft, t) })}</span>
        <button type="button" className="secondary" data-testid="server-logout" onClick={() => void onSave().then((taken) => setAsking(taken ? "saved" : "stuck"))}>{t("private.end", "End session")}</button>
      </header>
      {(lost || state.warning !== null) && <div className="private-words">
        {lost && <p role="alert" data-testid="server-disconnected"><Icon name="alert" /><span>{COPY.disconnected}</span>
          <button type="button" className="secondary" onClick={onRetry}>{t("server.retry", "Try again")}</button></p>}
        {state.warning !== null && <p role={state.warning === 5 ? "alert" : "status"} data-testid="server-warning" data-minutes={state.warning}><Icon name="clock" />
          <span>{state.warning === 5 ? COPY.warning5 : COPY.warning15}</span>
          <button type="button" className="secondary" onClick={() => setLonger(true)}>{COPY.extend}</button></p>}
      </div>}
      {asking && <EndQuestion pending={pending} stuck={asking === "stuck"} onCopy={onCopy} onEnd={onEnd} onClose={() => setAsking("")} />}
      {longer && <StayLonger onExtend={onExtend} onClose={() => setLonger(false)} />}
    </>
  );
}

/** The end, whoever made it. Unsent changes wait for the person's word. */
export function ServerOver({ why, pending, busy, onExtend, onCopy, onDiscard, onAgain, onHome }: {
  why: "expired" | "removed" | "ended"; pending: string[]; /** Another approval is on its way. */ busy: boolean;
  /** Where the held changes can still be sent. */
  onExtend: Extend | null;
  onCopy: () => Promise<void>; onDiscard: () => void; onAgain: () => void; onHome: (() => void) | null;
}) {
  const [again, setAgain] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <section className="private-start" aria-labelledby="private-title" data-testid={why === "ended" ? "server-logged-out" : "server-ended"}>
      <div role="status"><h2 id="private-title">{COPY.over}</h2></div>
      {why !== "ended" && <p className="private-lead">{why === "expired" ? COPY.expired : COPY.removed}</p>}
      {pending.length > 0 ? <>
        <div className="pair-failure" role="alert">
          <p><Icon name="alert" />{COPY.unsent}</p>
          <ul data-testid="server-pending">{pending.map((path) => <li key={path}>{path}</li>)}</ul>
        </div>
        {again && onExtend ? <>
          <p className="instruction">{COPY.stepAllow}</p>
          <LinkAndCode action={t("server.sendThem", "Start again and send them")} busy={busy} problem={problem} onCancel={() => { setAgain(false); setProblem(null); }}
            onGo={(link, code) => { setProblem(null); void onExtend(link, code).then(setProblem); }} />
        </> : <>
          {onExtend && <p className="instruction">{COPY.unsentReconnect}</p>}
          <div className="sync-setup-actions">
            {onExtend && <button type="button" className="primary" onClick={() => setAgain(true)}>{t("server.again", "Start again")}</button>}
            <CopyChanges onCopy={onCopy} />
            <button type="button" className="danger" onClick={onDiscard}>{t("private.over.discard", "Remove them")}</button>
          </div>
        </>}
      </> : <>
        <p className="private-lead">{COPY.clean}</p>
        <div className="sync-setup-actions">
          <button type="button" className="secondary" onClick={onAgain}>{t("private.again", "New private session")}</button>
          {onHome && <button type="button" className="ghost" onClick={onHome}>{t("private.home", "To the start page")}</button>}
        </div>
      </>}
    </section>
  );
}
