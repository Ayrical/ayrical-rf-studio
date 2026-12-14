import { interpolatePreparedPattern, prepareAntennaPattern } from "@ayrical-rf/catalog-core";
import {
  assertPmpEvaluationInput,
  type PmpEvaluationInput,
  type PmpEvaluationOutput,
  type PmpSubscriberResult,
  type PmpTerminalSnapshot,
  pmpSubscriberSetDigest,
} from "@ayrical-rf/project-core";
import { calculateGeodesic, MEAN_EARTH_RADIUS_METERS } from "@ayrical-rf/rf-core";

const degrees = (radians: number) => (radians * 180) / Math.PI;
const wrap = (angle: number) => ((((angle + 180) % 360) + 360) % 360) - 180;
const mw = (dbm: number) => 10 ** (dbm / 10);

function gain(terminal: PmpTerminalSnapshot, bearing: number, elevation: number) {
  const pattern = prepareAntennaPattern(terminal.antenna.patternPoints);
  const azimuth = wrap(bearing - terminal.azimuthDeg);
  const vertical = elevation + terminal.mechanicalTiltDeg + terminal.electricalTiltDeg;
  const horizontalGain = pattern && interpolatePreparedPattern(pattern, "azimuth", azimuth);
  const verticalGain = pattern && interpolatePreparedPattern(pattern, "elevation", vertical);
  if (horizontalGain === null || verticalGain === null)
    throw new Error("Both explicit pattern cuts are required");
  return {
    azimuth,
    vertical,
    gainDbi: terminal.antenna.peakGainDbi + horizontalGain + verticalGain,
  };
}

