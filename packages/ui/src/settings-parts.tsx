// A settings page that starts with a choice: a few big tiles, each opening
// only its own settings, with a way back. Sync and AI use it.
import { useEffect, useRef, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";

export type Way = {
  id: string; icon: IconName; title: string; hint: string;
  /** What stands beside the title: "Planned", or that it is in use. */
  tag?: string; on?: boolean; disabled?: boolean;
  /** Names of the groups of settings behind it, for search (`part` in settings-catalog.ts). */
  parts?: string;
};

/** The tiles. The whole tile is the button; its name is the title alone. */
export function Ways({ label, ways, onChoose }: { label: string; ways: Way[]; onChoose: (id: string) => void }) {
  return (
    <ul className="sync-options set-ways" aria-label={label}>
      {ways.map((way) => (
        <li key={way.id} data-way={way.id} data-on={way.on || undefined} data-off={way.disabled || undefined}>
          <span className="sync-mark"><Icon name={way.icon} /></span>
          <div>
            <button type="button" aria-describedby={`way-${way.id}`} disabled={way.disabled} data-part={way.parts} onClick={() => onChoose(way.id)}>{way.title}</button>
            <p id={`way-${way.id}`}>{way.hint}</p>
          </div>
          {way.tag && <span className="set-tag">{way.tag}</span>}
          {!way.disabled && <Icon name="chevron" />}
        </li>
      ))}
    </ul>
  );
}

export const planned = t("settings.planned", "Planned");
export const inUse = t("settings.inUse", "In use");

/** What one tile opens. Escape and the phone's Back leave it before they leave the page. */
export function WayPage({ title, back, parts, onBack, children }: { title: string; back: string; parts?: string; onBack: () => void; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const page = button.current?.closest(".set-scroll");
    page?.scrollTo(0, 0);
    // A form that opened with it, or a found setting, keeps the focus.
    if (!page?.contains(document.activeElement)) button.current?.focus({ preventScroll: true });
  }, []);
  return <>
    <div className="set-way-head" data-part-open={parts}>
      <button ref={button} type="button" className="icobtn set-way-back" aria-label={back} title={back} onClick={onBack}><Icon name="chevron" /></button>
      <h3>{title}</h3>
    </div>
    {children}
  </>;
}
