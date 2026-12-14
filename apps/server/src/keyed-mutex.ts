/**
 * In-process mutual exclusion per key. Each caller waits for the previous holder of the same key
 * to settle; different keys never wait on each other. The server runs as one process by design
 * (ADR 0008), so this replaces the Durable Object's single-threaded request handling.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  /** Keys with a holder or waiters; for tests and diagnostics. */
  get size(): number {
    return this.tails.size;
  }
}
