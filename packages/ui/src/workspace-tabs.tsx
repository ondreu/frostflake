import { FileIcon } from "./file-icon";
import { useCallback, useEffect, useId, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { Icon } from "./icons";
import { useGlideList } from "./use-glide-list";
import { t } from "./i18n";
import { TabBin } from "./tab-bin";
import { isUnsaved, unsavedFiles, watchFiles } from "./open-files";

import type { Tab, Workspace } from "./workspace-navigation";
import { shownPath, titleOf } from "./note-names.ts";
export { activateTab, applyHomeChoice, historyTarget, leaveGone, navigateTab } from "./workspace-navigation";
export type { Tab, Workspace } from "./workspace-navigation";

export const QUICK: Tab = { id: "quick", label: t("workspace.quick", "Quick access"), icon: "spark" };
export const SEARCH: Tab = { id: "search", label: t("workspace.deepSearch", "Deep search"), icon: "search" };
export const AI: Tab = { id: "ai", label: t("workspace.ai", "AI"), icon: "chat" };
/** Shared with the phone dock: Graph is a view, not a document tab. */
export const GRAPH: Tab = { id: "graph", label: t("workspace.graph", "Flake"), icon: "graph" };
export function readWorkspace(key: string, home: Tab = QUICK): Workspace {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Workspace | null;
    if (value?.tabs?.length && value.tabs.every((tab) => typeof tab.id === "string" && typeof tab.label === "string") &&
      value.tabs.some((tab) => tab.id === value.active)) return value;
  } catch { /* Use the default workspace. */ }
  return { tabs: [home], active: home.id };
}

/** What a tab is called: a note by the title it has now, whatever was remembered with the tab. */
export const tabLabel = (tab: Tab): string => (!tab.workbook && tab.path ? titleOf(tab.path) : null) ?? tab.label;

/** After the open tab comes the one that was open before it: `used` names them, the last one at the end. */
export function closeTab(workspace: Workspace, id: string, home: Tab = QUICK, used: readonly string[] = []): Workspace {
  const index = workspace.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return workspace;
  const tabs = workspace.tabs.filter((tab) => tab.id !== id);
  if (!tabs.length) return { tabs: [home], active: home.id };
  const before = [...used].reverse().find((one) => tabs.some((tab) => tab.id === one));
  return { tabs, active: workspace.active === id ? before ?? tabs[Math.min(index, tabs.length - 1)].id : workspace.active };
}

export function WorkspaceTabs({ workspace, onActivate, onClose, onMove, onNew, onClear, panelId, settingsOpen }: {
  workspace: Workspace; onActivate: (tab: Tab) => void; onClose: (id: string) => void;
  onMove: (from: number, to: number) => void; onNew: () => void; onClear: () => Promise<(() => void) | null>; panelId: string; settingsOpen?: boolean;
}) {
  const id = useId();
  useSyncExternalStore(watchFiles, () => unsavedFiles().map(({ state }) => state.path).join("\n"));
  const list = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  // In a narrow window the strip scrolls: the open tab, with its close button, stays in sight.
  useEffect(() => {
    list.current?.querySelector('.workspace-tab[data-active="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [workspace.active, workspace.tabs.length]);

  function keys(event: KeyboardEvent, index: number) {
    const { tabs } = workspace;
    const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (event.key === "Delete") {
      event.preventDefault();
      onClose(tabs[index].id);
      requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus());
      return;
    }
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + delta + tabs.length) % tabs.length;
    if (!delta && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    if (event.shiftKey && delta) {
      onMove(index, target);
      return;
    }
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
  }

  const glide = useGlideList(".workspace-tab, .workspace-new-tab");
  const whole = useCallback((element: HTMLDivElement | null) => { bar.current = element; return glide(element); }, [glide]);

  return (
    <div className="workspace-tabs" ref={whole}>
      <TabBin tabs={() => bar.current && list.current && { strip: list.current, each: ".workspace-tab", over: bar.current.parentElement! }} count={workspace.tabs.filter((tab) => tab.path).length} onClear={onClear} />
      <div className="workspace-tablist" role="tablist" aria-label={t("workspace.tabs", "Document tabs")} ref={list}>
        {workspace.tabs.map((tab, index) => {
          const selected = workspace.active === tab.id;
          const close = tab.id === "settings"
            ? t("workspace.closeSettingsTab", "Close tab: Settings")
            : t("workspace.closeTab", "Close {tab}", { tab: tabLabel(tab) });
          return (
            <div className="workspace-tab" role="presentation" data-active={selected} key={tab.id}
              data-workspace-tab={tab.id} data-tab-path={tab.path ?? ""}
              data-tab-index={index} data-tab-total={workspace.tabs.length}
              onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-tab")) event.preventDefault(); }}
              onDrop={(event) => {
                const moved = event.dataTransfer.getData("application/x-frostflake-tab");
                const from = workspace.tabs.findIndex((entry) => entry.id === moved);
                if (from >= 0) { event.preventDefault(); onMove(from, index); }
              }}>
              <button type="button" className="workspace-tab-label" role="tab" id={`${id}-${index}`}
                aria-selected={selected} aria-controls={selected ? settingsOpen ? `${panelId}-settings` : panelId : undefined} tabIndex={selected ? 0 : -1}
                draggable={tab.id !== "settings"} onDragStart={(event) => event.dataTransfer.setData("application/x-frostflake-tab", tab.id)}
                title={tab.path ? shownPath(tab.path) : tab.label} aria-keyshortcuts="Delete" onClick={() => onActivate(tab)} onKeyDown={(event) => keys(event, index)}>
                <FileIcon path={tab.path} name={tab.icon} files={tab.files} /><span>{tabLabel(tab)}</span>
                {!tab.workbook && isUnsaved(tab.path) && <i className="tab-unsaved" role="img" aria-label={t("workspace.unsavedMarks", "Unsaved marks")} title={t("workspace.unsavedMarks", "Unsaved marks")} />}
              </button>
              <button type="button" className="icobtn workspace-tab-close" aria-label={close} title={close}
                tabIndex={selected ? 0 : -1} onClick={() => {
                  onClose(tab.id);
                  requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus());
                }}><Icon name="x" /></button>
            </div>
          );
        })}
      </div>
      <button type="button" className="icobtn workspace-new-tab" onClick={onNew}
        title={t("workspace.newTab", "New tab")} aria-label={t("workspace.newTab", "New tab")}><Icon name="plus" /></button>
    </div>
  );
}
