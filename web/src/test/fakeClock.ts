import type { Clock } from "../features/review/application/ports";

interface Timer {
  readonly id: number;
  readonly at: number;
  readonly interval: number | null;
  readonly callback: () => void;
}

export interface FakeClock extends Clock {
  /** Moves time forward, firing due timers in order. */
  advance(ms: number): void;
  pendingTimers(): number;
}

/** Deterministic clock for tests. Real timers are never involved. */
export function createFakeClock(start = 0): FakeClock {
  let current = start;
  let nextId = 1;
  const timers = new Map<number, Timer>();

  const schedule = (callback: () => void, ms: number, interval: number | null): number => {
    const id = nextId;
    nextId += 1;
    timers.set(id, { id, at: current + ms, interval, callback });
    return id;
  };

  return {
    now: () => current,
    setTimeout: (callback, ms) => schedule(callback, ms, null),
    setInterval: (callback, ms) => schedule(callback, ms, ms),
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
    clearInterval: (handle) => {
      timers.delete(handle as number);
    },
    pendingTimers: () => timers.size,
    advance(ms) {
      const target = current + ms;
      for (;;) {
        const due = [...timers.values()]
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (due === undefined) {
          break;
        }
        current = due.at;
        if (due.interval === null) {
          timers.delete(due.id);
        } else {
          timers.set(due.id, { ...due, at: due.at + due.interval });
        }
        due.callback();
      }
      current = target;
    },
  };
}
