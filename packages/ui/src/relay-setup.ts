import { t } from "./i18n.ts";

// What the relay wizard hands out: the files for the user's server
// (the same as deploy/relay/, a test compares them) and the commands.

/** The relay this device uses (mirrors `RelayView` in the desktop app). */
export type RelayView = {
  /** `null` when it is off, or when the saved link cannot be read. */
  host: string | null;
  /** `off`: the user chose to use no relay. */
  state: "off" | "connecting" | "connected" | "refused" | "unreachable" | "failed";
};

/** The project's relay (`PUBLIC_HOST` in pkm-mesh-native). */
export const PUBLIC_RELAY = "relay.frostflake.dev";
/** Given to `setRelay` in place of a link to choose it. */
export const USE_PUBLIC_RELAY = "public";

export interface RelayHost {
  /** `null` when the user has not chosen yet; adding a device may then use the project's relay. */
  relay(): Promise<RelayView | null>;
  /** Tests the relay, then keeps it; `null` turns it off. Rejects when the test fails. */
  setRelay(link: string | null): Promise<void>;
}

/** A public name such as relay.example.com, without https:// or a path; `null` when it is not one. */
export function relayDomain(text: string): string | null {
  const name = text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const labels = name.split(".");
  return name.length <= 253 && labels.length > 1 && !/^\d+$/.test(labels[labels.length - 1])
    && labels.every((label) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label)) ? name : null;
}

const service = (domain: string) => `name: frostflake-relay

services:
  relay:
    image: frostflake-relay
    build:
      context: https://github.com/ondreu/frostflake.git#main
      dockerfile: Dockerfile.relay
    restart: unless-stopped
    command: ["serve", "${domain}", "0.0.0.0:3340"]
    volumes:
      - relay-data:/data
`;

/** compose.yaml for a server with nothing on ports 80 and 443 yet. */
export const relayCompose = (domain: string) => `${service(domain)}
  caddy:
    image: caddy:2
    restart: unless-stopped
    configs:
      - source: caddyfile
        target: /etc/caddy/Caddyfile
    ports:
      - "443:443"
      - "80:80"
    volumes:
      - caddy-data:/data

configs:
  caddyfile:
    content: |
      {
        # A browser sends the relay's token in this header: keep it out of the log.
        log {
          format filter {
            wrap json
            fields {
              request>headers>Sec-Websocket-Protocol delete
            }
          }
        }
      }
      https://${domain} {
        reverse_proxy relay:3340
      }

volumes:
  relay-data:
  caddy-data:
`;

/** compose.yaml for a server that already runs the sync server with its Caddy. */
export const relayComposeBesideServer = (domain: string) => `${service(domain)}    networks:
      - pkm-sync

networks:
  pkm-sync:
    external: true
    name: pkm-sync_internal

volumes:
  relay-data:
`;

/** What the sync server's Caddyfile needs in addition. */
export const relayCaddySite = (domain: string) => `${domain} {
	reverse_proxy relay:3340
}
`;

export const startCommand = "docker compose up -d";
export const linkCommand = "docker compose exec relay pkm-relay /data link";

/** How the relay is doing, in one line, and what to do about it. A `browser` has no other way to sync, but for the user's own `server`. */
export function relayLine(view: RelayView & { state: Exclude<RelayView["state"], "off"> }, browser = false, server = false): { tone: "ok" | "busy" | "trouble"; text: string } {
  const host = view.host ?? "";
  if (browser && (view.state === "unreachable" || host === PUBLIC_RELAY && (view.state === "refused" || view.state === "failed"))) return { tone: "trouble",
    text: server ? t("sync.relay.browserDownServer", "This browser cannot use {host} right now. It keeps trying; until then it syncs through your own server.", { host })
      : t("sync.relay.browserDown", "This browser cannot use {host} right now. It keeps trying; until then nothing syncs here.", { host }) };
  if (host === PUBLIC_RELAY && (view.state === "refused" || view.state === "failed")) return { tone: "trouble",
    text: t("sync.relay.publicFull", "The Frostflake relay cannot take this device right now. Sync on your home network still works.") };
  switch (view.state) {
    case "connected": return { tone: "ok", text: t("sync.relay.connected", "Connected to {host}", { host }) };
    case "connecting": return { tone: "busy", text: t("sync.relay.connecting", "Connecting to {host}…", { host }) };
    case "refused": return { tone: "trouble", text: t("sync.relay.refused", "{host} no longer accepts this link. Print a new one on the server and paste it here.", { host }) };
    case "unreachable": return { tone: "trouble", text: t("sync.relay.unreachable", "{host} does not answer. Sync on your home network still works, and this device keeps trying.", { host }) };
    case "failed": return { tone: "trouble", text: view.host
      ? t("sync.relay.failed", "This device could not start using {host}. Paste the link again.", { host })
      : t("sync.relay.damaged", "The saved relay link cannot be read. Paste it again.") };
  }
}
