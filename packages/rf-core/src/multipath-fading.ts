import { ValidationCollector } from "./validation.js";

/** P.530-19 §2.3.2 equations (12)-(18); p0 is an occurrence factor in percent, not a probability. */
export function calculateMultipathFadeExceedance(
  occurrenceFactorPercent: number,
  fadeDepthDb: number,
) {
  const validation = new ValidationCollector();
  validation.greaterThan("occurrenceFactorPercent", occurrenceFactorPercent, 0);
  validation.atLeast("fadeDepthDb", fadeDepthDb, 0);
  validation.throwIfAny();
  const transitionFadeDepthDb = 25 + 1.2 * Math.log10(occurrenceFactorPercent);
  if (fadeDepthDb >= transitionFadeDepthDb) {
    return {
      method: "deep-fading-distribution" as const,
      transitionFadeDepthDb,
      fadeExceedanceWorstMonthPercent: occurrenceFactorPercent * 10 ** (-fadeDepthDb / 10),
    };
  }
  // The recommendation only guarantees a monotonic shallow distribution below p0=2000%.
  if (occurrenceFactorPercent >= 2000)
    throw new RangeError("P.530 shallow fading requires p0 below 2000 percent");
  const transitionPercent = Math.min(
    99.9999,
    occurrenceFactorPercent * 10 ** (-transitionFadeDepthDb / 10),
  );
  const qaPrime = (-20 * Math.log10(-Math.log1p(-transitionPercent / 100))) / transitionFadeDepthDb;
  const qt =
    (qaPrime - 2) /
      ((1 + 0.3 * 10 ** (-transitionFadeDepthDb / 20)) * 10 ** (-0.016 * transitionFadeDepthDb)) -
    4.3 * (10 ** (-transitionFadeDepthDb / 20) + transitionFadeDepthDb / 800);
  const qa =
    2 +
    (1 + 0.3 * 10 ** (-fadeDepthDb / 20)) *
      10 ** (-0.016 * fadeDepthDb) *
      (qt + 4.3 * (10 ** (-fadeDepthDb / 20) + fadeDepthDb / 800));
  return {
    method: "shallow-fading-distribution" as const,
    transitionFadeDepthDb,
    fadeExceedanceWorstMonthPercent: -100 * Math.expm1(-(10 ** ((-qa * fadeDepthDb) / 20))),
  };
}
