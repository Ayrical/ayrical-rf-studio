# Audited PMP evaluation — explicit downlink model 1.0.0

Ayrical RF Studio can retain a point-to-multipoint (PMP) sector evaluation as its own project
record. It does not create a placeholder two-ended RF link. Agents supply exact
sector, subscriber, association, interference and capacity snapshots, then receive
replayable per-subscriber results and an aggregate that reconciles with them.

This is an explicit-input reference model. A completed calculation is not a field
acceptance, vendor parity, regulatory approval, or a guarantee of service. Review
its sources and warnings before using the capacity estimate.

## Drive it from CLI or MCP

Discover the full bounded contract before constructing input:

```sh
rf-studio rf pmp evaluate --help --json
rf-studio rf pmp list --project /work/network.rfstudio --json
rf-studio rf pmp get evaluation-1 --project /work/network.rfstudio --json
```

The evaluation payload is `{ "evaluation_id": "evaluation-1", "scenario_ref":
"baseline", "inputs": { ... } }`. `inputs` contains `sector`, `subscribers`,
`associations`, `interference` and `capacity`; their exact shapes appear in help.
A complete synthetic example is
[`pmp-reference-v1.json`](../packages/rf-project/test/fixtures/pmp-reference-v1.json).
Its sites `ap`, `cpe-1`, `cpe-2` must already exist in the selected scenario at the
same coordinates. Replace the synthetic assumptions with sourced project inputs.

```sh
rf-studio rf pmp evaluate --project /work/network.rfstudio --input evaluation.json \
  --actor-id agent-rf --actor-type agent --reason "Review sector demand and airtime" \
  --idempotency-key sector-evaluation-1 --expected-revision 12 --json
```

MCP exposes `evaluate_pmp_sector`, `list_pmp_evaluations` and `get_pmp_evaluation`.
The mutation takes the same payload plus `expected_revision`, `idempotency_key`
and `reason`. The write returns an audited transaction and reversal arguments;
read the evaluation by ID for its complete evidence. No filesystem paths are
accepted as input sources or opened by this model. Source identifiers are citations,
not downloads. Ordinary RF/history feature, read-only, project and scenario controls
apply. Invalid or unsupported snapshots are rejected before a run is recorded.

`list` provides current/stale state and aggregate throughput. `get` includes exact
input/output checksums, source revisions, warnings, subscriber allocations and SLA
checks. Review the source of every MCS row and path/interference value, association
states, aggregate demand, delivered throughput, unused airtime, and unmet SLAs.
In the web client, search **PMP results** in the command palette. The panel shows the active scenario’s latest saved evaluation
per sector, subscriber goodput and airtime, sources and gaps. Stale numerical
results are withheld until a new evaluation is saved. A PMP sector editor is not
implemented.

## Exactly what is calculated

- Geometry uses the existing spherical geodesic and true north. Terminal heights
  determine a spherical chord distance and local elevation angles. Paths must be
  1 m–100 km in surface distance with defined bearings. There is no refracted ray,
  terrain-clearance or multipath calculation here.
- Both antenna cuts must be explicitly supplied, including for an omnidirectional
  approximation. Existing catalog interpolation wraps angles and interpolates
  relative gain linearly in dB. Gain is peak gain plus azimuth-cut plus
  elevation-cut relative gain. Positive mechanical and electrical tilts point
  downward and add in this declared approximation. It is not a measured 3-D
  radiation pattern or a full mechanical rotation of an antenna array.
- Basic path loss is supplied with model/source/revision and optional terrain and
  clutter references. The engine does not silently substitute free space. Desired
  receiver-input power is transmit power minus transmit feeder loss, plus AP gain,
  minus supplied basic path loss, plus CPE gain, minus receive feeder loss and
  explicit polarization mismatch loss. Rejected and candidate subscribers retain
  diagnostic geometry/budget results but receive no scheduled capacity.
- `receiverInputNoiseTemperatureK` is external source noise **at the receiver
  input after feeder attenuation and thermal emission**, before receiver-added
  noise. It is not antenna temperature upstream of a lossy cable. Supply the
  measured or independently calculated temperature and retain its basis in the
  radio/capacity sources. For example, 30 K antenna noise through a 10 dB feeder at
  290 K gives `30/10 + 290*(1-1/10) = 264 K` at the receiver input.
