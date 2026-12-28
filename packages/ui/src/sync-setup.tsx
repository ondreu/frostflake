import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage } from "./host";
import { canRestore, MIN_PASSPHRASE, passphraseFits, submitRestoreKit, type KitRestore } from "./kit-restore";
import { Icon } from "./icons";
import { t } from "./i18n";
import { groupedFingerprint, JoinDevice, type JoinHost, type ShowCodeHost } from "./pairing";
import { localSyncLabels } from "./sync-local-flow";
import { SyncOptions, SyncSteps, type SyncWay } from "./sync-page";

export type { KitRestore } from "./kit-restore";
export { AddDevice, groupedFingerprint } from "./pairing";

// Settings → Sync when sync is off: set up sync between the user's own
// devices without settings files. The first device creates the group and
// its recovery kit; adding and joining devices is in `pairing.tsx`. Every
// platform implements `SyncSetupHost`; shared by every app.

/** What Settings → Sync offers for the open vault. */
export type SetupState = {
  mode: "off" | "mesh" | "server";
  can_set_up: boolean;
  reason: string | null;
  suggested_name: string;
  /** What is set up on this device, whether it runs or not. */
  set_up?: SyncWay[];
  /** Why the vault's sync did not start, if it did not. */
  problem: string | null;
};

/** The recovery kit for a new group; `challenge` holds positions from 1. */
export type KitView = { words: string[]; challenge: number[] };

/** The member side of adding a server device. */
export type ServerPairingStatus =
  | { state: "waiting"; code: string; join_url: string; expires_at: number }
  | { state: "approve"; name: string; fingerprint: string }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string }
  | { state: "failed"; code: string; reason: string }
  | { state: "ended" };

export type ServerDevice = { device: string; name: string; revoked: boolean };

export interface SyncSetupHost extends ShowCodeHost {
  state(): Promise<SetupState>;
  newKit(): Promise<KitView>;
  /** Saves the kit to a new private file the user picks; false when cancelled. */
  saveKit(): Promise<boolean>;
  discardKit(): Promise<void>;
  /** Creates the group once the kit is saved, or `answers` repeat the asked words. */
  createGroup(name: string, answers: string[] | null): Promise<void>;
  /** Joining another device without a server; missing where devices cannot reach each other. */
  joining?: JoinHost;
  /** This device can join a group but not start one or let others in (the browser). */
  joinsOnly?: boolean;
  /** Has the vault sync this way, which is set up here already, or not at all. Everything set up stays. Missing where a vault cannot change its way. */
  use?(way: SyncWay | null): Promise<void>;
  /** Removes devices from the group, by the fingerprints the device map shows. */
  removeDevices(fingerprints: string[]): Promise<void>;
  /** Whether first server setup still needs the recovery-kit screen. */
  serverNeedsKit(): Promise<boolean>;
  /** Creates the recovery kit for a first server setup. */
  serverNewKit(passphrase?: string): Promise<KitView>;
  /** Claims a server with its one-time setup code. `restore` rebuilds an
   *  existing kit from typed words and an optional passphrase. */
  serverSetup(address: string, setupCode: string, name: string, answers: string[] | null, restore?: KitRestore): Promise<void>;
  /** Joins a server vault by link or bare address. */
  serverJoin(address: string, code: string, name: string): Promise<void>;
  serverConfigured(): Promise<boolean>;
  serverAddDevice(): Promise<ServerPairingStatus>;
  serverPairing(): Promise<ServerPairingStatus | null>;
  serverAnswer(approve: boolean): Promise<void>;
  serverCancelPairing(): Promise<void>;
  serverDevices(): Promise<ServerDevice[]>;
  serverRemoveDevice(device: string): Promise<void>;
}

const localSteps = [t("sync.step.device", "This device"), t("sync.step.kit", "Recovery kit"), t("sync.step.add", "Add a device")];
const serverSteps = [t("sync.step.server", "Server"), t("sync.step.kit", "Recovery kit"), t("sync.step.add", "Add a device")];

