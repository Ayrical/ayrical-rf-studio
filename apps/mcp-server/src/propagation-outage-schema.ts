import { z } from "zod/v4";

const signatureLobe = z
  .object({
    widthGigahertz: z.number().nonnegative(),
    depthDb: z.number().finite(),
    referenceDelayNanoseconds: z
      .number()
      .finite()
      .refine((value) => value !== 0),
  })
  .strict();
export const propagationOutageParametersSchema = z
  .object({
    frequencyGigahertz: z.number().min(1).max(45),
    pathLengthKilometers: z.number().positive(),
    fadeMarginDb: z.number().nonnegative(),
    referenceBer: z.number().positive().lt(1),
    parametersAtReferenceBer: z.boolean().optional(),
    budgetIncludesStaticLosses: z.boolean().optional(),
    multipath: z
      .object({
        transmitterAntennaAltitudeMetersAmsl: z.number().finite(),
        receiverAntennaAltitudeMetersAmsl: z.number().finite(),
        meanTerrainElevationMetersAmsl: z.number().finite(),
        meanTerrainExcludesTrees: z.boolean().optional(),
        geoclimaticFactorWorstMonthPercent: z.number().positive().optional(),
        refractivityIncreaseDnd75NUnits: z.number().nonnegative().optional(),
        pathClearanceCondition: z
          .enum(["grazing-or-better-at-k-1.33", "below-grazing-at-k-1.33", "unknown"])
          .optional(),
      })
      .strict(),
    rain: z
      .object({
        rainRateExceeded001MillimetersPerHour: z.number().positive().optional(),
        pathElevationAngleDegrees: z.number().min(-90).max(90),
        polarizationTiltAngleDegrees: z.number().min(0).max(90),
        pathBelowMeltingLayer: z.boolean().optional(),
      })
      .strict(),
    selectiveSignature: z
      .discriminatedUnion("method", [
        z
          .object({
            method: z.literal("normalized-system-parameters"),
            baudPeriodNanoseconds: z.number().positive(),
            minimumPhaseKn: z.number().nonnegative(),
            nonMinimumPhaseKn: z.number().nonnegative(),
          })
          .strict(),
        z
          .object({
            method: z.literal("measured-signatures"),
            minimumPhase: signatureLobe,
            nonMinimumPhase: signatureLobe,
          })
          .strict(),
      ])
      .optional(),
    crossPolarization: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("single-polarization") }).strict(),
        z
          .object({
            kind: z.literal("cochannel-horizontal-vertical"),
            guaranteedBoresightXpdDb: z.number().nonnegative(),
            carrierToInterferenceAtBerDb: z.number().finite(),
            xpicImprovementDb: z.number().nonnegative(),
            u0Db: z.number().finite(),
            smallElevationAngleApplicable: z.boolean().optional(),
            transmitAntennas: z.discriminatedUnion("kind", [
              z.object({ kind: z.literal("single") }).strict(),
              z
                .object({
                  kind: z.literal("dual"),
                  verticalSeparationMeters: z.number().nonnegative(),
                })
                .strict(),
            ]),
          })
          .strict(),
      ])
      .optional(),
    diversity: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("none") }).strict(),
        z
          .object({
            kind: z.literal("vertical-space-maximum-power"),
            verticalSeparationMeters: z.number().min(3).max(23),
            netGainDifferenceDb: z.number().nonnegative(),
            overlandPath: z.boolean().optional(),
          })
          .strict(),
      ])
      .optional(),
  })
  .strict();
