import "./hearth-cards.css";
import "./artifact-motion.css";
import { followMotion } from "./artifact-motion.ts";
import { newId } from "./id.ts";
import { createStableHeartbeat } from "./heartbeat-timer.ts";
import type { ArtifactDomNode } from "./artifact-vm-types";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { followDrags } from "./artifact-drag.ts";
import { artifactBusy, artifactDomElements, artifactFields, artifactHears, parseArtifactHtml, type ArtifactDomEvent } from "./artifact-dom";
import { ARTIFACT_INLINE_MAX_BYTES, artifactSourceBytes } from "./artifact-runner-policy";
import { createClickPass, noteToOpen, type ClickRefusal } from "./artifact-gesture.ts";
import type { ArtifactRun, StopReason } from "./artifact-runs.ts";
import { stopText } from "./artifact-stops.ts";
import { startArtifactVm, type ArtifactVmError } from "./artifact-vm";
import { loadArtifactProfile } from "./artifact-profile";
import { subscribeArtifactPermissions } from "./artifact-permissions";
import { t } from "./i18n";

export type ArtifactBridgeRequest = {
  method: string;
  args: unknown[];
  gesture: boolean;
  /** What the user did that it came from: all changes of one are taken back together. */
  event?: string;
  /** Told while the user is asked something for this call. */
  asking?: (open: boolean) => void;
  /** Without a gesture: why the call has none. */
  refusal?: ClickRefusal;
};
const STOPS: Record<ArtifactVmError, StopReason> = { "too-large": "too-large", timeout: "timeout", runtime: "error", worker: "sandbox" };

export type ArtifactIdle = { text: string; run: string; still: ReactNode };
export type ArtifactRunnerProps = {
  source: string;
  byteLen?: number;
  profile?: "plain" | "preact-htm";
  title?: string;
  className?: string;
  height?: number;
  stateVersion?: string | null;
  /** Visibility gate used by Hearth to terminate workers outside the viewport. */
  active?: boolean;
  /** `active` says whether it is in sight, so it need not look for itself. */
  placed?: boolean;
  /** Called on worker activity so the per-card watchdog can tell a live card. */
  onHeartbeat?: () => void;
  /** Called every 2 s while running so a silent busy loop is still a heartbeat. */
  onWatchdogTick?: () => void;
  /** Called when it no longer runs, so that silence is not taken for a hang. */
  onRest?: () => void;
  onRequest?: (message: ArtifactBridgeRequest) => Promise<unknown>;
  onRun?: () => Promise<boolean> | boolean;
  autoRun?: boolean;
  /** Why it waits for the button, and what the button says then. */
  waiting?: { text: string; run: string };
  /** For a page that can be looked at without its scripts: what it says, how the button reads, and the page itself, all until it runs. */
  idle?: ArtifactIdle;
  /** What it does now, and why it stopped or waits. */
  onState?: (state: ArtifactRun["state"], why?: string) => void;
  /** An error in its code that did not stop it, or a call that was refused. */
  onProblem?: (text: string) => void;
  /** Changes when the vault or the day changed: the card is asked to read again. */
  refreshKey?: string | number;
  /** Keeps half-written text of this card while it is off screen or Hearth is closed. */
  draftKey?: string;
};

/** Text typed into a card and not yet sent, for this session only. Never written anywhere. */
const drafts = new Map<string, Map<string, string>>();
const MAX_DRAFTS = 100;

