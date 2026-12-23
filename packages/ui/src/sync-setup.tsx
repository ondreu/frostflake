import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "./host";
import { KIT_RESTORE_WRONG_KEY, kitRestoreError, submitRestoreKit, type KitRestore } from "./kit-restore";
import { Icon } from "./icons";
import { t } from "./i18n";
import { localSyncLabels, pairingStatusText } from "./sync-local-flow";
import { SyncFold, SyncOptions, SyncSteps } from "./sync-page";

export type { KitRestore } from "./kit-restore";

// Settings → Sync when sync is off: set up sync between the user's own
// devices without settings files. The first device creates the group and
// its recovery kit; a member adds a device by showing a code; the new
// device finds the member on the local network and types the code. Every
// platform implements `SyncSetupHost`; shared by every app.

/** What Settings → Sync offers for the open vault. */
export type SetupState = {
  mode: "off" | "mesh" | "server";
  can_set_up: boolean;
  reason: string | null;
  suggested_name: string;
  /** Why the vault's sync did not start, if it did not. */
  problem: string | null;
};

/** The recovery kit for a new group; `challenge` holds positions from 1. */
export type KitView = { words: string[]; challenge: number[] };

/** The member device's side of adding a device (mirrors `pkm_mesh_native::setup::PairingStatus`). */
export type PairingStatus =
  | { state: "waiting"; code: string; addresses: string[]; expires_at: number }
  | { state: "approve"; name: string; fingerprint: string }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string }
  | { state: "failed"; reason: string }
  | { state: "ended" };

/** The member side of adding a server device. */
export type ServerPairingStatus =
  | { state: "waiting"; code: string; join_url: string; expires_at: number }
  | { state: "approve"; name: string; fingerprint: string }
  | { state: "syncing"; name: string }
  | { state: "added"; name: string }
  | { state: "failed"; code: string; reason: string }
  | { state: "ended" };

export type ServerDevice = { device: string; name: string; revoked: boolean };

export interface SyncSetupHost {
  state(): Promise<SetupState>;
  newKit(passphrase?: string): Promise<KitView>;
  /** Saves the kit to a new private file the user picks; false when cancelled. */
  saveKit(): Promise<boolean>;
  discardKit(): Promise<void>;
  /** Creates the group once the kit is saved, or `answers` repeat the asked words. */
  createGroup(name: string, answers: string[] | null): Promise<void>;
  addDevice(): Promise<PairingStatus>;
  pairing(): Promise<PairingStatus | null>;
  answerPairing(approve: boolean): Promise<void>;
  cancelPairing(): Promise<void>;
  /** Devices on the local network waiting to add this one, as addresses. */
  findDevices(): Promise<string[]>;
  join(address: string, code: string, name: string): Promise<void>;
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

/** A fingerprint in groups of four, as the device map shows it. */
export const groupedFingerprint = (fingerprint: string) => fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;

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
  const [passphrase, setPassphrase] = useState("");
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
        void run(async () => setKit(await host.newKit(passphrase)));
      }}>
        <SyncSteps steps={localSteps} current={0} />
        <h3>Set up this device first</h3>
        <DeviceName value={name} onChange={setName} />
        <PassphraseField value={passphrase} onChange={setPassphrase} />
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

/** An optional kit passphrase. The warning is shown before a kit is made. */
function PassphraseField({ value, onChange }: {
  value: string; onChange: (value: string) => void;
}) {
  return (
    <label>
      {t("sync.kit.passphrase", "Optional recovery passphrase")}
      <input type="password" autoComplete="new-password" value={value}
        onChange={(event) => onChange(event.target.value)} />
      <span className="instruction">
        {t("sync.kit.passphrase.warning",
          "Leave this empty to use only the 24 words. If you forget a passphrase you set here, the kit is useless: the words alone cannot restore your notes or add devices.")}
      </span>
    </label>
  );
}

/** Settings → Sync and first-run: restore an existing kit by typing its
 *  words and, when it was made with one, its passphrase. */
