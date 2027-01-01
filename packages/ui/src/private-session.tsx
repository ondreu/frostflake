import { useEffect, useRef, useState, type ReactNode } from "react";
import { shortTime } from "./private-copy.ts";
import { Icon } from "./icons";
import { t } from "./i18n";
import { joinFailure, preparingText, timeLeft, type JoinProblem, type RelayStanding } from "./pairing-copy";
import { QrCode, groupedFingerprint, type Qr } from "./pairing";
import { useSettings } from "./settings";
import { WelcomeScene, WelcomeSnow } from "./welcome-art";
import hexafold from "../../../assets/brand/frostflake.svg?raw";
import "./welcome.css";
import "./private-session.css";

// A private session on somebody else's computer: the page with the code, the
// bar above the notes, and the end. The other device's side of it (allow, for
// how long, end now) is in pairing.tsx and device-map.tsx.

/** The start and the end stand on the page of the welcome screen. */
export function PrivatePage({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  return (
    <main className="welcome quiet-welcome private-page" data-snow={settings.welcomeSnow}>
      <WelcomeScene />
      <WelcomeSnow />
      <header className="welcome-head">
        <span className="welcome-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hexafold }} />
        <h1>{t("app.name", "Frostflake")}</h1>
      </header>
      <div className="welcome-page"><div className="welcome-card">{children}</div></div>
    </main>
  );
}

export function Back({ onBack }: { onBack: () => void }) {
  return <button type="button" className="ghost welcome-back" onClick={onBack}><Icon name="chevron" />{t("common.back", "Back")}</button>;
}

export type PrivateStart =
  | { state: "preparing"; relays: RelayStanding[] }
  | { state: "waiting"; code: string; qr: Qr | null; expires_at: number; wrong: number; relays: RelayStanding[] }
  | { state: "confirm"; device: string; notebook: string; fingerprint: string }
  | { state: "opening"; notebook: string; alone: boolean }
  | { state: "failed"; problem: Exclude<JoinProblem["problem"], "not_found" | "wrong_code"> };

/** Why a link lets nobody in, beside what a private session says. */
export type LinkProblem = "locked" | "unanswered" | "broken";
export type LinkStart =
  | { state: "looking"; alone: boolean; relay: RelayStanding["state"] }
  | { state: "password"; wrong: boolean }
  | { state: "asking"; fingerprint: string }
  | { state: "failed"; problem: string };

/** Getting in with a link somebody sent. */
export function LinkStartView({ status, onPassword, onAgain, onBack }: {
  status: LinkStart; onPassword: (password: string) => void; /** The same link once more. */ onAgain: () => void; onBack: () => void;
}) {
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  useEffect(() => { setSent(false); }, [status]);
  const title = t("link.title", "Shared with you");
  const honest = <p className="instruction">{t("link.honest", "The notes come straight from the owner's devices, encrypted on the whole way. Nothing is kept in this browser.")}</p>;
  if (status.state === "asking") return (
    <section className="private-start" aria-labelledby="private-title">
      <div role="status"><h2 id="private-title">{t("link.asking", "The owner is asked to let you in")}</h2></div>
      <p className="pair-same">
        <span>{t("link.askingHint", "Tell them this number if they ask for it. They see the same one:")}</span>
        <span className="device-fingerprint">{groupedFingerprint(status.fingerprint)}</span>
      </p>
      <button type="button" className="secondary" onClick={onBack}>{t("common.cancel", "Cancel")}</button>
    </section>
  );
  if (status.state === "password") return (
    <section className="private-start" aria-labelledby="private-title">
      <h2 id="private-title">{t("link.password", "This link needs a password")}</h2>
      <form className="server-form" onSubmit={(event) => { event.preventDefault(); setSent(true); onPassword(password); setPassword(""); }}>
        <label>{t("link.passwordLabel", "Password")}
          <input type="password" autoFocus required autoComplete="off" value={password} disabled={sent} onChange={(event) => setPassword(event.currentTarget.value)} /></label>
        {status.wrong && !sent && <p role="alert">{t("link.passwordWrong", "That is not the password. After 20 wrong tries the link lets nobody in.")}</p>}
        <button type="submit" className="primary" disabled={sent || !password}>{sent ? t("link.checking", "Checking…") : t("link.open", "Open")}</button>
      </form>
      {honest}
    </section>
  );
  if (status.state === "failed") {
    const text = status.problem === "locked" ? t("link.failed.locked", "Too many wrong passwords were tried, so this link lets nobody new in. Ask the owner for another one.")
      : status.problem === "declined" ? t("link.failed.declined", "The owner did not let you in.")
      : status.problem === "unanswered" ? t("link.failed.unanswered", "The owner did not answer. Tell them that you are waiting, then try again.")
      : status.problem === "broken" ? t("link.failed.broken", "This link is not whole. Copy all of it, or ask for it again.")
      : t("link.failed.left", "The connection broke off. Try again.");
    return (
      <section className="private-start" aria-labelledby="private-title">
        <h2 id="private-title">{title}</h2>
        <div className="pair-failure" role="alert"><p><Icon name="alert" />{text}</p></div>
        {status.problem !== "broken" && status.problem !== "locked" && <button type="button" className="primary" onClick={onAgain}>{t("common.tryAgain", "Try again")}</button>}
      </section>
    );
  }
  const offline = status.relay !== "connected" && status.relay !== "connecting";
  return (
    <section className="private-start" aria-labelledby="private-title">
      <div role="status">
        <h2 id="private-title">{offline ? t("link.offline", "No connection") : status.alone ? t("link.away", "The owner is not available now") : t("link.looking", "Looking for the owner…")}</h2>
        <p className="private-lead">{offline ? t("link.offlineHint", "This computer does not reach the relay. This page goes on trying.")
          : status.alone ? t("link.awayHint", "None of their devices is on. Leave this page open: it tries again every few seconds.") : t("link.lookingHint", "The notes are on the devices of the person who sent you this link.")}</p>
      </div>
      {honest}
    </section>
  );
}

/** Getting in: a code for the device that has the notes, and its answer. */
export function PrivateStartView({ status, link, onBack, onAgain, onServer }: {
  status: PrivateStart; /** The devices are somebody else's. */ link?: boolean; onBack: () => void;
  /** A new code. */
  onAgain: () => void;
  /** To the session of a notebook that syncs through the user's own server. */
  onServer: () => void;
}) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const title = t("private.title", "Private session");
  if (status.state === "confirm") return (
    <section className="private-start" aria-labelledby="private-title">
      <div role="status"><h2 id="private-title">{t("private.confirm", "Now allow it on {device}", { device: status.device })}</h2></div>
      <p className="pair-same">
        <span>{t("private.confirmHint", "{device} asks for how long. Both screens must show the same number:", { device: status.device })}</span>
        <span className="device-fingerprint">{groupedFingerprint(status.fingerprint)}</span>
      </p>
      <button type="button" className="secondary" onClick={onBack}>{t("common.cancel", "Cancel")}</button>
    </section>
  );
  if (status.state === "opening") return (
    <section className="private-start" aria-labelledby="private-title">
      <div role="status"><h2 id="private-title">{t("private.opening", "Opening {notebook}…", { notebook: status.notebook })}</h2></div>
      <p className="instruction">{status.alone ? link ? t("link.openingAlone", "The owner cannot be reached right now. This page goes on trying.") : t("private.openingAlone", "None of your devices answers. Keep Frostflake open on the one that allowed this session.")
        : t("private.openingHint", "The list of your notes comes first. Each note comes when it is needed.")}</p>
      <button type="button" className="secondary" onClick={onBack}>{t("common.cancel", "Cancel")}</button>
    </section>
  );
  if (status.state === "failed") {
    const failure = status.problem === "expired" ? { title: t("private.failed.expired", "This code has expired."), steps: [] }
      : status.problem === "too_many_wrong" ? { title: t("pair.failed.tooMany", "Too many wrong codes were tried, so this one does not work any more."), steps: [] }
      : joinFailure({ problem: status.problem }, t);
    return (
      <section className="private-start" aria-labelledby="private-title">
        <Back onBack={onBack} />
        <h2 id="private-title">{title}</h2>
        <div className="pair-failure" role="alert">
          <p><Icon name="alert" />{failure.title}</p>
          {failure.steps.length > 0 && <ul>{failure.steps.map((step) => <li key={step}>{step}</li>)}</ul>}
        </div>
        <button type="button" className="primary" onClick={onAgain}>{t("pair.newCode", "New code")}</button>
      </section>
    );
  }
  return (
    <section className="private-start" aria-labelledby="private-title">
      <Back onBack={onBack} />
      <h2 id="private-title">{title}</h2>
      <p className="private-lead">{t("private.lead", "Work with your notes on a computer that is not yours: they stay in this tab, and are gone when you close it.")}</p>
      {status.state === "waiting" ? <>
        <ol className="pair-guide">
          <li>{t("private.step.open", "On the phone or computer that has your notes, open Frostflake, then Settings → Sync → Mesh sync.")}</li>
          <li>{t("private.step.scan", "Choose Private session there, and scan this or type the code.")}</li>
        </ol>
        <div className="pair-code">
          {status.qr && <QrCode qr={status.qr} />}
          <div>
            <p className="pairing-code" aria-label={t("pair.code", "Pairing code")}>{status.code}</p>
            <p className="instruction">{timeLeft(status.expires_at, now, t)}</p>
            <p className="instruction">{t("private.reach", "The two meet through the Frostflake relay, which cannot read your notes.")}</p>
          </div>
        </div>
        {status.wrong > 0 && <p className="instruction" role="status">
          {status.wrong === 1 ? t("pair.wrongOne", "A wrong code was typed once. After five, this code stops working.")
            : t("pair.wrongMany", "A wrong code was typed {count} times. After five, this code stops working.", { count: status.wrong })}</p>}
      </> : <p className="instruction pair-waiting" role="status">{preparingText(status.relays, t)}</p>}
      <p className="instruction">{t("private.honest", "It keeps nothing in this browser. It cannot help against a computer that is spied on, or against someone who looks at the screen.")}</p>
      <p className="private-server">{t("private.server", "Do your notes sync through your own server?")}{" "}
        <button type="button" className="link" onClick={onServer}>{t("private.serverGo", "Open a session with the server")}</button></p>
    </section>
  );
}

