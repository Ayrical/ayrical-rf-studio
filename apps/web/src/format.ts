const DATE = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "2-digit",
});

export function formatDate(isoDateTime: string): string {
  const value = Date.parse(isoDateTime);
  return Number.isNaN(value) ? "—" : DATE.format(value);
}

/**
 * Kilometres to one decimal. The project model stores SI metres (ADR 0003); the
 * conversion happens at the edge, once, so no component ever holds a mixed unit.
 */
export function formatDistanceKm(meters: number | null): string {
  return meters === null ? "—" : `${(meters / 1000).toFixed(1)} km`;
}

/** Megahertz below 1 GHz, gigahertz above it — how a radio planner says it. */
export function formatFrequency(megahertz: number | undefined): string {
  if (megahertz === undefined) return "—";
  return megahertz >= 1000 ? `${(megahertz / 1000).toFixed(2)} GHz` : `${megahertz} MHz`;
}

export function formatCount(value: number, singular: string, plural = `${singular}s`): string {
  return `${value} ${value === 1 ? singular : plural}`;
}
