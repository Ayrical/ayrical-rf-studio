# `@ayrical-rf/rf-core`

Pure, unit-explicit TypeScript calculations for the Ayrical RF Studio link planner. Public functions return
an auditable `CalculationResult<T>` containing the value, algorithm identifier and assumptions,
deduplicated input provenance, and structured warnings. Invalid input throws one
`RfValidationError` containing all detected field-level issues.

## Public API

- `calculateGeodesic` — spherical haversine distance plus initial and final true-north bearings.
- `calculateFreeSpacePathLoss` — ideal far-field FSPL and wavelength.
- `calculateFresnelClearance` — Fresnel-zone radius, clearance ratio, and clearance deficit.
- `calculateLinkBudget` — EIRP, received power, fade margin, and sensitivity pass/fail.
- `analyzeTerrainProfile` — sampled terrain/obstruction, effective-Earth curvature, line-of-sight,
  Fresnel clearance, and critical-point analysis.
- `calculateGaseousSpecificAttenuation` — line-by-line dry-air and water-vapour attenuation from
  ITU-R P.676-13 Annex 1 equations (1)-(9).
- `calculateTerrestrialGaseousAttenuation` — P.676-13 equation (10) for a uniform, near-ground
  terrestrial path.
- `calculateRainSpecificAttenuation` — liquid-rain specific attenuation and polarization geometry
  from ITU-R P.838-3 equations (1)-(5).
- `evaluateRainPathAttenuation` — explicitly bounded liquid-rain path attenuation from ITU-R
  P.530-19 §2.4.1 equations (32)-(36). It returns a discriminated `missing-input` or `unsupported`
  result instead of a numeric value when the required climate/precipitation facts are absent or the
  model is outside its supported range.
- `evaluateMultipathNonSelectiveOutage` — P.530-19 deep, non-selective clear-air fading for the
  average worst month, including the explicit zero rule for paths no longer than 5 km. It refuses
  shallow-fade, missing-climate, and inapplicable path cases rather than synthesizing inputs.
- `evaluateAverageTerrainDiffractionLoss` — the P.530-19 average-terrain diffraction screening
  approximation, with explicit terrain/clutter applicability and 6 dB extrapolation guards.
- `evaluateTerrestrialStatisticalClutterLoss` — P.2108-1 urban/suburban terminal-clutter statistics
  for low terminals, including the 2 km maximum-loss rule and a clutter double-counting guard.

Property names carry their units (`Meters`, `Hz`, `Db`, `Dbm`, `Dbi`, `Degrees`, `Agl`, and
`Amsl`) to prevent implicit unit conversion. All functions are deterministic and do not mutate
their inputs.

## Current model boundaries

- Geodesy uses a spherical model, not an ellipsoidal WGS 84 inverse solution. With the default IUGG
  mean Earth radius, spherical distance differs from a WGS 84 ellipsoidal geodesic by up to
  approximately 0.56% (approximately 0.3% typical). A caller-supplied radius has no such bound.
- FSPL does not include atmospheric gases, rain, multipath, diffraction, clutter, or polarization
  mismatch. Add the separately calculated loss terms deliberately; they are not silently folded into
  FSPL. The structured `FSPL_NON_POSITIVE_LOSS` warning marks distances at or below `wavelength /
  (4π)` where ideal FSPL is non-positive; that threshold is not a far-field boundary, and absence of
  the warning does not establish model applicability.
- Terrain analysis evaluates only supplied samples. It cannot find an obstruction between samples
  and does not calculate diffraction loss. Endpoint ground is excluded because antennas stand on it,
  but a supplied endpoint obstruction that extends above its antenna participates in verdicts and
  emits `ENDPOINT_OBSTRUCTION_INFLUENCES_VERDICT`.
- The effective-Earth model uses the standard parabolic bulge approximation and defaults to a
  `4/3` k-factor.
- Fresnel clearance policy ratios are accepted from 0 through 3 (0% through 300%), inclusive, so
  planning margins greater than one zone radius can be represented. Fresnel zone numbers must be
  positive integers.
