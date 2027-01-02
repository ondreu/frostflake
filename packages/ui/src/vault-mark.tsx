import { Icon, iconFor } from "./icons";
import type { VaultLook } from "./vault-look.ts";

/** The icon of a vault, or the first letter of its name. */
export function VaultMark({ name, look, small }: { name: string; look: VaultLook; small?: boolean }) {
  return <span className="vault-mark" data-small={small || undefined} data-type-color={look.icon ? look.color ?? "blue" : undefined} aria-hidden="true">
    {look.icon ? <Icon name={iconFor(look.icon)} /> : (name.trim()[0] ?? "F").toUpperCase()}</span>;
}
