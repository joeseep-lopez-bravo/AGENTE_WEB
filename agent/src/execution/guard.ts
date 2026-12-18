const MAX_MESSAGE_LENGTH = 300;

export type Guarded<T> =
  | { kind: "value"; value: T }
  | { kind: "aborted" }
  | { kind: "timeout" }
  | { kind: "threw"; message: string };

/**
 * Runs one asynchronous call of the browser (or any port) and never lets it block the caller: it ends when the
 * call ends, when the signal aborts or when the time limit passes. A throw becomes a value. The call itself is not
 * interrupted (a promise cannot be), so the caller stops using the driver after `aborted` or `timeout`.
 */
export async function guarded<T>(
  work: () => Promise<T>,
  options: { signal?: AbortSignal | undefined; timeoutMs?: number | undefined },
): Promise<Guarded<T>> {
  const { signal, timeoutMs } = options;
  if (signal?.aborted) return { kind: "aborted" };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interruption = new Promise<Guarded<T>>((resolve) => {
    if (timeoutMs !== undefined) timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
    if (signal !== undefined) {
      onAbort = () => resolve({ kind: "aborted" });
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });

  try {
    const call = (async (): Promise<Guarded<T>> => {
      try {
        return { kind: "value", value: await work() };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        return { kind: "threw", message: message.slice(0, MAX_MESSAGE_LENGTH) };
      }
    })();
    return await Promise.race([call, interruption]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
  }
}
