export type CanonicalJsonValue =
  | null
  | boolean
  | number
  | string
  | CanonicalJsonValue[]
  | { [key: string]: CanonicalJsonValue };

function canonicalize(
  value: unknown,
  inArray = false,
  ancestors = new WeakSet<object>(),
): CanonicalJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Cannot serialize a non-finite number");
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError("Cannot serialize a cyclic structure");
    ancestors.add(value);
    try {
      return value.map((entry) => {
        if (entry === undefined) throw new TypeError("Cannot serialize undefined inside an array");
        return canonicalize(entry, true, ancestors);
      });
    } finally {
      ancestors.delete(value);
    }
  }
  if (typeof value === "object" && value !== null) {
    if (ancestors.has(value)) throw new TypeError("Cannot serialize a cyclic structure");
    ancestors.add(value);
    const result: Record<string, CanonicalJsonValue> = {};
    try {
      for (const key of Object.keys(value).sort()) {
        const entry = (value as Record<string, unknown>)[key];
        if (entry === undefined) continue;
        result[key] = canonicalize(entry, false, ancestors);
      }
      return result;
    } finally {
      ancestors.delete(value);
    }
  }
  throw new TypeError(
    `Cannot serialize ${inArray ? "array value" : "value"} of type ${typeof value}`,
  );
}

/** Stable JSON used anywhere an Ayrical RF Studio checksum is calculated. */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** Stable non-cryptographic corruption checksum. */
export function fnv1a64Checksum(value: unknown): `fnv1a64:${string}` {
  const bytes = new TextEncoder().encode(canonicalJsonStringify(value));
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}
