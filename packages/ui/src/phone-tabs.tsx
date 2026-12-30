import { t } from "./i18n";
import { FileIcon } from "./file-icon";
import { Icon } from "./icons";
import { shownPath } from "./note-names.ts";
import { PhoneSheet } from "./phone-sheet";
import { openTabs } from "./phone-tabs-model.ts";
import type { Tab, Workspace } from "./workspace-navigation";
import { tabLabel } from "./workspace-tabs";

/** The workspace's own tabs, for the phone. */
export type PhoneTabs = {
  workspace: Workspace;
  choose: (tab: Tab) => void;
  /** Answers false when the person keeps it open after all. */
  close: (tab: Tab) => Promise<boolean>;
  /** Makes room for one more: what is opened next gets a tab of its own. False when the open one stays. */
  add: () => Promise<boolean>;
};

/** The way to the open notes, with how many there are. */
export function TabsButton({ tabs, open, onOpen, label = false }: { tabs: PhoneTabs; open: boolean; onOpen: () => void; label?: boolean }) {
  const { length } = openTabs(tabs.workspace);
  return <button type="button" className="phone-icon phone-tabs-button" aria-label={t("phone.openNotes", "Open notes: {count}", { count: length })}
    aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
    <i className="tab-count" aria-hidden="true">{length}</i>{label && <span>{t("phone.tabs", "Tabs")}</span>}</button>;
}

/** The open notes in a bottom sheet: one tap to switch, a cross to close, and one more at the thumb. */
export function TabsSheet({ tabs, current, onChoose, onCloseTab, onAdd, onClose }: {
  tabs: PhoneTabs; /** The tab on the screen. */ current: string | null;
  onChoose: (tab: Tab) => void; onCloseTab: (tab: Tab) => void; onAdd: () => void; onClose: () => void;
}) {
  const open = openTabs(tabs.workspace);
  return <PhoneSheet title={t("phone.openNotesTitle", "Open notes")} className="tabs-sheet" onClose={onClose}>
    <ul>
      {open.map((tab) => <li key={tab.id}>
        <button type="button" className="tab-choose" aria-current={tab.id === current || undefined} title={tab.path && shownPath(tab.path)} onClick={() => onChoose(tab)}>
          <FileIcon path={tab.path} name={tab.icon} files={tab.files} /><span>{tabLabel(tab)}</span>
          {tab.path?.includes("/") && <small>{tab.path.split("/").slice(0, -1).join("/")}</small>}
        </button>
        <button type="button" className="icobtn" aria-label={t("workspace.closeTab", "Close {tab}", { tab: tabLabel(tab) })} onClick={() => onCloseTab(tab)}><Icon name="x" /></button>
      </li>)}
    </ul>
    <button type="button" className="phone-find tab-add" onClick={onAdd}><Icon name="plus" />{t("phone.openAnother", "Open another note")}</button>
  </PhoneSheet>;
}
