/**
 * Deterministic unique scenario names.
 *
 * Both clone and restore mint a *new* materialized scenario, and the domain rejects a duplicate
 * name (case-insensitively) before any command is planned. Prefilling a name that is already
 * unique means the ordinary path never hits that rejection, and the suffix sequence is stable, so
 * the same project always proposes the same next name.
 */

function nameKey(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

/**
 * `<base> <suffix>`, then `<base> <suffix> 2`, `3`, … until the name is unused. Matches the
 * domain's own case-insensitive uniqueness rule, so the proposal is accepted as offered.
 */
export function uniqueScenarioName(
  existingNames: readonly string[],
  base: string,
  suffix: string,
): string {
  const taken = new Set(existingNames.map(nameKey));
  for (let attempt = 1; attempt < 10_000; attempt += 1) {
    const candidate = `${base} ${suffix}${attempt === 1 ? "" : ` ${attempt}`}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
  return `${base} ${suffix} ${Date.now()}`;
}