export type PrivateBarState = {
  notebook: string; until: number; readOnly: boolean; device: string | null; alone: boolean; offline: boolean;
  save: "saved" | "saving" | "not_saved"; pending: number; leftOut: number;
  /** Through a link: the devices are somebody else's. */
  link?: boolean;
};

/** Above the notes the whole time: what this is, whether it is saved, how long it lasts, and the way out. */
export function PrivateBar({ state, notice, onNoticeClose, onSave, onEnd, onCopy }: {
  state: PrivateBarState; /** `copy`: what was written is in no other place. */ notice: { text: string; copy: boolean } | null; onNoticeClose: () => void;
  /** Has the editors hand over what is typed; false when one could not. */
  onSave: () => Promise<boolean>;
  onEnd: () => void; onCopy: () => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const [asking, setAsking] = useState<"" | "saved" | "stuck">("");
  const ask = async () => setAsking(await onSave() ? "saved" : "stuck");
  const left = Math.max(0, Math.round((state.until - now) / 1000));
  const lost = !state.device && state.alone;
  const save = state.readOnly ? t("private.readOnly", "Read only")
    : state.pending ? state.save === "saving" && !lost ? t("private.saving", "Saving…") : t("private.unsent", "Not saved")
    : state.link ? t("link.saved", "Saved with the owner") : t("private.saved", "Saved on your devices");
  const tone = lost || state.save === "not_saved" ? "trouble" : state.pending ? "busy" : "ok";
  const name = state.link ? t("link.title", "Shared with you") : t("private.title", "Private session");
  const words = lost ? state.offline ? t("private.offline", "No connection to the internet. What you change stays in this tab until it is back.")
      : state.link ? t("link.alone", "The owner cannot be reached right now. What you change stays in this tab until they are back.")
      : t("private.alone", "None of your devices can be reached. Open Frostflake on one of them, and keep it on the screen of a phone. What you change stays in this tab until then.")
    : left <= 5 * 60 ? t("private.last5", "This session ends in a few minutes. What is not saved by then cannot be sent any more.")
    : left <= 15 * 60 ? state.link ? t("link.last15", "This session ends in {minutes} minutes. If the link still works then, open it again.", { minutes: Math.ceil(left / 60) }) : t("private.last15", "This session ends in {minutes} minutes. To go on after that, start a new one.", { minutes: Math.ceil(left / 60) })
    : null;
  return (
    <>
      <header className="private-bar" aria-label={name} data-tone={tone}>
        <span className="private-bar-name"><Icon name="shield" /><b>{name}</b></span>
        <span className="private-bar-save" role="status" data-save={state.pending ? state.save : "saved"}>{save}</span>
        <span className="private-bar-left" title={t("private.untilTitle", "Ends at {time}", { time: new Date(state.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })}>
          {t("private.left", "{time} left", { time: shortTime(left, t) })}</span>
        <button type="button" className="secondary" onClick={() => void ask()}>{t("private.end", "End session")}</button>
      </header>
      {(words || notice || state.leftOut > 0) && <div className="private-words">
        {words && <p role={lost || left <= 300 ? "alert" : "status"}><Icon name={lost ? "alert" : "clock"} /><span>{words}</span></p>}
        {notice && <p role="status"><Icon name="alert" /><span>{notice.text}</span>{notice.copy && <CopyChanges onCopy={onCopy} />}<button type="button" className="ghost" onClick={onNoticeClose}>{t("common.close", "Close")}</button></p>}
      </div>}
      {asking && <EndQuestion link={state.link} pending={state.pending} stuck={asking === "stuck"} onCopy={onCopy} onEnd={onEnd} onClose={() => setAsking("")} />}
    </>
  );
}

export function CopyChanges({ onCopy }: { onCopy: () => Promise<void> }) {
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  return <>
    <button type="button" className="secondary" onClick={() => void onCopy().then(() => setCopied("yes"), () => setCopied("no"))}>{t("private.copy", "Copy the changes")}</button>
    {copied && <span role="status">{copied === "yes" ? t("private.copied", "Copied. They are on this computer's clipboard now, outside the session.") : t("private.copyFailed", "The browser did not allow copying.")}</span>}
  </>;
}

function EndQuestion({ link, pending, stuck, onCopy, onEnd, onClose }: { link?: boolean; pending: number; /** Something typed could not be taken over. */ stuck: boolean; onCopy: () => Promise<void>; onEnd: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ending, setEnding] = useState(false);
  const lose = pending > 0 || stuck;
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="vault-permission private-question" aria-labelledby="private-question" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h3 id="private-question">{lose ? t("private.endLose", "End the session and lose what is not saved?") : t("private.endAsk", "End this session?")}</h3>
      <p>{stuck ? t("private.endStuck", "Something you wrote in the open note is not saved. Choose Keep working and look at the note.") : pending ? pending === 1 ? link ? t("link.endOne", "The change to 1 file has not reached the owner.") : t("private.endOne", "The change to 1 file has not reached any of your devices yet.")
          : link ? t("link.endMany", "The changes to {count} files have not reached the owner.", { count: pending }) : t("private.endMany", "The changes to {count} files have not reached any of your devices yet.", { count: pending })
        : link ? t("link.endHint", "Everything you changed is with the owner. The notes are removed from this tab.") : t("private.endHint", "Everything you changed is on your devices. Your notes are removed from this tab, and your devices let this browser in no more.")}</p>
      <div className="vault-settings-actions">
        {pending > 0 && <CopyChanges onCopy={onCopy} />}
        <button type="button" className="ghost" disabled={ending} onClick={onClose}>{t("private.keep", "Keep working")}</button>
        <button type="button" className={lose ? "danger" : "primary"} autoFocus={!lose} disabled={ending} onClick={() => { setEnding(true); onEnd(); }}>
          {lose ? t("private.endAnyway", "End and lose them") : t("private.end", "End session")}</button>
      </div>
    </dialog>
  );
}

/** The end, whoever made it. Unsent changes wait for the person's word. */
export function PrivateOver({ link, why, here, pending, onCopy, onDiscard, onAgain, onBack }: {
  link?: boolean; why: "ended" | "expired" | "unknown" | "crashed"; /** Ended with the button in this tab. */ here: boolean; pending: string[];
  onCopy: () => Promise<void>; onDiscard: () => void; onAgain: () => void; onBack: () => void;
}) {
  const reason = here ? null : link && why !== "crashed" ? why === "ended" ? t("link.over.ended", "The owner has ended this link.")
    : why === "expired" ? t("link.over.expired", "Its time is up.") : t("link.over.unknown", "The owner's devices do not know this link, or let it in no more.")
    : why === "ended" ? t("private.over.ended", "It was ended on one of your devices.")
    : why === "expired" ? t("private.over.expired", "Its time is up.")
    : why === "unknown" ? t("private.over.unknown", "Your devices let this session in no more.")
    : t("private.over.crashed", "Something went wrong in this tab.");
  return (
    <section className="private-start" aria-labelledby="private-title">
      <div role="status"><h2 id="private-title">{link && !here ? t("link.over", "This link does not open the notes any more") : t("private.over", "The session has ended")}</h2></div>
      {reason && <p className="private-lead">{reason}</p>}
      {pending.length > 0 ? <>
        <div className="pair-failure" role="alert">
          <p><Icon name="alert" />{link ? t("link.over.unsent", "Some changes did not reach the owner. They are only in this tab, and go when you close it.") : t("private.over.unsent", "Some changes did not reach your devices. They are only in this tab, and go when you close it.")}</p>
          <ul>{pending.map((path) => <li key={path}>{path}</li>)}</ul>
        </div>
        <div className="sync-setup-actions">
          <CopyChanges onCopy={onCopy} />
          <button type="button" className="danger" onClick={onDiscard}>{t("private.over.discard", "Remove them")}</button>
        </div>
      </> : <>
        <p className="private-lead">{link ? t("link.over.clean", "Nothing of the notes is in this browser. You can close this tab.") : t("private.over.clean", "Nothing of your notes is in this browser. You can close this tab.")}</p>
        <div className="sync-setup-actions">
          {(!link || here || why !== "ended") && <button type="button" className="secondary" onClick={onAgain}>{link ? t("link.again", "Open the link again") : t("private.again", "New private session")}</button>}
          <button type="button" className="ghost" onClick={onBack}>{t("private.home", "To the start page")}</button>
        </div>
      </>}
    </section>
  );
}

/** Another tab, or a browser that cannot do it. */
export function PrivateProblem({ link, text, onBack }: { link?: boolean; text: string; onBack: () => void }) {
  return (
    <section className="private-start" aria-labelledby="private-title">
      <Back onBack={onBack} />
      <h2 id="private-title">{link ? t("link.title", "Shared with you") : t("private.title", "Private session")}</h2>
      <div className="pair-failure" role="alert"><p><Icon name="alert" />{text}</p></div>
    </section>
  );
}

