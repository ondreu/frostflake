import { t } from "./i18n.ts";
import type { NoteHost } from "./host";

// MP4/MOV sample entries and Matroska/WebM CodecIDs. A container extension
// alone says nothing about the tracks a particular file contains.
const tracks: [RegExp, string, string][] = [
  [/avc[13]|V_MPEG4\/ISO\/AVC/, "H.264", 'video/mp4; codecs="avc1.42E01E"'],
  [/hvc1|hev1|V_MPEGH\/ISO\/HEVC/, "HEVC", 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
  [/vp09|V_VP9/, "VP9", 'video/webm; codecs="vp9"'],
  [/vp08|V_VP8/, "VP8", 'video/webm; codecs="vp8"'],
  [/av01|V_AV1/, "AV1", 'video/mp4; codecs="av01.0.04M.08"'],
  [/mp4a|A_AAC/, "AAC", 'audio/mp4; codecs="mp4a.40.2"'],
  [/Opus|A_OPUS/, "Opus", 'audio/webm; codecs="opus"'],
  [/A_VORBIS|\x01vorbis/, "Vorbis", 'audio/webm; codecs="vorbis"'],
  [/fLaC|A_FLAC/, "FLAC", "audio/flac"],
  [/ac-3|A_AC3/, "AC-3", 'audio/mp4; codecs="ac-3"'],
];

export function videoCodecs(sample: string, unsupported?: (mime: string) => boolean): string[] {
  return tracks.filter(([pattern, , mime]) => pattern.test(sample) && (!unsupported || unsupported(mime))).map(([, name]) => name);
}

const PICTURE = new Set(["H.264", "HEVC", "VP9", "VP8", "AV1"]);

/**
 * Why a file does not play here. `failed`: its player gave up; else it only
 * shows no picture, and null says that there is nothing wrong with that.
 */
export async function mediaProblem(host: NoteHost, path: string, mime: string, url: string, failed: boolean): Promise<string | null> {
  const video = mime.startsWith("video/");
  try {
    let bytes: ArrayBuffer;
    if (host.videoSample) bytes = await host.videoSample(path);
    else {
      if (!url.startsWith("blob:")) throw new Error();
      const size = (await host.fileInfo?.(path))?.size ?? 0;
      const window = 256 * 1024;
      const read = async (start: number) => {
        const response = await fetch(url, { headers: { Range: `bytes=${start}-${start + window - 1}` } });
        if (response.status !== 206) throw new Error();
        return response.arrayBuffer();
      };
      bytes = await new Blob(await Promise.all((size > window ? [0, size - window] : [0]).map(read))).arrayBuffer();
    }
    const sample = new TextDecoder("latin1").decode(bytes);
    const player = document.createElement("video");
    const missing = videoCodecs(sample, (mime) => !player.canPlayType(mime));
    // A sound file is one codec, which its type may name better than its bytes.
    if (failed && !video && !missing.length && !player.canPlayType(mime)) missing.push(mime.replace(/^audio\/(x-)?/, "").replace("mpeg", "mp3").toUpperCase());
    if (!failed && !missing.some((name) => PICTURE.has(name))) return null;
    if (missing.length) return t("video.missing", "Unsupported codec on this device: {names}.", { names: missing.join(", ") });
    const names = videoCodecs(sample);
    if (video && names.length) return t("video.tracks", "This video could not be played here. Detected codecs: {names}.", { names: names.join(", ") });
  } catch { /* The file may have moved or the view may have closed. */ }
  if (!failed) return null;
  return video ? t("attachments.videoError", "This video could not be played here.") : t("attachments.audioError", "This audio could not be played.");
}
