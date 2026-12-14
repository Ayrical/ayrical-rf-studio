/** Exercise the browser's awaited mutation contract while retaining each test's result/spy. */
export function asAsync<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
  return async (...args: Args) => callback(...args);
}
