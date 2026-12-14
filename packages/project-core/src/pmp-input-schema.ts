/** JSON Schema shared by machine-discoverable CLI/MCP contracts and durable fixture archives. */
type Schema = Record<string, unknown>;
const text: Schema = { type: "string", minLength: 1, maxLength: 2048, pattern: "\\S" };
const numeric = (minimum: number, maximum: number): Schema => ({
  type: "number",
  minimum,
  maximum,
});
const fixed = (value: string | number): Schema => ({ const: value });
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: "null" }] });
const list = (items: Schema, maxItems: number, minItems = 0): Schema => ({
  type: "array",
  items,
  minItems,
  maxItems,
});
const obj = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
});
const source = obj({ id: text, revision: text, source: text });
const terminal = obj(
  {
    siteId: text,
    deviceId: text,
    antennaEquipmentId: text,
    latitude: numeric(-90, 90),
    longitude: numeric(-180, 180),
    groundElevationM: numeric(-500, 9000),
    heightAglM: numeric(0, 1000),
    radio: source,
    antenna: obj({
      id: text,
      revision: text,
      source: text,
      peakGainDbi: numeric(-30, 70),
      patternModel: fixed("separable-cuts-v1"),
      polarization: { enum: ["horizontal", "vertical", "dual"] },
      patternPoints: list(
        obj({
          cut: { enum: ["azimuth", "elevation"] },
          angleDegrees: numeric(0, 359.999999),
          relativeGainDb: numeric(-120, 0),
        }),
        1442,
        2,
      ),
    }),
    boresightConvention: fixed("true"),
    azimuthDeg: numeric(0, 360),
    mechanicalTiltDeg: numeric(-90, 90),
    electricalTiltDeg: numeric(-90, 90),
  },
  ["deviceId", "antennaEquipmentId"],
);

export const PMP_EVALUATION_INPUT_SCHEMA = obj({
  sector: obj({
    id: text,
    version: fixed(1),
    ap: terminal,
    frequencyMHz: numeric(30, 100000),
    channelWidthMHz: numeric(0.001, 2000),
    txPowerDbm: numeric(-100, 80),
    txFeederLossDb: numeric(0, 100),
    duplex: fixed("tdd"),
    downlinkDutyFraction: numeric(0.000001, 1),
    synchronization: text,
    atpc: fixed("disabled"),
    eirpLimitDbm: nullable(numeric(-100, 150)),
    regulatorySource: nullable(source),
  }),
  subscribers: list(
    obj({
      id: text,
      version: fixed(1),
      terminal,
      rxFeederLossDb: numeric(0, 100),
      receiverInputNoiseTemperatureK: {
        ...numeric(1, 10000),
        description:
          "External noise temperature at the receiver input after feeder attenuation and thermal emission, before receiver-added noise. Supply or calculate this explicitly; not antenna temperature upstream of a lossy feeder.",
      },
      noiseFigureDb: numeric(0, 60),
      demandMbps: numeric(0, 1000000),
      slaMinimumMbps: numeric(0, 1000000),
      airtimeWeight: numeric(0.000001, 1000000),
    }),
    256,
    1,
  ),
  associations: list(
    obj({
      version: fixed(1),
      sectorId: text,
      subscriberId: text,
      state: { enum: ["candidate", "associated", "rejected"] },
      path: obj({
        id: text,
        revision: text,
        source: text,
        basicLossDb: numeric(0, 400),
        model: text,
        terrainProfile: nullable(source),
        clutter: nullable(source),
      }),
      polarizationMismatchDb: numeric(0, 120),
    }),
    256,
    1,
  ),
  interference: obj({
    version: fixed(1),
    id: text,
    basis: fixed("receiver-input-mean-power"),
    aggregation: fixed("linear-power-sum"),
    windowSeconds: numeric(0.001, 31557600),
    timingAndLoad: text,
    emitters: list(
      obj({
        id: text,
        source,
        coupling: source,
        receivedPowerDbmBySubscriber: list(
          obj({ subscriberId: text, powerDbm: numeric(-400, 100) }),
          256,
          1,
        ),
      }),
      128,
    ),
  }),
  capacity: obj({
    version: fixed(1),
    id: text,
    direction: fixed("downlink"),
    basis: fixed("application-goodput"),
    statistic: fixed("mean"),
    windowSeconds: numeric(0.001, 31557600),
    scheduler: fixed("demand-capped-weighted-airtime-v1"),
    payloadEfficiency: numeric(0.000001, 1),
    retransmissionEfficiency: numeric(0.000001, 1),
    upstreamLimitMbps: numeric(0, 1000000),
    assumptions: source,
    modes: list(
      obj({
        id: text,
        modulation: text,
        coding: text,
        spatialStreams: { type: "integer", minimum: 1, maximum: 16 },
        minimumSinrDb: numeric(-100, 100),
        phyRateMbps: numeric(0.000001, 1000000),
        source,
      }),
      128,
      1,
    ),
  }),
});
