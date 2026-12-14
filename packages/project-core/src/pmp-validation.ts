import type { PmpEvaluationInput, PmpEvaluationRecord } from "./pmp.js";
import { pmpSubscriberSetDigest } from "./pmp-integrity.js";
import { sha256Checksum } from "./rf-integrity.js";

// Deliberately local to the bounded v1 PMP format; no permissive JSON payload escape hatch.
type ObjectValue = Record<string, unknown>;
function object(
  value: unknown,
  fields: string[],
  path: string,
  optional: string[] = [],
): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${path}: must be an object`);
  const result = value as ObjectValue;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(result)))
    throw new Error(`${path}: must be a plain object`);
  for (const key of Object.keys(result))
    if (!fields.includes(key) && !optional.includes(key))
      throw new Error(`${path}.${key}: unsupported field`);
  for (const key of fields)
    if (!Object.hasOwn(result, key)) throw new Error(`${path}.${key}: required`);
  return result;
}
function text(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 2048)
    throw new Error(`${path}: requires 1–2048 characters`);
}
function number(value: unknown, min: number, max: number, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw new Error(`${path}: must be finite in [${min}, ${max}]`);
}
function literal(value: unknown, values: readonly unknown[], path: string): void {
  if (!values.includes(value)) throw new Error(`${path}: unsupported value`);
}
function array(value: unknown, max: number, path: string, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error(`${path}: requires ${min}–${max} entries`);
  return value;
}
function source(value: unknown, path: string): void {
  const v = object(value, ["id", "revision", "source"], path);
  for (const k of ["id", "revision", "source"]) text(v[k], `${path}.${k}`);
}
function terminal(value: unknown, path: string): void {
  const v = object(
    value,
    [
      "siteId",
      "latitude",
      "longitude",
      "groundElevationM",
      "heightAglM",
      "radio",
      "antenna",
      "boresightConvention",
      "azimuthDeg",
      "mechanicalTiltDeg",
      "electricalTiltDeg",
    ],
    path,
    ["deviceId", "antennaEquipmentId"],
  );
  text(v.siteId, `${path}.siteId`);
  for (const k of ["deviceId", "antennaEquipmentId"])
    if (v[k] !== undefined) text(v[k], `${path}.${k}`);
  for (const [key, min, max] of [
    ["latitude", -90, 90],
    ["longitude", -180, 180],
    ["groundElevationM", -500, 9000],
    ["heightAglM", 0, 1000],
    ["azimuthDeg", 0, 360],
    ["mechanicalTiltDeg", -90, 90],
    ["electricalTiltDeg", -90, 90],
  ] as const)
    number(v[key], min, max, `${path}.${key}`);
  literal(v.boresightConvention, ["true"], `${path}.boresightConvention`);
  source(v.radio, `${path}.radio`);
  const a = object(
    v.antenna,
    ["id", "revision", "source", "peakGainDbi", "patternModel", "patternPoints", "polarization"],
    `${path}.antenna`,
  );
  for (const k of ["id", "revision", "source"]) text(a[k], `${path}.antenna.${k}`);
  number(a.peakGainDbi, -30, 70, `${path}.antenna.peakGainDbi`);
  literal(a.patternModel, ["separable-cuts-v1"], `${path}.antenna.patternModel`);
  literal(a.polarization, ["horizontal", "vertical", "dual"], `${path}.antenna.polarization`);
  const seen = new Set<string>();
  const cuts = new Set<string>();
  for (const point of array(a.patternPoints, 1442, `${path}.antenna.patternPoints`, 2)) {
    const p = object(
      point,
      ["cut", "angleDegrees", "relativeGainDb"],
      `${path}.antenna.patternPoints`,
    );
    literal(p.cut, ["azimuth", "elevation"], `${path}.pattern.cut`);
    number(p.angleDegrees, 0, 359.999999, `${path}.pattern.angleDegrees`);
    number(p.relativeGainDb, -120, 0, `${path}.pattern.relativeGainDb`);
    const key = `${p.cut}:${p.angleDegrees}`;
    if (seen.has(key)) throw new Error(`${path}: duplicate normalized pattern angle`);
    seen.add(key);
    cuts.add(String(p.cut));
  }
  if (cuts.size !== 2)
    throw new Error(
      `${path}: both measured/supplied antenna cuts are required; absence is not omnidirectional`,
    );
}

export function assertPmpEvaluationInput(value: unknown): asserts value is PmpEvaluationInput {
  const v = object(
    value,
    ["sector", "subscribers", "associations", "interference", "capacity"],
    "pmp",
  );
  const s = object(
    v.sector,
    [
      "id",
      "version",
      "ap",
      "frequencyMHz",
      "channelWidthMHz",
      "txPowerDbm",
      "txFeederLossDb",
      "duplex",
      "downlinkDutyFraction",
      "synchronization",
      "atpc",
      "eirpLimitDbm",
      "regulatorySource",
    ],
    "sector",
  );
  text(s.id, "sector.id");
  literal(s.version, [1], "sector.version");
  terminal(s.ap, "sector.ap");
  for (const [key, min, max] of [
    ["frequencyMHz", 30, 100000],
    ["channelWidthMHz", 0.001, 2000],
    ["txPowerDbm", -100, 80],
    ["txFeederLossDb", 0, 100],
    ["downlinkDutyFraction", 0.000001, 1],
  ] as const)
    number(s[key], min, max, `sector.${key}`);
  literal(s.duplex, ["tdd"], "sector.duplex");
  literal(s.atpc, ["disabled"], "sector.atpc");
  text(s.synchronization, "sector.synchronization");
  if (s.eirpLimitDbm !== null) number(s.eirpLimitDbm, -100, 150, "sector.eirpLimitDbm");
  if (s.regulatorySource !== null) source(s.regulatorySource, "sector.regulatorySource");
  if ((s.eirpLimitDbm === null) !== (s.regulatorySource === null))
    throw new Error("sector: EIRP limit and its regulatory source must be supplied together");
  const subscribers = new Set<string>();
  for (const item of array(v.subscribers, 256, "subscribers", 1)) {
    const p = object(
      item,
      [
        "id",
        "version",
        "terminal",
        "rxFeederLossDb",
        "receiverInputNoiseTemperatureK",
        "noiseFigureDb",
        "demandMbps",
        "slaMinimumMbps",
        "airtimeWeight",
      ],
      "subscriber",
    );
    text(p.id, "subscriber.id");
    if (subscribers.has(p.id)) throw new Error("subscriber.id: duplicate");
    subscribers.add(p.id);
    literal(p.version, [1], "subscriber.version");
    terminal(p.terminal, "subscriber.terminal");
    for (const [key, min, max] of [
      ["rxFeederLossDb", 0, 100],
      ["receiverInputNoiseTemperatureK", 1, 10000],
      ["noiseFigureDb", 0, 60],
      ["demandMbps", 0, 1000000],
      ["slaMinimumMbps", 0, 1000000],
      ["airtimeWeight", 0.000001, 1000000],
    ] as const)
      number(p[key], min, max, `subscriber.${key}`);
  }
  const associated = new Set<string>();
  for (const item of array(v.associations, 256, "associations", 1)) {
    const a = object(
      item,
      ["version", "sectorId", "subscriberId", "state", "path", "polarizationMismatchDb"],
      "association",
    );
    literal(a.version, [1], "association.version");
    literal(a.sectorId, [s.id], "association.sectorId");
    text(a.subscriberId, "association.subscriberId");
    if (!subscribers.has(a.subscriberId) || associated.has(a.subscriberId))
      throw new Error("association: each subscriber must occur exactly once in this sector");
    associated.add(a.subscriberId);
    literal(a.state, ["candidate", "associated", "rejected"], "association.state");
    number(a.polarizationMismatchDb, 0, 120, "association.polarizationMismatchDb");
    const p = object(
      a.path,
      ["id", "revision", "source", "basicLossDb", "model", "terrainProfile", "clutter"],
      "association.path",
    );
    for (const k of ["id", "revision", "source", "model"]) text(p[k], `association.path.${k}`);
    number(p.basicLossDb, 0, 400, "association.path.basicLossDb");
    for (const k of ["terrainProfile", "clutter"])
      if (p[k] !== null) source(p[k], `association.path.${k}`);
  }
  if (associated.size !== subscribers.size)
    throw new Error("association: subscriber cardinality mismatch");
  const i = object(
    v.interference,
    ["version", "id", "basis", "aggregation", "windowSeconds", "timingAndLoad", "emitters"],
    "interference",
  );
  literal(i.version, [1], "interference.version");
  text(i.id, "interference.id");
  text(i.timingAndLoad, "interference.timingAndLoad");
  literal(i.basis, ["receiver-input-mean-power"], "interference.basis");
  literal(i.aggregation, ["linear-power-sum"], "interference.aggregation");
  number(i.windowSeconds, 0.001, 31557600, "interference.windowSeconds");
  const emitterIds = new Set<string>();
  for (const item of array(i.emitters, 128, "interference.emitters")) {
    const e = object(item, ["id", "source", "coupling", "receivedPowerDbmBySubscriber"], "emitter");
    text(e.id, "emitter.id");
    if (emitterIds.has(e.id)) throw new Error("emitter.id: duplicate");
    emitterIds.add(e.id);
    source(e.source, "emitter.source");
    source(e.coupling, "emitter.coupling");
    const seen = new Set<string>();
    for (const power of array(e.receivedPowerDbmBySubscriber, 256, "emitter.powers", 1)) {
      const p = object(power, ["subscriberId", "powerDbm"], "emitter.power");
      text(p.subscriberId, "emitter.subscriberId");
      number(p.powerDbm, -400, 100, "emitter.powerDbm");
      if (!subscribers.has(p.subscriberId) || seen.has(p.subscriberId))
        throw new Error("emitter: duplicate or unknown subscriber power");
      seen.add(p.subscriberId);
    }
    if (seen.size !== subscribers.size)
      throw new Error(
        "emitter: each receiver needs an explicit power; absence is not zero interference",
      );
  }
  const c = object(
    v.capacity,
    [
      "version",
      "id",
      "direction",
      "basis",
      "statistic",
      "windowSeconds",
      "scheduler",
      "payloadEfficiency",
      "retransmissionEfficiency",
      "upstreamLimitMbps",
      "assumptions",
      "modes",
    ],
    "capacity",
  );
  literal(c.version, [1], "capacity.version");
  text(c.id, "capacity.id");
  literal(c.direction, ["downlink"], "capacity.direction");
  literal(c.basis, ["application-goodput"], "capacity.basis");
  literal(c.statistic, ["mean"], "capacity.statistic");
  literal(c.scheduler, ["demand-capped-weighted-airtime-v1"], "capacity.scheduler");
  number(c.windowSeconds, 0.001, 31557600, "capacity.windowSeconds");
  if (c.windowSeconds !== i.windowSeconds)
    throw new Error("capacity: interference and capacity windows must match");
  for (const k of ["payloadEfficiency", "retransmissionEfficiency"])
    number(c[k], 0.000001, 1, `capacity.${k}`);
  number(c.upstreamLimitMbps, 0, 1000000, "capacity.upstreamLimitMbps");
  source(c.assumptions, "capacity.assumptions");
  const modeIds = new Set<string>();
  for (const item of array(c.modes, 128, "capacity.modes", 1)) {
    const m = object(
      item,
      ["id", "modulation", "coding", "spatialStreams", "minimumSinrDb", "phyRateMbps", "source"],
      "mode",
    );
    for (const k of ["id", "modulation", "coding"]) text(m[k], `mode.${k}`);
    if (modeIds.has(m.id as string)) throw new Error("mode.id: duplicate");
    modeIds.add(m.id as string);
    number(m.spatialStreams, 1, 16, "mode.spatialStreams");
    if (!Number.isInteger(m.spatialStreams))
      throw new Error("mode.spatialStreams: must be integer");
    number(m.minimumSinrDb, -100, 100, "mode.minimumSinrDb");
    number(m.phyRateMbps, 0.000001, 1000000, "mode.phyRateMbps");
    source(m.source, "mode.source");
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > 4 * 1024 * 1024)
    throw new Error("PMP input exceeds the 4 MiB snapshot limit");
}

export function assertPmpEvaluationRecord(value: unknown): asserts value is PmpEvaluationRecord {
  const v = object(
    value,
    [
      "id",
      "recordVersion",
      "scenarioId",
      "model",
      "dependencyFingerprint",
      "inputChecksum",
      "outputChecksum",
      "status",
      "inputs",
      "outputs",
      "provenance",
    ],
    "pmpEvaluation",
  );
  text(v.id, "id");
  text(v.scenarioId, "scenarioId");
  literal(v.recordVersion, [1], "recordVersion");
  literal(v.status, ["complete", "stale"], "status");
  const model = object(v.model, ["id", "version", "implementation"], "model");
  literal(model.id, ["pmp-explicit-downlink"], "model.id");
  literal(model.version, ["1.0.0"], "model.version");
  literal(model.implementation, ["@ayrical-rf/rf-project/pmp@1.0.0"], "model.implementation");
  for (const k of ["dependencyFingerprint", "inputChecksum", "outputChecksum"])
    if (typeof v[k] !== "string" || !/^sha256:[a-f0-9]{64}$/.test(v[k]))
      throw new Error(`${k}: must be SHA-256`);
  assertPmpEvaluationInput(v.inputs);
  if (sha256Checksum(v.inputs) !== v.inputChecksum)
    throw new Error("inputChecksum: does not match inputs");
  if (sha256Checksum(v.outputs) !== v.outputChecksum)
    throw new Error("outputChecksum: does not match outputs");
  const output = object(
    v.outputs,
    ["subscriberSetDigest", "subscribers", "aggregate", "warnings"],
    "outputs",
  );
  if (output.subscriberSetDigest !== pmpSubscriberSetDigest(v.inputs))
    throw new Error("subscriberSetDigest: does not match exact subscriber/association snapshots");
  const results = array(output.subscribers, 256, "outputs.subscribers", 1);
  const ids = new Set<string>();
  let throughput = 0;
  let airtime = 0;
  for (const item of results) {
    const r = object(
      item,
      [
        "subscriberId",
        "state",
        "distanceM",
        "apBearingTrueDeg",
        "cpeBearingTrueDeg",
        "apOffBoresightDeg",
        "cpeOffBoresightDeg",
        "apElevationOffsetDeg",
        "cpeElevationOffsetDeg",
        "apGainDbi",
        "cpeGainDbi",
        "basicLossDb",
        "desiredRslDbm",
        "noiseDbm",
        "interferenceMw",
        "sinrDb",
        "modeId",
        "phyRateMbps",
        "usableRateMbps",
        "airtimeFraction",
        "capacityContributionMbps",
        "slaMet",
        "warnings",
      ],
      "result",
    );
    text(r.subscriberId, "result.subscriberId");
    const sub = v.inputs.subscribers.find((s) => s.id === r.subscriberId);
    const assoc = v.inputs.associations.find((a) => a.subscriberId === r.subscriberId);
    if (!sub || !assoc || ids.has(r.subscriberId) || r.state !== assoc.state)
      throw new Error("result: subscriber identity/state mismatch");
    ids.add(r.subscriberId);
    for (const [k, val] of Object.entries(r))
      if (!["subscriberId", "state", "modeId", "slaMet", "warnings"].includes(k))
        number(val, -10000, 128 * 10 ** 10, `result.${k}`);
    for (const k of [
      "airtimeFraction",
      "capacityContributionMbps",
      "interferenceMw",
      "phyRateMbps",
      "usableRateMbps",
    ])
      number(r[k], 0, 128 * 10 ** 10, `result.${k}`);
    const contribution = r.capacityContributionMbps as number;
    const time = r.airtimeFraction as number;
    if (
      contribution > sub.demandMbps + 1e-8 ||
      Math.abs(contribution - time * (r.usableRateMbps as number)) > 1e-7 ||
      (assoc.state !== "associated" && (contribution !== 0 || time !== 0))
    )
      throw new Error("result: contribution does not reconcile with demand/state/airtime");
    literal(
      r.slaMet,
      [contribution + 1e-9 >= sub.slaMinimumMbps && assoc.state === "associated"],
      "result.slaMet",
    );
    const eligible = [...v.inputs.capacity.modes]
      .filter((m) => m.minimumSinrDb <= (r.sinrDb as number))
      .sort((a, b) => b.phyRateMbps - a.phyRateMbps || a.id.localeCompare(b.id));
    const selected = eligible[0];
    if (r.modeId !== (selected?.id ?? null) || r.phyRateMbps !== (selected?.phyRateMbps ?? 0))
      throw new Error(
        "result.modeId/phyRateMbps: must match the highest-rate supplied mode meeting recorded SINR",
      );
    const usable =
      (selected?.phyRateMbps ?? 0) *
      v.inputs.capacity.payloadEfficiency *
      v.inputs.capacity.retransmissionEfficiency;
    if (Math.abs((r.usableRateMbps as number) - usable) > 1e-8)
      throw new Error(
        "result.usableRateMbps: does not match selected mode and declared efficiencies",
      );
    if (!selected && (time !== 0 || contribution !== 0))
      throw new Error("result: no mode means zero airtime and capacity");
    for (const warning of array(r.warnings, 32, "result.warnings")) text(warning, "warning");
    throughput += contribution;
    airtime += time;
  }
  if (ids.size !== v.inputs.subscribers.length)
    throw new Error("results: subscriber cardinality mismatch");
  const a = object(
    output.aggregate,
    [
      "associatedCount",
      "demandMbps",
      "throughputMbps",
      "airtimeFraction",
      "unusedDownlinkAirtimeFraction",
    ],
    "aggregate",
  );
  const inputs = v.inputs;
  const expected = {
    associatedCount: v.inputs.associations.filter((a) => a.state === "associated").length,
    demandMbps: inputs.subscribers
      .filter((s) =>
        inputs.associations.some((a) => a.subscriberId === s.id && a.state === "associated"),
      )
      .reduce((n, s) => n + s.demandMbps, 0),
    throughputMbps: throughput,
    airtimeFraction: airtime,
    unusedDownlinkAirtimeFraction: v.inputs.sector.downlinkDutyFraction - airtime,
  };
  for (const [key, expectedValue] of Object.entries(expected)) {
    number(a[key], 0, 1e12, `aggregate.${key}`);
    if (Math.abs((a[key] as number) - expectedValue) > 1e-7)
      throw new Error(`aggregate.${key}: does not reconcile`);
  }
  if (
    airtime > v.inputs.sector.downlinkDutyFraction + 1e-9 ||
    throughput > v.inputs.capacity.upstreamLimitMbps + 1e-7
  )
    throw new Error("aggregate: exceeds airtime or upstream budget");
  for (const warning of array(output.warnings, 32, "outputs.warnings")) text(warning, "warning");
  // Ordinary project provenance validation is also applied by the entity boundary.
}
