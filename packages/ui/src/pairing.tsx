import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import {
  NeedsRelay, PUBLIC_RELAY, hostFailure, joinFailure, joinSteps, reachText, timeLeft, typedCode,
  type Failure, type HostProblem, type JoinProblem, type RelayStanding, type Way,
} from "./pairing-copy";
import { OwnChoice } from "./own-choice";
import { sayOwn } from "./own-devices";
import { startCodeScanner, type ScanResult } from "./code-scanner";
import { SyncFold, SyncSteps } from "./sync-page";

// Adding a device: one screen shows a QR code and a short code to type, the
// other device scans or types it, and both confirm. Nobody is asked how the
// devices should connect.

/** A QR code as squares, row by row: "1" dark, "0" light. */
export type Qr = { size: number; squares: string };

export type PairingStatus =
  | { state: "waiting"; code: string; qr: Qr | null; expires_at: number; wrong: number; left: boolean; relays: RelayStanding[] }
  | { state: "approve"; name: string; fingerprint: string; way: Way; relay_added: string | null; confirmed: boolean }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string; relay_added: string | null }
  | { state: "failed"; problem: HostProblem }
  | { state: "ended" };

export type JoinStatus =
  | { state: "searching"; seconds: number }
  | { state: "confirm"; device: string; notebook: string; fingerprint: string; /** The other device's, when it told it already. */ from: string | null; way: Way; confirmed: boolean; folder: string | null }
  | { state: "copying" }
  | { state: "joined"; location: string | null; synced: boolean; relay: string | null; /** The other device, when its user was not asked for yet: an earlier app tells its key only now. */ unasked?: { name: string; fingerprint: string } | null }
  | ({ state: "failed" } & JoinProblem)
  | { state: "not_saved"; message: string };

/** The device that shows the code. */
export interface ShowCodeHost {
  addDevice(): Promise<PairingStatus>;
  pairing(): Promise<PairingStatus | null>;
  answerPairing(approve: boolean): Promise<void>;
  cancelPairing(): Promise<void>;
  /** Keeps a phone's screen on, so the device does not fall asleep meanwhile. */
  awake?(on: boolean): void;
}

/** The new device. */
export interface JoinHost {
  deviceName(): Promise<string>;
  /** Fetches what joining needs, while the code is typed. */
  prepare?(): Promise<void>;
  /** Starts looking for the device with this code; `here` joins the open vault.
   *  Rejects with `NeedsRelay` when it also has to have the link of the user's own relay. */
  start(code: string, name: string, here: boolean, relay?: string): Promise<void>;
  status(): Promise<JoinStatus | null>;
  answer(join: boolean): Promise<void>;
  cancel(): Promise<void>;
  /** Puts the notebook somewhere else; false when nothing was picked. */
  pickPlace?(): Promise<boolean>;
  /** With a camera: looks for a code in one grey picture. */
  readCode?(width: number, grey: Uint8Array): Promise<ScanResult>;
  awake?(on: boolean): void;
  /** Meets the other device only through a relay, so the user's own one can be given with the code. */
  ownRelay?: boolean;
  /** In a browser, said before joining: what is different there. */
  hint?: string;
  /** Opens the notebook that was just joined. */
  open(location: string): Promise<void>;
}

/** A fingerprint in groups of four, as the device map shows it. */
export const groupedFingerprint = (fingerprint: string) => fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;

