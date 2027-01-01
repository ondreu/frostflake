import { useEffect, useRef, useState } from "react";
import { errorMessage } from "./host";
import { t } from "./i18n";
import { Row, SetCard, Toggle } from "./settings";
import { SCOPE } from "./settings-catalog";

/** Sync between devices while a phone's app is closed (docs/background-sync.md). `paused` comes from the notification, too. */
export type BackgroundSyncChoice = { on: boolean; wifiOnly: boolean; chargingOnly: boolean; paused: boolean };
export type BackgroundSyncHost = {
  load: () => Promise<BackgroundSyncChoice | null>;
  /** Keeps the choice and has the phone follow it. */
  save: (choice: BackgroundSyncChoice) => Promise<void>;
  /** Whether the phone shows the app's notifications; `ask` asks the user first. */
  noticed: (ask: boolean) => Promise<boolean>;
};

/** Settings → Sync → Between your devices, on a phone. */
export function BackgroundSync({ host }: { host: BackgroundSyncHost }) {
  const [choice, setChoice] = useState<BackgroundSyncChoice | null>(null);
  const [noticed, setNoticed] = useState(true);
  const [problem, setProblem] = useState("");
  // One save after the other: the last choice wins.
  const saving = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let live = true;
    const look = () => void saving.current.then(() => Promise.all([host.load(), host.noticed(false)])).then(([own, may]) => {
      if (live) { setChoice(own); setNoticed(may); }
    }, (error) => { if (live) setProblem(errorMessage(error)); });
    look();
    // Paused in the notification, or allowed in the system's settings meanwhile.
    const front = () => { if (document.visibilityState === "visible") look(); };
    document.addEventListener("visibilitychange", front);
    return () => { live = false; document.removeEventListener("visibilitychange", front); };
  }, [host]);

  function change(part: Partial<BackgroundSyncChoice>) {
    if (!choice) return;
    const next = { ...choice, ...part };
    setChoice(next);
    setProblem("");
    saving.current = saving.current.then(async () => {
      // Before it starts: its notification is then there from the beginning.
      if (part.on) setNoticed(await host.noticed(true));
      await host.save(next);
    }).catch(async (error) => {
      setProblem(errorMessage(error));
      setChoice(await host.load().catch(() => choice));
    });
  }

  if (!choice) return problem ? <p className="sync-warning" role="alert">{problem}</p> : null;
  const labels = {
    on: t("backgroundSync.on", "Sync while the app is closed"),
    wifi: t("backgroundSync.wifi", "Only on Wi-Fi"), charging: t("backgroundSync.charging", "Only while charging"),
  };
  return <SetCard title={t("backgroundSync.title", "While the app is closed")} scope={SCOPE.device}>
    <Row title={labels.on} hint={t("backgroundSync.hint", "For every notebook on this phone that syncs between your devices. Android shows a quiet notification, where you can pause it.")}>
      <Toggle label={labels.on} on={choice.on} onChange={(on) => change({ on, paused: false })} />
    </Row>
    {choice.on && <>
      {choice.paused && <Row title={t("backgroundSync.paused", "Paused in the notification")}>
        <button type="button" className="secondary" onClick={() => change({ paused: false })}>{t("backgroundSync.resume", "Resume")}</button>
      </Row>}
      <Row title={labels.wifi}><Toggle label={labels.wifi} on={choice.wifiOnly} onChange={(wifiOnly) => change({ wifiOnly })} /></Row>
      <Row title={labels.charging} hint={t("backgroundSync.pace", "On battery, the phone meets devices outside your network every 15 minutes, to save power. While it charges, at once.")}>
        <Toggle label={labels.charging} on={choice.chargingOnly} onChange={(chargingOnly) => change({ chargingOnly })} />
      </Row>
    </>}
    {choice.on && !noticed && <div className="set-note"><p role="status">{t("backgroundSync.hidden", "Android hides the notification, because notifications are off for Frostflake. Sync goes on. Allow them in the system’s settings to see its state and to pause it.")}</p></div>}
    {problem && <div className="set-note"><p role="alert">{problem}</p></div>}
  </SetCard>;
}
