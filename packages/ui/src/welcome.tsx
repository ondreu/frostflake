import { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "./host";

// The first screen when no vault is open: recent vaults, create a vault
// (where, its name, and how notes are organized), or open a folder from
// another app read-only. Every platform implements `VaultHost`: a folder
// picker and paths on desktop, browser storage on web, the app's own
// storage on mobile (Android folder picking is not wired up yet). Shared
// by every app.

/** A vault the app knows; mirrors the desktop's `vaults.json` entry. */
export type KnownVault = {
  id: string;
  name: string;
  /** Who made it: the app, or another app (opened read-only). */
  kind: "app" | "external";
  writable: boolean;
  last_opened: number;
  /** Where it is: a folder path on desktop. */
  location: string;
};

export type Preset = "kepano" | "folders" | "para" | "johnny_decimal";
export type PresetChoice = { preset: Preset; label: string; nesting: number; structure: number };
export type ProfileChoice = { preset: Preset; nesting: number; structure: number };

export interface VaultHost {
  listVaults(): Promise<KnownVault[]>;
  presets(): Promise<{ presets: PresetChoice[]; max: number }>;
  /**
   * The system's folder picker; null when cancelled. Without one (web and
   * mobile), vaults live in the app's own storage, named by the vault's
   * name, and folders from other apps cannot be opened.
   */
  pickFolder?(title: string): Promise<string | null>;
  /** Creates a vault in `folder` (missing or empty; the name without a picker) and opens it. */
  createVault(folder: string, name: string, profile: ProfileChoice): Promise<void>;
  /** Opens a known vault, or any other folder read-only. */
  openFolder(location: string): Promise<void>;
  /** Removes a vault from the list; see `forgetDeletes`. */
  forgetVault(location: string): Promise<void>;
  /**
   * Whether removing a vault deletes its notes (web: they live only in the
   * app's storage), so the screen asks first; otherwise the folder stays.
   */
  forgetDeletes?: boolean;
  /** Joins a parent folder and a name the way the platform does. */
  join(parent: string, name: string): string;
}

const NESTING = ["Flat", "A few folders", "Folders by type", "Deep folders by type and date"];
const STRUCTURE = ["Plain notes", "Light templates", "Templates with properties", "Required properties"];

function Slider({ label, value, max, names, onChange }: {
  label: string; value: number; max: number; names: string[]; onChange: (value: number) => void;
}) {
  return (
    <label className="welcome-slider">
      <span>{label}: <strong>{names[value] ?? value}</strong></span>
      <input type="range" min={0} max={max} step={1} value={value} aria-valuetext={names[value]}
        onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

function CreateVault({ host, onCancel, onDone }: { host: VaultHost; onCancel: () => void; onDone: () => void }) {
  const [parent, setParent] = useState<string | null>(null);
  const [name, setName] = useState("Notes");
  const [choices, setChoices] = useState<{ presets: PresetChoice[]; max: number } | null>(null);
  const [profile, setProfile] = useState<ProfileChoice | null>(null);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    void host.presets().then((loaded) => {
      setChoices(loaded);
      const first = loaded.presets[0];
      if (first) setProfile({ preset: first.preset, nesting: first.nesting, structure: first.structure });
    }, (error) => setMessage(errorMessage(error)));
  }, [host]);

  const picker = host.pickFolder?.bind(host);
  const folder = !picker ? (name.trim() || null) : parent && name.trim() ? host.join(parent, name.trim()) : null;

  async function choose() {
    const picked = await picker?.("Where should the new vault go?");
    if (picked) setParent(picked);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!folder || !profile) return;
    setWorking(true);
    setMessage("");
    try {
      await host.createVault(folder, name.trim(), profile);
      onDone();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  return (
    <form className="welcome-card" onSubmit={(event) => void submit(event)} aria-labelledby="create-heading">
      <h2 id="create-heading">Create a vault</h2>
      <label>
        Name
        <input value={name} onChange={(event) => setName(event.target.value)} required />
      </label>
      {picker ? (
        <div className="welcome-where">
          <span className="welcome-label">Where</span>
          <button type="button" className="secondary" onClick={() => void choose()}>
            {parent ? "Choose another folder…" : "Choose a folder…"}
          </button>
          {folder && <p className="instruction">The vault will be the new folder <code>{folder}</code>.</p>}
        </div>
      ) : (
        <p className="instruction">The vault is kept in this app's private storage, on this device only until you set up sync.</p>
      )}
      {choices && profile && (
        <fieldset className="welcome-profile">
          <legend>How do you organize notes?</legend>
          <label>
            Start from
            <select value={profile.preset} onChange={(event) => {
              const chosen = choices.presets.find((choice) => choice.preset === event.target.value);
              if (chosen) setProfile({ preset: chosen.preset, nesting: chosen.nesting, structure: chosen.structure });
            }}>
              {choices.presets.map((choice) => <option key={choice.preset} value={choice.preset}>{choice.label}</option>)}
            </select>
          </label>
          <Slider label="Folders" value={profile.nesting} max={choices.max} names={NESTING}
            onChange={(nesting) => setProfile({ ...profile, nesting })} />
          <Slider label="Structure" value={profile.structure} max={choices.max} names={STRUCTURE}
            onChange={(structure) => setProfile({ ...profile, structure })} />
          <p className="instruction">You can change this later in Settings. Changing it never moves your notes.</p>
        </fieldset>
      )}
      {message && <p role="alert">{message}</p>}
      <div className="welcome-actions">
        <button type="submit" disabled={!folder || !profile || working}>Create vault</button>
        <button type="button" className="ghost" onClick={onCancel} disabled={working}>Back</button>
      </div>
    </form>
  );
}

/** The welcome screen; `onOpened` runs once a vault is open. */
export function Welcome({ host, onOpened }: { host: VaultHost; onOpened: () => void }) {
  const [vaults, setVaults] = useState<KnownVault[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  const refresh = () => host.listVaults().then(setVaults, (error) => setMessage(errorMessage(error)));
  useEffect(() => { void refresh(); }, [host]);

  async function open(location: string) {
    setWorking(true);
    setMessage("");
    try {
      await host.openFolder(location);
      onOpened();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  }

  const picker = host.pickFolder?.bind(host);
  const [deleting, setDeleting] = useState<KnownVault | null>(null);

  async function openOther() {
    const picked = await picker?.("Open a folder of notes");
    if (picked) await open(picked);
  }

  async function forget(vault: KnownVault) {
    setWorking(true);
    setMessage("");
    try {
      await host.forgetVault(vault.location);
      setDeleting(null);
      await refresh();
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  }

  return (
    <main className="welcome">
      <header className="welcome-head">
        <h1>Frostflake</h1>
        <p>Your notes, in plain files you own.</p>
      </header>
      {creating ? (
        <CreateVault host={host} onCancel={() => setCreating(false)} onDone={onOpened} />
      ) : (
        <section className="welcome-card" aria-label="Vaults">
          {vaults && vaults.length > 0 && (
            <>
              <h2>Recent vaults</h2>
              <ul className="welcome-vaults">
                {vaults.map((vault) => deleting?.id === vault.id ? (
                  <li key={vault.id} className="welcome-confirm" role="group" aria-label={`Delete ${vault.name}`}>
                    <span>Delete {vault.name} and all its notes from this app? This cannot be undone.</span>
                    <button type="button" className="danger" disabled={working} onClick={() => void forget(vault)}>
                      Delete
                    </button>
                    <button type="button" className="ghost" disabled={working} onClick={() => setDeleting(null)}>
                      Keep
                    </button>
                  </li>
                ) : (
                  <li key={vault.id}>
                    <button type="button" className="welcome-vault" disabled={working}
                      onClick={() => void open(vault.location)}>
                      <span className="welcome-vault-name">
                        {vault.name}
                        {!vault.writable && <span className="welcome-badge">Read-only</span>}
                      </span>
                      {picker && <small>{vault.location}</small>}
                    </button>
                    {host.forgetDeletes ? (
                      <button type="button" className="ghost" aria-label={`Delete ${vault.name}`}
                        title="Delete this vault and its notes from this browser" disabled={working}
                        onClick={() => setDeleting(vault)}>
                        Delete
                      </button>
                    ) : (
                      <button type="button" className="ghost" aria-label={`Remove ${vault.name} from this list`}
                        title="Remove from this list (the folder stays)" disabled={working}
                        onClick={() => void forget(vault)}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="welcome-actions">
            <button type="button" onClick={() => setCreating(true)} disabled={working}>Create a vault</button>
            {picker && (
              <button type="button" className="secondary" onClick={() => void openOther()} disabled={working}>
                Open a folder…
              </button>
            )}
          </div>
          {picker && (
            <p className="instruction">
              A folder from another app, such as Obsidian, opens read-only, so the two apps never write the same notes.
            </p>
          )}
          {message && <p role="alert">{message}</p>}
        </section>
      )}
    </main>
  );
}
