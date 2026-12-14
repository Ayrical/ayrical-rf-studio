/** libm implementations may round differently; codes, messages and shapes must remain exact. */
export function compare(actual: unknown, expected: unknown, path = "result"): number {
  if (typeof expected === "number" && typeof actual === "number") {
    const difference = Math.abs(actual - expected);
    if (!Number.isFinite(actual) || difference > 1e-8 + Math.abs(expected) * 1e-12)
      throw new Error(`${path}: ${actual} != ${expected}`);
    return difference;
  }
  if (expected && typeof expected === "object" && actual && typeof actual === "object") {
    const a = actual as Record<string, unknown>;
    const b = expected as Record<string, unknown>;
    if (Object.keys(a).sort().join() !== Object.keys(b).sort().join())
      throw new Error(`${path}: keys differ`);
    return Math.max(
      0,
      ...Object.keys(b).map((key) =>
        key === "integration" ? 0 : compare(a[key], b[key], `${path}.${key}`),
      ),
    );
  }
  if (actual !== expected) throw new Error(`${path}: ${String(actual)} != ${String(expected)}`);
  return 0;
}
