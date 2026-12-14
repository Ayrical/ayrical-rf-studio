# KML/KMZ migration compatibility

KML/KMZ is a lossy interchange format, not a LINKPlanner or Radio Mobile native-project decoder.
Ayrical RF Studio exposes defensible exported evidence in a bounded inspection preview and reports what is
absent.

| Producer/export | Available in inspection preview | Not recoverable unless exported |
| --- | --- | --- |
| LINKPlanner Google Earth export | legacy Google KML 2.0/2.1/2.2 namespaces, folders, points, paths, names, inert descriptions, altitude metadata, timestamps, `ExtendedData`, source digest | presentation styles and `LookAt` views (ignored), radio/antenna catalog identity, channel plan, losses, availability targets/results, proprietary terrain/calculation state |
| Radio Mobile KML | sites/paths, labels, inert descriptions, altitude metadata, `ExtendedData`, source digest | native network parameters, antenna patterns, clutter/DEM selection, computed coverage/path results not encoded in KML |
| Google Earth KML/KMZ | standard KML 2.2 folders, placemarks, Points, LineStrings, timestamps, altitude modes, `ExtendedData` | authoring history, remote content, executable behavior, information not serialized into the file |

Line endpoints become point-to-point relationships only when both terminal coordinates match
exactly one imported point. Otherwise the endpoint identity is ambiguous, and the whole link
import fails closed with `KML_LINK_ENDPOINTS_UNRESOLVED` rather than guessing which sites the
line joins.

Apply a `{"kind": "site", ...}` mapping first, then the same file with `{"kind": "link", ...}`:
a link resolves its endpoints against sites that already exist in the project. Applied sites and
links retain source digest, filename, producer hints, and KML evidence in their provenance/notes.

KML carries no RF engineering values, so an imported link asserts only its geometry and identity.
Frequency, channel width, and both endpoint antenna heights are persisted as **explicitly
unresolved inputs** on the link — named, never defaulted, and never silently omitted. Antenna and
radio references are *absent* rather than unresolved, because a KML line never names equipment at
all. Any RF calculation over such a link is blocked with the missing inputs named until an
engineer supplies them.

KMZ handling validates the ZIP central directory before expansion. Compressed bytes, entry count,
expanded bytes, per-entry compression ratio, paths, encryption, and Unix symlink mode are bounded or
rejected. DTD/entity declarations, remote links, overlays, scripts, unsafe XML, and remote asset
fetching are rejected. Presentation-only KML styles, style references, and `LookAt` view metadata are
ignored with warnings; their remote icon references remain inert and are never fetched. Embedded
non-KML assets remain inert and bounded.
