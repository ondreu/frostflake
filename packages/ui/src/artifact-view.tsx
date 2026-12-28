import { newId } from "./id.ts";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { ArtifactRecord, ArtifactSelection, ArtifactSnapshot, ArtifactStateEdit } from "./artifact-types";
import { ArtifactRunner, clearArtifactDrafts, type ArtifactIdle } from "./artifact-runner";
import { createArtifactBridgeGuard } from "./hearth-bridge-guard";
import { artifactAsks, describeAsks, newAsks, sendsNotes } from "./artifact-asks.ts";
import { TEMPLATE_CODE, VAULT_CHANGE, VAULT_READ, vaultAccess, type VaultAccess } from "./artifact-vault-names.ts";
import { createUndoGroups, type UndoGroup } from "./artifact-undo.ts";
import type { VaultCalls } from "./artifact-vault-calls.ts";
import { clickRefusal, type ClickRefusal } from "./artifact-gesture.ts";
import { clearArtifactRuns, noteRun, noteRunError } from "./artifact-runs.ts";
import { stopText } from "./artifact-stops.ts";
import { artifactNetworkUrl, fetchArtifactText } from "./artifact-network";
import {
  allowedAsks, grantArtifactPermission, hasArtifactPermission, hasVaultArtifactPermission, subscribeArtifactPermissions,
  type ArtifactAction, type ArtifactCapability,
} from "./artifact-permissions";
import { vaultPermissionCopy } from "./artifact-grants.ts";
import type { VaultManifest } from "./artifact-vault-api.ts";
type VaultApiModule = typeof import("./artifact-vault-api.ts");
type VaultBinding = { manifest: VaultManifest; module: VaultApiModule; digest: string; label: string };
import type { ArtifactFence } from "./fence-info";
import type { HearthCard } from "./hearth-types";
import { getHearthTemplate, hearthSourceWithoutState, isTrustedHearthTemplate, normalizeHearthTemplateSource } from "./hearth-templates";
import { hearthTemplateMayAutorun } from "./hearth-autorun";
import { builtInMay } from "./hearth-builtin-access";
import { useDailySettings } from "./ai-daily";
import { FullScreen } from "./fullscreen";
import { errorMessage, type Json, type NoteHost } from "./host";
import { t } from "./i18n";
import { shownName } from "./note-names.ts";

export const ArtifactRuntimeContext = createContext<{
  vaultKey?: string;
  recent?: readonly string[];
  refresh?: number;
  /** A page changed this file: what shows it reads it again. */
  changed?: (path: string) => void;
}>({});

type ArtifactRequest = { method: string; args: unknown[]; gesture: boolean; event?: string; asking?: (open: boolean) => void; refusal?: ClickRefusal };
const MAX_RECORD_INPUT = 16 * 1024;
const MAX_RECORDS = 1000;
const MAX_SESSION_ARTIFACTS = 100;
const sessionArtifacts = new Map<string, { hash: string; revision: string; records: ArtifactRecord[] }>();

/** Drop runtime-only state when the owning vault closes. */
export function clearArtifactSession(vaultKey?: string) {
  clearArtifactDrafts();
  clearArtifactRuns();
  if (vaultKey === undefined) {
    sessionArtifacts.clear();
    return;
  }
  const prefix = `${vaultKey}\u0000`;
  for (const key of sessionArtifacts.keys()) if (key.startsWith(prefix)) sessionArtifacts.delete(key);
}

function saveSessionArtifact(key: string, value: { hash: string; revision: string; records: ArtifactRecord[] }) {
  sessionArtifacts.delete(key);
  sessionArtifacts.set(key, value);
  while (sessionArtifacts.size > MAX_SESSION_ARTIFACTS) sessionArtifacts.delete(sessionArtifacts.keys().next().value!);
}

function fault(code: string) {
  return { kind: "failed" as const, code };
}

function valueRecord(device: string, value: unknown): ArtifactRecord {
  const id = newId();
  let record: ArtifactRecord;
  if (value && typeof value === "object" && Object.keys(value).length === 1
    && "del" in value && typeof value.del === "string" && value.del) {
    record = { id, del: value.del };
  } else {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw fault("invalid_record");
    record = { id, ts: new Date().toISOString(), d: device, v: JSON.parse(serialized) as Json };
  }
  if (new TextEncoder().encode(JSON.stringify(record).replaceAll("<", "\\u003c")).length > MAX_RECORD_INPUT) {
    throw fault("state_full");
  }
  return record;
}

function deviceId() {
  const key = "frostflake.artifact-device";
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    const id = newId();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return newId();
  }
}

function permissionText(artifactId: string, title: string, capability: ArtifactCapability, summary?: string): string {
  return summary
    ? t("artifact.permissionAction", "{artifact} asks: {summary}", { artifact: title || artifactId, summary })
    : t("artifact.permissionGrant", "Allow {artifact} to use {capability}?", { artifact: title || artifactId, capability });
}

async function hashSource(source: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function artifactStateRecords(source: string): ArtifactRecord[] {
  const lines = source.split(/(?<=\n)/);
  let inState = false;
  const records: ArtifactRecord[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '<script type="application/json" data-frostflake-state="ndjson">') { inState = true; continue; }
    if (inState && line === "</script>") break;
    if (!inState || !line) continue;
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      if (typeof value.id !== "string") continue;
      if (typeof value.del === "string" && value.del) records.push({ id: value.id, del: value.del });
      else if (typeof value.ts === "string" && typeof value.d === "string" && "v" in value) {
        records.push(value as ArtifactRecord);
      }
    } catch { /* malformed records remain source bytes and are skipped */ }
  }
  const deleted = new Set(records.flatMap((record) => "del" in record ? [record.del] : []));
  return records.filter((record) => !("del" in record) && !deleted.has(record.id));
}

