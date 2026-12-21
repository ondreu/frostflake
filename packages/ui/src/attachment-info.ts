import type { FileKind } from "./tree.ts";
import { t } from "./i18n.ts";

/** A plain name for an attachment's kind: "PNG image", "PDF", "Audio (MP3)", … */
export function attachmentKind(path: string, kind: FileKind): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toUpperCase();
  switch (kind.kind) {
    case "image": return t("panel.kindImage", "{type} image", { type: extension ?? "" }).trim();
    case "pdf": return "PDF";
    case "media": return kind.mime.startsWith("video/")
      ? t("panel.kindVideo", "Video ({type})", { type: extension ?? kind.mime })
      : t("panel.kindAudio", "Audio ({type})", { type: extension ?? kind.mime });
    case "text": return t("panel.kindText", "Text ({type})", { type: kind.language || extension || "" });
    default: return extension ? t("panel.kindFile", "{type} file", { type: extension }) : t("panel.kindOther", "File");
  }
}
