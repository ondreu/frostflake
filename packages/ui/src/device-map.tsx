import { addedLine, contactLine, mapLayout, seenAgo, viaLabel, type DeviceMap, type MapDevice, type Placed } from "./devices";

export { meshSummary, type DeviceMap } from "./devices";

// Settings → Sync with serverless sync: the user's devices as a picture.
// This device sits in the middle and the others around it; a line in the
// accent color is a device seen recently (a session within the last two
// rounds; not a promise it is reachable now), grey one seen before, dashed
// one never seen from here. The list below says the same in words, with who
// added each device (a stolen device's additions stand out) and the
// removed ones. Shared by every app.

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

export function DeviceMapView({ map }: { map: DeviceMap }) {
  const now = map.as_of;
  const { center, members } = mapLayout(map.devices, SIZE);
  const removed = map.devices.filter((device) => device.status === "removed");
  const syncing = members.filter((placed) => placed.device.active).length;
  const label = center
    ? `Device map: ${center.device.name} (this device) and ${members.length === 1 ? "1 other device" : `${members.length} other devices`}, ${syncing} seen recently`
    : "Device map";
  return (
    <section className="device-map" aria-labelledby="device-map-heading">
      <h3 id="device-map-heading">Your devices</h3>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={label} className="map-picture">
        {center && members.map((placed) => (
          <line key={placed.device.fingerprint} className="map-edge" x1={center.x} y1={center.y} x2={placed.x} y2={placed.y}
            data-kind={placed.device.active ? "active" : placed.device.last_session_at === null ? "never" : "past"} />
        ))}
        {members.map((placed) => <Node key={placed.device.fingerprint} placed={placed} now={now} from={center ?? undefined} />)}
        {center && <Node placed={center} now={now} />}
      </svg>
      {members.length === 0 ? (
        <p className="instruction">No other device has joined this vault yet.</p>
      ) : (
        <p className="map-legend">
          A colored line is a device this one synced with in the last two rounds, a grey line one it synced with
          earlier, and a dashed line one it has not met yet; they still sync through the others.
        </p>
      )}
      <ul className="device-list" aria-label="Devices">
        {[...(center ? [center.device] : []), ...members.map((placed) => placed.device), ...removed].map((device) => (
          <li key={device.fingerprint} data-status={device.status} data-active={device.active || undefined}>
            <span className="device-name">{device.name}{device.status === "this" && " (this device)"}</span>
            {device.status !== "this" && (
              <span className="device-contact">{device.status === "removed" ? addedLine(device) : contactLine(device, now)}</span>
            )}
            {device.status !== "removed" && <span className="device-added">{addedLine(device)}</span>}
            <small className="device-fingerprint" title="Key fingerprint, to tell devices with the same name apart">
              {device.fingerprint.match(/.{4}/g)?.join(" ")}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}
