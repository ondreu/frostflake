// The icon and the colour a person gave a vault. The vault keeps them in one
// small file, the same on every device; each device also remembers them, for
// the lists that show vaults which are not open. Pure: no host, no React.
import { TYPE_COLORS, type TypeColor } from "./type-color.ts";

export const VAULT_LOOK_PATH = ".frostflake/vault.json";
export type VaultLook = { icon?: string; color?: TypeColor };

const REMEMBERED = "pkm-vault-looks";
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** What is not understood is left out. */
export function readVaultLook(value: unknown): VaultLook {
  const { icon, color } = record(value);
  return { ...(typeof icon === "string" && /^[a-zA-Z]{1,40}$/.test(icon) ? { icon } : {}), ...((TYPE_COLORS as readonly unknown[]).includes(color) ? { color: color as TypeColor } : {}) };
}

/** The file after a change; what else is in it stays. A file that is no JSON throws, so that nothing is saved over it. */
export function vaultLookText(before: string | null, look: VaultLook): string {
  return `${JSON.stringify({ version: 1, ...record(before === null ? {} : JSON.parse(before)), icon: look.icon, color: look.color }, null, 2)}\n`;
}

export function rememberedLook(location: string | undefined, storage: Pick<Storage, "getItem"> = localStorage): VaultLook {
  try { return location ? readVaultLook(record(JSON.parse(storage.getItem(REMEMBERED) ?? "{}"))[location]) : {}; } catch { return {}; }
}

export function rememberLook(location: string, look: VaultLook, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): void {
  try {
    const all = record(JSON.parse(storage.getItem(REMEMBERED) ?? "{}"));
    if (look.icon) all[location] = look; else delete all[location];
    storage.setItem(REMEMBERED, JSON.stringify(all));
  } catch { /* device storage unavailable */ }
}
