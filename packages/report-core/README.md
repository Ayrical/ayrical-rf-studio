# `@ayrical-rf/report-core`

Deterministic BOM, US licensing worksheet, acceptance, and capacity reports. Every generated report
contains a required `securityProfile` and defaults to `customer` when callers omit options.

Customer reports use deterministic export-local IDs. BOM catalog descriptions and quantities,
licensing names/frequencies/channel widths, acceptance instructions, and capacity values remain;
internal IDs and provenance are replaced, exact licensing coordinates/ground elevation and transmit
power are omitted, and capacity source metadata is redacted. CSV functions serialize the already
classified report object and therefore cannot restore redacted fields.

Trusted callers must pass `{ securityProfile: "internal" }` explicitly to include internal IDs,
coordinates, transmit power, and capacity source metadata.
