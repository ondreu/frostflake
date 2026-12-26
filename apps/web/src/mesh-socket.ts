// The one WebSocket the mesh opens, to its relay. iroh puts the relay's token
// into the address, where the browser's console and a proxy's log would keep
// it; it goes among the subprotocols instead (`TOKEN_PROTOCOL` in pkm-relay).

const TOKEN_PROTOCOL = "frostflake-token.";

/** The address without its token, and the protocols with it. */
export function relaySocket(url: string | URL, protocols?: string | string[]): [string, string[]] {
  const address = new URL(url);
  const token = address.searchParams.get("token");
  address.searchParams.delete("token");
  const offered = protocols === undefined ? [] : [protocols].flat();
  // The project's relay takes everyone: its links carry zeros for a token.
  return [address.href, token && !/^0+$/.test(token) ? [...offered, TOKEN_PROTOCOL + token] : offered];
}

/** Makes this worker's WebSockets keep tokens out of their addresses. */
export function hideRelayTokens(scope: { WebSocket: typeof WebSocket }) {
  scope.WebSocket = class extends scope.WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(...relaySocket(url, protocols));
    }
  };
}
