/**
 * Counts reviews in flight. A review is a long, paid generation, so the number running at once is capped.
 * `tryAcquire` returns a release function, or null when the cap is reached. Releasing twice is harmless.
 */
export interface ConcurrencyLimiter {
  tryAcquire(): (() => void) | null;
}

export function createLimiter(maxConcurrent: number): ConcurrencyLimiter {
  let active = 0;
  return {
    tryAcquire() {
      if (active >= maxConcurrent) return null;
      active += 1;
      let isReleased = false;
      return () => {
        if (isReleased) return;
        isReleased = true;
        active -= 1;
      };
    },
  };
}
