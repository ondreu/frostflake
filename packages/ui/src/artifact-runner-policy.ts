/** Maximum source size accepted by the inline artifact preview, in UTF-8 bytes. */
export const ARTIFACT_INLINE_MAX_BYTES = 2 * 1024 * 1024;

export function artifactSourceBytes(source: string): number {
  return new TextEncoder().encode(source).byteLength;
}
