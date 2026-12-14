import { BlockList, isIP } from "node:net";

/** `::ffff:192.0.2.1` and `192.0.2.1` are the same IPv4 client. */
function normalize(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(address)?.[1];
  return mapped ?? address;
}

/**
 * One forwarded hop as an address: proxies may append a port (`192.0.2.1:4711`) or bracket an
 * IPv6 address (`[2001:db8::1]` or `[2001:db8::1]:4711`).
 */
function hopAddress(hop: string): string {
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/u.exec(hop)?.[1];
  if (bracketed !== undefined) return normalize(bracketed);
  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/u.exec(hop)?.[1];
  return normalize(ipv4WithPort ?? hop);
}

function family(address: string): "ipv4" | "ipv6" | undefined {
  const version = isIP(address);
  return version === 4 ? "ipv4" : version === 6 ? "ipv6" : undefined;
}

/**
 * `RF_STUDIO_TRUSTED_PROXIES`: comma-separated addresses or CIDR ranges of reverse proxies whose
 * `X-Forwarded-For` may be believed. Unset trusts no proxy.
 */
export function parseTrustedProxies(value: string | undefined): BlockList | undefined {
  if (!value?.trim()) return undefined;
  const list = new BlockList();
  for (const entry of value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)) {
    const [address = "", prefix, extra] = entry.split("/");
    const kind = family(normalize(address));
    const bits = prefix === undefined ? undefined : Number(prefix);
    if (
      kind === undefined ||
      extra !== undefined ||
      (bits !== undefined &&
        (!/^\d{1,3}$/u.test(prefix ?? "") || bits > (kind === "ipv4" ? 32 : 128)))
    )
      throw new RangeError(
        `RF_STUDIO_TRUSTED_PROXIES entry "${entry}" is not an IP address or CIDR range`,
      );
    if (bits === undefined) list.addAddress(normalize(address), kind);
    else list.addSubnet(normalize(address), bits, kind);
  }
  return list;
}

function trusted(list: BlockList, address: string): boolean {
  const kind = family(address);
  return kind !== undefined && list.check(address, kind);
}

/**
 * The client address for rate limiting. The TCP peer is the client unless it is a trusted proxy;
 * then `X-Forwarded-For` is walked from the right, skipping trusted hops, to the first address
 * no trusted proxy vouches for. A client can prepend anything to that header, so the leftmost
 * entry is never believed on its own.
 *
 * A trusted proxy that sends no header, or one with an unparseable hop, is answered with the
 * proxy's own address: every client behind it then shares one rate-limit bucket. That fails
 * closed (clients cannot choose their key) but can rate-limit them together; fix the proxy.
 */
export function clientAddress(
  peer: string | undefined,
  forwardedFor: string | null,
  trustedProxies: BlockList | undefined,
): string | undefined {
  const remote = peer === undefined ? undefined : normalize(peer);
  if (remote === undefined || trustedProxies === undefined || !trusted(trustedProxies, remote))
    return remote;
  const chain = (forwardedFor ?? "")
    .split(",")
    .map((hop) => hopAddress(hop.trim()))
    .filter(Boolean);
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const hop = chain[index] as string;
    if (family(hop) === undefined) return remote;
    if (!trusted(trustedProxies, hop)) return hop;
  }
  return chain[0] ?? remote;
}
