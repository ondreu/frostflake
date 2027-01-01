import { useCallback, useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import {
  linkCommand, relayCaddySite, relayCompose, relayComposeBesideServer, relayDomain, relayLine, startCommand,
  PUBLIC_RELAY, USE_PUBLIC_RELAY,
  type RelayHost, type RelayView,
} from "./relay-setup";
import { SyncSteps } from "./sync-page";

// Settings → Sync → Outside your home network: off, the project's relay, or
// the user's own with the steps to set it up. A browser meets its devices
// only through a relay, so there it is not a question of off. Only apps that sync between devices without
// a server load this. Until the user chooses, none is marked, and the screen
// says what that means for adding a device.

const steps = [t("sync.relay.step.server", "Your server"), t("sync.relay.step.start", "Start the relay"), t("sync.relay.step.link", "Connect")];

/** Text to take to the server, with a button that copies it. */
export function Copyable({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState("");
  const copy = () => navigator.clipboard.writeText(text).then(
    () => setCopied(t("sync.relay.copied", "Copied")),
    () => setCopied(t("sync.relay.copyFailed", "Select the text and copy it")));
  return (
    <div className="relay-copy">
      <pre tabIndex={0} aria-label={label}>{text}</pre>
      <button type="button" aria-label={t("sync.relay.copyLabel", "Copy: {label}", { label })} onClick={() => void copy()}>{copied || t("sync.relay.copy", "Copy")}</button>
    </div>
  );
}

function RelayWizard({ host, start, onDone, onCancel }: {
  host: RelayHost; start: number; onDone: () => Promise<void>; onCancel: () => void;
}) {
  const [step, setStep] = useState(start);
  const [address, setAddress] = useState("");
  const [beside, setBeside] = useState(false);
  const [link, setLink] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const domain = relayDomain(address);
  const go = (to: number) => { setMessage(""); setStep(to); };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    try {
      await host.setRelay(link);
      await onDone();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  };

  if (step === 0) {
    return (
      <form className="sync-setup" aria-label={steps[0]} onSubmit={(event) => {
        event.preventDefault();
        if (domain) go(1);
        else setMessage(t("sync.relay.badDomain", "Enter a public name such as relay.example.com, without a path or port."));
      }}>
        <SyncSteps steps={steps} current={0} />
        <h3>{t("sync.relay.server.title", "What you need")}</h3>
        <ul>
          <li>{t("sync.relay.need.server", "A server or NAS that is always on, with Docker.")}</li>
          <li>{t("sync.relay.need.domain", "A domain name that points to it.")}</li>
          <li>{t("sync.relay.need.ports", "Ports 80 and 443 (TCP) open to it from the internet. You set this on your router; Frostflake changes nothing there.")}</li>
        </ul>
        <label>
          {t("sync.relay.domain", "Domain for the relay")}
          <input value={address} required autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="relay.example.com"
            onChange={(event) => { setAddress(event.target.value); setMessage(""); }} />
        </label>
        <label className="sync-setup-choice">
          <input type="checkbox" checked={beside} onChange={(event) => setBeside(event.target.checked)} />
          {t("sync.relay.beside", "The Frostflake sync server already runs there")}
        </label>
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="submit" className="primary">{t("sync.relay.continue", "Continue")}</button>
          <button type="button" onClick={() => go(2)}>{t("sync.relay.haveLink", "I already have a link")}</button>
          <button type="button" className="ghost" onClick={onCancel}>{t("sync.relay.cancel", "Cancel")}</button>
        </div>
      </form>
    );
  }
  if (step === 1 && domain) {
    return (
      <section className="sync-setup" aria-label={steps[1]}>
        <SyncSteps steps={steps} current={1} />
        <h3>{t("sync.relay.start.title", "On your server")}</h3>
        <ol>
          <li>{t("sync.relay.start.file", "Make a new folder, and in it a file named compose.yaml with this text:")}
            <Copyable label="compose.yaml" text={beside ? relayComposeBesideServer(domain) : relayCompose(domain)} /></li>
          {beside && <li>{t("sync.relay.start.caddy", "Add this at the end of the sync server's Caddyfile, then restart its Caddy with docker compose restart caddy:")}
            <Copyable label="Caddyfile" text={relayCaddySite(domain)} /></li>}
          <li>{t("sync.relay.start.run", "In the new folder, start the relay. The first start builds it, which can take ten minutes or more on a small server.")}
            <Copyable label={t("sync.relay.start.runLabel", "Start command")} text={startCommand} /></li>
          <li>{t("sync.relay.start.link", "Print the link for your devices. Keep it private: whoever has it can use your relay, though not read your notes.")}
            <Copyable label={t("sync.relay.start.linkLabel", "Link command")} text={linkCommand} /></li>
        </ol>
        <div className="sync-setup-actions">
          <button type="button" className="primary" onClick={() => go(2)}>{t("sync.relay.start.done", "I have the link")}</button>
          <button type="button" className="ghost" onClick={() => go(0)}>{t("sync.relay.back", "Back")}</button>
        </div>
      </section>
    );
  }
  return (
    <form className="sync-setup" aria-label={steps[2]} onSubmit={(event) => void connect(event)}>
      <SyncSteps steps={steps} current={2} />
      <label>
        {t("sync.relay.link", "Relay link")}
        <input type="password" value={link} required autoComplete="off" spellCheck={false} disabled={working}
          onChange={(event) => { setLink(event.target.value); setMessage(""); }} />
        <span className="instruction">{t("sync.relay.linkHint", "The line the relay printed, from https:// to the end. Paste the same link on each of your devices.")}</span>
      </label>
      {working && <p role="status">{t("sync.relay.testing", "Testing the relay…")}</p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working}>{t("sync.relay.connect", "Test and turn on")}</button>
        <button type="button" className="ghost" disabled={working} onClick={() => start === 2 ? onCancel() : go(domain ? 1 : 0)}>
          {start === 2 ? t("sync.relay.cancel", "Cancel") : t("sync.relay.back", "Back")}</button>
      </div>
    </form>
  );
}

/** `refresh` changes whenever the device map does, so the relay's state follows it. */
export function OutsideNetwork({ host, refresh, browser = false, server = false }: {
  host: RelayHost; refresh: unknown; browser?: boolean; /** The user's own server works beside it. */ server?: boolean;
}) {
  const [view, setView] = useState<RelayView | null | undefined>(undefined);
  const [wizard, setWizard] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => host.relay().then(setView, (error) => setMessage(errorMessage(error))), [host]);
  useEffect(() => { void load(); }, [load, refresh]);
  const [testing, setTesting] = useState(false);
  const shared = wizard === null && (testing || view?.host === PUBLIC_RELAY);
  const chosenOff = wizard === null && !shared && view?.state === "off";
  const own = !shared && !chosenOff && (wizard !== null || view !== null);
  const useShared = () => {
    setWizard(null);
    setMessage("");
    setTesting(true);
    void host.setRelay(USE_PUBLIC_RELAY).then(load, (error) => setMessage(errorMessage(error))).finally(() => setTesting(false));
  };
  const off = () => {
    setWizard(null);
    setMessage("");
    void host.setRelay(null).then(load, (error) => setMessage(errorMessage(error)));
  };
  const line = view && view.state !== "off" ? relayLine({ ...view, state: view.state }, browser, server) : null;
  return (
    <div className="outside-network">
      {browser && <p className="instruction">{t("sync.outside.browser", "This browser meets your other devices only through a relay, so both sides must use the same one. It passes on data it cannot read and keeps no copy.")}</p>}
      <div role="radiogroup" aria-label={browser ? t("sync.relayTitle", "Relay") : t("sync.outside", "Outside your home network")}>
        {!browser && <label className="sync-setup-choice">
          <input type="radio" name="outside-network" checked={chosenOff} disabled={testing} onChange={off} />
          <span>{t("sync.outside.off", "Off")}<small>{t("sync.outside.offHint", "Your devices sync only when they are on the same network. No relay is used, also not to add a device.")}</small></span>
        </label>}
        <label className="sync-setup-choice">
          <input type="radio" name="outside-network" checked={shared} disabled={testing} onChange={useShared} />
          <span>{t("sync.outside.shared", "Frostflake relay")}<small>{browser ? t("sync.outside.browserSharedHint", "Nothing to set up. It sees your devices' internet addresses and when they sync.") : t("sync.outside.sharedHint", "Your devices also sync from anywhere, with nothing to set up. Turn it on on each device. It passes on data it cannot read and keeps no copy, but it sees your devices' internet addresses and when they sync. Both devices must be on and syncing at the same time.")}</small></span>
        </label>
        <label className="sync-setup-choice">
          <input type="radio" name="outside-network" checked={own} disabled={testing} onChange={() => setWizard(browser ? 2 : 0)} />
          <span>{t("sync.outside.own", "Own relay")}<small>{browser ? t("sync.outside.browserOwnHint", "A small program on your own server. Paste its link here, the same as on your other devices.") : t("sync.outside.ownHint", "Your devices also sync from anywhere, through a small program on your own server. It passes on data it cannot read and keeps no copy. Both devices must be on and syncing at the same time.")}</small></span>
        </label>
      </div>
      {view === null && wizard === null && !testing && <p className="instruction">
        {t("sync.outside.unset", "Not chosen yet. Your devices sync on the same network. Adding a device also tries the Frostflake relay, and keeps it if the two devices meet only there.")}</p>}
      {message && <p role="alert">{message}</p>}
      {testing && <p role="status">{t("sync.relay.testing", "Testing the relay…")}</p>}
      {wizard !== null
        ? <RelayWizard host={host} start={wizard} onCancel={() => setWizard(null)} onDone={async () => { await load(); setWizard(null); }} />
        : line && !testing && <div className="relay-state" data-tone={line.tone}>
            <p role="status">{line.text}</p>
            {!shared && <button type="button" className="ghost" onClick={() => setWizard(2)}>{t("sync.relay.change", "Change link")}</button>}
          </div>}
    </div>
  );
}
