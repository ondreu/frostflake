// The camera behind "Scan the code". The pictures are read on the device,
// a few each second, and none of them is kept.

export type ScanResult = { seen: "nothing" } | { seen: "other" } | { seen: "code"; text: string };

const EVERY = 200;
/** The longer side of the picture that is read. */
const SIDE = 640;

/** Grey values from a canvas picture (red, green, blue and alpha bytes). */
export function greyOf(pixels: Uint8ClampedArray): Uint8Array {
  const grey = new Uint8Array(pixels.length / 4);
  for (let at = 0; at < grey.length; at++) {
    grey[at] = (pixels[at * 4] * 77 + pixels[at * 4 + 1] * 151 + pixels[at * 4 + 2] * 28) >> 8;
  }
  return grey;
}

/** Whether there is a camera to scan with. */
export async function hasCamera(): Promise<boolean> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).some((device) => device.kind === "videoinput");
  } catch {
    return false;
  }
}

/** Shows the back camera in `video` and reads its pictures until a code is
 *  found or the returned function is called. */
export function startCodeScanner(video: HTMLVideoElement, read: (width: number, grey: Uint8Array) => Promise<ScanResult>,
  onResult: (result: Exclude<ScanResult, { seen: "nothing" }> | { seen: "refused" }) => void): () => void {
  let live = true;
  let stream: MediaStream | null = null;
  const stop = () => {
    live = false;
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };
  void (async () => {
    const found = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
    if (!live) { found.getTracks().forEach((track) => track.stop()); return; }
    stream = found;
    video.srcObject = found;
    await video.play();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    while (live) {
      const { videoWidth: width, videoHeight: height } = video;
      if (width && height) {
        const scale = Math.min(1, SIDE / Math.max(width, height));
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const result = await read(canvas.width, greyOf(context.getImageData(0, 0, canvas.width, canvas.height).data));
        if (!live) return;
        if (result.seen === "code") stop();
        if (result.seen !== "nothing") onResult(result);
      }
      await new Promise((next) => setTimeout(next, EVERY));
    }
  })().catch(() => { if (live) { stop(); onResult({ seen: "refused" }); } });
  return stop;
}