function keepDraft(key: string, field: string, value: string) {
  const fields = drafts.get(key) ?? new Map<string, string>();
  if (value) fields.set(field, value); else fields.delete(field);
  drafts.delete(key);
  if (fields.size) drafts.set(key, fields);
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

/** Forget typed text when its vault closes. */
export function clearArtifactDrafts() { drafts.clear(); pictures.clear(); }

/**
 * What each card last showed, for this session only: a card that opens again
 * shows it at once, without taking input, until its own code has drawn anew.
 * Only a card that may run gets its picture, and any change of what cards may
 * do forgets them all.
 */
const pictures = new Map<string, { source: string; tree: ArtifactDomNode }>();
const MAX_PICTURES = 12;
subscribeArtifactPermissions(() => pictures.clear());

function keepPicture(key: string, source: string, tree: ArtifactDomNode) {
  pictures.delete(key);
  pictures.set(key, { source, tree });
  while (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value!);
}

export function ArtifactRunner({
  source, byteLen, profile, title = t("artifact.html", "HTML artifact"), className = "", height, stateVersion, active = true, placed = false, onRun,
  onRequest, autoRun, onHeartbeat, onWatchdogTick, refreshKey, draftKey, waiting, idle, onState, onProblem, onRest,
}: ArtifactRunnerProps) {
  const [running, setRunning] = useState(Boolean(autoRun));
  // Auto-run is permission-derived by the host and may become true after the
  // artifact snapshot loads or false after a grant is revoked. Manual runs
  // remain session-local when the prop stays false.
  const previousAutoRun = useRef(Boolean(autoRun));
  useEffect(() => {
    const next = Boolean(autoRun);
    if (previousAutoRun.current !== next) {
      previousAutoRun.current = next;
      setRunning(next);
      if (!next) { setFailure(false); setTrouble(""); }
    }
  }, [autoRun]);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<ArtifactDomNode | null>(() => {
    const last = autoRun && draftKey ? pictures.get(draftKey) : undefined;
    return last?.source === source ? last.tree : null;
  });
  // Between two workers of the same card (scrolled away and back) the last
  // picture stays, but takes no input: its node ids belong to the old worker.
  const [stale, setStale] = useState(snapshot !== null);
  const container = useRef<HTMLElement | null>(null);
  const [near, setNear] = useState(placed);
  useEffect(() => {
    if (near) return;
    if (!container.current || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      setNear(true);
    }, { rootMargin: "800px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const [failure, setFailure] = useState<string | false>(false);
  /** Something the user pressed that did not work. */
  const [trouble, setTrouble] = useState("");
  const vm = useRef<ReturnType<typeof startArtifactVm> | null>(null);
  const request = useRef(onRequest);
  const heartbeatCallback = useRef(onHeartbeat);
  const ticker = useRef(createStableHeartbeat(() => {}, 2_000));
  const click = useRef(createClickPass());
  const report = useRef({ onState, onProblem, onRest });
  report.current = { onState, onProblem, onRest };
  request.current = onRequest;
  // Re-renders must only swap the callback, never re-arm the timer: a healthy
  // card signals every 2 s while its watchdog waits 5 s for real silence.
  heartbeatCallback.current = onHeartbeat;
  ticker.current.update(() => onWatchdogTick?.());
  const tooLarge = (byteLen ?? artifactSourceBytes(source)) > ARTIFACT_INLINE_MAX_BYTES;

  useEffect(() => {
    if (!running || !near || tooLarge || !active) return;
    let live = true;
    setFailure(false);
    setStale(true);
    const restore = new Map(draftKey ? drafts.get(draftKey) : undefined);
    let latest: ArtifactDomNode | null = null;
    let settled = false;
    const settle = () => {
      if (!live || !latest) return;
      settled = true;
      clearTimeout(patience);
      setSnapshot(latest);
      setStale(false);
      if (draftKey) keepPicture(draftKey, source, latest);
    };
    const patience = setTimeout(settle, 3_000);
    const stop = () => {
      if (!live) return;
      live = false;
      clearTimeout(patience);
      click.current.clear();
      vm.current?.terminate();
      vm.current = null;
    };
    const parsed = parseArtifactHtml(source);
    void loadArtifactProfile(profile ?? parsed.profile).then((profileSource) => {
      if (!live) return;
      vm.current = startArtifactVm(parsed.scripts.join("\n;\n"), {
        initialDom: parsed.dom, profileSource,
        onSnapshot: (tree) => {
          if (!live) return;
          heartbeatCallback.current?.();
          for (const field of artifactFields(tree)) {
            const kept = restore.get(field.name);
            restore.delete(field.name);
            if (kept !== undefined && !field.value) {
              vm.current?.dispatch({ type: "input", targetId: field.nodeId, gesture: false, eventId: "", value: kept });
            } else if (draftKey) keepDraft(draftKey, field.name, field.value);
          }
          latest = tree;
          // A restarted card keeps its last picture until it has something to show.
          if (settled || !artifactBusy(tree)) settle();
          else setSnapshot((previous) => previous ?? tree);
        },
        onError: (reason, message) => { if (live) setFailure(stopText(STOPS[reason], message)); stop(); },
        onLog: ({ level, text }) => { if (live && (level === "error" || level === "warn")) report.current.onProblem?.(text); },
        onRequest: (message) => {
          if (!live) return;
          const pressed = click.current.take(message.method, message.eventId);
          const activeVm = vm.current;
          const dispatch = request.current;
          if (!activeVm || !dispatch) {
            activeVm?.respond(message.id, undefined, { code: "permission_denied" });
            return;
          }
          void dispatch({ method: message.method, args: message.args, asking: (open: boolean) => click.current.asking(open), ...pressed.gesture && message.eventId ? { event: message.eventId } : {}, ...pressed })
            .finally(() => { if (pressed.gesture) click.current.answered(message.method, message.eventId); }).then(
            (result) => { if (live) activeVm.respond(message.id, result); },
            (error: unknown) => {
              if (!live) return;
              const info = error as { code?: string; records?: unknown; revision?: string };
              activeVm.respond(message.id, undefined, {
                code: info?.code ?? "request_failed",
                ...(info?.records ? { records: info.records, revision: info.revision } : {}),
              });
            },
          );
        },
      });
    }).catch((error: unknown) => { if (live) setFailure(stopText("sandbox")); report.current.onProblem?.((error as Error)?.message ?? ""); stop(); });
    return stop;
  }, [source, profile, running, near, tooLarge, attempt, active]);

  const lastState = useRef(stateVersion);
  useEffect(() => {
    if (lastState.current === stateVersion) return;
    lastState.current = stateVersion;
    vm.current?.dispatch({ type: "statechange", targetId: "root", gesture: false, eventId: "" });
  }, [stateVersion]);

  const drags = useRef<ReturnType<typeof followDrags> | null>(null);
  const late = useRef(false);
  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    if (lastRefresh.current === refreshKey) return;
    lastRefresh.current = refreshKey;
    // While something is dragged the page stays as it is; it hears of the change right after.
    if (drags.current?.busy()) late.current = true;
    else vm.current?.dispatch({ type: "refresh", targetId: "root", gesture: false, eventId: "" });
  }, [refreshKey]);

  const send = ({ typed, ...event }: ArtifactDomEvent) => {
    if (!vm.current) return;
    // Dragging about changes nothing yet, and neither does a key that is held down: the page only shows it.
    if (event.repeat || /^drag(?:start|enter|over|leave)$/.test(event.type)) { vm.current.dispatch({ ...event, eventId: "", gesture: false }); return; }
    if (event.type === "input" && draftKey && event.value !== undefined) {
      const field = artifactFields(snapshot).find((entry) => entry.nodeId === event.targetId);
      if (field) keepDraft(draftKey, field.name, event.value);
    }
    const id = click.current.begin(newId(), typed);
    setTrouble("");
    // data-open-note: the host opens the note itself, with this click's one action.
    const token = event.type === "click" ? noteToOpen(snapshot, event.targetId) : null;
    if (token !== null && request.current) {
      click.current.take("action.open-note", id);
      request.current({ method: "action.open-note", args: [{ token }], gesture: true }).catch((error: unknown) => {
        const text = (error as { code?: string })?.code ?? "";
        setTrouble(t("artifact.openFailed", "The note could not be opened."));
        report.current.onProblem?.(`data-open-note: ${text}`);
      });
    }
    vm.current.dispatch({ ...event, eventId: id, gesture: true });
  };

  const latestSend = useRef(send);
  latestSend.current = send;
  const uses = artifactHears(snapshot), hears = artifactHears(snapshot, true);
  const page = useRef<HTMLDivElement | null>(null);
  const showing = running && !failure && !tooLarge;
  const draggable = showing && uses.has("drag");
  // What moves in the page stops while nobody sees it, and its code is told.
  const told = source.includes("visibilitychange");
  useEffect(() => showing && page.current ? followMotion(page.current, told ? (seen) =>
    vm.current?.dispatch({ type: "visibilitychange", targetId: "root", gesture: false, eventId: "", value: seen ? "visible" : "hidden" }) : undefined) : undefined, [showing, told]);
  useEffect(() => {
    if (!draggable || !page.current) return;
    const following = followDrags(page.current, (step) => {
      latestSend.current(step);
      if (step.type !== "dragend" || !late.current) return;
      late.current = false;
      vm.current?.dispatch({ type: "refresh", targetId: "root", gesture: false, eventId: "" });
    });
    drags.current = following;
    return () => { drags.current = null; following.stop(); };
  }, [draggable]);
  /** Keys outside a field, for a page that listens for them; a button keeps its own. */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const at = event.target as Element;
    if (!event.nativeEvent.isTrusted || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || /^(Tab|Escape|Shift|CapsLock)$/.test(event.key)
      || at.closest("input, textarea, select") || !(hears.has("keydown") || at.closest("[data-keys]"))) return;
    if (at.closest("button, summary, [data-opens]") && /^(Enter| )$/.test(event.key)) return;
    if (/^(Enter| |Arrow.*|Home|End|Page.*)$/.test(event.key)) event.preventDefault();
    send({ type: "keydown", targetId: at.closest("[data-node]")?.getAttribute("data-node") ?? "root", key: event.key, shiftKey: event.shiftKey, repeat: event.repeat });
  };

  useEffect(() => {
    if (!running || !active || !onWatchdogTick) return;
    ticker.current.start();
    return () => { ticker.current.stop(); report.current.onRest?.(); };
  }, [running, active, Boolean(onWatchdogTick)]);

  const why = tooLarge ? stopText("too-large") : failure || (!running ? waiting?.text ?? idle?.text : undefined);
  const state: ArtifactRun["state"] = tooLarge || failure ? "stopped" : !running ? "waiting" : near && active ? "running" : "off-screen";
  useEffect(() => { report.current.onState?.(state, why || undefined); }, [state, why]);
  useEffect(() => () => report.current.onState?.("off-screen"), []);

  return <section ref={container} className="artifact-runner" aria-label={title}>
    {why && <p role={failure || tooLarge ? "alert" : "status"} className="artifact-problem">{why}</p>}
    {trouble && running && !failure && <p role="alert" className="artifact-problem">{trouble}</p>}
    {!tooLarge && (!running || failure) && <button type="button" className={idle?.still ? "secondary beside-page" : "secondary"} onClick={() => {
      void Promise.resolve(onRun?.() ?? true).then((allowed) => {
        if (!allowed) return;
        if (failure) setAttempt((previous) => previous + 1);
        setRunning(true);
      });
    }}>{failure ? t("artifact.runAgain", "Run again") : waiting?.run ?? idle?.run ?? t("artifact.run", "Run artifact")}</button>}
    {(!running || failure || tooLarge) && idle?.still}
    {showing && <div ref={page} data-drops={hears.has("drop") ? "" : undefined} tabIndex={hears.has("keydown") ? 0 : undefined} onKeyDown={uses.has("keydown") ? onKeyDown : undefined} className={className} style={{ maxHeight: height, overflow: "auto", position: "relative", isolation: "isolate" }} inert={stale && snapshot !== null || undefined}>
      {snapshot ? artifactDomElements(snapshot, send) : <p role="status" className="artifact-starting">{t("artifact.starting", "Loading card…")}</p>}
    </div>}
  </section>;
}