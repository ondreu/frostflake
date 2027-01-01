import { Suspense, lazy, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { groupedFingerprint } from "./pairing-copy.ts";
import { guestLine } from "./private-copy.ts";
import { linkLine, type MapLink } from "./share-copy.ts";
import type { ShareHost } from "./share-host.ts";
import type { ShareWhat } from "./share-dialog";
import "./share.css";

const ShareDialog = lazy(() => import("./share-dialog").then((module) => ({ default: module.ShareDialog })));

/** Settings → Sync: the links there are, who came through each, and the way to a new one. */
export function Links({ host, share, links, now, notebook, onEnd }: {
  host: NoteHost; share: ShareHost; links: MapLink[]; now: number; notebook: string;
  onEnd: (fingerprint: string) => Promise<void>;
}) {
  const [making, setMaking] = useState<ShareWhat | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const act = async (link: MapLink, run: () => Promise<string | null>) => {
    setBusy(link.fingerprint);
    setMessage(null);
    try { const text = await run(); setMessage(text ? { text, bad: false } : null); } catch (error) { setMessage({ text: errorMessage(error), bad: true }); } finally { setBusy(null); }
  };
  const copy = (link: MapLink) => act(link, async () => {
    const address = await share.address(link.fingerprint);
    if (!address) throw new Error(t("share.over", "This link has ended already."));
    try { await navigator.clipboard.writeText(address); } catch { throw new Error(t("common.copyFailed", "The clipboard could not be written.")); }
    return t("share.copied", "Copied.");
  });
  return (
    <section className="device-guests share-links" aria-label={t("share.links", "Links")}>
      <h4>{t("share.links", "Links")}</h4>
      {links.length === 0 ? <p className="instruction">{t("share.empty", "Let somebody read or edit in a browser, for a time: the whole notebook, or one note. They read from your devices; no server keeps a copy.")}</p>
        : <ul className="device-list">
          {links.map((link) => (
            <li key={link.fingerprint} data-link={link.fingerprint} data-active={link.guests.some((guest) => guest.here) || undefined}>
              <Icon name="link" />
              <div>
                <span className="device-name">{link.title}</span>
                <span className="device-contact">{linkLine(link, now, t)}</span>
                {link.locked && <span className="device-contact share-locked">{t("share.locked", "Too many wrong passwords: nobody new gets in here. End it and make a new one.")}</span>}
                {!link.mine && <span className="device-contact">{t("share.elsewhere", "Made on another of your devices: copy it there.")}</span>}
              </div>
              {link.mine && <button type="button" className="ghost" disabled={busy === link.fingerprint} aria-label={t("share.copyNamed", "Copy the link to {title}", { title: link.title })} onClick={() => void copy(link)}>{t("share.copy", "Copy link")}</button>}
              <button type="button" className="ghost" disabled={busy === link.fingerprint} aria-label={t("share.endNamed", "End the link to {title} now", { title: link.title })}
                onClick={() => void act(link, async () => { await onEnd(link.fingerprint); return null; })}>{t("private.endNow", "End now")}</button>
              <ul className="share-guests" aria-label={t("share.guests", "Who came through this link")}>
                {link.guests.length ? link.guests.map((guest) => <li key={guest.fingerprint}><b>{guest.name}</b> · {guestLine({ ...guest, read_only: false }, now, t)}</li>)
                  : <li>{t("share.nobody", "Nobody is connected.")}</li>}
              </ul>
            </li>
          ))}
        </ul>}
      {message && <p role={message.bad ? "alert" : "status"}>{message.text}</p>}
      <div className="sync-setup-actions">
        <button type="button" className="secondary" onClick={() => setMaking({ kind: "vault" })}>{t("share.vault.go", "Invite to this notebook…")}</button>
        <button type="button" className="secondary" onClick={() => setMaking({ kind: "note", path: null })}>{t("share.note.go", "Share a note…")}</button>
      </div>
      {/* Out of the settings, whose rules for forms are their own. */}
      {making && createPortal(<Suspense fallback={null}><ShareDialog host={host} share={share} what={making} notebook={notebook} onClose={() => setMaking(null)} /></Suspense>, document.body)}
    </section>
  );
}

const NOBODY: MapLink[] = [];

/** Somebody waits at a link: asked wherever the user is in the app, without taking the page from them. */
export function ShareAsks({ share }: { share: ShareHost }) {
  const links = useSyncExternalStore(share.subscribe, () => share.map()?.links ?? NOBODY);
  const [answered, setAnswered] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const waiting = links.flatMap((link) => link.asking.map((guest) => ({ link, guest }))).filter(({ guest }) => !answered.includes(guest.fingerprint));
  const answer = async (fingerprint: string, yes: boolean) => {
    setAnswered((known) => [...known, fingerprint]);
    setMessage("");
    try { if (!await share.answer(fingerprint, yes) && yes) setMessage(t("share.ask.gone", "They do not wait any more.")); } catch (error) {
      setAnswered((known) => known.filter((one) => one !== fingerprint));
      setMessage(errorMessage(error));
    }
  };
  if (!waiting.length && !message) return null;
  return createPortal(
    <div className="share-asks" role="region" aria-label={t("share.asks", "Somebody waits at a link")}>
      {message && <div className="share-ask"><p role="status">{message}</p><button type="button" className="ghost" onClick={() => setMessage("")}>{t("common.close", "Close")}</button></div>}
      {waiting.map(({ link, guest }) => (
        <section key={guest.fingerprint} className="share-ask" role="alert">
          <p><b>{t("share.ask", "{name} wants to open “{title}”", { name: guest.name, title: link.title })}</b></p>
          <p>{link.read_only ? t("share.ask.reads", "With this link they only read.") : t("share.ask.writes", "With this link they read and write.")} {t("share.ask.number", "Ask them which number they see. It must be this one:")}</p>
          <span className="device-fingerprint">{groupedFingerprint(guest.fingerprint)}</span>
          <div className="sync-setup-actions">
            <button type="button" className="primary" onClick={() => void answer(guest.fingerprint, true)}>{t("private.host.yes", "Allow")}</button>
            <button type="button" className="ghost" onClick={() => void answer(guest.fingerprint, false)}>{t("private.host.no", "Do not allow")}</button>
          </div>
        </section>
      ))}
    </div>, document.body);
}
