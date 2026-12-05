export type Selection = { start: number; end: number };

export function visibleSource(source: string): string {
  return source.replace(/\r\n?/g, "\n");
}

export function byteRange(source: string, selection: Selection) {
  function byteOffset(visibleOffset: number): number {
    let sourceOffset = visibleOffset;
    for (const match of source.matchAll(/\r\n/g)) {
      if (match.index >= sourceOffset) break;
      sourceOffset += 1;
    }
    const unit = source.charCodeAt(sourceOffset);
    if (sourceOffset > source.length || (unit >= 0xdc00 && unit <= 0xdfff)) {
      throw new Error("The selection must start and end at character boundaries.");
    }
    return new TextEncoder().encode(source.slice(0, sourceOffset)).length;
  }

  return { startByte: byteOffset(selection.start), endByte: byteOffset(selection.end) };
}
