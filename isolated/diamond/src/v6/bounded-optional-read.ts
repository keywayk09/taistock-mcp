/**
 * Bound how long a read-only caller waits for optional context.
 * This is a response deadline, not a promise to cancel upstream work.
 * Provider-level AbortSignals remain responsible for transport cancellation.
 */
export async function boundedOptionalRead<T, F>(
  read: () => Promise<T>,
  timeoutMs: number,
  fallback: (reason: string) => F,
): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<F>(resolve => {
      timer = setTimeout(() => resolve(fallback("OPTIONAL_READ_DEADLINE_EXCEEDED")), timeoutMs);
    });
    const task = Promise.resolve().then(read).catch(error => fallback(
      "OPTIONAL_READ_FAILED:" + (error instanceof Error ? error.message : String(error)),
    ));
    return await Promise.race([task, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

