/** What a link without words of its own shows: the name of the note, not the folders it is in. */
export const linkName = (target: string): string => target.replace(/^[^#|]*\/(?=[^/#|])/, "");
