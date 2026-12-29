// Whose device is it? Asked when a device is added, and to be changed in
// Settings → Sync. Nothing is chosen beforehand: a yes sends API keys there.
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { agentLinkIds, destinationOf, hasAiKey, loadAiKey, readAgentLink, readAiConfig, subscribeAiConfig, type AiKeyName } from "./ai-config";
import type { MapDevice } from "./devices";
import { SEARCHERS } from "./ai-research";
import { t } from "./i18n";
import { isOwn, ownView, sayOwn, subscribeOwn } from "./own-devices";

export function OwnChoice({ name, value, onChange }: { name: string; value: boolean | null; onChange: (own: boolean) => void }) {
  const group = useId();
  const choice = (own: boolean, label: string, hint: string) => (
    <label className="own-choice">
      <input type="radio" name={group} checked={value === own} onChange={() => onChange(own)} />
      <span>{label}<small>{hint}</small></span>
    </label>
  );
  return (
    <fieldset className="own-choices">
      <legend>{t("own.whose", "Whose device is {name}?", { name })}</legend>
      {choice(true, t("own.mine", "Mine"), t("own.mineHint", "It also gets your settings, your AI setup with its API keys, and your chats."))}
      {choice(false, t("own.other", "Someone else's"), t("own.otherHint", "It gets the notes of this vault, and nothing of your settings or your AI."))}
    </fieldset>
  );
}

const useOwn = (fingerprint: string) => useSyncExternalStore(subscribeOwn, () => isOwn(fingerprint), () => undefined);
/** What that device says of this one; undefined until it was heard. */
const useSays = (fingerprint: string) => useSyncExternalStore(subscribeOwn, () => ownView().says[fingerprint], () => undefined);

/** One line of the device list: whose the device is, and a way to change it. */
export function DeviceOwner({ device }: { device: MapDevice }) {
  const own = useOwn(device.fingerprint), says = useSays(device.fingerprint);
  const [open, setOpen] = useState(false);
  const { name } = device;
  if (open || own === undefined) return (
    <div className="device-confirm" role="group" aria-label={t("own.whose", "Whose device is {name}?", { name })}>
      <OwnChoice name={name} value={own ?? null} onChange={(value) => { sayOwn(device.fingerprint, value); setOpen(false); }} />
      {open && <div className="sync-setup-actions"><button type="button" className="ghost" onClick={() => setOpen(false)}>{t("common.cancel", "Cancel")}</button></div>}
    </div>
  );
  return (
    <p className="device-owner">
      {!own ? t("own.isOther", "Someone else's. It gets the notes, and nothing of your settings or your AI.")
        : says === false ? t("own.oneSided", "Yours. To share the settings, the AI setup and chats, say on {name}, too, that this device is yours: Settings → Sync.", { name })
        : t("own.isMine", "Yours. Settings, AI setup, API keys and chats go there, too.")}{" "}
      <button type="button" className="link" aria-label={t("own.changeNamed", "Change whose device {name} is", { name })} onClick={() => setOpen(true)}>{t("common.change", "Change")}</button>
    </p>
  );
}

/** Before one of the user's own devices is removed: what it still knows. */
export function KeysThere({ name }: { name: string }) {
  useEffect(() => { for (const key of ["provider", "search", ...agentLinkIds().map((id) => `agent:${id}`)] as AiKeyName[]) void loadAiKey(key); }, []);
  const places = useSyncExternalStore(subscribeAiConfig, () => {
    const config = readAiConfig();
    return [...new Set([...hasAiKey() ? [destinationOf(config.baseUrl)] : [], ...agentLinkIds().filter((id) => hasAiKey(`agent:${id}`)).map((id) => destinationOf(readAgentLink(id).baseUrl)),
      ...hasAiKey("search") ? [SEARCHERS[config.searcher].name] : []])].join(", ");
  }, () => "");
  return <p className="device-keys-there"><b>{t("own.knows", "{name} still knows your AI keys and has your chats.", { name })}</b>{" "}
    {places ? t("own.replace", "If it was lost, sold or stolen, make new keys at {places} and delete the old ones there. Then type the new ones here; your other devices get them.", { places })
      : t("own.replaceAny", "If it was lost, sold or stolen, make new keys where you got them and delete the old ones there.")}</p>;
}
