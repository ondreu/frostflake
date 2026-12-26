import { useState, type ReactNode } from "react";
import { DeviceMapView } from "../../../packages/ui/src/device-map.tsx";
import { errorMessage } from "../../../packages/ui/src/host.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { OutsideNetwork } from "../../../packages/ui/src/outside-network.tsx";
import { SetCard } from "../../../packages/ui/src/settings.tsx";
import { SyncStatusCard } from "../../../packages/ui/src/sync-page.tsx";
import { browserGlance } from "../../../packages/ui/src/sync-view.ts";
import { meshStore, useMesh, useMeshBroken } from "./mesh-store.ts";
import type { MeshVault } from "./mesh-types.ts";

/** Forgets the device, so the browser can join again. */
function Leave({ vault }: { vault: MeshVault }) {
  const [message, setMessage] = useState("");
  return (
    <div className="sync-setup-actions">
      <button type="button" className="primary" onClick={() => void meshStore.leave(vault).catch((error) => setMessage(errorMessage(error)))}>
        {t("sync.mesh.leave", "Turn off sync in this browser")}</button>
      {message && <p role="alert">{message}</p>}
    </div>
  );
}

/** Settings → Sync for a browser in a device group. */
export default function MeshSettings({ vault, reviews, rules }: { vault: MeshVault; reviews: ReactNode; rules: ReactNode }) {
  const status = useMesh();
  const broken = useMeshBroken();
  const mesh = meshStore.mesh();
  if (broken) return (
    <div className="sync-settings-view">
      <SyncStatusCard glance={{ tone: "trouble", title: t("sync.mesh.broken", "This browser has to join again"),
        lines: [t("sync.mesh.brokenHint", "Its sync records cannot be read any more. Your notes here are safe. Turn off sync in this browser, then join from your other device as before; it stays on the device list there under its old name until you remove it.")] }} />
      <Leave vault={vault} />
      {rules}
    </div>
  );
  if (!status || !mesh) return <p className="sync-summary" role="status">{t("sync.glance.starting", "Connecting…")}</p>;
  const { map } = status;
  return (
    <div className="sync-settings-view">
      <SyncStatusCard glance={browserGlance(map, status.relay)} tooLarge={status.tooLarge} />
      {status.refused.length > 0 && <p className="instruction">{t("sync.mesh.refused", "This browser cannot store files with these names, so they are only on your other devices: {names}", { names: status.refused.join(", ") })}</p>}
      {map.this_removed && <>
        <p className="instruction">{t("sync.mesh.removedHint", "To sync here again, turn off sync in this browser, then join from another device as before.")}</p>
        <Leave vault={vault} />
      </>}
      {reviews}
      <SetCard title={t("sync.devices", "Devices")}>
        <DeviceMapView map={map} onRemove={(fingerprints) => mesh.removeDevices(fingerprints)} />
        {!map.this_removed && <p className="instruction">{t("sync.mesh.addElsewhere", "To add another device, open Settings → Sync on a computer or phone with the app and choose Add a device.")}</p>}
      </SetCard>
      {!map.this_removed && (
        <SetCard title={t("sync.relayTitle", "Relay")}>
          <OutsideNetwork browser host={mesh} refresh={status} />
        </SetCard>
      )}
      {rules}
    </div>
  );
}
