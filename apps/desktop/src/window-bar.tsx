import { getCurrentWindow } from "@tauri-apps/api/window";
import { useState } from "react";
import { Icon } from "../../../packages/ui/src/icons";
import { t } from "../../../packages/ui/src/i18n";

export function WindowBar() {
  const window = getCurrentWindow();
  const [error, setError] = useState(false);
  const controls = [
    { icon: "minus", label: t("window.minimize", "Minimize window"), run: () => window.minimize() },
    { icon: "square", label: t("window.maximize", "Maximize or restore window"), run: () => window.toggleMaximize() },
    { icon: "x", label: t("window.close", "Close window"), run: () => window.close() },
  ] as const;
  function run(action: () => Promise<void>) {
    setError(false);
    void action().catch(() => setError(true));
  }
  return (
    <header className="native-titlebar" aria-label={t("window.controls", "Window controls")}>
      <div className="native-drag-region" aria-hidden="true" onMouseDown={(event) => {
        if (event.button !== 0) return;
        if (event.detail === 2) run(() => window.toggleMaximize());
        else run(() => window.startDragging());
      }} />
      {error && <span role="alert">{t("window.actionFailed", "The window action did not complete.")}</span>}
      {controls.map(({ icon, label, run: action }) => <button key={icon} type="button" className="icobtn"
        aria-label={label} title={label} onClick={() => run(action)}><Icon name={icon} /></button>)}
    </header>
  );
}
