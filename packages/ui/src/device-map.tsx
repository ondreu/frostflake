import { useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { DeviceOwner, KeysThere } from "./own-choice";
import { isOwn } from "./own-devices";
import { Links } from "./share-links";
import { SyncFold } from "./sync-page";
import { guestLine, type MapGuest } from "./private-copy.ts";
import { addedDevices, addedLine, contactLine, mapLayout, seenAgo, viaLabel, type DeviceMap, type MapDevice, type Placed } from "./devices";

export { meshSummary, type DeviceMap } from "./devices";

// Settings → Sync with serverless sync: the user's devices as a picture.
// This device sits in the middle and the others around it; a line in the
// accent color is a device seen recently (a session within the last two
// rounds; not a promise it is reachable now), grey one seen before, dashed
// one never seen from here. The list comes first and says the same in words,
// with who added each device (a stolen device's additions stand out) and the
// removed ones; the picture and the key fingerprints are folded under it.
// Shared by every app.

const SIZE = 400;

function short(device: MapDevice, now: number): string {
  if (device.last_session_at === null || device.via === null) return "Not seen yet";
  const via = viaLabel[device.via].replace(/^./, (c) => c.toUpperCase());
  const ago = seenAgo(Math.max(0, now - device.last_session_at));
  return device.active ? `${ago.replace(/^./, (c) => c.toUpperCase())} · ${via}` : ago;
}

/**
 * A node with its name and a short note on the side away from this device,
 * so the lines to the middle never run through the text.
 */
function Node({ placed, now, from }: { placed: Placed; now: number; from?: { x: number; y: number } }) {
  const { device, x, y } = placed;
  const radius = from ? 22 : 28;
  const [dx, dy] = from ? [x - from.x, y - from.y].map((d) => d / (Math.hypot(x - from.x, y - from.y) || 1)) : [0, 1];
  const anchor = dx > 0.35 ? "start" : dx < -0.35 ? "end" : "middle";
  const tx = x + dx * (radius + 8);
  // Two lines: above the node when it is above, below otherwise.
  const top = dy < -0.35 ? y - radius - 26 : dy > 0.35 ? y + radius + 18 : y - 4;
  return (
    <g className="map-node" data-status={device.status} data-active={device.active || undefined}>
      <circle cx={x} cy={y} r={radius} />
      <text x={tx} y={top} textAnchor={anchor} className="map-name">{device.name}</text>
      <text x={tx} y={top + 16} textAnchor={anchor} className="map-note">{from ? short(device, now) : "This device"}</text>
    </g>
  );
}

/** Asks before a device is removed, and which of the devices it added go with it. */
function RemoveDevice({ map, device, onRemove, onClose }: {
  map: DeviceMap; device: MapDevice; onRemove: (fingerprints: string[]) => Promise<void>; onClose: () => void;
}) {
  const [kept, setKept] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const added = addedDevices(map, device);
  const remove = async () => {
    setWorking(true);
    setMessage("");
    try {
      await onRemove([device.fingerprint, ...added.map((one) => one.fingerprint).filter((one) => !kept.includes(one))]);
      onClose();
    } catch (error) {
      setMessage(errorMessage(error));
      setWorking(false);
    }
  };
  return (
    <div className="device-confirm" role="group" aria-label={t("sync.mesh.remove.question", "Remove {name}?", { name: device.name })}>
      <p>{t("sync.mesh.remove.effect", "{name} keeps the notes it already has. Changes made on it that have not synced yet may stay only there.", { name: device.name })}</p>
      <p>{t("sync.mesh.remove.spread", "This device stops syncing with it now, your other devices once they hear of the removal. Until then, a device that has not heard can still send it new changes. This cannot be undone here.")}</p>
      {isOwn(device.fingerprint) && <KeysThere name={device.name} />}
      {added.length > 0 && (
        <fieldset disabled={working}>
          <legend>{t("sync.mesh.remove.added", "{name} also added these devices. If it was lost or stolen, remove the ones you do not recognize too.", { name: device.name })}</legend>
          {added.map((one) => (
            <label key={one.fingerprint} className="sync-setup-choice">
              <input type="checkbox" checked={!kept.includes(one.fingerprint)}
                onChange={(event) => setKept(event.target.checked ? kept.filter((other) => other !== one.fingerprint) : [...kept, one.fingerprint])} />
              {t("sync.mesh.remove.too", "Remove {name} too", { name: one.name })}
            </label>
          ))}
        </fieldset>
      )}
      {message && <p role="alert">{message}</p>}
      <div className="sync-setup-actions">
        <button type="button" className="danger" disabled={working} onClick={() => void remove()}>{t("sync.mesh.remove.confirm", "Remove device")}</button>
        <button type="button" className="ghost" disabled={working} onClick={onClose}>{t("sync.mesh.remove.keep", "Keep")}</button>
      </div>
    </div>
  );
}

/** Private sessions stand apart from the devices: they end by themselves, or at once. */
function Guests({ guests, now, onEnd }: { guests: MapGuest[]; now: number; onEnd?: (fingerprint: string) => Promise<void> }) {
  const [ending, setEnding] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const end = async (guest: MapGuest) => {
    setEnding(guest.fingerprint);
    setMessage("");
    try { await onEnd!(guest.fingerprint); } catch (error) { setMessage(errorMessage(error)); } finally { setEnding(null); }
  };
  return (
    <section className="device-guests" aria-label={t("private.guests", "Private sessions")}>
      <h4>{t("private.guests", "Private sessions")}</h4>
      <ul className="device-list">
        {guests.map((guest) => (
          <li key={guest.fingerprint} data-active={guest.here || undefined}>
            <Icon name="shield" />
            <div>
              <span className="device-name">{guest.name}</span>
              <span className="device-contact">{guestLine(guest, now, t)}</span>
            </div>
            {onEnd && <button type="button" className="ghost" disabled={ending === guest.fingerprint} aria-label={t("private.endNamed", "End the session on {name} now", { name: guest.name })}
              onClick={() => void end(guest)}>{t("private.endNow", "End now")}</button>}
          </li>
        ))}
      </ul>
      {message && <p role="alert">{message}</p>}
    </section>
  );
}

/** `onRemove` takes fingerprints; without it the list only shows. */
export function DeviceMapView({ map, onRemove, onEndGuest, sharing }: {
  map: DeviceMap; onRemove?: (fingerprints: string[]) => Promise<void>; onEndGuest?: (fingerprint: string) => Promise<void>;
  /** Where links can be made, the open notebook and its name. */
  sharing?: { host: NoteHost; notebook: string };
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const now = map.as_of;
  const { center, members } = mapLayout(map.devices, SIZE);
  const removed = map.devices.filter((device) => device.status === "removed");
  const syncing = members.filter((placed) => placed.device.active).length;
  const label = center
    ? `Device map: ${center.device.name} (this device) and ${members.length === 1 ? "1 other device" : `${members.length} other devices`}, ${syncing} seen recently`
    : "Device map";
  const listed = [...(center ? [center.device] : []), ...members.map((placed) => placed.device), ...removed];
  return (
    <div className="device-map">
      <ul className="device-list" aria-label={t("sync.devices", "Devices")}>
        {listed.map((device) => (
          <li key={device.fingerprint} data-status={device.status} data-active={device.active || undefined}>
            <Icon name="devices" />
            <div>
              <span className="device-name">{device.name}{device.status === "this" && " (this device)"}</span>
              {device.status !== "this" && (
                <span className="device-contact">{device.status === "removed" ? addedLine(device) : contactLine(device, now)}</span>
              )}
              {device.status !== "removed" && <span className="device-added">{addedLine(device)}</span>}
            </div>
            {onRemove && device.status === "member" && !map.this_removed && <DeviceOwner device={device} />}
            {onRemove && device.status === "member" && !map.this_removed && (removing === device.fingerprint
              ? <RemoveDevice map={map} device={device} onRemove={onRemove} onClose={() => setRemoving(null)} />
              : <button type="button" className="ghost" aria-label={t("sync.mesh.remove", "Remove {name}", { name: device.name })}
                  onClick={() => setRemoving(device.fingerprint)}>{t("sync.mesh.remove.short", "Remove")}</button>)}
          </li>
        ))}
      </ul>
      {map.guests.length > 0 && <Guests guests={map.guests} now={now} onEnd={map.this_removed ? undefined : onEndGuest} />}
      {sharing?.host.share && onEndGuest && !map.this_removed && <Links host={sharing.host} share={sharing.host.share} notebook={sharing.notebook} links={map.links} now={now} onEnd={onEndGuest} />}
      <SyncFold title={t("sync.map", "Device map and key fingerprints")}>
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={label} className="map-picture">
          {center && members.map((placed) => (
            <line key={placed.device.fingerprint} className="map-edge" x1={center.x} y1={center.y} x2={placed.x} y2={placed.y}
              data-kind={placed.device.active ? "active" : placed.device.last_session_at === null ? "never" : "past"} />
          ))}
          {members.map((placed) => <Node key={placed.device.fingerprint} placed={placed} now={now} from={center ?? undefined} />)}
          {center && <Node placed={center} now={now} />}
        </svg>
        {members.length > 0 && (
          <p className="map-legend">
            {t("sync.mapLegend", "A colored line is a device this one synced with in the last two rounds, a grey line one it synced with earlier, and a dashed line one it has not met yet; they still sync through the others.")}
          </p>
        )}
        <dl className="device-keys">
          {listed.map((device) => (
            <div key={device.fingerprint}>
              <dt>{device.name}</dt>
              <dd className="device-fingerprint">{device.fingerprint.match(/.{4}/g)?.join(" ")}</dd>
            </div>
          ))}
        </dl>
      </SyncFold>
    </div>
  );
}
