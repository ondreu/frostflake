import { useState } from "react";
import { allowDevice, deviceCode, refuseDevice } from "./agent-device";
import { askingDevices, refreshAgents } from "./ai-agents";
import { useAgents } from "./agent-lines";
import { problem as words } from "./ai-change";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import "./ai.css";

/** Another device asks to write to the agents; this one is known to them, so its word counts. */
export function DeviceAsks({ host }: { host: NoteHost }) {
  const view = useAgents(host);
  const asks = askingDevices(view);
  const [problem, setProblem] = useState("");
  const say = (work: Promise<void>) => void work.then(() => refreshAgents(host)).catch((error) => setProblem(words(error)));
  if (!asks.length) return null;
  return <>{asks.map((device) => <div key={device.id} className="ai-device-ask" role="group" aria-label={t("device.ask", "A device asks")}>
    <b>{t("device.askTitle", "{name} wants to write to your agents", { name: device.name || t("connected.device", "A device") })}</b>
    <p>{t("device.askText", "Is it yours? Allow it only if that device shows this code:")} <strong>{deviceCode(device.id)}</strong></p>
    <div className="ai-page-actions"><button type="button" className="primary" onClick={() => say(allowDevice(host, device.id))}>{t("device.allow", "Allow")}</button>
      <button type="button" className="secondary" onClick={() => say(refuseDevice(host, device.id))}>{t("device.refuse", "Not mine")}</button></div>
  </div>)}{problem && <p className="ai-error" role="alert">{problem}</p>}</>;
}
