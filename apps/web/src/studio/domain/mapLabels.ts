// Site-label placement (design review A5). Site name chips were absolute-positioned
// at a fixed offset with no flip and no collision test, so two sites a chip-width
// apart printed one name over the other and a site near the right edge printed its
// name off the canvas. Neither failure is cosmetic on a map an engineer reads
// coordinates off.
//
// Pure geometry over marker positions and measured chip boxes; MapCanvas measures
// and applies the result as classes.

export interface MapLabelCandidate {
  readonly id: string;
  /** Marker centre, in map-container pixels. */
  readonly x: number;
  readonly y: number;
  /** Measured chip box. */
  readonly width: number;
  readonly height: number;
  /**
   * Selected or hovered. Pinned labels are never hidden and are placed first, so
   * the one site the engineer is working on always keeps its name.
   */
  readonly pinned: boolean;
}

export interface MapLabelViewport {
  readonly width: number;
  readonly height: number;
}

export interface MapLabelPlacement {
  readonly side: "left" | "right";
  readonly vertical: "below" | "above";
  readonly hidden: boolean;
}

/**
 * Below this zoom the map is showing region-to-continent scale, where site chips
 * are a field of overlapping text rather than a legend. Only the selected/hovered
 * site keeps its name there.
 */
export const MIN_LABEL_ZOOM = 9;

/** Chip offsets from the marker centre; mirrors .site-marker__label in map.css. */
const OFFSET_X = 14;
const OFFSET_Y = 14;
/** Markers this far outside the canvas cannot show a readable chip. */
const OFFSCREEN_MARGIN = 8;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function chipBox(
  candidate: MapLabelCandidate,
  side: MapLabelPlacement["side"],
  vertical: MapLabelPlacement["vertical"],
): Box {
  const left = side === "right" ? candidate.x + OFFSET_X : candidate.x - OFFSET_X - candidate.width;
  const top =
    vertical === "below" ? candidate.y - OFFSET_Y : candidate.y + OFFSET_Y - candidate.height;
  return { left, top, right: left + candidate.width, bottom: top + candidate.height };
}

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function fitsHorizontally(box: Box, viewport: MapLabelViewport): boolean {
  return box.left >= 0 && box.right <= viewport.width;
}

function fitsVertically(box: Box, viewport: MapLabelViewport): boolean {
  return box.top >= 0 && box.bottom <= viewport.height;
}

/**
 * Preferred side: away from the nearer vertical edge, so a marker in the right half
 * of the canvas labels leftwards and can never write off the map.
 */
function preferredSide(
  candidate: MapLabelCandidate,
  viewport: MapLabelViewport,
): MapLabelPlacement["side"] {
  return candidate.x > viewport.width / 2 ? "left" : "right";
}

/**
 * Preferred vertical anchor: the chip hangs from the marker (the established look)
 * unless that would run it off the bottom, in which case it rises from the marker.
 */
function preferredVertical(
  candidate: MapLabelCandidate,
  viewport: MapLabelViewport,
): MapLabelPlacement["vertical"] {
  const below = chipBox(candidate, "right", "below");
  if (fitsVertically(below, viewport)) return "below";
  return fitsVertically(chipBox(candidate, "right", "above"), viewport) ? "above" : "below";
}

function offscreen(candidate: MapLabelCandidate, viewport: MapLabelViewport): boolean {
  return (
    candidate.x < -OFFSCREEN_MARGIN ||
    candidate.y < -OFFSCREEN_MARGIN ||
    candidate.x > viewport.width + OFFSCREEN_MARGIN ||
    candidate.y > viewport.height + OFFSCREEN_MARGIN
  );
}

/**
 * Decide a side, a vertical anchor, and a visibility for every site chip.
 *
 * Pinned chips are placed first and always drawn. Each remaining chip takes its
 * preferred side if that box is clear, the opposite side if not, and is hidden
 * rather than allowed to overprint a chip that is already placed.
 */
export function planMapLabels(
  candidates: readonly MapLabelCandidate[],
  viewport: MapLabelViewport,
  zoom: number,
): Map<string, MapLabelPlacement> {
  const placements = new Map<string, MapLabelPlacement>();
  if (viewport.width <= 0 || viewport.height <= 0) {
    for (const candidate of candidates)
      placements.set(candidate.id, { side: "right", vertical: "below", hidden: !candidate.pinned });
    return placements;
  }
  const belowLabelZoom = Number.isFinite(zoom) && zoom < MIN_LABEL_ZOOM;
  const ordered = [...candidates].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const taken: Box[] = [];

  for (const candidate of ordered) {
    const side = preferredSide(candidate, viewport);
    const vertical = preferredVertical(candidate, viewport);
    const alternate = side === "right" ? "left" : "right";
    if (candidate.pinned) {
      const box = chipBox(candidate, side, vertical);
      const chosen = fitsHorizontally(box, viewport) ? side : alternate;
      taken.push(chipBox(candidate, chosen, vertical));
      placements.set(candidate.id, { side: chosen, vertical, hidden: false });
      continue;
    }
    if (belowLabelZoom || offscreen(candidate, viewport)) {
      placements.set(candidate.id, { side, vertical, hidden: true });
      continue;
    }
    const options = [side, alternate] as const;
    const clear = options
      .map((option) => ({ option, box: chipBox(candidate, option, vertical) }))
      .find(
        ({ box }) =>
          fitsHorizontally(box, viewport) && !taken.some((other) => intersects(box, other)),
      );
    if (!clear) {
      placements.set(candidate.id, { side, vertical, hidden: true });
      continue;
    }
    taken.push(clear.box);
    placements.set(candidate.id, { side: clear.option, vertical, hidden: false });
  }
  return placements;
}
