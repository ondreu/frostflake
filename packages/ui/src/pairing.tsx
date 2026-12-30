import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { holdsLeave } from "./leave-safely";
import {
  NeedsRelay, PUBLIC_RELAY, guestNotFound, hostFailure, hostNotFound, joinFailure, joinSteps, preparingText, reachText, timeLeft, typedCode,
  type Failure, type HostProblem, type JoinProblem, type NotFound, type RelayStanding, type Way,
} from "./pairing-copy";
import { OwnChoice } from "./own-choice";
import { sayOwn } from "./own-devices";
import { hasCamera, startCodeScanner, type ScanResult } from "./code-scanner";
import { PRIVATE_HOURS, PRIVATE_USUAL } from "./private-copy.ts";
import { SyncFold, SyncSteps } from "./sync-page";

// Adding a device: one screen shows a QR code and a short code to type, the
// other device scans or types it, and both confirm. The user picks which
// device does which; both ways work whichever one has the notes. Nobody is
// asked how the devices should connect.

/** A QR code as squares, row by row: "1" dark, "0" light. */
export type Qr = { size: number; squares: string };

/** A code on the screen, and what became of it so far. */
type Shown = { code: string; qr: Qr | null; expires_at: number; wrong: number; relays: RelayStanding[] };

export type PairingStatus =
  /** The code follows once a relay answers: before that it would lead nowhere. */
  | { state: "preparing"; relays: RelayStanding[] }
  | ({ state: "waiting"; left: boolean } & Shown)
  /** Looking for the new device whose code was scanned or typed here. */
  | { state: "searching"; seconds: number }
  | ({ state: "not_found" } & NotFound)
  | { state: "approve"; name: string; fingerprint: string; way: Way; relay_added: string | null; confirmed: boolean; /** It asks for a private session, not to become a device. */ guest: boolean }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string; relay_added: string | null; guest: boolean }
  | { state: "failed"; problem: HostProblem }
  | { state: "ended" };

export type JoinStatus =
  | { state: "preparing"; relays: RelayStanding[] }
  | ({ state: "waiting" } & Shown)
  | { state: "searching"; seconds: number }
  | { state: "confirm"; device: string; notebook: string; fingerprint: string; /** The other device's, when it told it already. */ from: string | null; way: Way; confirmed: boolean; folder: string | null }
  | { state: "copying" }
  | { state: "joined"; location: string | null; synced: boolean; relay: string | null; /** The other device, when its user was not asked for yet: an earlier app tells its key only now. */ unasked?: { name: string; fingerprint: string } | null }
  | ({ state: "failed" } & JoinProblem)
  | { state: "not_saved"; message: string };

/** For how long a private session is let in, in seconds, and whether it may only read. */
export type GuestTerms = { lasts: number; readOnly: boolean };

/** Reads a code in one grey picture. */
export type ReadCode = (width: number, grey: Uint8Array) => Promise<ScanResult>;

