// Starting a new group from the browser. The recovery kit stays in the worker
// but for its words on the screen and the file the user saves.

import type { KitView } from "../../../packages/ui/src/sync-setup.tsx";
import { MeshClient } from "./mesh-client.ts";
import { hold } from "./mesh-join.ts";
import type { MeshVault } from "./mesh-types.ts";
import { codeProblem } from "./mesh-words.ts";
import { saveFile } from "./save-file.ts";
import { saveWay } from "./sync-way.ts";

export class NewGroup {
  private onKept = () => {};
  private readonly client = new MeshClient((event) => {
    if ("kept" in event) this.onKept();
  });

  kit = () => this.client.call<KitView>(["newKit"]);

  async saveKit() {
    const { name, bytes } = await this.client.call<{ name: string; bytes: Uint8Array<ArrayBuffer> }>(["kitFile"]).catch(codeProblem);
    saveFile(name, bytes);
    bytes.fill(0);
  }

  /** `answers` repeat the asked words when the kit was not saved. */
  async create(vault: MeshVault, name: string, notebook: string, answers: string[] | null) {
    const release = await hold(vault.id);
    try {
      this.onKept = () => saveWay(`${vault.id}-`, "mesh");
      await this.client.call(["createGroup", vault, name, notebook, answers]).catch(codeProblem);
    } finally {
      release();
    }
    this.end();
  }

  /** Forgets the kit. */
  end = () => this.client.terminate();
}
