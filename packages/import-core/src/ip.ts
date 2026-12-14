export interface ParsedIpAddress {
  readonly address: string;
  readonly family: 4 | 6;
  readonly embeddedPrefixLength?: number;
}

function parseIpv4(value: string): string | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const normalized: string[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    normalized.push(String(octet));
  }
  return normalized.join(".");
}

function expandIpv4Tail(parts: string[]): string[] | null {
  const last = parts.at(-1);
  if (last === undefined || !last.includes(".")) return parts;
  const ipv4 = parseIpv4(last);
  if (ipv4 === null) return null;
  const octets = ipv4.split(".").map(Number);
  return [
    ...parts.slice(0, -1),
    (((octets[0] as number) << 8) | (octets[1] as number)).toString(16),
    (((octets[2] as number) << 8) | (octets[3] as number)).toString(16),
  ];
}

function parseIpv6(value: string): string | null {
  if (!/^[0-9a-fA-F:.]+$/u.test(value) || value.includes(":::")) return null;
  const doubleColonParts = value.split("::");
  if (doubleColonParts.length > 2) return null;
  const leftRaw = doubleColonParts[0] === "" ? [] : (doubleColonParts[0]?.split(":") ?? []);
  const rightRaw =
    doubleColonParts.length === 1 || doubleColonParts[1] === ""
      ? []
      : (doubleColonParts[1]?.split(":") ?? []);
  const left = expandIpv4Tail(leftRaw);
  const right = expandIpv4Tail(rightRaw);
  if (left === null || right === null) return null;
  const validate = (part: string): boolean => /^[0-9a-fA-F]{1,4}$/u.test(part);
  if (!left.every(validate) || !right.every(validate)) return null;
  const explicitCount = left.length + right.length;
  const hasCompression = doubleColonParts.length === 2;
  if ((!hasCompression && explicitCount !== 8) || (hasCompression && explicitCount >= 8))
    return null;
  const groups = [
    ...left.map((part) => Number.parseInt(part, 16)),
    ...Array.from({ length: 8 - explicitCount }, () => 0),
    ...right.map((part) => Number.parseInt(part, 16)),
  ];
  if (groups.length !== 8) return null;

  let bestStart = -1;
  let bestLength = 0;
  for (let index = 0; index < groups.length; ) {
    if (groups[index] !== 0) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < groups.length && groups[end] === 0) end += 1;
    const length = end - index;
    if (length > bestLength && length >= 2) {
      bestStart = index;
      bestLength = length;
    }
    index = end;
  }
  const segments: string[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    if (index === bestStart) {
      segments.push("");
      index += bestLength - 1;
      if (index === groups.length - 1) segments.push("");
    } else {
      segments.push((groups[index] as number).toString(16));
    }
  }
  let normalized = segments.join(":");
  if (normalized.startsWith(":")) normalized = `:${normalized}`;
  return normalized;
}

export function parseIpAddress(input: string): ParsedIpAddress | null {
  const value = input.trim();
  const slashIndex = value.indexOf("/");
  if (slashIndex !== -1 && slashIndex !== value.lastIndexOf("/")) return null;
  const addressPart = slashIndex === -1 ? value : value.slice(0, slashIndex);
  const prefixPart = slashIndex === -1 ? undefined : value.slice(slashIndex + 1);
  const ipv4 = parseIpv4(addressPart);
  const family = ipv4 === null ? 6 : 4;
  const normalized = ipv4 ?? parseIpv6(addressPart);
  if (normalized === null) return null;
  let embeddedPrefixLength: number | undefined;
  if (prefixPart !== undefined) {
    if (!/^\d{1,3}$/u.test(prefixPart)) return null;
    embeddedPrefixLength = Number(prefixPart);
    if (embeddedPrefixLength > (family === 4 ? 32 : 128)) return null;
  }
  return embeddedPrefixLength === undefined
    ? { address: normalized, family }
    : { address: normalized, family, embeddedPrefixLength };
}