function RestoreKit({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [words, setWords] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    // The words and passphrase go to the host only, never to a log, status
    // or a page URL. Any kit refusal gets the same plain answer.
    void submitRestoreKit(host, { name, address, code, words, passphrase }).then(onDone, () => setMessage(t(KIT_RESTORE_WRONG_KEY, kitRestoreError)))
      .finally(() => setWorking(false));
  };

  return (
    <form className="sync-setup restore-kit" aria-label={t("sync.restore.heading", "Restore from recovery kit")} onSubmit={submit}>
      <h3>{t("sync.restore.heading", "Restore from recovery kit")}</h3>
      <p className="instruction">
        {t("sync.restore.intro",
          "Type the 24 words from your recovery kit. If you protected the kit with a passphrase, type it too; leave the passphrase empty if you did not set one. Keep the words private: anyone who has them can read your notes.")}
      </p>
      <p className="kit-group-title">{t("sync.restore.where", "Where to restore")}</p>
      <DeviceName value={name} onChange={setName} />
      <label>
        {t("sync.restore.address", "Sync server address")}
        <input value={address} required onChange={(event) => setAddress(event.target.value)} />
      </label>
      <label>
        {t("sync.restore.code", "One-time setup code")}
        <input value={code} required onChange={(event) => setCode(event.target.value)} />
      </label>
      <p className="kit-group-title">{t("sync.restore.kit", "Your recovery kit")}</p>
      <label className="kit-recovery-words">
        {t("sync.restore.words", "Recovery words")}
        <textarea value={words} rows={4} required autoComplete="off" spellCheck={false}
          onChange={(event) => setWords(event.target.value)} />
        <span className="instruction">
          {t("sync.restore.words.hint", "All 24 words, separated by spaces, in the order you saved them.")}
        </span>
      </label>
      <label className="kit-passphrase">
        {t("sync.restore.passphrase", "Recovery passphrase (optional)")}
        <input type="password" autoComplete="off" value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)} />
        <span className="instruction">
          {t("sync.restore.passphrase.hint",
            "Only fill this in if you set a passphrase when you made the kit. Without it, the words alone cannot restore your notes.")}
        </span>
      </label>
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={working || !name.trim() || !address.trim() || !code.trim() || !words.trim()}>
          {t("sync.restore.submit", "Restore this vault")}
        </button>
        <button type="button" className="ghost" onClick={onBack} disabled={working}>
          {t("common.back", "Back")}
        </button>
      </div>
    </form>
  );
}

