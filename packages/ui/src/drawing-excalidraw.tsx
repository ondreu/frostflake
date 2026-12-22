import { useRef, useState } from "react";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { DrawingApi, initialScene as initialSceneFn } from "./drawing-model";
import { Icon } from "./icons";
import { t } from "./i18n";

// The module that holds Excalidraw's editor. drawing-editor.tsx loads it
// lazily, so the editor's code is not in the main bundle. Excalidraw's own
// export and save-to-disk actions are off: a drawing is saved into the vault
// through the shared core, and as a picture from this menu. The theme follows
// the app, not Excalidraw's own toggle. The menu also holds the library and
// the tools that are seldom needed.

type InitialData = ReturnType<typeof initialSceneFn>;

export type DrawingSurfaceProps = {
  initialData: InitialData;
  theme: "light" | "dark";
  viewModeEnabled: boolean;
  /** Nothing is drawn yet: start with the pen in hand. */
  fresh: boolean;
  onPicture: (type: "png" | "svg") => void;
  onApi: (api: DrawingApi) => void;
  onChange: (elements: readonly unknown[], appState: Record<string, unknown>, files: Record<string, unknown>) => void;
};

/** Excalidraw goes back to the arrow after each shape, unless the tool is kept. Read as the menu opens. */
function KeepTool({ api }: { api: { current: DrawingApi | null } }) {
  const [now] = useState(() => api.current?.getAppState().activeTool as { type: string; locked: boolean } | undefined);
  return <MainMenu.Item icon={<Icon name="pin" />} data-drawing-lock={String(!!now?.locked)}
    onSelect={() => { if (now) api.current?.setActiveTool({ type: now.type, locked: !now.locked }); }}>
    {now?.locked ? t("drawing.unlock", "Go back to the arrow after each shape") : t("drawing.lock", "Keep the tool after each shape")}
  </MainMenu.Item>;
}

export default function DrawingSurface({ initialData, theme, viewModeEnabled, fresh, onPicture, onApi, onChange }: DrawingSurfaceProps) {
  const api = useRef<DrawingApi | null>(null);
  const [start] = useState(fresh);
  return (
    <Excalidraw
      initialData={initialData as unknown as Parameters<typeof Excalidraw>[0]["initialData"]}
      theme={theme}
      viewModeEnabled={viewModeEnabled}
      excalidrawAPI={(next) => {
        if (api.current) return;
        api.current = next as unknown as DrawingApi;
        onApi(api.current);
        // After Excalidraw has taken the file's scene, which picks the arrow.
        if (start) window.setTimeout(() => api.current?.setActiveTool({ type: "freedraw" }), 0);
      }}
      onChange={(elements, appState, files) => onChange(
        elements as unknown as readonly unknown[],
        appState as unknown as Record<string, unknown>,
        files as unknown as Record<string, unknown>,
      )}
      UIOptions={{
        canvasActions: { export: false, saveAsImage: false, saveToActiveFile: false, loadScene: false, toggleTheme: null },
      }}
    >
      <MainMenu>
        <MainMenu.Item icon={<Icon name="image" />} data-drawing-save="png" onSelect={() => onPicture("png")}>{t("drawing.savePng", "Save as PNG")}</MainMenu.Item>
        <MainMenu.Item icon={<Icon name="image" />} data-drawing-save="svg" onSelect={() => onPicture("svg")}>{t("drawing.saveSvg", "Save as SVG")}</MainMenu.Item>
        <MainMenu.Separator />
        {!viewModeEnabled && <>
          <MainMenu.Item icon={<Icon name="objects" />} data-drawing-library="" onSelect={() => api.current?.toggleSidebar({ name: "default", tab: "library", force: true })}>{t("drawing.library", "Library of shapes")}</MainMenu.Item>
          <MainMenu.Item icon={<Icon name="grip" />} onSelect={() => api.current?.setActiveTool({ type: "hand" })}>{t("drawing.hand", "Move the view")}</MainMenu.Item>
          <KeepTool api={api} />
          <MainMenu.Separator />
        </>}
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.Help />
        <MainMenu.DefaultItems.ClearCanvas />
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ChangeCanvasBackground />
      </MainMenu>
    </Excalidraw>
  );
}
