import { useCallback, useEffect, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { readVaultLook, rememberedLook, rememberLook, VAULT_LOOK_PATH, vaultLookText, type VaultLook } from "./vault-look.ts";

async function stored(host: NoteHost): Promise<string | null> {
  try { return await host.readText(VAULT_LOOK_PATH); } catch (error) {
    const { code, message } = (error ?? {}) as { code?: string; message?: string };
    if (code === "not_found" || /not found/i.test(message ?? "")) return null;
    throw error;
  }
}

/** The look of the open vault. `change` shows it at once; what it throws is a sentence for the person. */
export function useVaultLook(host: NoteHost, location: string | undefined, refresh: number): { look: VaultLook; change: (look: VaultLook) => Promise<void> } {
  const [look, setLook] = useState<VaultLook>(() => rememberedLook(location));
  useEffect(() => {
    if (!location) return;
    let live = true;
    void stored(host).then((text) => {
      const next = text === null ? {} : readVaultLook(JSON.parse(text));
      if (!live) return;
      rememberLook(location, next);
      setLook((now) => (now.icon === next.icon && now.color === next.color ? now : next));
    }).catch(() => {});
    return () => { live = false; };
  }, [host, location, refresh]);
  const change = useCallback(async (next: VaultLook) => {
    setLook(next);
    try {
      await host.writeConfig(VAULT_LOOK_PATH, vaultLookText(await stored(host), next));
      if (location) rememberLook(location, next);
    } catch (error) {
      setLook(rememberedLook(location));
      throw new Error(errorMessage(error));
    }
  }, [host, location]);
  return { look, change };
}
