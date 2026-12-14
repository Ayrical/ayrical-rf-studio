# Single-hop propagation outage

`rf-studio rf calculate propagation` and MCP `calculate_propagation_outage` persist a
BER-threshold propagation calculation against a durable RF design. They do **not**
predict contractual service availability. `serviceAvailability` is always null.
Every term, input, recommendation revision and time conversion is retained in the
calculation output; source evidence is also retained in durable inputs.

## Supported calculation

The shared `@ayrical-rf/rf-core` implementation uses
[P.530-19 (September 2025)](https://www.itu.int/rec/R-REC-P.530-19-202509-I/en)
and [P.841-5 (September 2016)](https://www.itu.int/rec/R-REC-P.841-5-201609-I/en):

| Stage | Supported equations and supplied facts |
| --- | --- |
| Non-selective fading | P.530 §§2.3.1–2.3.2, equations 5–18: existing terrain/altitude/LogK/dN75 chain, now deep **and shallow** distributions. Shallow branch requires occurrence factor below 2000%; occurrence factor is not a probability. Existing short-path rule remains. |
| Selective fading | §5.1, equations 116–118 and activity equation 102. Actual F.1093 minimum/nonminimum-phase signatures or measured normalized Kn and baud period; no modulation-name-to-Kn guess. GHz/ns units are explicit. Reference delay uses its absolute value. |
| Clear-air XPD | §4.1, equations 101–107: minimum guaranteed antenna XPD, BER-specific measured C/I, laboratory XPIC improvement and transmit antenna configuration. |
| Rain | Existing P.838-3 specific attenuation and P.530 §2.4.1 path attenuation. Invert equations 34–36 only over annual 0.001–1%. Outside the curve, retain a probability interval, not an extrapolated point. |
| Rain XPD | §4.2, equations 108–115: explicit U0, small elevation-angle applicability, H/V cochannel polarization, C/I and XPIC. Separate circular-polarization CPA as advised by §4.2.1. Exact output only for -3 ≤ n ≤ 0. |
| Vertical receive diversity | §§6.2.4–6.2.5.1, equations 155–162: overland, deep fading, maximum-power combiner, 43–240 km, 2–11 GHz, 3–23 m separation; gain difference includes feeder losses. In the complete chain the rain model further limits distance to 60 km. |
| Time conversion | P.841 Annex 1 equations 1–4: complete piecewise conversion and inverse, global planning Q1=2.85, beta=0.13. Includes low-percentage Q=12, plateau and high-percentage branches. No rounded 0.30·pw^1.15 substitution outside its range and no rainfall-rate regional parameter substitution. |

P.530-19 §7, printed page 59, equation 177 specifies clear-air outage as
Pns + Ps + PXP without diversity, or Pd + PXP/I with diversity. The next paragraph
specifies the larger of rain fade and rain XPD outage. These are BER exceedances,
not G.826 event-duration availability states.

P.530-19 §2.4, printed page 15, states that rain and multipath exceedance percentages
for a given fade depth “can be added.” The output explicitly labels the sum, after
conversion of the combined clear-air probability to annual statistics, as an
**annual propagation planning estimate**. It also reports the mathematical
union (either-cause) bounds, max(component probabilities) through min(1, their sum), because
this sum does not establish measured event dependence. Interval endpoints
remain intervals when rain/XPD is outside its validated time range. No annual rain
probability is added directly to a worst-month multipath probability.

## Agent workflow

Create or refresh a durable design first. Inspect the installed contract:

```sh
rf-studio rf calculate propagation --help --json
```

Prepare `propagation-request.json` containing `calculation_id`, `design_id`,
`parameters` and `input_provenance`. Supply the revision as the CLI `--expected-revision` flag. `parameters` uses the
same explicit camelCase names as the shared core. A complete executable **synthetic
workflow example**, not inputs suitable for an actual link, is in
`packages/rf-core/test/fixtures/propagation-outage.json`. The built smoke below
creates sites, link and design, submits this fixture with attributed provenance,
then checks the persisted result through both CLI and MCP.

```sh
rf-studio rf calculate propagation --project design.rfstudio.json \
  --input propagation-request.json --actor-id rf-engineer --actor-type agent \
  --reason 'Evaluate reviewed modem and climate evidence at BER 0.001' \
  --idempotency-key propagation-design-v1 --expected-revision 12 --yes --json
```

The matching MCP call is `calculate_propagation_outage` with that request plus
`expected_revision`, `reason` and `idempotency_key`; identity and scope come from the connection.
Writes use the existing revision check, audit, idempotency and reversal contract.
A changed design dependency fingerprint blocks invocation. Contradicting declared design/live-link frequency, design distance or polarization also blocks invocation; the current design schema has no BER, fade-margin or datum-qualified AMSL fields to independently compare, so those require sourced caller evidence. A changed request or
source checksum cannot reuse the original idempotency key.

For an actual design:

- Obtain R0.01, LogK and dN75 using the [official grid adapters](climate-grid-adapters.md), retaining their hashes, coordinates, interpolation and version evidence. P.453 DN50 is **not** dN75 or ITM refractivity.
- Supply a documented static fade margin that already includes gas, geometry-specific diffraction/clutter, feeder and interference losses where applicable. Set `budgetIncludesStaticLosses` only after reviewing that budget.
- Supply the configured modem/equalizer's measured signature or normalized parameters. `referenceBer` applies to the fade margin, signatures, C/I and XPIC values together; explicitly attest `parametersAtReferenceBer`.
- Establish that the path is below the melting layer. Mixed/wet-snow and melting-layer interception need another precipitation model.
- Explicitly choose single polarization or the supported H/V cochannel configuration, and no diversity or the supported vertical-space method. Missing configuration is not interpreted as zero impairment.

Missing evidence is persisted as `blocked`; invalid numeric/model-range inputs
produce `failed`, both without usable output. The pure core additionally preserves
`missing-input` versus `unsupported` applicability outcomes.

## Independent numerical evidence

The official [ITU WP3M validation document (5 July 2012)](https://www.itu.int/en/ITU-R/study-groups/rsg3/rwp3m/Deprecated%20Data%20Products/P.530-14_Validation%20examples%20for%20Rec.%20ITU-R%20P.530.docx)
is an independently published numerical oracle for unchanged stages:

- Tables 1 and 5: three occurrence factors, four shallow/deep fade depths, and three selective-fading examples.
- Tables 3 and 4: clear-air XPD and in-range rain XPD; the archived out-of-range rain-XPD example is deliberately bounded instead of adopted as an exact probability.
- Table 7: unchanged digital-diversity combination using its published correlation, activity and improvement inputs, allowing for their printed precision.
- Table 8 row 3: the composed clear-air total, using a synthetic current-edition K chosen to reproduce the published occurrence-factor input. This validates the integrated non-selective/selective/XPD sum without claiming that K is a real location lookup.

The old location/terrain-to-p0 mapping is **not** used as a current-edition oracle.
P.530-14 equations for space improvement/correlation differ from current 155–156.
Its rain C0 used log10((f/10)^0.8), while current equation 36 and the official
[P.530-18 MATLAB reference software](https://www.itu.int/en/ITU-R/study-groups/rsg3/rwp3m/Software%20Products/P_530_18_Annex_1.zip)
use (log10(f/10))^0.8. The archived table 2/6 values therefore cannot validate these
current stages. `scripts/validation/p530-current-reference.py` independently
computes 50-digit Decimal references for the current rain and space equations,
without importing application code. Its checked fixture is a supplemental equation
check, **not independently published ITU output** and not a substitute for the
published stage vectors. No end-to-end current-edition field campaign validation
is claimed.

```sh
python3 scripts/validation/p530-current-reference.py
pnpm --filter @ayrical-rf/rf-core test
pnpm --filter @ayrical-rf/mcp-server test
pnpm --filter @ayrical-rf/cli build
pnpm --filter @ayrical-rf/mcp-server build
node scripts/smoke-propagation-outage.mjs
```

## Remaining scope

This chain requires sourced static geometry-specific diffraction
and site-specific clutter in its fade margin; it does not create those inputs from
an average-terrain screening result. Frequency/angle/route diversity, other
combiners, wet-snow/melting-layer paths, regional P.841 parameters, multihop dependence,
traffic/hardware/power failure and event-duration service availability remain
outside this implementation. Real modem signatures/XPIC/antenna specifications,
verified path facts and field acceptance evidence must be supplied by the engineer;
none can be safely inferred from a product name or a terrain pixel. Current public
RF evidence is not a full certification of autonomous RF engineering output.
