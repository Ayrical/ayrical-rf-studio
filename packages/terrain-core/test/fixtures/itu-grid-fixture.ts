/** Synthetic values in the actual official full-file dimensions; no ITU data is redistributed. */
export function climateFixture(
  kind: "logk" | "rain" | "dn75" | "dn50" = "logk",
  edits: Readonly<Record<string, string>> = {},
): string {
  const [rows, cols] = kind === "rain" ? [1441, 2881] : kind === "dn50" ? [241, 481] : [721, 1441];
  const separator = kind === "rain" || kind === "dn50" ? " " : ",";
  const value = kind === "logk" ? "-4" : kind === "dn50" ? "-40" : "20";
  const defaultRow = Array.from({ length: cols }, () => value).join(separator);
  const grid = Array.from({ length: rows }, () => defaultRow);
  const changed = new Map<number, string[]>();
  for (const [cell, v] of Object.entries(edits)) {
    const [r, c] = cell.split(":").map(Number) as [number, number];
    const row = changed.get(r) ?? Array.from({ length: cols }, () => value);
    row[c] = v;
    changed.set(r, row);
  }
  for (const [r, row] of changed) grid[r] = row.join(separator);
  return `${grid.join("\n")}\n`;
}
