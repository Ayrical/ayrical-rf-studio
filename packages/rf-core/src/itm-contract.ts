export type ItmRadioClimate =
  | "equatorial"
  | "continentalSubtropical"
  | "maritimeSubtropical"
  | "desert"
  | "continentalTemperate"
  | "maritimeTemperateOverLand"
  | "maritimeTemperateOverSea";

export type ItmPolarization = "horizontal" | "vertical";

export type ItmVariabilityMode = "singleMessage" | "accidental" | "mobile" | "broadcast";

export interface ItmTerrainProfileInput {
  spacingMeters: number;
  elevationsMeters: number[];
}

export interface ItmVariabilityInput {
  mode: ItmVariabilityMode;
  excludeLocationVariability?: boolean;
  excludeSituationVariability?: boolean;
  timePercent: number;
  locationPercent: number;
  situationPercent: number;
}

/** Shared camelCase input accepted by native and WebAssembly ITM. */
export interface ItmPointToPointInput {
  txHeightMeters: number;
  rxHeightMeters: number;
  terrainProfile: ItmTerrainProfileInput;
  radioClimate: ItmRadioClimate;
  refractivityNUnits: number;
  frequencyMhz: number;
  polarization: ItmPolarization;
  relativePermittivity: number;
  conductivitySPerMeter: number;
  variability: ItmVariabilityInput;
}

export type ItmModelMessageCode =
  | "txTerminalHeight"
  | "rxTerminalHeight"
  | "invalidRadioClimate"
  | "invalidTime"
  | "invalidLocation"
  | "invalidSituation"
  | "refractivity"
  | "frequency"
  | "polarization"
  | "relativePermittivity"
  | "conductivity"
  | "groundImpedance"
  | "variabilityMode"
  | "effectiveEarth"
  | "pathDistance"
  | "surfaceRefractivitySmall"
  | "surfaceRefractivityLarge"
  | "unknownModelError"
  | "pathDistanceNearUpperLimit"
  | "pathDistanceLarge"
  | "pathDistanceNearLowerLimit"
  | "pathDistanceSmall"
  | "txHorizonAngle"
  | "rxHorizonAngle"
  | "txHorizonDistanceShort"
  | "rxHorizonDistanceShort"
  | "txHorizonDistanceLong"
  | "rxHorizonDistanceLong"
  | "extremeVariabilities"
  | "surfaceRefractivity";

export interface ItmModelMessage {
  code: ItmModelMessageCode;
  message: string;
}

export interface ItmIntermediateValues {
  horizonAngleRadians: [number, number];
  horizonDistanceMeters: [number, number];
  effectiveHeightMeters: [number, number];
  surfaceRefractivityNUnits: number;
  terrainIrregularityMeters: number;
  referenceAttenuationDb: number;
  freeSpaceLossDb: number;
  pathDistanceKm: number;
  propagationModeCode: number;
  propagationMode: "lineOfSight" | "diffraction" | "troposcatter" | "notSet";
}

export interface ItmProvenance {
  model: string;
  sourceRepository: string;
  sourceCommit: string;
  sourceLicense: string;
  integration: string;
}

interface ItmPointToPointResultBase {
  modelReturnCode: number;
  warningFlags: number;
  warnings: ItmModelMessage[];
  provenance: ItmProvenance;
}

/** Shared camelCase result returned by native and WebAssembly ITM. */
export type ItmPointToPointResult = ItmPointToPointResultBase &
  (
    | {
        status: "success" | "successWithWarnings";
        modelError: null;
        basicTransmissionLossDb: number;
        intermediate: ItmIntermediateValues;
      }
    | {
        status: "modelError";
        modelError: ItmModelMessage;
        basicTransmissionLossDb: null;
        intermediate: null;
      }
  );

/** Structured rejection serialized by the shared Rust engine. */
export interface ItmNativeCommandError {
  code: "invalidInput" | "nativeEngineFailure";
  message: string;
}
