/** Rasterize the same standalone SVG that the user can save. */
export async function svgPng(text: string, width: number, height: number, opaque = false): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context || canvas.width !== width || canvas.height !== height) throw new Error("no canvas");
    context.drawImage(image, 0, 0, width, height);
    // Some browsers silently skip painting oversized surfaces. An opaque
    // board must reach all four corners, even at a reduced scale.
    if (opaque) {
      // Check in strips to avoid a second full-size allocation on phones.
      let first: number | undefined, varied = false;
      for (let y = 0; y < height; y += 128) {
        const { data } = context.getImageData(0, y, width, Math.min(128, height - y));
        const pixels = new Uint32Array(data.buffer);
        first ??= pixels[0];
        for (let i = 0; i < pixels.length; i++) {
          if (!data[i * 4 + 3]) throw new Error("incomplete picture");
          if (pixels[i] !== first) varied = true;
        }
      }
      if (!varied) throw new Error("blank picture");
    }
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!blob?.size || context.isContextLost?.()) throw new Error("no picture");
    return new Uint8Array(await blob.arrayBuffer());
  } finally { URL.revokeObjectURL(url); }
}
