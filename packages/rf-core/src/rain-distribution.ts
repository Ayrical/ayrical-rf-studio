import { ValidationCollector } from "./validation.js";

/** P.530-19 equations (34)-(36), percent in [0.001,1]. */
export function rainAttenuationAtPercentage(
  attenuation001Db: number,
  frequencyGigahertz: number,
  percentage: number,
) {
  const validation = new ValidationCollector();
  validation.greaterThan("attenuation001Db", attenuation001Db, 0);
  validation.range("frequencyGigahertz", frequencyGigahertz, 1, 175);
  validation.range("percentage", percentage, 0.001, 1);
  validation.throwIfAny();
  const c0 =
    frequencyGigahertz >= 10 ? 0.12 + 0.4 * Math.log10(frequencyGigahertz / 10) ** 0.8 : 0.12;
  const c1 = 0.07 ** c0 * 0.12 ** (1 - c0);
  const c2 = 0.855 * c0 + 0.546 * (1 - c0);
  const c3 = 0.139 * c0 + 0.043 * (1 - c0);
  return attenuation001Db * c1 * percentage ** -(c2 + c3 * Math.log10(percentage));
}

/** Invert the reviewed curve at a BER-specific flat fade margin; never extrapolate its time range. */
export function invertRainAttenuation(input: {
  attenuation001Db: number;
  frequencyGigahertz: number;
  fadeMarginDb: number;
}) {
  const validation = new ValidationCollector();
  validation.greaterThan("attenuation001Db", input.attenuation001Db, 0);
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 1, 175);
  validation.atLeast("fadeMarginDb", input.fadeMarginDb, 0);
  validation.throwIfAny();
  const at = (percent: number) =>
    rainAttenuationAtPercentage(input.attenuation001Db, input.frequencyGigahertz, percent);
  const minimumAttenuationDb = at(1);
  const maximumAttenuationDb = at(0.001);
  const range = {
    minimumAttenuationDb,
    maximumAttenuationDb,
    minimumPercentage: 0.001,
    maximumPercentage: 1,
  };
  if (input.fadeMarginDb > maximumAttenuationDb)
    return {
      status: "bounded" as const,
      annualExceedancePercentage: null,
      annualProbabilityBounds: { lower: 0, upper: 0.00001 },
      range,
    };
  if (input.fadeMarginDb < minimumAttenuationDb)
    return {
      status: "bounded" as const,
      annualExceedancePercentage: null,
      annualProbabilityBounds: { lower: 0.01, upper: 1 },
      range,
    };
  let lowerLog = -3;
  let upperLog = 0;
  for (let iteration = 0; iteration < 64; iteration += 1) {
    const midpoint = (lowerLog + upperLog) / 2;
    if (at(10 ** midpoint) > input.fadeMarginDb) lowerLog = midpoint;
    else upperLog = midpoint;
  }
  const percentage = 10 ** ((lowerLog + upperLog) / 2);
  return {
    status: "calculated" as const,
    annualExceedancePercentage: percentage,
    annualProbabilityBounds: { lower: percentage / 100, upper: percentage / 100 },
    range,
  };
}
