// The texts of Snowbox, the sample notebook, from the same files the native
// apps have in them. Loaded when somebody makes one.

const texts = import.meta.glob<string>("../../../crates/pkm-objects/src/guide/*", { query: "?raw", import: "default", eager: true });
const byName = new Map(Object.entries(texts).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1), text]));

/** The planned files with their texts in place of the names the core gives (`guide!` in `seed.rs`). */
export function withTexts(files: { path: string; source: string }[], today: string): { path: string; source: string }[] {
  return files.map((file) => {
    if (!file.source.startsWith("\u0001")) return file;
    const text = byName.get(file.source.slice(1));
    if (text === undefined) throw { code: "missing_text", message: `The sample notebook has no text for ${file.path}.` };
    return { path: file.path, source: text.replaceAll("{{TODAY}}", today) };
  });
}
