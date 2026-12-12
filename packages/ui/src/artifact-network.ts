/** A guest URL is checked before permission lookup or host I/O. */
export function artifactNetworkUrl(value: unknown, appOrigin: string): URL | null {
  if (typeof value !== "string" || value.length > 2048 || /[\s\x00-\x1f\x7f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/\.$/, "");
    const currentHost = new URL(appOrigin).hostname.replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password || url.hash
      || hostname !== url.hostname || hostname === currentHost || hostname.endsWith(".localhost")
      || hostname.endsWith(".local") || hostname.endsWith(".internal")
      || !hostname.includes(".") || /^[\d.]+$/.test(hostname) || !/^[a-z0-9.-]+$/.test(hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

const MAX_REPLY = 256 * 1024;

/** The guest receives just bounded response text. The broker owns the fetch. */
export async function fetchArtifactText(url: URL, authorized: () => boolean): Promise<{
  status: number;
  text: string;
}> {
  if (!authorized()) throw new Error("permission_denied");
  const response = await fetch(url.href, {
    credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    cache: "no-store", mode: "cors", signal: AbortSignal.timeout(5_000),
  });
  const reader = response.body?.getReader();
  if (!reader) return { status: response.status, text: "" };
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (!authorized()) throw new Error("permission_revoked");
      if (chunk.done) return { status: response.status, text: text + decoder.decode() };
      length += chunk.value.byteLength;
      if (length > MAX_REPLY) throw new Error("response_too_large");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