/** The kit's words are the only way back in when every device is lost. */
const kitWarning = t("sync.kit.warning",
  "These 24 words let you add a device even if you lose all the others. Anyone who has them can add their own device and read your notes, so keep them private.");

function DeviceName({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  return (
    <label>
      Name this device
      <input value={value} maxLength={64} required onChange={(event) => onChange(event.target.value)} />
      <span className="instruction">Your other devices show this name.</span>
    </label>
  );
}

/** The first device: a name, the recovery kit (saved or re-typed), then the group. */
function CreateGroup({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: (name: string) => void; onBack: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [kit, setKit] = useState<KitView | null>(null);
  const [typing, setTyping] = useState(false);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  // The words leave the screen (and the app's memory) when this does.
  const used = useRef(false);
  useEffect(() => () => {
    if (!used.current) void host.discardKit();
  }, [host]);

  const run = async (step: () => Promise<void>) => {
    setWorking(true);
    setMessage("");
    try {
      await step();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  };
  const create = (typed: string[] | null) => run(async () => {
    await host.createGroup(name, typed);
    used.current = true;
    setKit(null);
    onDone(name);
  });

  if (!kit) {
    return (
      <form className="sync-setup" aria-label="Set up the first device" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void run(async () => setKit(await host.newKit()));
      }}>
        <SyncSteps steps={localSteps} current={0} />
        <h3>Set up this device first</h3>
        <DeviceName value={name} onChange={setName} />
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="submit" className="primary" disabled={working || !name.trim()}>Continue</button>
          <button type="button" className="ghost" onClick={onBack} disabled={working}>Back</button>
        </div>
      </form>
    );
  }
  if (typing) {
    return (
      <form className="sync-setup" aria-label="Check the recovery kit" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void create(answers);
      }}>
        <SyncSteps steps={localSteps} current={1} />
        <h3>Check that you wrote the words down</h3>
        {kit.challenge.map((position, index) => (
          <label key={position}>
            Word {position}
            <input value={answers[index]} autoComplete="off" spellCheck={false} required
              onChange={(event) => setAnswers(answers.map((answer, at) => at === index ? event.target.value : answer))} />
          </label>
        ))}
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="submit" className="primary" disabled={working}>Finish setup</button>
          <button type="button" className="ghost" onClick={() => setTyping(false)} disabled={working}>Show the words</button>
        </div>
      </form>
    );
  }
  return (
    <section className="sync-setup" aria-label="Recovery kit">
      <SyncSteps steps={localSteps} current={1} />
      <h3>Your recovery kit</h3>
      <p className="instruction">
        {kitWarning}
      </p>
      <ol className="kit-words">
        {kit.words.map((word, index) => <li key={index}>{word}</li>)}
      </ol>
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="button" className="primary" disabled={working} onClick={() => void run(async () => {
          if (await host.saveKit()) await create(null);
        })}>Save to a file and finish…</button>
        <button type="button" className="secondary" disabled={working} onClick={() => {
          setAnswers(["", "", ""]);
          setTyping(true);
        }}>I wrote them down</button>
      </div>
    </section>
  );
}

/** An optional passphrase that opens the vault without the words. */
function PassphraseField({ value, onChange }: {
  value: string; onChange: (value: string) => void;
}) {
  return (
    <label>
      {t("sync.kit.passphrase", "Optional recovery passphrase")}
      <input type="password" autoComplete="new-password" value={value} aria-invalid={!passphraseFits(value)}
        onChange={(event) => onChange(event.target.value)} />
      <span className="instruction">
        {t("sync.kit.passphrase.either",
          "Opens your notes without the 24 words, which always work too. Use at least {count} characters, such as five random words. Anyone who knows it and reaches your server can read your notes.",
          { count: MIN_PASSPHRASE })}
      </span>
    </label>
  );
}

/** Settings → Sync and first-run: open an existing vault with its recovery
 *  words, its passphrase, or both. */
