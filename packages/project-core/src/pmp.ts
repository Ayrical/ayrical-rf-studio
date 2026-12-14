import type { AntennaPatternPoint } from "@ayrical-rf/catalog-core";
import type { Provenance } from "./domain.js";

/** Independently versioned: future engines must not reinterpret these snapshots. */
export const PMP_EVALUATION_VERSION = 1 as const;
export interface PmpSource {
  id: string;
  revision: string;
  /** Resolvable document, measurement or explicit synthetic-fixture identifier. */
  source: string;
}
export interface PmpTerminalSnapshot {
  siteId: string;
  deviceId?: string;
  antennaEquipmentId?: string;
  latitude: number;
  longitude: number;
  groundElevationM: number;
  heightAglM: number;
  radio: PmpSource;
  antenna: PmpSource & {
    peakGainDbi: number;
    /** Explicit separable-cut approximation, not an inferred full 3-D pattern. */
    patternModel: "separable-cuts-v1";
    patternPoints: AntennaPatternPoint[];
    polarization: "horizontal" | "vertical" | "dual";
  };
  boresightConvention: "true";
  azimuthDeg: number;
  /** Positive tilt is downward. The v1 approximation adds mechanical and electrical tilt. */
  mechanicalTiltDeg: number;
  electricalTiltDeg: number;
}
export interface PmpSectorSnapshot {
  id: string;
  version: 1;
  ap: PmpTerminalSnapshot;
  frequencyMHz: number;
  channelWidthMHz: number;
  txPowerDbm: number;
  txFeederLossDb: number;
  duplex: "tdd";
  downlinkDutyFraction: number;
  synchronization: string;
  atpc: "disabled";
  /** Null explicitly means regulation has not been assessed. */
  eirpLimitDbm: number | null;
  regulatorySource: PmpSource | null;
}
export interface PmpSubscriberSnapshot {
  id: string;
  version: 1;
  terminal: PmpTerminalSnapshot;
  rxFeederLossDb: number;
  /** External noise AFTER feeder attenuation/emission, at the receiver input, before receiver-added noise. */
  receiverInputNoiseTemperatureK: number;
  noiseFigureDb: number;
  demandMbps: number;
  slaMinimumMbps: number;
  /** Weight is for airtime, not throughput; this distinction is retained in evidence. */
  airtimeWeight: number;
}
export interface SectorAssociationSnapshot {
  version: 1;
  sectorId: string;
  subscriberId: string;
  state: "candidate" | "associated" | "rejected";
  path: PmpSource & {
    /** Supplied total basic path loss; the engine never silently assumes clear LOS. */
    basicLossDb: number;
    model: string;
    terrainProfile: PmpSource | null;
    clutter: PmpSource | null;
  };
  polarizationMismatchDb: number;
}
export interface PmpInterferenceSnapshot {
  version: 1;
  id: string;
  /** Mean received interference powers at the receiver input over the stated window. */
  basis: "receiver-input-mean-power";
  aggregation: "linear-power-sum";
  windowSeconds: number;
  timingAndLoad: string;
  emitters: {
    id: string;
    source: PmpSource;
    /** Includes overlap, transmit mask/receive filter, propagation, antenna and polarization. */
    coupling: PmpSource;
    receivedPowerDbmBySubscriber: { subscriberId: string; powerDbm: number }[];
  }[];
}
export interface PmpCapacitySnapshot {
  version: 1;
  id: string;
  direction: "downlink";
  basis: "application-goodput";
  statistic: "mean";
  windowSeconds: number;
  scheduler: "demand-capped-weighted-airtime-v1";
  /** Payload fraction after all MAC/protocol overhead, with the source retained. */
  payloadEfficiency: number;
  /** Expected delivered fraction after retransmission costs, explicitly supplied. */
  retransmissionEfficiency: number;
  upstreamLimitMbps: number;
  assumptions: PmpSource;
  modes: {
    id: string;
    modulation: string;
    coding: string;
    spatialStreams: number;
    minimumSinrDb: number;
    phyRateMbps: number;
    source: PmpSource;
  }[];
}
export interface PmpEvaluationInput {
  sector: PmpSectorSnapshot;
  subscribers: PmpSubscriberSnapshot[];
  associations: SectorAssociationSnapshot[];
  interference: PmpInterferenceSnapshot;
  capacity: PmpCapacitySnapshot;
}
export interface PmpSubscriberResult {
  subscriberId: string;
  state: SectorAssociationSnapshot["state"];
  distanceM: number;
  apBearingTrueDeg: number;
  cpeBearingTrueDeg: number;
  apOffBoresightDeg: number;
  cpeOffBoresightDeg: number;
  apElevationOffsetDeg: number;
  cpeElevationOffsetDeg: number;
  apGainDbi: number;
  cpeGainDbi: number;
  basicLossDb: number;
  desiredRslDbm: number;
  noiseDbm: number;
  interferenceMw: number;
  sinrDb: number;
  modeId: string | null;
  phyRateMbps: number;
  usableRateMbps: number;
  /** Fraction of the whole frame, including the sector's downlink duty restriction. */
  airtimeFraction: number;
  capacityContributionMbps: number;
  slaMet: boolean;
  warnings: string[];
}
export interface PmpEvaluationOutput {
  subscriberSetDigest: string;
  subscribers: PmpSubscriberResult[];
  aggregate: {
    associatedCount: number;
    demandMbps: number;
    throughputMbps: number;
    airtimeFraction: number;
    unusedDownlinkAirtimeFraction: number;
  };
  warnings: string[];
}
export interface PmpEvaluationRecord {
  id: string;
  recordVersion: typeof PMP_EVALUATION_VERSION;
  scenarioId: string;
  model: {
    id: "pmp-explicit-downlink";
    version: "1.0.0";
    implementation: "@ayrical-rf/rf-project/pmp@1.0.0";
  };
  dependencyFingerprint: string;
  inputChecksum: string;
  outputChecksum: string;
  status: "complete" | "stale";
  inputs: PmpEvaluationInput;
  outputs: PmpEvaluationOutput;
  provenance: Provenance;
}