- P.676 terrestrial path loss assumes one uniform atmospheric state along a near-ground path. It is
  not the Annex 1 vertically layered slant-path integration. Callers must supply dry-air pressure
  (`p`, not total barometric pressure), temperature, and exactly one of water-vapour density or
  partial pressure. No standard atmosphere is inserted implicitly.
- P.838 evaluates specific attenuation only. Rain rate is caller-supplied and is never inferred from
  location.
- The P.530 path method requires caller-supplied `R0.01` with a one-minute integration time and an
  explicit `liquid-rain-only` phase assertion. It does not download or synthesize P.837 climate data,
  estimate P.839 rain height, or approximate the P.530 wet-snow/melting-layer procedure. The method
  returns `unsupported` above 175 GHz or 60 km. It records the equation (32) guards (6 GHz minimum,
  30 km maximum, and 3 mm/h minimum) separately from the original inputs.
- P.530 multipath support is intentionally limited to the deep-fading, non-selective,
  average-worst-month branch. The caller must supply documented `K`, `dN75`, tree-excluding mean
  terrain, fade margin, and the `k = 1.33` grazing-clearance applicability fact; no integral-map
  lookup or interpolation is inferred. Shallow/all-percentage fading, selective fading, diversity,
  P.841 annual conversion, rain/wet-snow combination, XPD, interference, and total or contractual
  service availability remain unimplemented. Reported availability is only the complementary
  average-worst-month time fraction for this one impairment.
- Diffraction support is the P.530 average-terrain screening approximation only. Values from 6 dB
  through 15 dB are explicitly marked as the Recommendation's design extrapolation; values below
  6 dB and P.526 knife-edge, smooth-Earth, spherical-Earth, or irregular-terrain methods are not
  calculated. The caller must state that known surface clutter is represented in the obstruction
  clearance.
- P.2108 clutter support is a statistical location model for urban/suburban paths from 0.5 GHz to
  67 GHz with terminal heights well below clutter. It does not infer buildings or vegetation from
  imagery, does not represent surveyed obstruction geometry, and must not be added when another
  propagation model already accounts for clutter.
- Link budgets are scalar. Modulation tables, regulatory EIRP, adaptive modulation, and capacity
  calculations belong in later model layers.

These boundaries are recorded in result assumptions and are intentional: later propagation models
can consume the same validated domain types without silently changing these reference calculations.

## Standards and validation evidence

Every advanced result records the exact recommendation revision, normalized numerical inputs,
calculation version, assumptions, and deduplicated caller provenance:

- [ITU-R P.676-13 (08/2022)](https://www.itu.int/rec/R-REC-P.676-13-202208-I/en)
- [ITU-R P.838-3 (03/2005)](https://www.itu.int/rec/R-REC-P.838-3-200503-I/en)
- [ITU-R P.530-19 (09/2025)](https://www.itu.int/rec/R-REC-P.530-19-202509-I/en)
- [ITU-R P.526-16 (11/2025)](https://www.itu.int/rec/R-REC-P.526-16-202511-I/en)
- [ITU-R P.2108-1 (09/2021)](https://www.itu.int/rec/R-REC-P.2108-1-202109-I/en)
- [NTIA Irregular Terrain Model v1.3](https://github.com/NTIA/itm)

P.676 and P.838 tests use numerical cases from ITU Study Group 3 validation workbook
`CG-3M3J-13-ValEx-Rev8.3.0.xlsx`. The P.530 rain-only equation chain was also cross-checked against
the ITU supplemental P.530-18 M-script; the implementation follows the newer P.530-19 equation
guards. ITU labels validation examples and supplemental software as provided without warranty, so
passing these vectors establishes implementation agreement, not real-world link accuracy.

Multipath, diffraction, and clutter tests independently exercise their published equation chains,
applicability boundaries, missing/unsupported states, and warning metadata. The P.2108 inverse
complementary-normal helper is translated from the official NTIA ITM implementation of Abramowitz
and Stegun formula 26.2.23; the result records that implementation source and its documented maximum
absolute approximation error.
