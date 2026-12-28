import { useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { inUse, planned, WayPage, Ways } from "./settings-parts";
import type { SyncGlance } from "./sync-view";

// The parts of Settings → Sync every app shares: the state card on top, the
// choices when sync is off, the steps of a setup and the folded extras.

const mark: Record<SyncGlance["tone"], IconName> = { ok: "check", busy: "sync", trouble: "alert", off: "device" };

/** The first thing on the page: is everything fine, and if not, what to do. */
export function SyncStatusCard({ glance, tooLarge = [], restore, onConfirmRestore }: {
  glance: SyncGlance; tooLarge?: string[];
  restore?: { old_sequence: number; new_sequence: number } | null; onConfirmRestore?: () => void;
}) {
  return (
    <section className="sync-card sync-glance" data-tone={glance.tone} aria-label={t("sync.glance.label", "Sync status")}>
      <div className="sync-glance-head">
        <span className="sync-mark"><Icon name={mark[glance.tone]} /></span>
        <div>
          <h3 role="status">{glance.title}</h3>
          {glance.lines.map((line) => <p key={line}>{line}</p>)}
          {glance.problem && <p className="sync-problem">{glance.problem}</p>}
        </div>
      </div>
      {restore && (
        <div className="sync-restore" role="alert">
          <p>{t("sync.restore.prompt", "The sync server's history is older than this device has seen. If you restored the server from a backup, confirm to continue. A malicious rollback needs the same confirmation: confirm only when you trust the restore.")}</p>
          <p>{t("sync.restore.sequences", "History sequence {old} on this device, {now} on the server.", { old: restore.old_sequence, now: restore.new_sequence })}</p>
          <button type="button" onClick={onConfirmRestore}>{t("sync.restore.confirm", "Confirm restore and continue")}</button>
        </div>
      )}
      {tooLarge.length > 0 && (
        <SyncFold className="sync-too-large" title={tooLarge.length === 1 ? t("sync.tooLargeOne", "1 file is too large to sync and stays on this device")
            : t("sync.tooLarge", "{count} files are too large to sync and stay on this device", { count: tooLarge.length })}><ul>{tooLarge.map((path) => <li key={path}>{path}</li>)}</ul></SyncFold>
      )}
    </section>
  );
}

export type SyncWay = "mesh" | "server";
/** Settings → Sync: the state on top, then who carries the notes. Each choice opens only its own settings. */
export function SyncWays({ status, now, start = null, mesh, server, ready = true }: {
  /** What stands above the choices is known. Until then nothing shows: a card that came later would push them away from under the pointer. */
  ready?: boolean;
  /** The state card and whatever waits for the user. */
  status: ReactNode;
  /** The way this vault syncs by; null when sync is off. */
  now: SyncWay | null;
  start?: SyncWay | null;
  /** What a choice opens, or why it cannot be chosen here. */
  mesh: { page: ReactNode } | { why: string }; server: { page: ReactNode } | { why: string };
}) {
  const [way, setWay] = useState<SyncWay | null>(start);
  if (!ready) return null;
  const titles = { mesh: t("sync.way.mesh", "Mesh sync"), server: t("sync.way.server", "Self-hosted") };
  const pages = { mesh, server };
  const parts = (one: SyncWay) => (now ?? ("page" in server ? "server" : "mesh")) === one ? "rules" : undefined;
  const open = way && pages[way];
  if (way && open && "page" in open) return <>
    {now === way && status}
    <WayPage key={way} title={titles[way]} back={t("sync.way.back", "Back to Sync")} parts={parts(way)} onBack={() => setWay(null)}>{open.page}</WayPage>
  </>;
  const tile = (id: SyncWay, icon: IconName, hint: string) => {
    const one = pages[id];
    return { id, icon, title: titles[id], hint: "why" in one ? one.why : hint, disabled: "why" in one, on: now === id, tag: now === id ? inUse : undefined, parts: parts(id) };
  };
  return <>
    {status}
    <Ways label={t("sync.ways", "How your devices sync")} onChoose={(id) => setWay(id as SyncWay)} ways={[
      { id: "frostflake", icon: "sync", title: t("sync.way.frostflake", "Frostflake sync"), hint: t("sync.way.frostflakeHint", "Your devices sync by themselves. Nothing to set up."), disabled: true, tag: planned },
      tile("mesh", "devices", t("sync.way.meshHint", "Straight between your own devices, without a server.")),
      tile("server", "server", t("sync.way.serverHint", "Through a sync server you run. Works from anywhere, also in the browser.")),
    ]} />
  </>;
}

export type SyncOption = { icon: IconName; title: string; hint: string; onChoose: () => void };

/** Big choices, one under another. The whole tile is the button; its name is the title alone. */
export function SyncOptions({ options }: { options: SyncOption[] }) {
  return (
    <ul className="sync-options">
      {options.map((option, index) => (
        <li key={option.title}>
          <span className="sync-mark"><Icon name={option.icon} /></span>
          <div>
            <button type="button" aria-describedby={`sync-option-${index}`} onClick={option.onChoose}>{option.title}</button>
            <p id={`sync-option-${index}`}>{option.hint}</p>
          </div>
          <Icon name="chevron" />
        </li>
      ))}
    </ul>
  );
}

/** Where a setup is: the current step, those done and those to come. */
export function SyncSteps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="sync-steps" aria-label={t("sync.steps", "Setup steps")}>
      {steps.map((step, index) => (
        <li key={step} data-done={index < current || undefined} aria-current={index === current ? "step" : undefined}>
          <i aria-hidden="true">{index < current ? <Icon name="check" /> : index + 1}</i>{step}
        </li>
      ))}
    </ol>
  );
}

/** Something few people need, closed until asked for. */
export function SyncFold({ title, className = "", open, children }: { title: string; className?: string; open?: boolean; children: ReactNode }) {
  return <details className={`sync-fold ${className}`} open={open}><summary><Icon name="chevron" />{title}</summary><div className="sync-fold-body">{children}</div></details>;
}
