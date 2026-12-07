import { invoke } from "@tauri-apps/api/core";
import type { NoteHost, Snapshot, Unit } from "../../../packages/ui/src/host";

export const tauriHost: NoteHost = {
  async capabilities() {
    const [write, batch, recover] = await Promise.all([
      invoke<boolean>("can_write"), invoke<boolean>("can_batch"), invoke<boolean>("can_recover"),
    ]);
    return { write, batch, recover, search: true };
  },
  readNote: (path) => invoke<Snapshot>("read_note", { path }),
  editNote: (request) => invoke<Snapshot>("edit_note", request),
  blocks: async (source) => JSON.parse(await invoke<string>("note_blocks", { source })) as Unit[],
};