function RestoreKit({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [address, setAddress] = useState("");
  const [words, setWords] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const fields = { name, address, words, passphrase };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    // The words and passphrase go to the host only, never to a log, status
    // or a page URL. Any kit refusal gets the same plain answer.
    void submitRestoreKit(host, fields).then(onDone, (error) => setMessage(errorMessage(error)))
      .finally(() => setWorking(false));
  };

  return (
    <form className="sync-setup restore-kit" aria-label={t("sync.restore.heading", "Restore from recovery kit")} onSubmit={submit}>
      <h3>{t("sync.restore.heading", "Restore from recovery kit")}</h3>
      <p className="instruction">
        {t("sync.restore.either", "Type your 24 words or your passphrase: one of them is enough. Keep both private.")}
      </p>
      <p className="kit-group-title">{t("sync.restore.where", "Where to restore")}</p>
      <DeviceName value={name} onChange={setName} />
      <label>
        {t("sync.restore.address", "Sync server address")}
        <input value={address} required onChange={(event) => setAddress(event.target.value)} />
      </label>
      <p className="kit-group-title">{t("sync.restore.kit", "Your recovery kit")}</p>
      <label className="kit-recovery-words">
        {t("sync.restore.words", "Recovery words")}
        <textarea value={words} rows={4} autoComplete="off" spellCheck={false}
          onChange={(event) => setWords(event.target.value)} />
        <span className="instruction">
          {t("sync.restore.words.hint", "All 24 words, separated by spaces, in the order you saved them.")}
        </span>
      </label>
      <label className="kit-passphrase">
        {t("sync.restore.passphraseOr", "Or your recovery passphrase")}
        <input type="password" autoComplete="off" value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)} />
        <span className="instruction">
          {t("sync.restore.passphrase.older", "If the kit is from before December 2026 and has a passphrase, type both.")}
        </span>
      </label>
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working || !canRestore(fields)}>
          {t("sync.restore.submit", "Restore this vault")}
        </button>
        <button type="button" className="ghost" onClick={onBack} disabled={working}>
          {t("common.back", "Back")}
        </button>
      </div>
    </form>
  );
}

/** First server device: address, setup code, and the recovery kit. */
export function ServerCreate({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack?: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [address, setAddress] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [kit, setKit] = useState<KitView | null>(null);
  const [needsKit, setNeedsKit] = useState(false);
  const [typing, setTyping] = useState(false);
  const [answers, setAnswers] = useState(["", "", ""]);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const used = useRef(false);
  useEffect(() => () => {
    if (!used.current) void host.discardKit();
  }, [host]);

  const setup = async (typed: string[] | null) => {
    setWorking(true);
    setMessage("");
    try {
      await host.serverSetup(address, setupCode, name, typed);
      used.current = true;
      setKit(null);
      onDone();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  };
  const begin = async () => {
    setWorking(true);
    setMessage("");
    try {
      if (await host.serverNeedsKit()) {
        setNeedsKit(true);
        setKit(await host.serverNewKit(passphrase));
      } else {
        await setup(null);
      }
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  };

  if (kit && typing) {
    return (
      <form className="sync-setup" aria-label="Check the recovery kit" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void setup(answers);
      }}>
        <SyncSteps steps={serverSteps} current={1} />
        <h3>Check that you wrote the words down</h3>
        {kit.challenge.map((position, index) => (
          <label key={position}>
            Word {position}
            <input value={answers[index]} autoComplete="off" spellCheck={false} required
              onChange={(event) => setAnswers(answers.map((answer, at) => at === index ? event.target.value : answer))} />
          </label>
        ))}
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="submit" className="primary" disabled={working}>Finish setup</button>
          <button type="button" className="ghost" onClick={() => setTyping(false)} disabled={working}>Show the words</button>
        </div>
      </form>
    );
  }
  if (kit) {
    return (
      <section className="sync-setup" aria-label="Recovery kit">
        <SyncSteps steps={serverSteps} current={1} />
        <h3>Your recovery kit</h3>
        {needsKit && <p className="instruction">Create a new recovery kit to use a sync server.</p>}
        <p className="instruction">
          {kitWarning}
        </p>
        <ol className="kit-words">
          {kit.words.map((word, index) => <li key={index}>{word}</li>)}
        </ol>
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="button" className="primary" disabled={working} onClick={() => void (async () => {
            setWorking(true);
            setMessage("");
            try {
              if (await host.saveKit()) await setup(null);
            } catch (error) {
              setMessage(errorMessage(error));
            } finally {
              setWorking(false);
            }
          })()}>Save to a file and finish…</button>
          <button type="button" className="secondary" disabled={working} onClick={() => {
            setAnswers(["", "", ""]);
            setTyping(true);
          }}>I wrote them down</button>
        </div>
      </section>
    );
  }
  return (
    <form className="sync-setup" aria-label="Set up this server" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      void begin();
    }}>
      <SyncSteps steps={serverSteps} current={0} />
      <h3>{t("sync.server.heading", "Connect your sync server")}</h3>
      <p className="instruction">Enter the address of your sync server and the setup code it printed once.</p>
      <label>
        Server address
        <input value={address} placeholder="https://sync.example.com" spellCheck={false}
          onChange={(event) => setAddress(event.target.value)} required />
      </label>
      <label>
        Setup code
        <input value={setupCode} autoComplete="off" spellCheck={false}
          onChange={(event) => setSetupCode(event.target.value)} required />
        <span className="instruction">Your server prints this once. It is not your pairing code.</span>
      </label>
      <DeviceName value={name} onChange={setName} />
      <PassphraseField value={passphrase} onChange={setPassphrase} />
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working || !address.trim() || !setupCode.trim() || !name.trim() || !passphraseFits(passphrase)}>Set up</button>
        {onBack && <button type="button" className="ghost" onClick={onBack} disabled={working}>Back</button>}
      </div>
    </form>
  );
}

