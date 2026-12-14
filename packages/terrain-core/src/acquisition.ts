import type {
  TerrainAcquisitionOptions,
  TerrainElevationObservation,
  TerrainPathPlan,
  TerrainPointProvider,
  TerrainProfile,
  TerrainProfileDiagnostics,
  TerrainProfileSample,
} from "./types.js";

function exactIso(value: string, label: string): void {
  if (new Date(value).toISOString() !== value)
    throw new TypeError(`${label} must be exact UTC ISO-8601`);
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Terrain acquisition was cancelled", "AbortError");
}

function defaultWait(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    aborted(signal);
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Terrain acquisition was cancelled", "AbortError"));
      },
      { once: true },
    );
  });
}

function diagnostics(samples: readonly TerrainProfileSample[]): TerrainProfileDiagnostics {
  const gaps: TerrainProfileDiagnostics["coverageGaps"] extends readonly (infer T)[] ? T[] : never =
    [];
  let start: number | undefined;
  samples.forEach((sample, index) => {
    if (sample.elevationMeters === null && start === undefined) start = index;
    if (sample.elevationMeters !== null && start !== undefined) {
      const end = index - 1;
      gaps.push({
        startIndex: start,
        endIndex: end,
        startDistanceMeters: samples[start]?.distanceMeters ?? 0,
        endDistanceMeters: samples[end]?.distanceMeters ?? 0,
      });
      start = undefined;
    }
  });
  if (start !== undefined) {
    const end = samples.length - 1;
    gaps.push({
      startIndex: start,
      endIndex: end,
      startDistanceMeters: samples[start]?.distanceMeters ?? 0,
      endDistanceMeters: samples[end]?.distanceMeters ?? 0,
    });
  }
  const missing = samples.filter(({ elevationMeters }) => elevationMeters === null).length;
  return {
    complete: missing === 0,
    missingSampleCount: missing,
    coverageGaps: gaps,
    warnings: missing
      ? [
          `${missing} terrain sample${missing === 1 ? " is" : "s are"} missing; ITM and Fresnel results are blocked.`,
        ]
      : [],
  };
}

async function fetchWithRetry(
  provider: TerrainPointProvider,
  sample: TerrainPathPlan["samples"][number],
  options: Required<Pick<TerrainAcquisitionOptions, "retries" | "retryDelayMs">> &
    TerrainAcquisitionOptions,
): Promise<TerrainElevationObservation> {
  for (let attempt = 0; ; attempt += 1) {
    aborted(options.signal);
    const controller = new AbortController();
    let rejectCancellation: ((reason?: unknown) => void) | undefined;
    const cancellationFailure = new Promise<never>((_resolve, reject) => {
      rejectCancellation = reject;
    });
    const cancel = () => {
      controller.abort(options.signal?.reason);
      rejectCancellation?.(new DOMException("Terrain acquisition was cancelled", "AbortError"));
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    let timedOut = false;
    const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutFailure = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error(`Terrain provider request timed out after ${requestTimeoutMs} ms`));
      }, requestTimeoutMs);
    });
    try {
      const observation = await Promise.race([
        provider.fetchPoint(sample, {
          attempt,
          signal: controller.signal,
        }),
        timeoutFailure,
        cancellationFailure,
      ]);
      aborted(options.signal);
      return observation;
    } catch (error) {
      aborted(options.signal);
      const failure = timedOut
        ? new Error(`Terrain provider request timed out after ${requestTimeoutMs} ms`)
        : error;
      if (attempt >= options.retries) throw failure;
      await (options.wait ?? defaultWait)(options.retryDelayMs * 2 ** attempt, options.signal);
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", cancel);
    }
  }
}

export async function acquireTerrainProfile(
  input: { readonly id: string; readonly linkId: string; readonly plan: TerrainPathPlan },
  provider: TerrainPointProvider,
  options: TerrainAcquisitionOptions = {},
): Promise<TerrainProfile> {
  if (!input.id.trim() || input.id.length > 256)
    throw new TypeError("id must be a bounded non-empty string");
  if (!input.linkId.trim() || input.linkId.length > 256)
    throw new TypeError("linkId must be a bounded non-empty string");
  const concurrency = options.concurrency ?? 6;
  const retries = options.retries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 250;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 12)
    throw new RangeError("concurrency must be between 1 and 12");
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 4)
    throw new RangeError("retries must be between 0 and 4");
  if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 10_000)
    throw new RangeError("retryDelayMs must be between 0 and 10000");
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 1_000 || requestTimeoutMs > 60_000)
    throw new RangeError("requestTimeoutMs must be between 1000 and 60000");
  aborted(options.signal);
  const results = new Array<TerrainProfileSample>(input.plan.samples.length);
  let next = 0;
  let completed = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, input.plan.samples.length) },
    async () => {
      for (;;) {
        aborted(options.signal);
        const index = next;
        next += 1;
        const request = input.plan.samples[index];
        if (!request) return;
        const observation = await fetchWithRetry(provider, request, {
          ...options,
          retries,
          retryDelayMs,
          requestTimeoutMs,
        });
        if (observation.elevationMeters !== null && !Number.isFinite(observation.elevationMeters))
          throw new TypeError(`Provider returned a non-finite elevation at sample ${index}`);
        results[index] = {
          ...request,
          elevationMeters: observation.elevationMeters,
          source: observation.source,
        };
        completed += 1;
        options.onProgress?.({ completed, total: results.length, index });
      }
    },
  );
  await Promise.all(workers);
  const generatedAt = (options.now ?? (() => new Date().toISOString()))();
  exactIso(generatedAt, "generatedAt");
  const profileSamples = results as TerrainProfileSample[];
  return {
    id: input.id,
    linkId: input.linkId,
    generatedAt,
    providerId: provider.id,
    start: input.plan.start,
    end: input.plan.end,
    pathDistanceMeters: input.plan.pathDistanceMeters,
    spacingMeters: input.plan.spacingMeters,
    samples: profileSamples,
    diagnostics: diagnostics(profileSamples),
  };
}

export function requireCompleteTerrainProfile(profile: TerrainProfile): readonly number[] {
  if (!profile.diagnostics.complete) {
    throw new RangeError(
      `Terrain profile has ${profile.diagnostics.missingSampleCount} missing samples and cannot drive engineering calculations`,
    );
  }
  return profile.samples.map((sample, index) => {
    if (sample.elevationMeters === null) throw new RangeError(`Terrain sample ${index} is missing`);
    return sample.elevationMeters;
  });
}
