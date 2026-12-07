import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "./host";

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

export interface SyncSetupHost {
  state(): Promise<SetupState>;
  newKit(): Promise<KitView>;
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
}

/** A fingerprint in groups of four, as the device map shows it. */
export const groupedFingerprint = (fingerprint: string) => fingerprint.match(/.{1,4}/g)?.join(" ") ?? fingerprint;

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
  host: SyncSetupHost; suggested: string; onDone: () => void; onBack: () => void;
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
    onDone();
  });

  if (!kit) {
    return (
      <form className="sync-setup" aria-label="Set up the first device" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void run(async () => setKit(await host.newKit()));
      }}>
        <h3>Set up this device first</h3>
        <DeviceName value={name} onChange={setName} />
        {message && <p role="alert">{message}</p>}
        <div className="sync-setup-actions">
          <button type="submit" disabled={working || !name.trim()}>Continue</button>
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
          <button type="submit" disabled={working}>Finish setup</button>
          <button type="button" className="ghost" onClick={() => setTyping(false)} disabled={working}>Show the words</button>
        </div>
      </form>
    );
  }
  return (
    <section className="sync-setup" aria-label="Recovery kit">
      <h3>Your recovery kit</h3>
      <p className="instruction">
        These 24 words let you add a device even if you lose all the others. Anyone who has them can add their own
        device and read your notes, so keep them private.
      </p>
      <ol className="kit-words">
        {kit.words.map((word, index) => <li key={index}>{word}</li>)}
      </ol>
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="button" disabled={working} onClick={() => void run(async () => {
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

  const look = () => {
    setFound(null);
    void host.findDevices().then((addresses) => {
      setFound(addresses);
      if (addresses.length === 1) setAddress(addresses[0]);
    }, (error) => {
      setFound([]);
      setMessage(errorMessage(error));
    });
  };
  useEffect(look, [host]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking(true);
    setMessage("");
    try {
      await host.join(address, code, name);
      onDone();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  return (
    <form className="sync-setup" aria-label="Join your other device" onSubmit={(event) => void submit(event)}>
      <h3>Join your other device</h3>
      <p className="instruction">On your other device, open Settings → Sync and choose Add a device. It shows a code.</p>
      <DeviceName value={name} onChange={setName} />
      <fieldset className="sync-setup-found">
        <legend>Your other device</legend>
        {found === null && <p className="instruction" role="status">Looking on the local network…</p>}
        {found && found.length === 0 && !typed && (
          <p className="instruction" role="status">No device is waiting on this network yet.</p>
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
            <input value={address} placeholder="192.168.1.20:41000" spellCheck={false}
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
          onChange={(event) => setCode(event.target.value)} />
      </label>
      {working && <p className="instruction" role="status">Waiting for your other device to approve this one…</p>}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="submit" disabled={working || !address.trim() || !code.trim() || !name.trim()}>Join</button>
        <button type="button" className="ghost" onClick={onBack} disabled={working}>Back</button>
      </div>
    </form>
  );
}

/** Settings → Sync when sync is off; `onStarted` runs once sync runs. */
export function SyncSetup({ host, onStarted }: { host: SyncSetupHost; onStarted: () => void }) {
  const [state, setState] = useState<SetupState | null>(null);
  const [step, setStep] = useState<"choose" | "create" | "join">("choose");
  const [message, setMessage] = useState("");
  useEffect(() => {
    void host.state().then(setState, (error) => setMessage(errorMessage(error)));
  }, [host]);

  if (message) return <p role="alert">{message}</p>;
  if (!state) return null;
  const problem = state.problem && (
    <p className="sync-warning">Sync did not start for this vault: {state.problem}</p>
  );
  if (!state.can_set_up) {
    return <>{problem}<p className="instruction">{state.reason}</p></>;
  }
  if (step === "create") {
    return <CreateGroup host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep("choose")} />;
  }
  if (step === "join") {
    return <JoinGroup host={host} suggested={state.suggested_name} onDone={onStarted} onBack={() => setStep("choose")} />;
  }
  return (
    <section className="sync-setup" aria-label="Set up sync">
      {problem}
      <h3>Sync this vault with your other devices</h3>
      <p className="instruction">
        Your devices sync directly with each other on the local network. No server and no account.
      </p>
      <div className="sync-setup-actions">
        <button type="button" onClick={() => setStep("create")}>This is my first device</button>
        <button type="button" className="secondary" onClick={() => setStep("join")}>Join my other device</button>
      </div>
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
          <button type="button" className="secondary" onClick={start}>Add a device</button>
          {status?.state === "ended" && <p className="instruction" role="status">The code expired or was cancelled.</p>}
        </>
      );
    }
    switch (status.state) {
      case "waiting":
        return (
          <>
            <p className="instruction">On the new device, choose Join my other device and type this code:</p>
            <p className="pairing-code" aria-label="Pairing code">{status.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
            <p className="instruction" role="status">Waiting for the new device…</p>
            {status.addresses.length > 0 && (
              <details>
                <summary>The new device cannot find this one?</summary>
                <p className="instruction">
                  Type this address there: <span className="pairing-address">{status.addresses.join(" or ")}</span>
                </p>
              </details>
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
              <button type="button" onClick={() => act(() => host.answerPairing(true))}>Add {status.name}</button>
              <button type="button" className="ghost" onClick={() => act(() => host.answerPairing(false))}>Decline</button>
            </div>
          </>
        );
      case "syncing":
        return <p role="status">Adding {status.name} and sending it your notes…</p>;
      case "added":
        return (
          <>
            <p role="status">{status.name} was added. It now syncs with your devices.</p>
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