/** Deterministic explicit-input reference model, not a vendor scheduler or propagation solver. */
export function evaluatePmp(input: PmpEvaluationInput): PmpEvaluationOutput {
  assertPmpEvaluationInput(input);
  const { sector, capacity } = input;
  const ap = sector.ap;
  const modes = [...capacity.modes].sort(
    (a, b) => b.phyRateMbps - a.phyRateMbps || a.id.localeCompare(b.id),
  );
  const subscribers = [...input.subscribers].sort((a, b) => a.id.localeCompare(b.id));
  const results: PmpSubscriberResult[] = subscribers.map((subscriber) => {
    const association = input.associations.find((a) => a.subscriberId === subscriber.id);
    if (!association) throw new Error("Subscriber association is missing");
    const cpe = subscriber.terminal;
    const geometry = calculateGeodesic({
      from: { latitudeDegrees: ap.latitude, longitudeDegrees: ap.longitude },
      to: { latitudeDegrees: cpe.latitude, longitudeDegrees: cpe.longitude },
    }).value;
    if (
      geometry.initialBearingDegrees === null ||
      geometry.finalBearingDegrees === null ||
      geometry.distanceMeters < 1 ||
      geometry.distanceMeters > 100000
    )
      throw new Error("PMP v1 requires a defined bearing and a 1 m–100 km spherical path");
    const apRadius = MEAN_EARTH_RADIUS_METERS + ap.groundElevationM + ap.heightAglM;
    const cpeRadius = MEAN_EARTH_RADIUS_METERS + cpe.groundElevationM + cpe.heightAglM;
    const theta = geometry.centralAngleRadians;
    const apElevation = degrees(
      Math.atan2(cpeRadius * Math.cos(theta) - apRadius, cpeRadius * Math.sin(theta)),
    );
    const cpeElevation = degrees(
      Math.atan2(apRadius * Math.cos(theta) - cpeRadius, apRadius * Math.sin(theta)),
    );
    const cpeBearing = (geometry.finalBearingDegrees + 180) % 360;
    const apGain = gain(ap, geometry.initialBearingDegrees, apElevation);
    const cpeGain = gain(cpe, cpeBearing, cpeElevation);
    const rsl =
      sector.txPowerDbm -
      sector.txFeederLossDb +
      apGain.gainDbi -
      association.path.basicLossDb +
      cpeGain.gainDbi -
      subscriber.rxFeederLossDb -
      association.polarizationMismatchDb;
    // Noise figure is defined at T0 = 290 K; supplied external noise temperature is at the receiver input after feeder loss/emission.
    const systemTemperatureK =
      subscriber.receiverInputNoiseTemperatureK + 290 * (10 ** (subscriber.noiseFigureDb / 10) - 1);
    const noiseMw = 1.380649e-23 * systemTemperatureK * sector.channelWidthMHz * 1e6 * 1000;
    const interferenceMw = [...input.interference.emitters]
      .sort((a, b) => a.id.localeCompare(b.id))
      .reduce((sum, emitter) => {
        const power = emitter.receivedPowerDbmBySubscriber.find(
          (p) => p.subscriberId === subscriber.id,
        );
        if (!power) throw new Error("Each emitter must explicitly supply every receiver power");
        return sum + mw(power.powerDbm);
      }, 0);
    const sinrDb = rsl - 10 * Math.log10(noiseMw + interferenceMw);
    const mode = modes.find((m) => sinrDb >= m.minimumSinrDb);
    const warnings = [];
    if (mode && mode.spatialStreams > 1)
      warnings.push(
        "MIMO rate uses the explicitly supplied aggregate-SINR mode table; stream rank and per-stream channel quality are not solved.",
      );
    if (!mode)
      warnings.push("No supplied equipment mode meets this mean SINR; usable rate is zero.");
    if (association.path.terrainProfile === null || association.path.clutter === null)
      warnings.push(
        "Terrain or clutter provenance is absent; supplied path loss has not been independently validated.",
      );
    return {
      subscriberId: subscriber.id,
      state: association.state,
      distanceM: Math.hypot(
        cpeRadius - apRadius,
        2 * Math.sqrt(apRadius * cpeRadius) * Math.sin(theta / 2),
      ),
      apBearingTrueDeg: geometry.initialBearingDegrees,
      cpeBearingTrueDeg: cpeBearing,
      apOffBoresightDeg: apGain.azimuth,
      cpeOffBoresightDeg: cpeGain.azimuth,
      apElevationOffsetDeg: apGain.vertical,
      cpeElevationOffsetDeg: cpeGain.vertical,
      apGainDbi: apGain.gainDbi,
      cpeGainDbi: cpeGain.gainDbi,
      basicLossDb: association.path.basicLossDb,
      desiredRslDbm: rsl,
      noiseDbm: 10 * Math.log10(noiseMw),
      interferenceMw,
      sinrDb,
      modeId: mode?.id ?? null,
      phyRateMbps: mode?.phyRateMbps ?? 0,
      usableRateMbps:
        (mode?.phyRateMbps ?? 0) * capacity.payloadEfficiency * capacity.retransmissionEfficiency,
      airtimeFraction: 0,
      capacityContributionMbps: 0,
      slaMet: false,
      warnings,
    };
  });
  let remaining = sector.downlinkDutyFraction;
  let active = results.filter(
    (r) =>
      r.state === "associated" &&
      r.usableRateMbps > 0 &&
      (subscribers.find((s) => s.id === r.subscriberId)?.demandMbps ?? 0) > 0,
  );
  const inputs = new Map(subscribers.map((s) => [s.id, s]));
  while (active.length > 0 && remaining > 0) {
    const totalWeight = active.reduce(
      (n, r) => n + (inputs.get(r.subscriberId)?.airtimeWeight ?? 0),
      0,
    );
    const capped = active.filter((r) => {
      const sub = inputs.get(r.subscriberId)!;
      return sub.demandMbps / r.usableRateMbps <= (remaining * sub.airtimeWeight) / totalWeight;
    });
    if (capped.length === 0) {
      for (const r of active)
        r.airtimeFraction = (remaining * inputs.get(r.subscriberId)!.airtimeWeight) / totalWeight;
      break;
    }
    for (const r of capped) {
      r.airtimeFraction = inputs.get(r.subscriberId)!.demandMbps / r.usableRateMbps;
      remaining = Math.max(0, remaining - r.airtimeFraction);
    }
    const cappedIds = new Set(capped.map((r) => r.subscriberId));
    active = active.filter((r) => !cappedIds.has(r.subscriberId));
  }
  const unconstrainedThroughput = results.reduce(
    (n, r) => n + r.airtimeFraction * r.usableRateMbps,
    0,
  );
  // A shared upstream cap scales all allocated airtime equally, preserving relative allocation.
  const upstreamScale =
    unconstrainedThroughput > capacity.upstreamLimitMbps
      ? capacity.upstreamLimitMbps / unconstrainedThroughput
      : 1;
  for (const result of results) {
    result.airtimeFraction *= upstreamScale;
    result.capacityContributionMbps = result.airtimeFraction * result.usableRateMbps;
    result.slaMet =
      result.state === "associated" &&
      result.capacityContributionMbps + 1e-9 >= inputs.get(result.subscriberId)!.slaMinimumMbps;
  }
  const totalAirtime = results.reduce((n, r) => n + r.airtimeFraction, 0);
  const warnings = [
    "Explicit downlink mean-power model: supplied propagation and MCS inputs; no proprietary scheduler, uplink, availability or interference percentiles are inferred.",
    "Antenna gains use circular linear interpolation and summed azimuth/elevation cuts with additive tilt; this separable approximation is not a measured 3-D pattern.",
    "Geometry uses spherical Earth and terminal heights without atmospheric ray bending; RF path clearance is not assessed.",
  ];
  if (sector.eirpLimitDbm === null) warnings.push("Regulatory compliance has not been assessed.");
  else if (sector.txPowerDbm - sector.txFeederLossDb + ap.antenna.peakGainDbi > sector.eirpLimitDbm)
    warnings.push(
      "Peak EIRP exceeds the supplied regulatory limit; this is not an approved design.",
    );
  return {
    subscriberSetDigest: pmpSubscriberSetDigest(input),
    subscribers: results,
    aggregate: {
      associatedCount: results.filter((r) => r.state === "associated").length,
      demandMbps: results
        .filter((r) => r.state === "associated")
        .reduce((n, r) => n + inputs.get(r.subscriberId)!.demandMbps, 0),
      throughputMbps: results.reduce((n, r) => n + r.capacityContributionMbps, 0),
      airtimeFraction: totalAirtime,
      unusedDownlinkAirtimeFraction: Math.max(0, sector.downlinkDutyFraction - totalAirtime),
    },
    warnings,
  };
}
