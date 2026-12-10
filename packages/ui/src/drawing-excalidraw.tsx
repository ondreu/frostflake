import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { DrawingApi, initialScene as initialSceneFn } from "./drawing-model";

// The only module that imports Excalidraw. drawing-editor.tsx loads it lazily,
// so the editor's code is not in the main bundle. Excalidraw's export and
// save-to-disk actions are off: a drawing is saved into the vault through the
// shared core, and nothing else leaves the app. The theme follows the app, not
// Excalidraw's own toggle.

type InitialData = ReturnType<typeof initialSceneFn>;

export type DrawingSurfaceProps = {
  initialData: InitialData;
  theme: "light" | "dark";
  viewModeEnabled: boolean;
  onApi: (api: DrawingApi) => void;
  onChange: (elements: readonly unknown[], appState: Record<string, unknown>, files: Record<string, unknown>) => void;
};

export default function DrawingSurface({ initialData, theme, viewModeEnabled, onApi, onChange }: DrawingSurfaceProps) {
  return (
    <Excalidraw
      initialData={initialData as unknown as Parameters<typeof Excalidraw>[0]["initialData"]}
      theme={theme}
      viewModeEnabled={viewModeEnabled}
      excalidrawAPI={(api) => onApi(api as unknown as DrawingApi)}
      onChange={(elements, appState, files) => onChange(
        elements as unknown as readonly unknown[],
        appState as unknown as Record<string, unknown>,
        files as unknown as Record<string, unknown>,
      )}
      UIOptions={{
        canvasActions: { export: false, saveAsImage: false, saveToActiveFile: false, loadScene: false, toggleTheme: null },
      }}
    />
  );
}