/** A new device: its name, the member found on the network (or typed), and the code. */
function JoinGroup({ host, suggested, onDone, onBack }: {
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack: () => void;
}) {
  const [name, setName] = useState(suggested);
  const [code, setCode] = useState("");
  const [found, setFound] = useState<string[] | null>(null);
  const [address, setAddress] = useState("");
  const [typed, setTyped] = useState(false);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);

  const [round, setRound] = useState(0);

  const look = () => {
    setFound(null);
    setMessage("");
    setRound((count) => count + 1);
  };
  // Keeps looking until a device waits: the two are never opened at once.
  const stop = typed || working || done;
  useEffect(() => {
    if (stop) return;
    let live = true;
    void (async () => {
      while (live) {
        const addresses = await host.findDevices();
        if (!live) return;
        setFound(addresses);
        if (addresses.length === 1) setAddress(addresses[0]);
        if (addresses.length) return;
        await new Promise((next) => setTimeout(next, 1000));
      }
    })().catch((error) => {
      if (!live) return;
      setFound([]);
      setMessage(errorMessage(error));
    });
    return () => { live = false; };
  }, [host, round, stop]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    try {
      await host.join(address, code, name);
      setDone(true);
      // The result stays readable before the settings view replaces this form.
      window.setTimeout(onDone, 1500);
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  return (
    <form className="sync-setup" aria-label="Join your other device" onSubmit={(event) => void submit(event)}>
      <h3>{t("sync.localJoin", "Join over the local network")}</h3>
      <p className="instruction">On your other device, open Settings → Sync and choose Add a device. It shows a code.</p>
      {done && <p className="sync-setup-result" role="status" data-state="joined">
        {t("sync.localJoinReady", "Your notes are now syncing with your other device.")}
      </p>}
      <DeviceName value={name} onChange={setName} />
      <fieldset className="sync-setup-found">
        <legend>Your other device</legend>
        {found === null && <p className="instruction" role="status">Looking on the local network…</p>}
        {found && found.length === 0 && !typed && (
          <p className="instruction" role="status">Still looking. On your other device, open Settings → Sync and choose Add a device. Both must be on the same network.</p>
        )}
        {found && found.length > 1 && !typed && found.map((option) => (
          <label key={option} className="sync-setup-choice">
            <input type="radio" name="member" value={option} checked={address === option}
              onChange={() => setAddress(option)} />
            Device at {option}
          </label>
        ))}
        {found && found.length === 1 && !typed && <p className="instruction" role="status">Found it.</p>}
        {typed ? (
          <label>
            Its address
            <input value={address} placeholder="Device or server address" spellCheck={false}
              onChange={(event) => setAddress(event.target.value)} />
            <span className="instruction">Shown under the code on your other device.</span>
          </label>
        ) : null}
        <div className="sync-setup-actions">
          <button type="button" className="ghost" onClick={look} disabled={working || found === null}>Look again</button>
          <button type="button" className="ghost" onClick={() => { setTyped(!typed); setAddress(""); }} disabled={working}>
            {typed ? "Find it on the network" : "Type its address"}
          </button>
        </div>
      </fieldset>
      <label>
        Code
        <input value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required
          placeholder="Code from other device"
          onChange={(event) => setCode(event.target.value)} />
      </label>
      {working && <p className="instruction" role="status">
        {t("sync.localJoinProgress", "Waiting for your other device to approve this one…")}
      </p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" className="primary" disabled={done || working || !address.trim() || !code.trim() || !name.trim()}>Join</button>
        <button type="button" className="ghost" onClick={onBack} disabled={done || working}>Back</button>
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
        <button type="submit" className="primary" disabled={working || !address.trim() || !setupCode.trim() || !name.trim()}>Set up</button>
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
            <p className="instruction">On the new device, open this link. In the app, choose Settings → Sync → Join my other device and paste it.</p>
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
            <p role="alert" data-state="failed">{pairingStatusText(status, t)}</p>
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

/** Settings → Sync when sync is off; `onStarted` runs once sync runs. */
export function SyncSetup({ host, onStarted, joining = false, peerAvailable = true }: {
  host: SyncSetupHost; onStarted: () => void; joining?: boolean; peerAvailable?: boolean;
}) {
  const [state, setState] = useState<SetupState | null>(null);
  const [step, setStep] = useState<"choose" | "choose-start" | "choose-join" | "create" | "join" | "restore" | "server-create" | "server-join">(
    joining ? (peerAvailable ? "choose-join" : "server-join") : "choose",
  );
  const [message, setMessage] = useState("");
  const labels = localSyncLabels(t, peerAvailable);
  useEffect(() => {
    void host.state().then(setState, (error) => setMessage(errorMessage(error)));
  }, [host]);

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

  if (message) return <p role="alert">{message}</p>;
  if (!state) return null;
  const problem = state.problem && (
    <p className="sync-warning">Sync did not start for this vault: {state.problem}</p>
  );
  if (!state.can_set_up) {
    return <>{problem}<p className="instruction">{state.reason}</p></>;
  }
  const restore = {
    icon: "key" as const, title: t("sync.restore.heading", "Restore from recovery kit"),
    hint: t("sync.restore.hint", "You lost your other devices. You need your 24 words and your sync server."),
    onChoose: () => setStep("restore"),
  };
  const localHint = labels.explain;
  if (step === "choose-start") return (
    <section className="sync-setup" aria-label={t("sync.start", "Set up sync on this device")}>
      <h3>{t("sync.how", "How should your devices sync?")}</h3>
      <SyncOptions options={[
        { icon: "devices", title: labels.setup ?? "", hint: localHint, onChoose: () => setStep("create") },
        { icon: "server", title: t("sync.useServer", "Use my sync server"),
          hint: t("sync.useServerHint", "From anywhere, and with the web app on your phone. You run the server."), onChoose: () => setStep("server-create") },
      ]} />
      <button type="button" className="ghost" onClick={() => setStep("choose")}>{t("common.back", "Back")}</button>
    </section>
  );
  if (step === "choose-join") return (
    <section className="sync-setup" aria-label={t("welcome.join", "Join a synced vault")}>
      <h3>{t("welcome.join", "Join a synced vault")}</h3>
      <SyncOptions options={[
        { icon: "devices", title: labels.join ?? "", hint: localHint, onChoose: () => setStep("join") },
        { icon: "server", title: t("sync.joinServerVault", "Join a server vault"),
          hint: t("sync.joinServerHint", "With the link and code your other device shows."), onChoose: () => setStep("server-join") },
        restore,
      ]} />
      <button type="button" className="ghost" onClick={() => setStep("choose")}>{t("common.back", "Back")}</button>
    </section>
  );
  if (step === "create") {
    return <CreateGroup host={host} suggested={state.suggested_name} onDone={created} onBack={() => setStep("choose-start")} />;
  }
  if (step === "join") {
    return <JoinGroup host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep("choose-join")} />;
  }
  if (step === "restore") {
    return <RestoreKit host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep(joining && peerAvailable ? "choose-join" : "choose")} />;
  }
  if (step === "server-create") {
    return <ServerCreate host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep(peerAvailable ? "choose-start" : "choose")} />;
  }
  if (step === "server-join") {
    return <ServerJoin host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep(peerAvailable ? "choose-join" : "choose")} />;
  }
  return (
    <section className="sync-setup" aria-label="Set up sync">
      {problem}
      <h3>{t("sync.off.heading", "Your notes on all your devices")}</h3>
      <p className="instruction">{t("sync.off.explain", "Sync is off for this vault. Notes are encrypted before they leave a device, so only your devices can read them.")}</p>
      <SyncOptions options={[
        { icon: "device", title: t("sync.start", "Set up sync on this device"),
          hint: peerAvailable ? t("sync.startHint", "You do not sync this vault anywhere yet.")
            : t("sync.startServerHint", "You do not sync this vault anywhere yet. You need your own sync server."),
          onChoose: () => setStep(peerAvailable ? "choose-start" : "server-create") },
        { icon: "devices", title: t("sync.join", "Join my other device"),
          hint: t("sync.joinHint", "The vault already syncs on another device."),
          onChoose: () => setStep(peerAvailable ? "choose-join" : "server-join") },
        restore,
      ]} />
      {!peerAvailable && <p className="sync-setup-note">{labels.webNote}</p>}
    </section>
  );
}