/** Dark on light in both themes: cameras read it best that way. */
export function QrCode({ qr }: { qr: Qr }) {
  let path = "";
  for (let at = 0; at < qr.squares.length; at++) {
    if (qr.squares[at] === "1") path += `M${at % qr.size + 4} ${Math.floor(at / qr.size) + 4}h1v1h-1z`;
  }
  return (
    <svg className="pair-qr" viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`} role="img" shapeRendering="crispEdges"
      aria-label={t("pair.qr", "QR code for the new device")}>
      <path d={path} />
    </svg>
  );
}

function FailureNote({ failure }: { failure: Failure }) {
  return (
    <div className="pair-failure" role="alert">
      <p><Icon name="alert" />{failure.title}</p>
      {failure.steps.length > 0 && <ul>{failure.steps.map((step) => <li key={step}>{step}</li>)}</ul>}
    </div>
  );
}

function SameNumber({ fingerprint }: { fingerprint: string }) {
  return (
    <p className="pair-same">
      <span>{t("pair.same", "Both screens must show the same number:")}</span>
      <span className="device-fingerprint">{groupedFingerprint(fingerprint)}</span>
    </p>
  );
}

/** Asks again and again while the component is there. */
function usePoll(ask: () => Promise<void>, every: number) {
  useEffect(() => {
    let live = true;
    let timer = 0;
    const next = () => void ask().catch(() => undefined).finally(() => { if (live) timer = window.setTimeout(next, every); });
    next();
    return () => { live = false; window.clearTimeout(timer); };
  }, [ask, every]);
}

/** Settings → Sync while the devices sync: add another one with a code. */
export function AddDevice({ host }: { host: ShowCodeHost }) {
  const [status, setStatus] = useState<PairingStatus | null>(null);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now() / 1000);
  /** Whose the new device is, by its fingerprint. */
  const [own, setOwn] = useState<{ device: string; own: boolean } | null>(null);
  const open = status !== null && ["waiting", "approve", "syncing"].includes(status.state);

  // Follows an open window, including one opened before this view.
  usePoll(useCallback(async () => {
    setStatus(await host.pairing());
    setNow(Date.now() / 1000);
  }, [host]), 700);
  useEffect(() => {
    if (!open) return;
    host.awake?.(true);
    return () => host.awake?.(false);
  }, [host, open]);

  const act = (step: () => Promise<unknown>) => {
    setMessage("");
    void step().catch((error) => setMessage(errorMessage(error)));
  };
  const start = () => act(async () => setStatus(await host.addDevice()));
  const close = () => act(async () => {
    setStatus(null);
    await host.cancelPairing();
  });
  const answer = (approve: boolean) => act(async () => {
    if (approve && own) sayOwn(own.device, own.own);
    await host.answerPairing(approve);
    setStatus(await host.pairing());
  });

  const body = (() => {
    if (!status || status.state === "ended") {
      return <button type="button" className="secondary add-device-start" onClick={start}><Icon name="plus" />{t("sync.addDevice", "Add a device")}</button>;
    }
    switch (status.state) {
      case "waiting":
        return (
          <>
            <ol className="pair-guide">
              <li>{t("pair.show.open", "On the new device, open Frostflake and choose Join a synced notebook.")}</li>
              <li>{t("pair.show.scan", "Scan this with its camera, or type the code.")}</li>
            </ol>
            <div className="pair-code">
              {status.qr && <QrCode qr={status.qr} />}
              <div>
                <p className="pairing-code" aria-label={t("pair.code", "Pairing code")}>{status.code}</p>
                <p className="instruction">{timeLeft(status.expires_at, now, t)}</p>
                <p className="instruction">{reachText(status.relays, t)}</p>
              </div>
            </div>
            {status.wrong > 0 && <p className="instruction" role="status">
              {status.wrong === 1 ? t("pair.wrongOne", "A wrong code was typed once. After five, this code stops working.")
                : t("pair.wrongMany", "A wrong code was typed {count} times. After five, this code stops working.", { count: status.wrong })}</p>}
            <p className="instruction pair-waiting" role="status">
              {status.left ? t("pair.leftAgain", "The new device went away before both of you confirmed. It can use the code again.")
                : t("pair.waiting", "Waiting for the new device…")}
            </p>
            <button type="button" className="ghost" onClick={close}>{t("common.cancel", "Cancel")}</button>
          </>
        );
      case "approve":
        return (
          <>
            <h3 role="status">{t("pair.approve", "Add {name} to your devices?", { name: status.name })}</h3>
            <SameNumber fingerprint={status.fingerprint} />
            {status.relay_added && <p className="instruction">
              {t("pair.relayAdded", "The two found each other through {host}, not on this network. Both will use it from now on to stay in sync; it cannot read your notes. You can turn it off below, under Outside your home network.", { host: status.relay_added })}
            </p>}
            {status.confirmed ? <p className="instruction" role="status">{t("pair.confirmThere", "Now confirm on {name}, too.", { name: status.name })}</p>
              : <OwnChoice name={status.name} value={own && own.device === status.fingerprint ? own.own : null} onChange={(value) => setOwn({ device: status.fingerprint, own: value })} />}
            <div className="sync-setup-actions">
              {!status.confirmed && <button type="button" className="primary" disabled={!own || own.device !== status.fingerprint} onClick={() => answer(true)}>{t("pair.add", "Add {name}", { name: status.name })}</button>}
              <button type="button" className="ghost" onClick={() => answer(false)}>{t("pair.dontAdd", "Do not add")}</button>
            </div>
          </>
        );
      case "syncing":
        return <p role="status">{t("pair.sending", "{name} was added. Sending it your notes…", { name: status.name })}</p>;
      case "added":
        return (
          <>
            <p className="sync-setup-result" role="status" data-state="added">
              {t("pair.added", "{name} was added. It now syncs with your devices.", { name: status.name })}</p>
            <button type="button" className="secondary" onClick={close}>{t("common.done", "Done")}</button>
          </>
        );
      case "failed":
        return (
          <>
            <FailureNote failure={hostFailure(status.problem, t)} />
            <div className="sync-setup-actions">
              {status.problem !== "not_a_member" && <button type="button" className="primary" onClick={start}>{t("pair.newCode", "New code")}</button>}
              <button type="button" className="ghost" onClick={close}>{t("common.close", "Close")}</button>
            </div>
          </>
        );
    }
  })();

  return (
    <section className="sync-setup add-device" aria-label={t("sync.addDevice", "Add a device")}>
      {body}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

/** The camera's picture, until it sees a code. */
function Scanner({ host, onCode, onClose }: { host: JoinHost; onCode: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState("");
  const [refused, setRefused] = useState(false);
  const found = useRef(onCode);
  found.current = onCode;
  useEffect(() => startCodeScanner(video.current!, host.readCode!.bind(host), (result) => {
    if (result.seen === "code") found.current(result.text);
    else if (result.seen === "other") setHint(t("pair.scan.other", "That is another QR code. Use the one under Settings → Sync → Add a device."));
    else {
      setRefused(true);
      setHint(t("pair.scan.refused", "The camera cannot be used. Allow it for Frostflake in the settings of your browser or phone, or type the code instead."));
    }
  }), [host]);
  return (
    <div className="pair-scan">
      <video ref={video} hidden={refused} muted playsInline aria-label={t("pair.scan.view", "Camera")} />
      <p className="instruction" role="status">{hint || t("pair.scan.point", "Point the camera at the QR code on your other device.")}</p>
      <button type="button" className="secondary" onClick={onClose}>{t("pair.scan.type", "Type the code instead")}</button>
    </div>
  );
}

/** A new device: a code, a confirmation, and the notes come. */
export function JoinDevice({ host, here, onJoined, onBack, children }: {
  host: JoinHost;
  /** The open vault joins; otherwise the notebook gets a folder of its own. */
  here: boolean;
  onJoined: () => void; onBack: () => void;
  /** Other ways in, under the code. */
  children?: ReactNode;
}) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  /** The link of the user's own relay. Few have one, so it is folded away until the code turned out to need more than itself. */
  const [relay, setRelay] = useState("");
  const [needsRelay, setNeedsRelay] = useState(false);
  const [status, setStatus] = useState<JoinStatus | null>(null);
  const [running, setRunning] = useState(false);
  /** The host was asked and has not answered yet; a second start would end the first. */
  const starting = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState("");
  /** Whose the other device is, by its fingerprint. */
  const [own, setOwn] = useState<{ device: string; own: boolean } | null>(null);
  const busy = running && status?.state !== "joined" && status?.state !== "failed" && status?.state !== "not_saved";

  useEffect(() => { void host.deviceName().then((suggested) => setName((typed) => typed || suggested), () => undefined); }, [host]);
  useEffect(() => { void host.prepare?.().catch(() => undefined); }, [host]);
  // Leaving the screen ends the search.
  useEffect(() => () => { void host.cancel().catch(() => undefined); }, [host]);
  usePoll(useCallback(async () => { if (running) setStatus(await host.status()); }, [host, running]), 400);
  useEffect(() => {
    if (!busy && !scanning) return;
    host.awake?.(true);
    return () => host.awake?.(false);
  }, [host, busy, scanning]);
  const finished = useRef(false);
  useEffect(() => {
    if (status?.state !== "joined" || !status.synced || status.unasked || finished.current) return;
    finished.current = true;
    // The result stays readable before the notebook replaces this screen.
    const { location } = status;
    window.setTimeout(() => open(location), 1200);
  }, [status, host, onJoined]);
  const open = (location: string | null) => void (location ? host.open(location) : Promise.resolve()).then(onJoined, (error) => setMessage(errorMessage(error)));

  const start = async (text: string) => {
    if (starting.current) return;
    starting.current = true;
    setWaiting(true);
    setScanning(false);
    setMessage("");
    setStatus(null);
    try {
      await host.start(text, name, here, relay.trim() || undefined);
      setRunning(true);
    } catch (error) {
      if (error instanceof NeedsRelay) setNeedsRelay(true);
      setMessage(errorMessage(error));
    } finally {
      starting.current = false;
      setWaiting(false);
    }
  };
  const act = (step: () => Promise<unknown>) => {
    setMessage("");
    void step().then(async () => setStatus(await host.status())).catch((error) => setMessage(errorMessage(error)));
  };
  const again = () => { setRunning(false); setStatus(null); setCode(""); setMessage(""); };
  const stop = () => { void host.cancel().catch(() => undefined); again(); };
  const heading = t("welcome.join", "Join a synced notebook");
  const alert = message && <p role="alert">{message}</p>;
  const steps = (current: number) => <SyncSteps steps={joinSteps(t)} current={current} />;

  if (running && (!status || status.state === "searching")) {
    return (
      <section className="sync-setup pair-join" aria-label={heading}>
        {steps(0)}
        <h3 role="status">{t("pair.searching", "Looking for your other device…")}</h3>
        <p className="instruction">{t("pair.searchingHint", "Keep it on, with the code on its screen.")}
          {status?.state === "searching" && ` ${t("pair.searchingFor", "Up to {seconds} more seconds.", { seconds: status.seconds + 1 })}`}</p>
        <button type="button" className="ghost" onClick={stop}>{t("common.cancel", "Cancel")}</button>
      </section>
    );
  }
  if (running && status) switch (status.state) {
    case "confirm":
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(1)}
          <h3 role="status">{t("pair.join", "Join {notebook} from {device}?", { notebook: status.notebook, device: status.device })}</h3>
          <SameNumber fingerprint={status.fingerprint} />
          {status.folder && (
            <p className="instruction pair-place">
              <span>{t("pair.place", "The notes go to {folder}", { folder: status.folder })}</span>
              {host.pickPlace && !status.confirmed && <button type="button" className="ghost" onClick={() => act(() => host.pickPlace!())}>{t("pair.placeChange", "Change…")}</button>}
            </p>
          )}
          {here && <p className="instruction">{t("pair.hereHint", "Notes that are in this vault already are shared with it.")}</p>}
          {status.confirmed && <p className="instruction" role="status">{t("pair.confirmThere", "Now confirm on {name}, too.", { name: status.device })}</p>}
          {!status.confirmed && status.from && <OwnChoice name={status.device} value={own && own.device === status.from ? own.own : null} onChange={(value) => setOwn({ device: status.from!, own: value })} />}
          {alert}
          <div className="sync-setup-actions">
            {!status.confirmed && <button type="button" className="primary" disabled={!!status.from && own?.device !== status.from} onClick={() => act(() => {
              if (own && own.device === status.from) sayOwn(own.device, own.own);
              return host.answer(true);
            })}>{t("pair.joinButton", "Join")}</button>}
            <button type="button" className="ghost" onClick={() => act(() => host.answer(false))}>{t("pair.dontJoin", "Do not join")}</button>
          </div>
        </section>
      );
    case "copying":
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(2)}
          <h3 role="status">{t("pair.copying", "Copying your notes…")}</h3>
          <p className="instruction">{t("pair.copyingHint", "Keep both devices on. With many files this takes a while.")}</p>
        </section>
      );
    case "joined": {
      const { location, unasked } = status;
      const said = unasked && own?.device === unasked.fingerprint ? own : null;
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(3)}
          <p className="sync-setup-result" role="status" data-state="joined">{status.synced
            ? t("pair.joined", "Your notes are here and stay in sync.")
            : t("pair.joinedLater", "This device was added, but the copy was interrupted. The rest comes by itself when both devices are on.")}</p>
          {status.relay === PUBLIC_RELAY && <p className="instruction">{t("pair.joinedPublic", "Away from home, your devices meet through the Frostflake relay, which cannot read your notes. You can change that in Settings → Sync.")}</p>}
          {alert}
          {unasked && <OwnChoice name={unasked.name} value={said?.own ?? null} onChange={(value) => setOwn({ device: unasked.fingerprint, own: value })} />}
          {(!status.synced || unasked) && <button type="button" className="primary" disabled={!!unasked && !said} onClick={() => {
            if (said) sayOwn(said.device, said.own);
            open(location);
          }}>{t("pair.openNotebook", "Open the notebook")}</button>}
        </section>
      );
    }
    case "failed": {
      const failure = joinFailure(status, t);
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(failure.step)}
          <FailureNote failure={failure} />
          <div className="sync-setup-actions">
            <button type="button" className="primary" onClick={again}>{t("common.tryAgain", "Try again")}</button>
            <button type="button" className="ghost" onClick={onBack}>{t("common.back", "Back")}</button>
          </div>
        </section>
      );
    }
    case "not_saved":
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(2)}
          <FailureNote failure={{ title: t("pair.failed.notSaved", "The notes could not be saved on this device."), steps: [status.message] }} />
          <button type="button" className="primary" onClick={again}>{t("common.tryAgain", "Try again")}</button>
        </section>
      );
  }

  return (
    <form className="sync-setup pair-join" aria-label={heading} onSubmit={(event: FormEvent) => { event.preventDefault(); void start(code); }}>
      <h3>{heading}</h3>
      <p className="instruction">{t("pair.where", "On the device that has your notes, open Settings → Sync and choose Add a device. It shows a code.")}</p>
      {host.hint && <p className="instruction">{host.hint}</p>}
      {scanning ? <Scanner host={host} onCode={(text) => void start(text)} onClose={() => setScanning(false)} /> : <>
        {host.readCode && <button type="button" className="primary pair-scan-start" onClick={() => { setMessage(""); setScanning(true); }}>
          <Icon name="camera" />{t("pair.scan", "Scan the code")}</button>}
        <label>
          {host.readCode ? t("pair.typeInstead", "Or type it") : t("pair.type", "Type the code")}
          <input className="pair-input" value={code} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            placeholder="ABC-DEF-GHJ" autoFocus={!host.readCode}
            onChange={(event) => setCode(typedCode(event.target.value))} />
        </label>
        <label>
          {t("pair.deviceName", "Name of this device")}
          <input value={name} maxLength={64} required onChange={(event) => setName(event.target.value)} />
        </label>
      </>}
      {alert}
      {waiting && <p className="instruction" role="status">{t("pair.preparing", "Getting sync ready. The first time this can take a few seconds.")}</p>}
      {!scanning && <div className="sync-setup-actions">
        <button type="submit" className={host.readCode ? "secondary" : "primary"} disabled={waiting || code.length < 11 || !name.trim()}>
          {waiting ? t("pair.connecting", "Connecting…") : t("pair.continue", "Continue")}</button>
        <button type="button" className="ghost" onClick={onBack}>{t("common.back", "Back")}</button>
      </div>}
      {!scanning && (host.ownRelay || needsRelay) && <SyncFold title={t("pair.ownRelay", "My devices use my own relay")} open={needsRelay}>
        <label>
          {t("sync.relay.link", "Relay link")}
          <input type="password" value={relay} autoComplete="off" spellCheck={false} onChange={(event) => setRelay(event.target.value)} />
        </label>
        <p className="instruction">{t("pair.ownRelayHint", "The line your relay printed, from https:// to the end. Leave it empty for the Frostflake relay.")}</p>
      </SyncFold>}
      {!scanning && children}
    </form>
  );
}

/** For those who sync with a server, or lost every other device. */
export function JoinOtherWays({ onServer, onRestore, disabled }: { onServer: () => void; onRestore: () => void; disabled?: boolean }) {
  return (
    <div className="pair-others">
      <button type="button" className="ghost" disabled={disabled} onClick={onServer}>{t("sync.joinServerInstead", "I have a join link from a sync server")}</button>
      <button type="button" className="ghost" disabled={disabled} onClick={onRestore}>{t("sync.restore.heading", "Restore from recovery kit")}</button>
    </div>
  );
}