/** A new device joining a server vault by link, or a bare address. */
function ServerJoin({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  return (
    <form className="sync-setup" aria-label="Join a server vault" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      setWorking(true);
      setMessage("");
      void host.serverJoin(address, code, name).then(onDone, (error) => {
        setMessage(errorMessage(error));
        setWorking(false);
      });
    }}>
      <h3>Join a server vault</h3>
      <p className="instruction">Paste the join link from your other device, or type the server address while one device is waiting.</p>
      <label>
        Join link or server address
        <input value={address} placeholder="https://sync.example.com/v1/pairing/…" spellCheck={false}
          onChange={(event) => setAddress(event.target.value)} required />
      </label>
      <label>
        Pairing code
        <input value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required
          onChange={(event) => setCode(event.target.value)} />
      </label>
      <DeviceName value={name} onChange={setName} />
      {working && <p className="instruction" role="status">Waiting for the other device to approve this one…</p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working || !address.trim() || !code.trim() || !name.trim()}>Join</button>
        <button type="button" className="ghost" onClick={onBack} disabled={working}>Back</button>
      </div>
    </form>
  );
}

/** The server member screen: link, code, countdown, then approval. */
export function ServerAddDevice({ host, onAdded }: { host: SyncSetupHost; onAdded?: () => void }) {
  const [status, setStatus] = useState<ServerPairingStatus | null>(null);
  const [message, setMessage] = useState("");
  const [, tick] = useState(0);
  const [copied, setCopied] = useState(false);
  // Call onAdded once per approval. With `onAdded` in the dependencies, a
  // parent passing a new closure each render re-ran this effect for as long
  // as the state stayed "added": the parent's refresh re-rendered it, which
  // made a new closure, and so on, flooding the setup worker with device
  // reads (about 34,000 per check run) until a reload's settings read
  // starved (December 8).
  const onAddedRef = useRef(onAdded);
  onAddedRef.current = onAdded;
  useEffect(() => {
    if (status?.state === "added") onAddedRef.current?.();
  }, [status?.state]);
  useEffect(() => {
    let live = true;
    const poll = () => host.serverPairing().then((next) => live && setStatus(next), () => {});
    void poll();
    const pollTimer = window.setInterval(() => void poll(), 1000);
    const tickTimer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => {
      live = false;
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [host]);

  const act = (step: () => Promise<unknown>) => {
    setMessage("");
    void step().catch((error) => setMessage(errorMessage(error)));
  };
  const start = () => act(async () => setStatus(await host.serverAddDevice()));
  const close = () => act(async () => {
    await host.serverCancelPairing();
    setStatus(null);
  });
  const seconds = status?.state === "waiting"
    ? Math.max(0, status.expires_at - Math.floor(Date.now() / 1000))
    : 0;
  const copy = () => {
    if (status?.state !== "waiting") return;
    void navigator.clipboard?.writeText(status.join_url).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }, () => {});
  };

  const body = (() => {
    if (!status || status.state === "ended") {
      return (
        <>
          <button type="button" className="secondary add-device-start" onClick={start}><Icon name="plus" />Add a device</button>
          {status?.state === "ended" && <p className="instruction" role="status">The pairing ended or expired.</p>}
        </>
      );
    }
    switch (status.state) {
      case "waiting":
        return (
          <>
            <p className="instruction">On the new device, open this link. In the app, choose Settings → Sync → Self-hosted → Join a synced notebook and paste it.</p>
            <a className="server-join-link" href={status.join_url} rel="noreferrer">{status.join_url}</a>
            <div className="sync-setup-actions">
              <button type="button" className="secondary" onClick={copy}>{copied ? t("sync.copied", "Copied") : t("sync.copyLink", "Copy link")}</button>
            </div>
            <p className="instruction">{t("sync.pair.code", "Then type this code there:")}</p>
            <p className="pairing-code" aria-label="Pairing code">{status.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
            <p className="instruction" role="status">Waiting for the new device… {seconds > 0 ? `Code expires in ${seconds} s.` : "Code expired."}</p>
            <button type="button" className="ghost" onClick={close}>Cancel</button>
          </>
        );
      case "approve":
        return (
          <>
            <p role="status">Add <strong>{status.name}</strong> to your server devices?</p>
            <p className="instruction">
              Fingerprint <span className="device-fingerprint">{groupedFingerprint(status.fingerprint)}</span>
            </p>
            <div className="sync-setup-actions">
              <button type="button" className="primary" onClick={() => act(() => host.serverAnswer(true))}>Add {status.name}</button>
              <button type="button" className="ghost" onClick={() => act(() => host.serverAnswer(false))}>Decline</button>
            </div>
          </>
        );
      case "syncing":
        return <p role="status">Adding {status.name} and sending it the vault key…</p>;
      case "added":
        return (
          <>
            <p role="status">{status.name} was added. It now syncs through the server.</p>
            <button type="button" className="secondary" onClick={close}>Done</button>
          </>
        );
      case "failed":
        return (
          <>
            <p role="alert" data-state="failed">{status.reason}</p>
            <button type="button" className="secondary" onClick={start}>Try again</button>
          </>
        );
    }
  })();

  return (
    <section className="sync-setup add-device" aria-label="Add a server device">
      {body}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

/** The server's devices. `thisDevice` marks this one when its name is unique. */
export function ServerDevices({ host, refreshKey = 0, thisDevice }: {
  host: SyncSetupHost; refreshKey?: number; thisDevice?: string;
}) {
  const [devices, setDevices] = useState<ServerDevice[] | null>(null);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = () => host.serverDevices().then((list) => { setDevices(list); setMessage(""); }, (error) => setMessage(errorMessage(error)));
  useEffect(() => { void load(); }, [host, refreshKey]);
  const same = devices?.filter((device) => !device.revoked && device.name === thisDevice) ?? [];
  const mine = same.length === 1 ? same[0].device : null;
  return (
    <section className="server-devices" aria-label="Server devices">
      {message && <p role="alert">{message}</p>}
      {devices === null ? !message && <p className="instruction" role="status">Reading devices…</p> : devices.length === 0
        ? <p className="instruction">No devices are listed.</p>
        : <ul className="device-list">{devices.map((device) => (
          <li key={device.device} data-status={device.revoked ? "removed" : undefined}>
            <Icon name="devices" />
            <div>
              <span className="device-name">{device.name}</span>
              {device.device === mine && <span className="device-added">{t("sync.device.this", "This device")}</span>}
              {device.revoked && <span className="device-added">{t("sync.device.removed", "Removed; it gets nothing new")}</span>}
            </div>
            {!device.revoked && confirm !== device.device && (
              <button type="button" className="ghost" onClick={() => setConfirm(device.device)}>Remove</button>
            )}
            {confirm === device.device && (
              <div className="device-confirm">
                <p>{device.device === mine
                  ? t("sync.remove.this", "This is the device you are using. It stops syncing and keeps the notes it already has.")
                  : t("sync.remove.other", "It gets no new changes, and your other devices switch to a new vault key. It keeps the notes it already downloaded.")}</p>
                <div className="sync-setup-actions">
                  <button type="button" className="danger" onClick={() => void host.serverRemoveDevice(device.device).then(() => {
                    setConfirm(null); return load();
                  }, (error) => setMessage(errorMessage(error)))}>Remove device</button>
                  <button type="button" className="ghost" onClick={() => setConfirm(null)}>Keep</button>
                </div>
              </div>
            )}
          </li>
        ))}</ul>}
    </section>
  );
}

export type SetupStart = "server-join" | "restore";

/** The page's `setup` parameter, which the start screen leaves for the new notebook. */
export const setupStart = (value: string | null): SetupStart | undefined =>
  value === "server-join" || value === "restore" ? value : undefined;

/** What the vault can set up, read once; `null` until then. */
export function useSetupState(host: SyncSetupHost, /** Read again when this changes. */ changed?: unknown): { state: SetupState | null; failed: string } {
  const [state, setState] = useState<SetupState | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let live = true;
    void host.state().then((next) => { if (live) setState(next); }, (error) => { if (live) setFailed(errorMessage(error)); });
    return () => { live = false; };
  }, [host, changed]);
  return { state, failed };
}

const wayName = (way: SyncWay) => way === "mesh" ? t("sync.way.mesh", "Mesh sync") : t("sync.use.server", "your sync server");

/** The way a vault does not sync now: one press changes to it, and one back. */
export function SwitchSync({ host, way, now, setUp, onChanged }: {
  host: SyncSetupHost; way: SyncWay; now: SyncWay | null;
  /** This way is set up on this device already. */
  setUp: boolean; onChanged: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const change = () => {
    setWorking(true);
    setMessage("");
    void host.use!(setUp ? way : null).catch((error) => setMessage(errorMessage(error))).finally(() => { setWorking(false); onChanged(); });
  };
  return (
    <section className="sync-setup" aria-label={t("sync.use.label", "Change how this vault syncs")}>
      <p>{now === null ? t("sync.use.nowOff", "Sync is off on this device.") : now === "mesh"
        ? t("sync.use.nowMesh", "This vault now syncs straight between your devices. A device syncs a vault one way at a time.")
        : t("sync.use.nowServer", "This vault now syncs through your server. A device syncs a vault one way at a time.")}</p>
      <p className="instruction">{setUp
        ? t("sync.use.ready", "It is set up on this device already. Your notes stay as they are and catch up.")
        : t("sync.use.new", "The way it syncs now stops, then you set this one up. Your notes stay here, and the setup you have now is kept, so you can go back.")}</p>
      {now && <p className="instruction">{t("sync.use.others", "This changes only this device. Change your other devices too, so that they keep meeting.")}</p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="button" className="primary" disabled={working} onClick={change}>
          {working ? t("sync.use.working", "Changing…") : setUp ? t("sync.use.turnOn", "Sync through {way}", { way: wayName(way) }) : t("sync.use.change", "Change to {way}", { way: wayName(way) })}</button>
      </div>
    </section>
  );
}

/** Ends sync on this device without losing its setup. */
export function PauseSync({ host, onChanged }: { host: SyncSetupHost; onChanged: () => void }) {
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  return (
    <section className="sync-card" aria-label={t("sync.use.off", "Turn off sync on this device")}>
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="button" className="ghost" disabled={working} aria-describedby="sync-pause-hint" onClick={() => {
          setWorking(true);
          void host.use!(null).catch((error) => setMessage(errorMessage(error))).finally(() => { setWorking(false); onChanged(); });
        }}>{t("sync.use.off", "Turn off sync on this device")}</button>
      </div>
      <p id="sync-pause-hint" className="instruction">{t("sync.use.offHint", "Your notes and this setup stay. You can turn it on again here.")}</p>
    </section>
  );
}

/** One way to sync while sync is off: set it up here, or join what another device has. `onStarted` runs once sync runs. */
export function SyncSetup({ host, way, setup, onStarted, start }: {
  host: SyncSetupHost; way: SyncWay; setup: ReturnType<typeof useSetupState>; onStarted: () => void;
  /** The step to begin with, when the start screen asked for it already. */
  start?: SetupStart;
}) {
  const { state, failed } = setup;
  const [step, setStep] = useState<"choose" | "create" | "join" | "restore">(start === "restore" ? "restore" : start ? "join" : "choose");
  const [message, setMessage] = useState("");
  const mesh = way === "mesh";

  // Create the group, then open the pairing window before leaving setup: the
  // first device shows its code at once, without a second trip to Settings.
  const created = () => {
    void (async () => {
      try {
        await host.addDevice();
        onStarted();
      } catch (error) {
        setMessage(errorMessage(error));
      }
    })();
  };

  if (failed || message) return <p role="alert">{failed || message}</p>;
  if (!state) return null;
  if (!state.can_set_up) return <p className="instruction">{state.reason}</p>;
  const props = { host, suggested: state.suggested_name, onBack: () => setStep("choose") };
  if (step === "create") return mesh ? <CreateGroup {...props} onDone={created} /> : <ServerCreate {...props} onDone={onStarted} />;
  if (step === "join") return mesh ? <JoinDevice host={host.joining!} here onJoined={onStarted} onBack={props.onBack} /> : <ServerJoin {...props} onDone={onStarted} />;
  if (step === "restore") return <RestoreKit {...props} onDone={onStarted} />;
  return (
    <section className="sync-setup" aria-label="Set up sync">
      <p className="instruction">{mesh ? host.joinsOnly ? t("sync.browser.explain", "Your notes go between your devices through a relay, encrypted end to end. A browser joins your devices; start in the app on your computer or phone.")
        : localSyncLabels(t, true).explain
        : t("sync.server.explain", "You run the server. Notes are encrypted before they leave a device, so the server cannot read them.")}</p>
      <SyncOptions options={[
        ...(mesh && host.joinsOnly ? [] : [{ icon: "device" as const, title: t("sync.start", "Set up sync on this device"),
          hint: mesh ? t("sync.startHint", "You do not sync this vault anywhere yet.")
            : t("sync.startServerHint", "You do not sync this vault anywhere yet. You need your own sync server."),
          onChoose: () => setStep("create") }]),
        { icon: "devices", title: t("sync.join", "Join a synced notebook"),
          hint: t("sync.joinHint", "The vault already syncs on another device."), onChoose: () => setStep("join") },
        ...(mesh ? [] : [{ icon: "key" as const, title: t("sync.restore.heading", "Restore from recovery kit"),
          hint: t("sync.restore.hint", "You lost your other devices. You need your 24 words or your passphrase, and your sync server."),
          onChoose: () => setStep("restore") }]),
      ]} />
      {!host.joining && <p className="sync-setup-note">{localSyncLabels(t, false).webNote}</p>}
    </section>
  );
}

/** The mesh choice, or why it is not one here. */
export const meshOr = (host: SyncSetupHost, page: ReactNode) => host.joining ? { page }
  : { why: t("sync.way.meshWhy", "Straight between your own devices, without a server. Not for this vault in the browser: use the desktop or Android app.") };
