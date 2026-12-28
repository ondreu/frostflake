/** The words of a line of Markdown without its marks. */
export const plain = (line: string) => line.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^(\s*)[-*+] \[( |x)\] /i, (_, space: string, mark: string) => `${space}${mark === " " ? "☐" : "☑"} `).replace(/^(\s*)[-*+] /, "$1• ").replace(/\*\*|__|[*`]/g, "");