/** The device with the notes. */
export interface ShowCodeHost {
  /** Shows a code for a new device. */
  addDevice(): Promise<PairingStatus>;
  /** Looks for the new device that shows this code. */
  findDevice(code: string): Promise<void>;
  /** With a camera. */
  readCode?: ReadCode;
  /** Turns the Frostflake relay on. A code on the screen is replaced by one that it can carry. */
  useSharedRelay?(): Promise<void>;
  pairing(): Promise<PairingStatus | null>;
  /** `terms` for a private session. */
  answerPairing(approve: boolean, terms?: GuestTerms): Promise<void>;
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
  /** Shows a code instead, for the device with the notes to scan or type. */
  show(name: string, here: boolean): Promise<void>;
  status(): Promise<JoinStatus | null>;
  answer(join: boolean): Promise<void>;
  cancel(): Promise<void>;
  /** Puts the notebook somewhere else; false when nothing was picked. */
  pickPlace?(): Promise<boolean>;
  /** With a camera. */
  readCode?: ReadCode;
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

/** The reader, on a device with a camera: without one the code is typed. */
function useCamera(read: ReadCode | undefined): ReadCode | undefined {
  const [camera, setCamera] = useState(false);
  useEffect(() => { if (read) void hasCamera().then(setCamera); }, [read]);
  return camera ? read : undefined;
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

/** Which device shows the code: this one, or the other one. */
function WhoShows({ here, camera, disabled, onChange }: {
  here: boolean; camera: boolean; disabled?: boolean; onChange: (here: boolean) => void;
}) {
  const choice = (value: boolean, label: string) => (
    <button type="button" aria-pressed={here === value} disabled={disabled}
      onClick={() => { if (here !== value) onChange(value); }}>{label}</button>
  );
  return (
    <div className="seg pair-way" role="group" aria-label={t("pair.who", "How to use the code")}>
      {choice(true, t("pair.who.show", "Show a code"))}
      {choice(false, camera ? t("pair.who.scan", "Scan or type a code") : t("pair.who.type", "Type a code"))}
    </div>
  );
}

/** The code on this screen, for the other device. */
function CodeOnScreen({ shown, now }: { shown: Shown; now: number }) {
  return (
    <>
      <div className="pair-code">
        {shown.qr && <QrCode qr={shown.qr} />}
        <div>
          <p className="pairing-code" aria-label={t("pair.code", "Pairing code")}>{shown.code}</p>
          <p className="instruction">{timeLeft(shown.expires_at, now, t)}</p>
          <p className="instruction">{reachText(shown.relays, t)}</p>
        </div>
      </div>
      {shown.wrong > 0 && <p className="instruction" role="status">
        {shown.wrong === 1 ? t("pair.wrongOne", "A wrong code was typed once. After five, this code stops working.")
          : t("pair.wrongMany", "A wrong code was typed {count} times. After five, this code stops working.", { count: shown.wrong })}</p>}
    </>
  );
}

/** The other screen's code: with the camera, or typed. */
function EnterCode({ readCode, where, code, onCode, onScanned, scanning, onScanning }: {
  readCode?: ReadCode; where: string; code: string; onCode: (code: string) => void; onScanned: (text: string) => void;
  scanning: boolean; onScanning: (scanning: boolean) => void;
}) {
  if (scanning && readCode) return <Scanner read={readCode} where={where} onCode={onScanned} onClose={() => onScanning(false)} />;
  return (
    <>
      {readCode && <button type="button" className="primary pair-scan-start" onClick={() => onScanning(true)}>
        <Icon name="camera" />{t("pair.scan", "Scan the code")}</button>}
      <label>
        {readCode ? t("pair.typeInstead", "Or type it") : t("pair.type", "Type the code")}
        <input className="pair-input" value={code} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
          placeholder="ABC-DEF-GHJ" autoFocus={!readCode}
          onChange={(event) => onCode(typedCode(event.target.value))} />
      </label>
    </>
  );
}

/** Without a relay no browser can come: it has no other way to meet a device. */
function RelayForBrowsers({ working, onUse }: { working: boolean; onUse: () => void }) {
  return (
    <div className="pair-relay">
      <p className="instruction">{t("pair.noRelay", "A browser, or a device on another network, cannot use this code, because no relay is on here. The Frostflake relay passes on data it cannot read.")}</p>
      <button type="button" className="secondary" disabled={working} onClick={onUse}>
        {working ? t("sync.relay.testing", "Testing the relay…") : t("pair.useRelay", "Use the Frostflake relay")}</button>
    </div>
  );
}

/** Settings → Sync while the devices sync: add another one with a code. */
export function AddDevice({ host }: { host: ShowCodeHost }) {
  const [status, setStatus] = useState<PairingStatus | null>(null);
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(() => Date.now() / 1000);
  /** The new device shows the code, and it is entered here. */
  const [entering, setEntering] = useState(false);
  /** The code is that of a private session. */
  const [visitor, setVisitor] = useState(false);
  const [hours, setHours] = useState<number>(PRIVATE_USUAL);
  const [readOnly, setReadOnly] = useState(false);
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [working, setWorking] = useState(false);
  /** The tab or the app that had the code went away with it. */
  const [lost, setLost] = useState(false);
  const readCode = useCamera(host.readCode);
  /** Whose the new device is, by its fingerprint. */
  const [own, setOwn] = useState<{ device: string; own: boolean } | null>(null);
  const open = status !== null && ["preparing", "waiting", "searching", "approve", "syncing"].includes(status.state);
  const wasOpen = useRef(false);
  /** Counts what the user did: an answer from before that is old. */
  const turn = useRef(0);
  /** While a code is being taken back, the host may still tell of it. */
  const leaving = useRef(false);

  // Follows an open window, including one opened before this view.
  usePoll(useCallback(async () => {
    if (leaving.current) return;
    const asked = turn.current;
    const next = await host.pairing();
    if (asked !== turn.current) return;
    if (!next && wasOpen.current) setLost(true);
    wasOpen.current = next !== null && !["added", "failed", "not_found", "ended"].includes(next.state);
    setStatus(next);
    setNow(Date.now() / 1000);
  }, [host]), 700);
  useEffect(() => {
    if (!open && !scanning) return;
    host.awake?.(true);
    return () => host.awake?.(false);
  }, [host, open, scanning]);

  const act = async (step: () => Promise<unknown>) => {
    turn.current++;
    wasOpen.current = false;
    setMessage("");
    setLost(false);
    setWorking(true);
    try {
      await step();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      turn.current++;
      setWorking(false);
    }
  };
  const start = () => act(async () => {
    setVisitor(false);
    setEntering(false);
    setScanning(false);
    setStatus(await host.addDevice());
  });
  const takeBack = async () => {
    setStatus(null);
    leaving.current = true;
    try { await host.cancelPairing(); } finally { leaving.current = false; }
  };
  const enter = (guest = visitor) => act(async () => {
    setVisitor(guest);
    setEntering(true);
    setCode("");
    await takeBack();
  });
  const find = (text: string) => act(async () => {
    setScanning(false);
    await host.findDevice(text);
    setStatus(await host.pairing());
  });
  const close = () => act(async () => {
    setEntering(false);
    setScanning(false);
    await takeBack();
  });
  const answer = (approve: boolean) => act(async () => {
    const guest = status?.state === "approve" && status.guest;
    if (approve && own && !guest) sayOwn(own.device, own.own);
    await host.answerPairing(approve, guest ? { lasts: hours * 3600, readOnly } : undefined);
    setStatus(await host.pairing());
  });
  const useRelay = host.useSharedRelay && (() => act(async () => {
    await host.useSharedRelay!();
    setStatus(await host.pairing());
  }));
  const cancel = <button type="button" className="ghost" onClick={() => void close()}>{t("common.cancel", "Cancel")}</button>;
  const way = (here: boolean) => <WhoShows here={here} camera={!!readCode} disabled={working} onChange={(show) => void (show ? start() : enter())} />;

  const body = (() => {
    if (lost) {
      return (
        <>
          <FailureNote failure={{ title: t("pair.host.lost", "Adding the device was interrupted."),
            steps: [t("pair.host.do.lost", "The tab that did it was closed. If the new device is not on the list, show a new code.")] }} />
          <div className="sync-setup-actions">
            <button type="button" className="primary" onClick={() => void start()}>{t("pair.newCode", "New code")}</button>
            <button type="button" className="ghost" onClick={() => void close()}>{t("common.close", "Close")}</button>
          </div>
        </>
      );
    }
    if (!status || status.state === "ended") {
      if (!entering) {
        return <div className="sync-setup-actions add-device-ways">
          <button type="button" className="secondary add-device-start" disabled={working} onClick={() => void start()}>
            <Icon name="plus" />{t("sync.addDevice", "Add a device")}</button>
          <button type="button" className="secondary" disabled={working} onClick={() => void enter(true)}>
            <Icon name="shield" />{t("private.title", "Private session")}</button>
        </div>;
      }
      return (
        <form className="pair-enter" aria-label={visitor ? t("private.title", "Private session") : t("pair.enter", "Use the new device's code")}
          onSubmit={(event: FormEvent) => { event.preventDefault(); void find(code); }}>
          {visitor ? <>
            <h3>{t("private.title", "Private session")}</h3>
            <p className="instruction">{t("private.host.lead", "Use your notes for a while on a computer that is not yours. Nothing stays on it.")}</p>
          </> : way(false)}
          <ol className="pair-guide">
            <li>{visitor ? t("private.host.open", "On that computer, open app.frostflake.dev and choose Private session.") : t("pair.enter.open", "On the new device, open Frostflake, choose Join a synced notebook, then Show a code.")}</li>
            <li>{readCode ? t("pair.enter.scan", "Scan that code with this device's camera, or type it here.") : t("pair.enter.type", "Type that code here.")}</li>
          </ol>
          <EnterCode readCode={readCode} where={visitor ? t("private.host.where", "the other computer") : t("pair.scan.new", "the new device")} code={code} onCode={setCode}
            onScanned={(text) => void find(text)} scanning={scanning} onScanning={(on) => { setMessage(""); setScanning(on); }} />
          {!scanning && <div className="sync-setup-actions">
            <button type="submit" className={readCode ? "secondary" : "primary"} disabled={working || code.length < 11}>
              {working ? t("pair.connecting", "Connecting…") : t("pair.continue", "Continue")}</button>
            {cancel}
          </div>}
        </form>
      );
    }
    switch (status.state) {
      case "preparing":
        return (
          <>
            {way(true)}
            <p className="instruction pair-waiting" role="status">{preparingText(status.relays, t)}</p>
            {cancel}
          </>
        );
      case "waiting":
        return (
          <>
            {way(true)}
            <ol className="pair-guide">
              <li>{t("pair.show.open", "On the new device, open Frostflake and choose Join a synced notebook.")}</li>
              <li>{t("pair.show.scan", "Scan this with its camera, or type the code.")}</li>
            </ol>
            <CodeOnScreen shown={status} now={now} />
            {status.relays.length === 0 && useRelay && <RelayForBrowsers working={working} onUse={() => void useRelay()} />}
            <p className="instruction pair-waiting" role="status">
              {status.left ? t("pair.leftAgain", "The new device went away before both of you confirmed. It can use the code again.")
                : t("pair.waiting", "Waiting for the new device…")}
            </p>
            {cancel}
          </>
        );
      case "searching":
        return (
          <>
            <h3 role="status">{t("pair.host.searching", "Looking for the new device…")}</h3>
            <p className="instruction">{t("pair.searchingHint", "Keep it on, with the code on its screen.")} {t("pair.searchingFor", "Up to {seconds} more seconds.", { seconds: status.seconds + 1 })}</p>
            {cancel}
          </>
        );
      case "not_found":
        return (
          <>
            <FailureNote failure={visitor ? guestNotFound(status, t) : hostNotFound(status, t)} />
            <div className="sync-setup-actions">
              {status.kept_off === "off" && useRelay
                ? <button type="button" className="primary" disabled={working} onClick={() => void act(async () => { await host.useSharedRelay!(); await host.cancelPairing(); setStatus(null); setEntering(true); })}>
                  {working ? t("sync.relay.testing", "Testing the relay…") : t("pair.useRelay", "Use the Frostflake relay")}</button>
                : <button type="button" className="primary" onClick={() => void enter()}>{t("common.tryAgain", "Try again")}</button>}
              {!visitor && <button type="button" className="secondary" onClick={() => void start()}>{t("pair.showHere", "Show a code here instead")}</button>}
              <button type="button" className="ghost" onClick={() => void close()}>{t("common.close", "Close")}</button>
            </div>
          </>
        );
      case "approve":
        if (status.guest) return (
          <>
            <h3 aria-live="polite">{t("private.host.allow", "Open your notes on {name}?", { name: status.name })}</h3>
            <SameNumber fingerprint={status.fingerprint} />
            {status.confirmed ? <p className="instruction" role="status">{t("private.host.starting", "Letting it in…")}</p> : <>
              <div className="private-terms">
                <b>{t("private.host.howLong", "For how long?")}</b>
                <div className="seg" role="group" aria-label={t("private.host.howLong", "For how long?")}>
                  {PRIVATE_HOURS.map((value) => <button key={value} type="button" aria-pressed={hours === value} onClick={() => setHours(value)}>
                    {value === 1 ? t("private.hour", "1 hour") : t("private.hours", "{count} hours", { count: value })}</button>)}
                </div>
                <label className="private-only-read"><input type="checkbox" checked={readOnly} onChange={(event) => setReadOnly(event.target.checked)} />
                  <span>{t("private.host.readOnly", "Only read, change nothing")}</span></label>
              </div>
              <p className="instruction">{t("private.host.reach", "It can open every note that syncs here. It cannot add devices or change your keys. You can end it here at any time.")}</p>
            </>}
            <div className="sync-setup-actions">
              {!status.confirmed && <button type="button" className="primary" onClick={() => void answer(true)}>{t("private.host.yes", "Allow")}</button>}
              <button type="button" className="ghost" onClick={() => void answer(false)}>{t("private.host.no", "Do not allow")}</button>
            </div>
          </>
        );
        return (
          <>
            {visitor && <p className="notice" role="alert">{t("private.host.notGuest", "This is not a private session: the other computer asks to become one of your devices for good.")}</p>}
            <h3 role="status">{t("pair.approve", "Add {name} to your devices?", { name: status.name })}</h3>
            <SameNumber fingerprint={status.fingerprint} />
            {status.relay_added && <p className="instruction">
              {t("pair.relayAdded", "The two found each other through {host}, not on this network. Both will use it from now on to stay in sync; it cannot read your notes. You can turn it off below, under Outside your home network.", { host: status.relay_added })}
            </p>}
            {status.confirmed ? <p className="instruction" role="status">{t("pair.confirmThere", "Now confirm on {name}, too.", { name: status.name })}</p>
              : <OwnChoice name={status.name} value={own && own.device === status.fingerprint ? own.own : null} onChange={(value) => setOwn({ device: status.fingerprint, own: value })} />}
            <div className="sync-setup-actions">
              {!status.confirmed && <button type="button" className="primary" disabled={!own || own.device !== status.fingerprint} onClick={() => void answer(true)}>{t("pair.add", "Add {name}", { name: status.name })}</button>}
              <button type="button" className="ghost" onClick={() => void answer(false)}>{t("pair.dontAdd", "Do not add")}</button>
            </div>
          </>
        );
      case "syncing":
        return <p role="status">{t("pair.sending", "{name} was added. Sending it your notes…", { name: status.name })}</p>;
      case "added":
        return (
          <>
            <p className="sync-setup-result" role="status" data-state="added">
              {status.guest ? t("private.host.added", "Your notes are open on {name} now. It is on the list above, where you can end it. Keep Frostflake open here, or on another of your devices, while you work there.", { name: status.name })
                : t("pair.added", "{name} was added. It now syncs with your devices.", { name: status.name })}</p>
            <button type="button" className="secondary" onClick={() => void close()}>{t("common.done", "Done")}</button>
          </>
        );
      case "failed":
        return (
          <>
            <FailureNote failure={visitor && status.problem === "declined" ? { title: t("private.host.declined", "The private session was not allowed."), steps: [] } : hostFailure(status.problem, t)} />
            <div className="sync-setup-actions">
              {status.problem !== "not_a_member" && (entering || status.problem === "wrong_code" || status.problem === "left"
                ? <button type="button" className="primary" onClick={() => void enter()}>{t("common.tryAgain", "Try again")}</button>
                : <button type="button" className="primary" onClick={() => void start()}>{t("pair.newCode", "New code")}</button>)}
              <button type="button" className="ghost" onClick={() => void close()}>{t("common.close", "Close")}</button>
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
function Scanner({ read, where, onCode, onClose }: { read: ReadCode; /** The device that shows the code. */ where: string; onCode: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState("");
  const [refused, setRefused] = useState(false);
  const found = useRef(onCode);
  found.current = onCode;
  useEffect(() => startCodeScanner(video.current!, read, (result) => {
    if (result.seen === "code") found.current(result.text);
    else if (result.seen === "other") setHint(t("pair.scan.other", "That is another QR code. Use the one that Frostflake shows on {device}.", { device: where }));
    else {
      setRefused(true);
      setHint(t("pair.scan.refused", "The camera cannot be used. Allow it for Frostflake in the settings of your browser or phone, or type the code instead."));
    }
  }), [read, where]);
  return (
    <div className="pair-scan">
      <video ref={video} hidden={refused} muted playsInline aria-label={t("pair.scan.view", "Camera")} />
      <p className="instruction" role="status">{hint || t("pair.scan.point", "Point the camera at the QR code on {device}.", { device: where })}</p>
      <button type="button" className="secondary" onClick={onClose}>{t("pair.scan.type", "Type the code instead")}</button>
    </div>
  );
}

/** A new device: a code, a confirmation, and the notes come. */
export function JoinDevice({ host, here, onJoined, onBack, onSettled, children }: {
  host: JoinHost;
  /** The open vault joins; otherwise the notebook gets a folder of its own. */
  here: boolean;
  onJoined: () => void;
  /** Left out where the screen around it has the way back, in one place for every step. */
  onBack?: () => void;
  /** Told whether the notes are on their way: from then on there is no way back. */
  onSettled?: (settled: boolean) => void;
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
  /** This device shows the code. */
  const [showing, setShowing] = useState(false);
  const readCode = useCamera(host.readCode);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => { void host.deviceName().then((suggested) => setName((typed) => typed || suggested), () => undefined); }, [host]);
  useEffect(() => { void host.prepare?.().catch(() => undefined); }, [host]);
  // Leaving the screen ends the search.
  useEffect(() => () => { void host.cancel().catch(() => undefined); }, [host]);
  usePoll(useCallback(async () => { if (running) { setStatus(await host.status()); setNow(Date.now() / 1000); } }, [host, running]), 400);
  useEffect(() => {
    if (!busy && !scanning) return;
    host.awake?.(true);
    return () => host.awake?.(false);
  }, [host, busy, scanning]);
  const settled = running && (status?.state === "copying" || status?.state === "joined");
  useEffect(() => { onSettled?.(settled); }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new version waits: a restart would cut the first copy short.
  const joining = busy || waiting || (status?.state === "joined" && !status.synced);
  useEffect(() => joining ? holdsLeave(() => t("pair.leave", "This device is joining your notebook. Restart when that is done.")) : undefined, [joining]);
  const finished = useRef(false);
  useEffect(() => {
    if (status?.state !== "joined" || !status.synced || status.unasked || finished.current) return;
    finished.current = true;
    // The result stays readable before the notebook replaces this screen.
    const { location } = status;
    window.setTimeout(() => open(location), 1200);
  }, [status, host, onJoined]);
  const open = (location: string | null) => void (location ? host.open(location) : Promise.resolve()).then(onJoined, (error) => setMessage(errorMessage(error)));

  const start = async (text: string | null) => {
    if (starting.current) return;
    starting.current = true;
    setWaiting(true);
    setScanning(false);
    setMessage("");
    setStatus(null);
    try {
      setShowing(text === null);
      if (text === null) await host.show(name.trim() || await host.deviceName(), here);
      else await host.start(text, name, here, relay.trim() || undefined);
      setRunning(true);
    } catch (error) {
      setShowing(false);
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
  const again = () => { setShowing(false); setRunning(false); setStatus(null); setCode(""); setMessage(""); };
  const stop = () => { void host.cancel().catch(() => undefined); again(); };
  const heading = t("welcome.join", "Join a synced notebook");
  const alert = message && <p role="alert">{message}</p>;
  const steps = (current: number) => <SyncSteps steps={joinSteps(t)} current={current} />;

  if (running && showing && (!status || status.state === "preparing" || status.state === "waiting" || status.state === "searching")) {
    return (
      <section className="sync-setup pair-join" aria-label={heading}>
        {steps(0)}
        <h3>{heading}</h3>
        <WhoShows here camera={!!readCode} onChange={stop} />
        {status?.state === "waiting" ? <>
          <ol className="pair-guide">
            <li>{t("pair.joinShow.open", "On the device that has your notes, open Settings → Sync, choose Add a device, and switch to scanning or typing a code.")}</li>
            <li>{t("pair.joinShow.scan", "Scan this with its camera, or type the code there.")}</li>
          </ol>
          <CodeOnScreen shown={status} now={now} />
          <p className="instruction pair-waiting" role="status">{t("pair.joinShow.waiting", "Waiting for your other device…")}</p>
        </> : <p className="instruction pair-waiting" role="status">{preparingText(status?.state === "preparing" ? status.relays : [], t)}</p>}
        <button type="button" className="ghost" onClick={stop}>{t("common.cancel", "Cancel")}</button>
      </section>
    );
  }
  if (running && (!status || status.state === "searching" || status.state === "preparing" || status.state === "waiting")) {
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
      const { problem } = status;
      // The code was on this screen.
      const mine = showing && (problem === "expired" || problem === "too_many_wrong");
      const failure = mine ? { step: 0, ...hostFailure(problem, t) } : joinFailure(status, t);
      return (
        <section className="sync-setup pair-join" aria-label={heading}>
          {steps(failure.step)}
          <FailureNote failure={failure} />
          <div className="sync-setup-actions">
            {mine ? <button type="button" className="primary" onClick={() => void start(null)}>{t("pair.newCode", "New code")}</button>
              : <button type="button" className="primary" onClick={again}>{t("common.tryAgain", "Try again")}</button>}
            {onBack && <button type="button" className="ghost" onClick={onBack}>{t("common.back", "Back")}</button>}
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
      <WhoShows here={false} camera={!!readCode} disabled={waiting} onChange={() => void start(null)} />
      <p className="instruction">{t("pair.where", "On the device that has your notes, open Settings → Sync and choose Add a device. It shows a code.")}</p>
      {host.hint && <p className="instruction">{host.hint}</p>}
      <EnterCode readCode={readCode} where={t("pair.scan.other.device", "your other device")} code={code} onCode={setCode}
        onScanned={(text) => void start(text)} scanning={scanning} onScanning={(on) => { setMessage(""); setScanning(on); }} />
      {!scanning && <>
        <label>
          {t("pair.deviceName", "Name of this device")}
          <input value={name} maxLength={64} required onChange={(event) => setName(event.target.value)} />
        </label>
      </>}
      {alert}
      {waiting && <p className="instruction" role="status">{t("pair.preparing", "Getting sync ready. The first time this can take a few seconds.")}</p>}
      {!scanning && <div className="sync-setup-actions">
        <button type="submit" className={readCode ? "secondary" : "primary"} disabled={waiting || code.length < 11 || !name.trim()}>
          {waiting ? t("pair.connecting", "Connecting…") : t("pair.continue", "Continue")}</button>
        {onBack && <button type="button" className="ghost" onClick={onBack}>{t("common.back", "Back")}</button>}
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
