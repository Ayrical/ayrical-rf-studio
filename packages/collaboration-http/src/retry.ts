const RETRY_DELAYS_MS = [500, 2_000] as const;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface HttpRetryOptions {
  enabled: boolean;
  requestTimeoutMs?: number;
  signal?: AbortSignal;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  budget?: { remaining: number };
}

function retryAfterMilliseconds(response: Response, now: () => number): number | undefined {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return undefined;
  if (/^\d+$/u.test(value)) return Number(value) * 1_000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now()) : undefined;
}

function retryDelayMilliseconds(
  response: Response | undefined,
  retryIndex: number,
  attemptStartedAt: number,
  options: HttpRetryOptions,
  now: () => number,
): number {
  const backoff = RETRY_DELAYS_MS[retryIndex] ?? RETRY_DELAYS_MS.at(-1) ?? 0;
  const retryAfter = response && retryAfterMilliseconds(response, now);
  const requested = retryAfter === undefined ? backoff : Math.max(backoff, retryAfter);
  const remaining =
    options.requestTimeoutMs === undefined
      ? MAX_TIMER_DELAY_MS
      : Math.max(0, options.requestTimeoutMs - Math.max(0, now() - attemptStartedAt));
  return Math.min(requested, remaining, MAX_TIMER_DELAY_MS);
}

function transientStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export async function requestWithRetry(
  send: () => Promise<Response>,
  options: HttpRetryOptions,
): Promise<Response> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const budget = options.budget ?? { remaining: RETRY_DELAYS_MS.length };
  for (;;) {
    const attemptStartedAt = now();
    let response: Response | undefined;
    try {
      response = await send();
      if (!options.enabled || !transientStatus(response.status) || budget.remaining <= 0)
        return response;
    } catch (error) {
      if (!options.enabled || options.signal?.aborted || budget.remaining <= 0) throw error;
    }
    const retryIndex = RETRY_DELAYS_MS.length - budget.remaining;
    budget.remaining -= 1;
    await sleep(retryDelayMilliseconds(response, retryIndex, attemptStartedAt, options, now));
    if (options.signal?.aborted) throw options.signal.reason;
  }
}
