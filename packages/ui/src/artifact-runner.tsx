import { newId } from "./id.ts";
import { createStableHeartbeat } from "./heartbeat-timer.ts";
import type { ArtifactDomNode } from "./artifact-vm-types";
import { useEffect, useRef, useState } from "react";
import { artifactDomElements, parseArtifactHtml, type ArtifactDomEvent } from "./artifact-dom";
import { ARTIFACT_INLINE_MAX_BYTES, artifactSourceBytes } from "./artifact-runner-policy";
import { startArtifactVm } from "./artifact-vm";
import { loadArtifactProfile } from "./artifact-profile";
import { t } from "./i18n";

export type ArtifactBridgeRequest = {
  method: string;
  args: unknown[];
  gesture: boolean;
};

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
  /** Called on worker activity so the per-card watchdog can tell a live card. */
  onHeartbeat?: () => void;
  /** Called every 2 s while running so a silent busy loop is still a heartbeat. */
  onWatchdogTick?: () => void;
  onRequest?: (message: ArtifactBridgeRequest) => Promise<unknown>;
  onRun?: () => Promise<boolean> | boolean;
  autoRun?: boolean;
};

export function ArtifactRunner({
  source, byteLen, profile, title = t("artifact.html", "HTML artifact"), className = "", height, stateVersion, active = true, onRun,
  onRequest, autoRun, onHeartbeat, onWatchdogTick,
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
      if (!next) setFailure(false);
    }
  }, [autoRun]);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<ArtifactDomNode | null>(null);
  const container = useRef<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!container.current || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      setNear(true);
    }, { rootMargin: "200px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const [failure, setFailure] = useState(false);
  const vm = useRef<ReturnType<typeof startArtifactVm> | null>(null);
  const request = useRef(onRequest);
  const heartbeatCallback = useRef(onHeartbeat);
  const ticker = useRef(createStableHeartbeat(() => {}, 2_000));
  const authorizedEvent = useRef<{ id: string; expires: number } | null>(null);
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
    setSnapshot(null);
    const stop = () => {
      if (!live) return;
      live = false;
      authorizedEvent.current = null;
      vm.current?.terminate();
      vm.current = null;
    };
    const parsed = parseArtifactHtml(source);
    void loadArtifactProfile(profile ?? parsed.profile).then((profileSource) => {
      if (!live) return;
      vm.current = startArtifactVm(parsed.scripts.join("\n;\n"), {
        initialDom: parsed.dom, profileSource,
        onSnapshot: (tree) => { heartbeatCallback.current?.(); if (live) setSnapshot(tree); },
        onError: () => { if (live) setFailure(true); stop(); },
        onRequest: (message) => {
          if (!live) return;
          const event = authorizedEvent.current;
          const gesture = !!event && message.eventId === event.id && performance.now() <= event.expires;
          if (gesture && /^(?:action\.|state\.(?:append|replace)$|network\.)/.test(message.method)) authorizedEvent.current = null;
          const activeVm = vm.current;
          const dispatch = request.current;
          if (!activeVm || !dispatch) {
            activeVm?.respond(message.id, undefined, { code: "permission_denied" });
            return;
          }
          void dispatch({ method: message.method, args: message.args, gesture }).then(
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
    }).catch(() => { if (live) setFailure(true); stop(); });
    return stop;
  }, [source, profile, running, near, tooLarge, attempt, active]);

  const lastState = useRef(stateVersion);
  useEffect(() => {
    if (lastState.current === stateVersion) return;
    lastState.current = stateVersion;
    vm.current?.dispatch({ type: "statechange", targetId: "root", gesture: false, eventId: "" });
  }, [stateVersion]);

  const send = (event: ArtifactDomEvent) => {
    if (!vm.current) return;
    const id = newId();
    authorizedEvent.current = { id, expires: performance.now() + 1500 };
    vm.current.dispatch({ ...event, eventId: id, gesture: true });
  };

  useEffect(() => {
    if (!running || !active || !onWatchdogTick) return;
    ticker.current.start();
    return () => ticker.current.stop();
  }, [running, active, Boolean(onWatchdogTick)]);

  return <section ref={container} className="artifact-runner" aria-label={title}>
    {tooLarge && <p role="status">{t("artifact.tooLarge", "Artifact source exceeds the 2 MB limit.")}</p>}
    {failure && <p role="alert">{t("artifact.executionStopped", "The artifact stopped. You can try running it again.")}</p>}
    {!tooLarge && (!running || failure) && <button type="button" className="secondary" onClick={() => {
      void Promise.resolve(onRun?.() ?? true).then((allowed) => {
        if (!allowed) return;
        if (failure) setAttempt((previous) => previous + 1);
        setRunning(true);
      });
    }}>{t("artifact.run", "Run artifact")}</button>}
    {running && !failure && !tooLarge && <div className={className} style={{ maxHeight: height, overflow: "auto" }}>
      {snapshot ? artifactDomElements(snapshot, send) : <p role="status">{t("artifact.starting", "Starting artifact…")}</p>}
    </div>}
    <details>
      <summary title={t("artifact.sourcePrecise", "Show source (Markdown)")}>{t("artifact.source", "See raw text")}</summary>
      <pre><code>{source}</code></pre>
    </details>
  </section>;
}