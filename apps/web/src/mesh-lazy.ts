import { t } from "../../../packages/ui/src/i18n.ts";
import type { JoinHost } from "../../../packages/ui/src/pairing.tsx";

/** What sync between devices needs of a browser. */
const able = () => typeof navigator !== "undefined" && "locks" in navigator && typeof BroadcastChannel === "function"
  && typeof indexedDB === "object" && !!globalThis.crypto?.subtle;

/** Joining from the browser; its code is fetched when someone begins. */
export function lazyJoinHost(load: () => Promise<JoinHost>): JoinHost | undefined {
  if (!able()) return undefined;
  let loaded: Promise<JoinHost> | null = null;
  const host = () => loaded ??= load().catch((error) => { loaded = null; throw error; });
  return {
    hint: t("pair.browserHint", "The two find each other through a relay, which passes on data it cannot read. Both must be on at the same time. Afterwards this browser syncs only while Frostflake is open in a tab."),
    ownRelay: true,
    deviceName: async () => (await host()).deviceName(),
    prepare: async () => (await host()).prepare?.(),
    start: async (...args) => (await host()).start(...args),
    show: async (...args) => (await host()).show(...args),
    status: async () => (await host()).status(),
    answer: async (join) => (await host()).answer(join),
    cancel: async () => { await (await loaded)?.cancel(); },
    ...(navigator.mediaDevices ? { readCode: async (width: number, grey: Uint8Array) => (await host()).readCode!(width, grey) } : {}),
    open: async (location) => (await host()).open(location),
  };
}
