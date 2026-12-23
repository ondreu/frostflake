// What on-screen keyboards send for Enter. Pure, so `node --test` runs it.

/** The words around the line ends an input stands for; null when it is no Enter. */
export function enterOf(input: Pick<InputEvent, "inputType" | "data">): { text: string; shift: boolean } | null {
  if (input.inputType === "insertParagraph") return { text: "\n", shift: false };
  if (input.inputType === "insertLineBreak") return { text: "\n", shift: true };
  if (input.inputType === "insertText" && input.data && /[\r\n]/.test(input.data)) return { text: input.data.replace(/\r\n?/g, "\n"), shift: false };
  return null;
}