/** Settings → Sync while the devices sync: add another one with a code. */
export function AddDevice({ host }: { host: SyncSetupHost }) {
  const [status, setStatus] = useState<PairingStatus | null>(null);
  const [message, setMessage] = useState("");

  // Follows an open window, including one opened before this view.
  useEffect(() => {
    let live = true;
    const poll = () => host.pairing().then((next) => live && setStatus(next), () => {});
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [host]);

  const act = (step: () => Promise<unknown>) => {
    setMessage("");
    void step().catch((error) => setMessage(errorMessage(error)));
  };
  const start = () => act(async () => setStatus(await host.addDevice()));
  const close = () => act(async () => {
    await host.cancelPairing();
    setStatus(null);
  });

  const body = (() => {
    if (!status || status.state === "ended") {
      return (
        <>
          <button type="button" className="secondary add-device-start" onClick={start}><Icon name="plus" />Add a device</button>
          {status?.state === "ended" && <p className="instruction" role="status" data-state="ended">
            {pairingStatusText(status, t)}
          </p>}
        </>
      );
    }
    switch (status.state) {
      case "waiting":
        return (
          <>
            <p className="instruction">{pairingStatusText(status, t)}</p>
            <p className="pairing-code" aria-label="Pairing code">{status.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
            <p className="instruction" role="status">Waiting for the new device…</p>
            {status.addresses.length > 0 && (
              <SyncFold title={t("sync.cannotFind", "The new device cannot find this one?")}>
                <p className="instruction">
                  Type this address there: <span className="pairing-address">{status.addresses.join(" or ")}</span>
                </p>
              </SyncFold>
            )}
            <button type="button" className="ghost" onClick={close}>Cancel</button>
          </>
        );
      case "approve":
        return (
          <>
            <p role="status">Add <strong>{status.name}</strong> to your devices?</p>
            <p className="instruction">
              Fingerprint <span className="device-fingerprint">{groupedFingerprint(status.fingerprint)}</span>
            </p>
            <div className="sync-setup-actions">
              <button type="button" className="primary" onClick={() => act(() => host.answerPairing(true))}>Add {status.name}</button>
              <button type="button" className="ghost" onClick={() => act(() => host.answerPairing(false))}>Decline</button>
            </div>
          </>
        );
      case "syncing":
        return <p role="status">Adding {status.name} and sending it your notes…</p>;
      case "added":
        return (
          <>
            <p role="status" data-state="added">{pairingStatusText(status, t)}</p>
            <button type="button" className="secondary" onClick={close}>Done</button>
          </>
        );
      case "failed":
        return (
          <>
            <p role="alert">{status.reason}</p>
            <button type="button" className="secondary" onClick={start}>Try again</button>
          </>
        );
    }
  })();

  return (
    <section className="sync-setup add-device" aria-label="Add a device">
      {body}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
