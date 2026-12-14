/** Characters no common filesystem accepts in a file name. */
export function safeFileStem(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "-") || "project";
}

/** Hands text to the browser's download manager. Completion cannot be observed from the page. */
export function downloadTextFile(contents: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The portable project download offered beside cloud history (`<name>.rfstudio.json`). */
export function downloadProjectLedger(contents: string, projectName: string, suffix = ""): void {
  downloadTextFile(
    contents,
    `${safeFileStem(projectName)}${suffix}.rfstudio.json`,
    "application/json",
  );
}