export function ArtifactView({ host, path, selection, fence, fallbackSource = "", hearthId, visible,
  templateId, allowTemplateAutorun = false, frequentNotes, selectedNotePath, onOpenNote, onOpenTasks,
  onVaultChanged, onTemplateAutorun, embedded = false, sessionOnly = false, ephemeralPermissions = false, titleOverride, profileOverride, onHeartbeat, onWatchdogTick, onRest, onUndo, refreshKey, keepDrafts = false, fit = false, idle }: {
  host: NoteHost;
  path?: string;
  selection?: ArtifactSelection;
  fence?: ArtifactFence;
  /** What a page shows that does not run its scripts. */
  idle?: ArtifactIdle;
  /** As tall as its content, where nothing else says how tall. */
  fit?: boolean;
  fallbackSource?: string;
  hearthId?: string;
  /** Whether it is in sight, where what holds the page knows; else the page finds out itself. */
  visible?: boolean;
  templateId?: string;
  allowTemplateAutorun?: boolean;
  frequentNotes?: readonly string[];
  selectedNotePath?: string;
  onOpenNote?: (path: string) => Promise<void> | void;
  onOpenTasks?: () => Promise<void> | void;
  onVaultChanged?: () => void;
  /** Hearth offers Undo in one place for all cards; without this the artifact shows its own button. */
  onUndo?: (undo: () => Promise<unknown>, action: ArtifactAction | "vault", said?: string) => void;
  /** Changes when a card should read the vault again. */
  refreshKey?: string | number;
  onTemplateAutorun?: () => void;
  /** Keep grants in memory for externally opened read-only cards. */
  ephemeralPermissions?: boolean;
  onHeartbeat?: () => void;
  onWatchdogTick?: () => void;
  onRest?: () => void;
  /** Keep half-written text while the page is off screen. */
  keepDrafts?: boolean;
  embedded?: boolean;
  sessionOnly?: boolean;
  titleOverride?: string;
  profileOverride?: "plain" | "preact-htm";
}) {
  const { vaultKey, recent, refresh, changed: fileChanged } = useContext(ArtifactRuntimeContext);
  const daily = useDailySettings();
  const dailyRef = useRef(daily);
  dailyRef.current = daily;
  const title = titleOverride || fence?.title || t("artifact.html", "HTML artifact");
  const at = selection?.kind === "inline" ? selection.fenceStartByte : null;
  const target = useMemo<ArtifactSelection>(() => at === null ? { kind: "file" } : { kind: "inline", fenceStartByte: at }, [at]);
  const [snapshot, setSnapshot] = useState<ArtifactSnapshot | null>(null);
  const current = useRef<ArtifactSnapshot | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [permissionVersion, setPermissionVersion] = useState(0);
  // Cards ask in the app, not with a native confirm dialog: the question is
  // readable, stays with the card, and can be answered with a plain Allow.
  const [permissionPrompt, setPermissionPrompt] = useState<{ text: string; heading?: string; answer: (allowed: boolean) => void } | null>(null);
  const askPermission = useCallback((text: string, heading?: string) => new Promise<boolean>((resolve) => {
    setPermissionPrompt({ text, heading, answer: resolve });
  }), []);
  const [vaultApi, setVaultApi] = useState<VaultBinding | null>(null);
  // A card that was told no does not ask again by itself; only pressing
  // something in it brings the question back.
  const refused = useRef(new Set<string>());
  const vaultReady = useRef<Promise<void> | null>(null);
  const vaultApiRef = useRef<VaultBinding | null>(null);
  const [undo, setUndo] = useState<{ text: string; run: () => Promise<unknown>; group?: UndoGroup } | null>(null);
  const [undone, setUndone] = useState("");
  const recentRef = useRef(recent);
  recentRef.current = recent;
  const bridgeInputs = useRef({ frequentNotes, selectedNotePath, onOpenNote, onOpenTasks, onVaultChanged, onUndo, fileChanged });
  bridgeInputs.current = { frequentNotes, selectedNotePath, onOpenNote, onOpenTasks, onVaultChanged, onUndo, fileChanged };
  const vaultCalls = useRef<{ host: NoteHost; calls: VaultCalls } | null>(null);
  /** Vault changes run one after another, so that each is planned on what the one before wrote. */
  const changes = useRef<Promise<unknown>>(Promise.resolve());
  const gestures = useRef(createUndoGroups());
  const allowAddresses = useRef<(hosts: string[]) => Promise<boolean>>(async () => false);
  const forgiven = useRef(new Set<string>());
  const clickAsking = useRef<((open: boolean) => void) | null>(null);
  const vaultQuestion = useRef<Promise<boolean> | null>(null);
  const hash = snapshot?.trustRevision;
  const source = snapshot?.source;
  // Inline fences lack persistent IDs. Including their cleaned content guards
  // against reusing another fence's grant when a note is reorganized.
  const instance = hearthId ? `hearth:${hearthId}` : at === null ? path ?? "" : `${path ?? ""}#artifact:${at}:${hash ?? ""}:${fence?.profile ?? "plain"}`;
  const device = useRef<string | null>(null);
  const sessionKey = `${vaultKey ?? ""}\u0000${instance}`;
  const sessionState = useRef<{ hash: string; revision: string; records: ArtifactRecord[] } | null>(sessionArtifacts.get(sessionKey) ?? null);
  const sessionPermissions = useRef(new Set<ArtifactCapability>());
  const sessionRun = useRef<ReturnType<typeof allowedAsks>>(null);
  const permissionVaultKey = ephemeralPermissions ? undefined : vaultKey;
  const previousVaultKey = useRef(vaultKey);

  useEffect(() => {
    const previous = previousVaultKey.current;
    if (previous !== vaultKey) {
      for (const key of sessionArtifacts.keys()) if (key.startsWith(`${previous ?? ""}\u0000`)) sessionArtifacts.delete(key);
      previousVaultKey.current = vaultKey;
    }
  }, [vaultKey]);

  async function readCurrentArtifact(): Promise<ArtifactSnapshot> {
    if (hearthId && sessionOnly && fallbackSource) {
      const source = hearthSourceWithoutState(fallbackSource);
      if (source === null) throw fault("invalid_state_section");
      const trustRevision = await hashSource(source);
      const local = sessionState.current?.hash === trustRevision ? sessionState.current : null;
      return {
        source, byteLen: new TextEncoder().encode(fallbackSource).length,
        trustRevision, stateRevision: local?.revision ?? `session:${trustRevision}`,
        records: local?.records ?? artifactStateRecords(fallbackSource), fileRevision: `session:${trustRevision}`,
      };
    }
    if (hearthId && host.hearthArtifactRead) {
      const saved = await host.hearthArtifactRead(hearthId);
      // A vault seeded on current main holds the raw Rust template, while the
      // trusted source carries the current copy. Upgrade only that seed in
      // memory, keeping the host's revisions so writes still target the file.
      const source = templateId ? normalizeHearthTemplateSource(templateId, saved.source) : saved.source;
      return source === saved.source ? saved : { ...saved, source };
    }
    if (!hearthId && path && host.readArtifact) return host.readArtifact(path, target);
    if (hearthId && fallbackSource) {
      const source = hearthSourceWithoutState(fallbackSource);
      if (source === null) throw fault("invalid_state_section");
      const trustRevision = await hashSource(source);
      const local = sessionState.current?.hash === trustRevision ? sessionState.current : null;
      return {
        source, byteLen: new TextEncoder().encode(fallbackSource).length,
        trustRevision, stateRevision: local?.revision ?? `session:${trustRevision}`,
        records: local?.records ?? artifactStateRecords(fallbackSource), fileRevision: `session:${trustRevision}`,
      };
    }
    throw fault("artifact_unavailable");
  }

  useEffect(() => {
    sessionState.current = sessionArtifacts.get(sessionKey) ?? null;
  }, [sessionKey]);

  useEffect(() => subscribeArtifactPermissions(() => setPermissionVersion((v) => v + 1)), []);
  // The vault API is a separate lazy chunk: only cards with a trusted manifest load it.
  useEffect(() => {
    let live = true;
    setVaultApi(null);
    vaultApiRef.current = null;
    if (!source || !source.includes("application/frostflake-manifest+json")) return;
    let ready: () => void = () => {};
    vaultReady.current = new Promise<void>((resolve) => { ready = resolve; });
    void import("./artifact-vault-api.ts").then(async (module) => {
      const manifest = module.parseVaultManifest(source);
      if (!manifest) return;
      const info = module.describeVaultManifest(manifest);
      const digest = await module.scopeDigest(manifest);
      const label = info.kind === "csv"
        ? `${info.path} · columns ${info.read.join(", ")} (key ${info.keyColumn}, last ${info.maxDays} days)`
        : `Daily notes · read: ${info.read.join(", ")} (last ${info.maxDays} days); write: ${info.write.join(", ")}`;
      if (live) {
        const binding: VaultBinding = { manifest, module, digest, label };
        vaultApiRef.current = binding;
        setVaultApi(binding);
      }
    }).catch(() => { /* a malformed manifest grants nothing */ }).finally(ready);
    return () => { live = false; };
  }, [source]);

  function permissionKey(capability: string): ArtifactCapability {
    const binding = vaultApiRef.current ?? vaultApi;
    const key = binding && binding.module.isVaultCapability(capability) ? `${capability}\u0000${binding.digest}` : capability;
    // Session-only keys are internal; persisted grants always use the exact capability string.
    return key as ArtifactCapability;
  }

  async function approveVault(): Promise<boolean> {
    const binding = vaultApiRef.current ?? vaultApi;
    if (!binding || !hash || !permitted("run")) return false;
    const info = binding.module.describeVaultManifest(binding.manifest);
    const copy = vaultPermissionCopy(info);
    if (refused.current.has("vault")) return false;
    const text = t("artifact.vaultPermissionPrompt",
      "{artifact} wants to use {target}.\n• {read}, up to {days} days back.\n• {write}.\nIt cannot open other files, change other text, columns or properties, or choose paths. If a file changes after it was read, the write is refused. You will be asked again if this card's code changes.\nAllow?",
      { artifact: title || instance, target: copy.target, read: copy.read, write: copy.write, days: String(info.maxDays) });
    if (!await askPermission(text)) { refused.current.add("vault"); return false; }
    // Taken back in Settings, or changed, while the question was open.
    if (current.current?.trustRevision !== hash || !permitted("run")) return false;
    for (const capability of binding.manifest.capabilities.map((item) => item.name)) {
      if (permissionVaultKey) grantArtifactPermission(permissionVaultKey, instance, capability as ArtifactCapability, hash, binding.digest, binding.label);
      else sessionPermissions.current.add(permissionKey(capability));
    }
    setPermissionVersion((version) => version + 1);
    return true;
  }
  useEffect(() => {
    let live = true;
    if (!(hearthId ? host.hearthArtifactRead || fallbackSource : host.readArtifact && path)) return;
    const was = current.current;
    readCurrentArtifact().then((next) => {
      // Data the page saved meanwhile is newer than what was read here.
      if (!live || current.current !== was) return;
      current.current = next;
      setSnapshot(next);
      setMessage(null);
    }, (error) => {
      if (!live) return;
      current.current = null;
      setSnapshot(null);
      setMessage(errorMessage(error) ?? t("artifact.readFailed", "The artifact could not be read."));
    });
    return () => { live = false; };
    // A card that follows a file reads it again after any change in the vault.
  }, [host, path, target, hearthId, fallbackSource, sessionOnly, refresh, path ? refreshKey : ""]);

  const templateTrusted = useMemo(() => Boolean(hearthId && templateId && snapshot && isTrustedHearthTemplate(templateId, snapshot.source)),
    [hearthId, templateId, snapshot?.source]);
  // A changed page may ask for more than the user allowed the one before. Then
  // it waits: old permissions never carry new requests along.
  const allowedNow = () => !hash ? null : permissionVaultKey ? allowedAsks(permissionVaultKey, instance) : sessionRun.current;
  // Read at each request too: the bridge lives longer than one picture of this view.
  const asksMore = () => {
    const last = allowedNow();
    return last && last.contentHash !== hash && source && !templateTrusted ? newAsks(source, last.asks) : [];
  };
  const allowed = allowedNow();
  const changed = Boolean(allowed && allowed.contentHash !== hash);
  const more = asksMore();
  const waiting = more.length
    ? { text: t("artifact.changedAsksMore", "This page was changed and now also asks for this: {asks}. It waits for your OK.", { asks: describeAsks(more).map((ask) => ask.text).join("; ") }), run: t("artifact.runNew", "Run the new version") }
    : changed && permissionVaultKey && !hasArtifactPermission(permissionVaultKey, instance, "run", hash)
      ? { text: t("artifact.changedSince", "This page was changed since you allowed it to run."), run: t("artifact.runNew", "Run the new version") }
      : undefined;
  // Allowed before the app kept what a page asks for: the version it was allowed for says it.
  useEffect(() => {
    if (permissionVaultKey && hash && source && allowed && !allowed.known && allowed.contentHash === hash) {
      grantArtifactPermission(permissionVaultKey, instance, "run", hash, undefined, undefined, artifactAsks(source));
    }
  }, [permissionVaultKey, hash, source, instance, allowed?.known]);
  const bridge = useMemo(() => createArtifactBridgeGuard({
    host,
    vaultApi: () => {
      const binding = vaultApiRef.current ?? vaultApi;
      return binding ? { manifest: binding.manifest, module: binding.module } : undefined;
    },
    artifactId: instance,
    contentHash: () => hash ?? "",
    vaultKey: vaultKey ?? "",
    hasPermission: (capability) => permitted(capability),
    approveAction: async (capability, summary) => {
      const binding = vaultApiRef.current ?? vaultApi;
      if (binding && binding.module.isVaultCapability(capability)) return approveVault();
      if (refused.current.has(capability)) return false;
      if (!hash || !permitted("run") || !await askPermission(permissionText(instance, title, capability, summary))) { refused.current.add(capability); return false; }
      // Taken back in Settings while the question was open.
      if (!permitted("run")) return false;
      if (permissionVaultKey) grantArtifactPermission(permissionVaultKey, instance, capability, hash);
      else sessionPermissions.current.add(capability);
      return permitted(capability);
    },
    recentNotes: async () => (recentRef.current ?? [])
      .filter((entry) => /\.md$/i.test(entry) && !entry.split("/").some((part) => part.startsWith(".")))
      .map((entry) => ({ path: entry, title: shownName(entry) })),
    get frequentNotes() { return bridgeInputs.current.frequentNotes; },
    get selectedNotePath() { return bridgeInputs.current.selectedNotePath; },
    openNote: (path) => {
      const callback = bridgeInputs.current.onOpenNote;
      if (!callback) throw new Error("Note navigation is unavailable.");
      return callback(path);
    },
    onOpenTasks: () => {
      const callback = bridgeInputs.current.onOpenTasks;
      if (!callback) throw new Error("The task list is unavailable.");
      return callback();
    },
    onVaultChanged: () => bridgeInputs.current.onVaultChanged?.(),
    dailySettings: () => dailyRef.current,
    onUndoAvailable: (undoAction, name) => {
      if (bridgeInputs.current.onUndo) bridgeInputs.current.onUndo(undoAction, name);
      else setUndo({ text: name === "toggle-task" ? t("hearth.done.task", "Task updated.") : t("hearth.done.other", "Note saved."), run: undoAction });
    },
  }), [host, permissionVaultKey, hash, instance, title, templateTrusted]);

  // Token authority is checked again by the bridge on every action. Clearing
  // on every permission write would erase note/task tokens immediately after
  // the user grants the query that created them.
  useEffect(() => { bridge.clearTokens(); }, [bridge]);

  function permitted(capability: ArtifactCapability): boolean {
    if (!hash) return false;
    if (capability === "run" && asksMore().length) return false;
    if (capability !== "run" && builtInMay(templateId, templateTrusted, permitted("run"), capability, bridgeInputs.current.selectedNotePath)) return true;
    // For this code only, whoever keeps the answer.
    if (!permissionVaultKey && (capability === VAULT_READ || capability === VAULT_CHANGE)) {
      return [capability, VAULT_CHANGE].some((one) => sessionPermissions.current.has(`${one}\u0000${hash}` as ArtifactCapability));
    }
    const binding = vaultApiRef.current ?? vaultApi;
    if (binding && binding.module.isVaultCapability(capability)) {
      return permissionVaultKey
        ? hasVaultArtifactPermission(permissionVaultKey, instance, capability, hash, binding.digest)
        : sessionPermissions.current.has(permissionKey(capability));
    }
    return permissionVaultKey
      ? hasArtifactPermission(permissionVaultKey, instance, capability, hash)
      : sessionPermissions.current.has(capability);
  }

  function allowRun() {
    if (!hash) return;
    const asks = artifactAsks(source ?? "");
    if (permissionVaultKey) grantArtifactPermission(permissionVaultKey, instance, "run", hash, undefined, undefined, asks);
    else {
      sessionPermissions.current.add("run");
      sessionRun.current = { asks, contentHash: hash, known: true };
    }
  }

  const profile = profileOverride ?? fence?.profile;
  // Hearth passes profileOverride "plain" for every non-Preact card; the
  // autorun gate keys on the Preact profile (see hearth-autorun.ts).

  useEffect(() => {
    if (!hearthId || !hearthTemplateMayAutorun(profile, templateTrusted, allowTemplateAutorun) || !hash) return;
    if (permitted("run")) return;
    onTemplateAutorun?.();
    allowRun();
    if (!permissionVaultKey) setPermissionVersion((version) => version + 1);
  }, [hearthId, templateTrusted, allowTemplateAutorun, hash, permissionVaultKey, instance, onTemplateAutorun]);

  async function onRequest(request: ArtifactRequest) {
    // Each thing the user does may ask once more; the calls of one do not ask again and again.
    if (request.gesture && !(request.event && forgiven.current.has(request.event))) {
      refused.current.clear();
      if (request.event) forgiven.current.add(request.event);
      if (forgiven.current.size > 100) forgiven.current.delete(forgiven.current.values().next().value!);
    }
    // A trusted card can call the bridge before its lazy manifest module has
    // loaded; wait for the host-side parse instead of answering "no scope".
    if (!vaultApiRef.current && source?.includes("application/frostflake-manifest+json")) await vaultReady.current;
    if (!permitted("run") || !hash) throw fault("permission_denied");
    // No vault scope is needed: this is the host's own write consent state.
    if (request.method === "host.can-write" && request.args.length === 0) return (await host.capabilities()).write;
    // The clock and its time zones say nothing about the vault or its owner's notes.
    if (request.method === "host.clock" || request.method === "host.cities") {
      const zones = await import("./artifact-clock.ts");
      return request.method === "host.clock" ? zones.clock(request.args[0]) : zones.cities(request.args[0]);
    }
    if (request.method === "network.get" && request.args.length === 1) {
      const url = artifactNetworkUrl(request.args[0], window.location.href);
      if (!url || (!permitted(`network:${url.host}`) && (!request.gesture || !await allowNetwork([url.host])))) {
        throw fault(request.gesture || !url ? "permission_denied" : clickRefusal(request.method, request.refusal));
      }
      return fetchArtifactText(url, () => permitted("run") && permitted(`network:${url.host}`));
    }
    const access = vaultAccess(request.method);
    if (access) return vaultRequest(request, access);
    if (request.method === "action.open-note" && request.gesture && permitted(VAULT_READ)) {
      // A page that reads the vault names a note by its path.
      const named = (request.args[0] as { token?: unknown } | undefined)?.token;
      const found = typeof named === "string" ? await (await callsOf()).find(named) : null;
      if (found) {
        if (!bridgeInputs.current.onOpenNote) throw fault("Notes cannot be opened from here.");
        await bridgeInputs.current.onOpenNote(found);
        return { opened: true, title: shownName(found) };
      }
    }
    if (!request.method.startsWith("state.")) {
      const [type, name, extra] = request.method.split(".");
      if ((type !== "query" && type !== "action") || !name || extra || request.args.length > 1) throw fault("invalid_request");
      // The narrow calls write as well: no way round the question about addresses.
      if (type === "action" && permitted(VAULT_READ)) {
        clickAsking.current = request.asking ?? null;
        await (await callsOf()).narrow(name, request.args).catch((error: unknown) => { throw fault(String((error as Error).message)); });
      }
      const reply = await bridge.dispatch({ type, name, args: request.args[0] }, { trustedGesture: request.gesture, refusal: request.refusal });
      if (!reply.ok) throw fault(reply.error);
      return reply.data;
    }
    const before = current.current;
    if (!before || before.trustRevision !== hash || (!hearthId && (!path || !host.readArtifact))) throw fault("state_unavailable");
    if (request.method === "state.get" && !request.args.length) {
      const latest = await readCurrentArtifact();
      current.current = latest;
      setSnapshot(latest);
      if (latest.trustRevision !== hash) throw fault("artifact_changed");
      if (sessionState.current?.hash === hash && (sessionOnly || !(await host.capabilities()).write)) {
        const { records, revision } = sessionState.current;
        return { records, revision, sessionOnly: true };
      }
      return { records: latest.records, revision: latest.stateRevision ?? "" };
    }
    if (permitted(VAULT_READ)) await inPlace();
    // In a template these words would be filled in with it.
    if (permitted(VAULT_READ) && path && !/\.html?$/i.test(path) && TEMPLATE_CODE.test(JSON.stringify(request.args))) throw fault("A page that reads the vault cannot save template code such as {{…}} in a note.");
    const canPersist = hearthId ? Boolean(host.hearthArtifactWrite) : Boolean(path && host.writeArtifactState);
    if (!request.gesture) throw fault(clickRefusal(request.method, request.refusal));
    device.current ??= deviceId();
    let edit: ArtifactStateEdit;
    if (request.method === "state.append" && request.args.length === 1) {
      edit = { kind: "append", record: valueRecord(device.current, request.args[0]) };
    } else if (request.method === "state.replace" && request.args.length === 2
      && Array.isArray(request.args[0]) && request.args[0].length <= MAX_RECORDS && typeof request.args[1] === "string") {
      const local = sessionState.current;
      const previous = new Map((local?.hash === hash ? local.records : before.records).map((record) => [record.id, record]));
      edit = {
        kind: "replace", expectedStateRevision: request.args[1],
        records: request.args[0].map((record: unknown) => {
          if (record && typeof record === "object" && "id" in record && typeof record.id === "string" && "v" in record) {
            const known = previous.get(record.id);
            if (known && "v" in known) {
              const replacement = valueRecord(device.current!, record.v);
              if ("v" in replacement) return { ...known, v: replacement.v };
            }
          }
          return valueRecord(device.current!, record);
        }),
      };
    } else {
      throw fault("invalid_request");
    }
    if (!canPersist || sessionOnly || !(await host.capabilities()).write) {
      const local = sessionState.current?.hash === hash ? sessionState.current : null;
      const revision = local?.revision ?? before.stateRevision;
      const records = local?.records ?? before.records;
      if (edit.kind === "replace" && edit.expectedStateRevision !== revision) {
        throw { ...fault("state_conflict"), records, revision };
      }
      const appended = edit.kind === "append" ? [...records, edit.record] : edit.records;
      if (new TextEncoder().encode(JSON.stringify(appended)).length > 256 * 1024) throw fault("state_full");
      const deleted = new Set(appended.flatMap((item) => "del" in item ? [item.del] : []));
      const saved = appended.filter((item) => !("del" in item) && !deleted.has(item.id));
      const next = { hash, revision: newId(), records: saved };
      sessionState.current = next;
      saveSessionArtifact(sessionKey, next);
      return edit.kind === "append"
        ? { ...edit.record, revision: next.revision, sessionOnly: true }
        : { records: next.records, revision: next.revision, sessionOnly: true };
    }
    try {
      const next = hearthId
        ? await host.hearthArtifactWrite!(hearthId, before.fileRevision, edit)
        : await host.writeArtifactState!(path!, target, before.fileRevision, edit);
      current.current = next;
      setSnapshot(next);
      return edit.kind === "append"
        ? { ...edit.record, revision: next.stateRevision }
        : { records: next.records, revision: next.stateRevision };
    } catch (error) {
      const failure = error as { kind?: string; code?: string };
      if (failure.kind !== "conflict" && failure.code !== "state_conflict") throw error;
      const latest = await readCurrentArtifact();
      current.current = latest;
      setSnapshot(latest);
      throw { ...fault("state_conflict"), records: latest.records, revision: latest.stateRevision };
    }
  }

  async function callsOf(): Promise<VaultCalls> {
    if (vaultCalls.current?.host !== host) {
      const { createVaultCalls } = await import("./artifact-vault-calls.ts");
      vaultCalls.current = { host, calls: createVaultCalls(host, () => dailyRef.current, (hosts) => allowAddresses.current(hosts)) };
    }
    return vaultCalls.current!.calls;
  }

  /** The hosts this page may reach, or will ask for. */
  function hostsOf(): string[] {
    const held = permissionVaultKey ? allowedAsks(permissionVaultKey, instance)?.asks ?? [] : [];
    return [...new Set([...artifactAsks(source ?? ""), ...held].filter((ask) => ask.startsWith("network:")).map((ask) => ask.slice("network:".length)))];
  }

  /** Asks once for all the page needs: whoever changes the vault is asked for both at the first read. */
  async function askVault(needed: VaultAccess): Promise<boolean> {
    const asks = artifactAsks(source ?? "");
    const wanted = needed === VAULT_CHANGE || asks.includes(VAULT_CHANGE) && (await host.capabilities()).write ? VAULT_CHANGE : VAULT_READ;
    if (refused.current.has(wanted)) return false;
    // The page's own name: that of its file, else its title.
    const name = titleOverride || fence?.title || (path && /\.html?$/i.test(path) ? path.slice(path.lastIndexOf("/") + 1).replace(/(\.artifact)?\.html?$/i, "") : title);
    const heading = wanted === VAULT_CHANGE ? t("artifact.vaultChangeAsk", "Let “{artifact}” read and change your vault?", { artifact: name }) : t("artifact.vaultReadAsk", "Let “{artifact}” read your vault?", { artifact: name });
    const hosts = hostsOf(), leak = sendsNotes([wanted, ...asks], hosts);
    const text = [
      // First, because it matters most.
      ...(leak ? [leak] : []),
      t("artifact.vaultReadWhat", "It can read all your notes, tasks, properties and file names."),
      ...(wanted === VAULT_CHANGE ? [t("artifact.vaultChangeWhat", "When you press, drop or send something in it, it can change, create and move notes and tasks, or put them in the Trash. You can undo each time.")] : []),
      `${t("artifact.vaultNever", "Hidden folders, settings, keys and AI chats stay closed to it.")} ${permissionVaultKey ? t("artifact.vaultKept", "If its code changes, it asks again. You can take this back in Settings.") : t("artifact.vaultSession", "This holds until you close the page.")}`,
    ].join("\n\n");
    if (!await askPermission(text, heading)) { refused.current.add(wanted); return false; }
    // Taken back in Settings, or changed, while the question was open.
    if (!hash || current.current?.trustRevision !== hash || !permitted("run")) return false;
    if (permissionVaultKey) grantArtifactPermission(permissionVaultKey, instance, wanted, hash);
    else sessionPermissions.current.add(`${wanted}\u0000${hash}` as ArtifactCapability);
    return permitted(needed);
  }

  async function inPlace() {
    if (path && !/\.html?$/i.test(path)) await (await callsOf()).place(path).catch((error: unknown) => { throw fault(String((error as Error).message)); });
  }
  async function vaultRequest(request: ArtifactRequest, access: VaultAccess): Promise<unknown> {
    await inPlace();
    const checked = await bridge.beforeRequest(request.method, request.gesture);
    if (!checked.ok) throw fault(checked.error);
    if (access === VAULT_CHANGE) {
      if (!request.gesture || !request.event) throw fault(clickRefusal(request.method, request.refusal));
      if (!(await host.capabilities()).write) throw fault("This vault is read-only, so nothing was changed.");
    }
    // Several calls at the start ask one question.
    while (!permitted(access) && vaultQuestion.current) await vaultQuestion.current;
    if (!permitted(access)) {
      request.asking?.(true);
      vaultQuestion.current = askVault(access).finally(() => { vaultQuestion.current = null; request.asking?.(false); });
      if (!await vaultQuestion.current) throw fault("Permission denied.");
    }
    const calls = await callsOf();
    const say = (error: unknown) => fault(String((error as Error)?.message || (error as { code?: string })?.code || "The vault did not answer."));
    if (access === VAULT_READ) return calls.read(request.method, request.args).catch((error: unknown) => { throw say(error); });
    const turn = changes.current.then(async () => {
      if (!permitted("run") || !permitted(VAULT_CHANGE)) throw fault("Permission denied.");
      clickAsking.current = request.asking ?? null;
      const done = await calls.change(request.method, request.args).catch((error: unknown) => { throw say(error); });
      if (done.undo) {
        offerVaultUndo(request.event!, done.title, done.undo);
        for (const path of done.paths) bridgeInputs.current.fileChanged?.(path);
        bridgeInputs.current.onVaultChanged?.();
      }
      return done.data;
    });
    changes.current = turn.catch(() => {});
    return turn;
  }

  /** One gesture, one Undo: what it changed is taken back together, the last first. */
  function offerVaultUndo(event: string, changeTitle: string, undoOne: () => Promise<void>) {
    offerUndo(gestures.current.add(event, changeTitle, undoOne));
  }
  function offerUndo(offered: UndoGroup) {
    const run = async () => {
      const back = changes.current.then(async () => {
        // Changes that came while this Undo waited belong to it as well.
        const group = gestures.current.whole(offered), count = group.undos.length;
        try {
          await gestures.current.takeBack(group);
          setUndo((shown) => shown && shown.group && gestures.current.whole(shown.group) === group ? null : shown);
        } catch (error) {
          // What is left can be tried again.
          offerUndo(group);
          if (group.undos.length === count) throw error;
          throw new Error(t("artifact.undoPart", "{done} of {count} changes were undone. {problem}", { done: count - group.undos.length, count, problem: errorMessage(error) }));
        } finally { bridgeInputs.current.onVaultChanged?.(); bridgeInputs.current.fileChanged?.(""); }
      });
      changes.current = back.catch(() => {});
      return back;
    };
    const said = offered.undos.length === 1 ? offered.title : t("artifact.changesMade", "{count} changes made.", { count: offered.undos.length });
    if (bridgeInputs.current.onUndo) bridgeInputs.current.onUndo(run, "vault", said);
    else { setUndone(""); setUndo({ text: said, run, group: offered }); }
  }

  /** A page that reads the vault wants to write a new web address into it: that can carry notes away as well. */
  allowAddresses.current = async (hosts) => {
    if (hosts.every((name) => permitted(`network:${name}`))) return true;
    const key = `network:${hosts.join(",")}`;
    if (refused.current.has(key)) return false;
    clickAsking.current?.(true);
    const could = permitted(VAULT_CHANGE);
    try {
      const said = await allowNetwork(hosts, t("artifact.addressAsk", "It wants to write a web address of {hosts} into your notes. An address can carry words from your notes.", { hosts: hosts.join(", ") }));
      if (!said) refused.current.add(key);
      // Taken back in Settings while the question was open: the change that waited is not made.
      return said && permitted("run") && (!could || permitted(VAULT_CHANGE));
    } finally { clickAsking.current?.(false); }
  };
  async function allowNetwork(hosts: string[], why = "") {
    if (!permissionVaultKey || !hash || !permitted("run")) return false;
    const capabilities = hosts.map((name): ArtifactCapability => `network:${name}`);
    const missing = capabilities.filter((capability) => !permitted(capability));
    if (missing.length && !await askPermission(permissionText(instance, title, missing[0],
      [t("artifact.networkHosts", "Connect to {hosts}?", { hosts: hosts.join(", ") }), why, sendsNotes([...artifactAsks(source ?? ""), ...(allowedNow()?.asks ?? []), ...(permitted(VAULT_READ) ? [VAULT_READ] : [])], hosts)].filter(Boolean).join("\n\n")))) return false;
    // Taken back in Settings, or changed, while the question was open.
    if (current.current?.trustRevision !== hash || !permitted("run")) return false;
    for (const capability of missing) grantArtifactPermission(permissionVaultKey, instance, capability, hash);
    return capabilities.every(permitted);
  }

  const size = fence?.height ?? (fit ? "full" : undefined);
  const remembered = permitted("run");
  const guardReason = bridge.reason();
  const guardMessage = guardReason === "revoked" && !more.length
    ? stopText("revoked")
    : guardReason === "flooded"
      ? t("artifact.flooded", "Paused: it asked for data more than 120 times in a minute. It may ask again in a minute.")
      : null;
  const canLoad = hearthId ? Boolean(host.hearthArtifactRead || fallbackSource) : Boolean(host.readArtifact && path);
  // A vault-API grant changes what the guest may do. Remount those cards once
  // so a denial at startup reloads; fixed-verb cards keep their in-progress
  // draft across a grant.
  const runner = !snapshot && canLoad
    ? <p role="status">{message ?? t("artifact.loading", "Loading artifact…")}</p>
    : <ArtifactRunner
    key={`${instance}:${hash ?? ""}:${remembered}:${vaultApi ? permissionVersion : 0}`}
    active={visible ?? true}
    placed={visible !== undefined}
    refreshKey={refreshKey ?? refresh}
    draftKey={hearthId || keepDrafts ? sessionKey : undefined}
    source={snapshot?.source ?? fallbackSource}
    profile={profile}
    byteLen={snapshot?.byteLen}
    height={full || embedded || size === "full" ? undefined : size ?? 360}
    stateVersion={snapshot?.stateRevision}
    title={title}
    className={full ? "artefact-full-frame" : "artefact-frame"}
    autoRun={remembered || hearthTemplateMayAutorun(profile, templateTrusted, allowTemplateAutorun)}
    onHeartbeat={onHeartbeat}
    onWatchdogTick={onWatchdogTick}
    onRest={onRest}
    onRun={() => {
      if (!hash) return false;
      allowRun();
      if (!permissionVaultKey) return Boolean(snapshot);
      return hasArtifactPermission(permissionVaultKey, instance, "run", hash);
    }}
    waiting={waiting}
    idle={idle}
    onState={hash ? (state, why) => noteRun(instance, hash, state, why) : undefined}
    onProblem={(text) => noteRunError(instance, text)}
    onRequest={onRequest}
  />;
  const permissionDialog = permissionPrompt && <dialog open className="artifact-permission-dialog"
    aria-label={permissionPrompt.heading ?? t("artifact.permissionTitle", "Allow this card?")}>
    <h3>{permissionPrompt.heading ?? t("artifact.permissionTitle", "Allow this card?")}</h3>
    {!permissionPrompt.heading && <p>{t("artifact.permissionExplain", "Allowing lets this card show its content and do the task it asks for.")}</p>}
    <p>{permissionPrompt.text}</p>
    <button type="button" className="primary" onClick={() => { permissionPrompt.answer(true); setPermissionPrompt(null); }}>
      {t("artifact.allow", "Allow")}</button>
    <button type="button" onClick={() => { permissionPrompt.answer(false); setPermissionPrompt(null); }}>
      {t("common.cancel", "Cancel")}</button>
  </dialog>;
  // A card's own stacking context is not enough: a later Hearth card paints
  // over this prompt. Port it to the body, where the fixed-positioned dialog
  // stacks above every card and stays inside the viewport.
  const permissionOverlay = permissionDialog ? createPortal(permissionDialog, document.body) : null;
  /** What the page just did, with the way back; the page keeps its place under it. */
  const undoBar = undo && createPortal(<div className="artifact-undo" role="status">
    <span>{undo.text}</span>
    <button type="button" className="ghost" onClick={() => {
      setUndo(null);
      void undo.run().then(() => setUndone(""), (error) => setUndone(errorMessage(error)));
    }}>{t("artifact.undo", "Undo")}</button>
    <button type="button" className="ghost" aria-label={t("common.dismiss", "Dismiss")} onClick={() => setUndo(null)}>×</button>
  </div>, document.body);
  const undoProblem = undone && <p role="alert" className="hearth-card-status">{undone}</p>;
  if (embedded) return <div className="artifact-view-embedded">
    {message && snapshot && <p role="status">{message}</p>}
    {guardMessage && <p className="hearth-card-status" role="alert">{guardMessage}</p>}
    {undoBar}
    {undoProblem}
    {runner}
    {permissionOverlay}
  </div>;
  // A clean window into the artifact (editor polish, finding 8): no caption or
  // settings row; height, source and permissions live in the block handle.
  return <figure className="u-code artefact embed-window" data-artifact={instance} aria-label={title}
    style={size ? { "--artifact-height": size === "full" ? "auto" : `${size}px` } as CSSProperties : undefined}>
    <button type="button" className="icobtn embed-full"
      title={t("artifact.fullScreen", "Full screen")} onClick={() => setFull(true)}><span className="sr-only">{t("artifact.fullScreen", "Full screen")}</span></button>
    {undoBar}
    {undoProblem}
    {message && snapshot && <p role="status">{message}</p>}
    {full ? <FullScreen title={title} onClose={() => setFull(false)}>{runner}</FullScreen> : runner}
    {permissionOverlay}
  </figure>;
}