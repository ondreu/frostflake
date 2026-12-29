import { useCallback, useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { mailboxCommand, mailboxLine, needsCode, type MailboxHost, type MailboxView } from "./mailbox-view";
import { Copyable } from "./outside-network";

// Settings → Sync → Your own server: the same sync server that a notebook can
// sync through alone, here beside sync between devices, so that these need not
// be on at the same time. One step with the address and a code, its state in
// one line, and off again.

function Connect({ host, address: before, onDone, onCancel }: {
  host: MailboxHost; address: string; onDone: () => Promise<void>; onCancel: () => void;
}) {
  const [address, setAddress] = useState(before);
  const [code, setCode] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    try {
      await host.setMailbox(address, code);
      await onDone();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  };
  return (
    <form className="sync-setup" aria-label={t("sync.mailbox.use", "Also use my server")} onSubmit={(event) => void connect(event)}>
      <label>
        {t("sync.mailbox.address", "Server address")}
        <input value={address} required autoFocus inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={working}
          placeholder="https://sync.example.com" onChange={(event) => { setAddress(event.target.value); setMessage(""); }} />
      </label>
      <label>
        {t("sync.mailbox.code", "Code from the server")}
        <input value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={working}
          placeholder="XXXX-XXXX-XXXX-XXXX" onChange={(event) => { setCode(event.target.value); setMessage(""); }} />
        <span className="instruction">{t("sync.mailbox.codeHint", "Only your first device needs a code. On the others, enter the same address and leave this empty.")}</span>
      </label>
      <div>
        <p className="instruction">{t("sync.mailbox.command", "This prints a code on your server. It works once, for an hour:")}</p>
        <Copyable label={t("sync.mailbox.commandLabel", "Command for a code")} text={mailboxCommand} />
      </div>
      {working && <p role="status">{t("sync.mailbox.testing", "Connecting to your server…")}</p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working}>{t("sync.mailbox.connect", "Connect")}</button>
        <button type="button" className="ghost" disabled={working} onClick={onCancel}>{t("sync.relay.cancel", "Cancel")}</button>
      </div>
    </form>
  );
}

/** `refresh` changes whenever the device map does, so the state follows it. */
export function OwnServer({ host, refresh }: { host: MailboxHost; refresh: unknown }) {
  const [view, setView] = useState<MailboxView | null | undefined>(undefined);
  const [connecting, setConnecting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(() => host.mailbox().then(setView, (error) => setMessage(errorMessage(error))), [host]);
  useEffect(() => { void load(); }, [load, refresh]);
  const off = () => {
    setMessage("");
    setLeaving(true);
    void host.leaveMailbox().then(load, (error) => setMessage(errorMessage(error))).finally(() => setLeaving(false));
  };
  if (view === undefined) return message ? <p role="alert">{message}</p> : null;
  const line = view && mailboxLine(view, Date.now() / 1000);
  return (
    <div className="outside-network own-server">
      {!view && <p className="instruction">{t("sync.mailbox.explain", "With your own sync server, your devices also sync when they are never on at the same time. The server keeps each change, encrypted, until all of them have it. It cannot read your notes or their names, but it sees your devices' internet addresses, when they sync and how much.")}</p>}
      {connecting
        ? <Connect host={host} address={view?.address ?? ""} onCancel={() => setConnecting(false)} onDone={async () => { await load(); setConnecting(false); }} />
        : line && view ? <div className="relay-state" data-tone={line.tone}>
            <p role="status">{line.text}</p>
            <div className="sync-setup-actions">
              {needsCode(view) && <button type="button" onClick={() => setConnecting(true)}>{t("sync.mailbox.again", "Connect again")}</button>}
              <button type="button" className="ghost" disabled={leaving} onClick={off}>{t("sync.mailbox.off", "Turn off")}</button>
            </div>
          </div>
        : <div className="sync-setup-actions"><button type="button" onClick={() => setConnecting(true)}>{t("sync.mailbox.use", "Also use my server")}</button></div>}
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