- Receiver-added noise uses `Te = 290*(10^(NF/10)-1)` K. Integrated noise is
  `k*(Tinput+Te)*B`; k is the exact SI Boltzmann constant, B is channel bandwidth in
  Hz. These definitions follow [NIST SI](https://www.nist.gov/pml/special-publication-330/sp-330-section-2)
  and [Keysight noise-temperature guidance](https://go.keysight.com/us/en/assets/7018-02539/application-notes/5990-5800.pdf).
- Each interferer supplies a mean power at every subscriber's receiver input, with
  its emitter and coupling source revisions. Those powers must already account
  for transmit masks, receive filters, channel overlap, timing/load,
  propagation, patterns, polarization and receive feeder loss. Missing powers are
  rejected; an empty emitter set is an explicit no-interferer scenario. Powers are
  converted to mW and summed. Mean-power SINR is desired power divided by noise
  plus interference. Receiver compression, impulsive/percentile interference,
  adjacent-channel integration and synchronization effects are not solved.
- The highest-rate supplied mode meeting mean SINR is selected (ID breaks equal
  rate ties). No qualifying mode means zero rate/capacity. Modulation, coding,
  spatial streams and PHY rate come from the retained source row. A supplied MIMO
  row is an explicit aggregate-SINR assumption; rank/per-stream channels are not
  inferred. No proprietary rates are generated.
- Usable full-time rate is PHY rate times payload efficiency times retransmission
  efficiency. These caller-supplied factors account for declared protocol overhead
  and retransmission costs; they are not inferred from signal strength.
- The deterministic `demand-capped-weighted-airtime-v1` scheduler shares the full
  frame's downlink-duty budget in proportion to each associated subscriber's
  positive airtime weight. Subscribers reaching their demand cap release unused
  time for the remaining subscribers. A shared upstream bottleneck scales all
  allocated airtime equally. Per-subscriber contribution is usable rate times
  allocated full-frame airtime; summing these yields sector throughput. Summed
  airtime cannot exceed downlink duty. This is an explicit reference scheduler,
  not a claim about a vendor's TDD scheduler, QoS implementation or uplink.

Input limits are 4 MiB per complete snapshot, 256 subscribers with exactly one
association each, 128 emitters, 1,442 points per antenna and 128 sourced MCS rows.
The exact subscriber/association set is sealed independently as a SHA-256 digest.

## History, alternatives and compatibility

Each new run needs a new evaluation ID. IDs remain reserved in retained history
even after undo; an undo of that undo can restore the identical evidence. Inputs,
outputs and provenance are immutable. Topology or bound equipment changes mark
current results stale. Stale evidence is retained without silently recalculating.
Current records require their referenced sites/devices/equipment to remain in the
project. Undo/remove the current evaluation before deleting referenced topology;
ordinary dependency and out-of-order undo checks still apply.

A scenario clone remaps project terminal IDs and local sector/subscriber/association
IDs, reseals the input/output/subscriber-set digests, and records source checksums.
It preserves the numeric result rather than presenting a new RF calculation.
Restoring a historical scenario against changed shared equipment marks the copied
result stale. PMP scenario merges currently fail closed with a review message;
keep the alternative and create a new destination evaluation from reviewed inputs.

Portable format is now **7**, with an optional `pmpEvaluations` collection in
project schema 3. New projects initialize the collection. Importing format 5/6
changes only the format header: historical snapshots, RF records, transactions,
named revisions and checksums remain unchanged. Absence of the collection in old
snapshots is interpreted as empty without mutating the snapshot. Formats 1–4 keep
the existing migration path. Older readers reject format 7 explicitly. Complete
portable exports retain the new records; interchange exports remain limited by
their existing external format contracts.

## Independent reference and comparison rules

The committed synthetic fixture has 20 dBm transmit power, 15/10 dBi gains and
100 dB supplied path loss: desired power is -55 dBm. Two -90 dBm interferers sum
to 2e-9 mW. At 290 K, NF=0 and 20 MHz, noise is 8.0077642e-11 mW and mean SINR is
31.819204540454876 dB. With a supplied 100 Mbps PHY row, 80% payload efficiency,
75% downlink duty and demands of 10/100 Mbps, airtimes are .125/.625 and delivered
contributions are 10/50 Mbps. These are synthetic arithmetic references, not vendor
benchmark measurements. The independent Python Decimal derivation is
[`derive-pmp-reference.py`](../packages/rf-project/test/fixtures/derive-pmp-reference.py).

Compare evaluations only when their inputs match, including emitter sets, noise, timing, antenna patterns, path assumptions, demand and scheduling.
