export type TimeoutResult<T> =
  | { timedOut: true }
  | { timedOut: false; value: T };

/**
 * Races an operation against a wall-clock deadline without turning a rejection
 * into a timeout. The caller still gets to distinguish an actual failure from
 * running out of time.
 */
export default function withTimeout<T>(
  operation: Promise<T>,
  timeout: number,
): Promise<TimeoutResult<T>> {
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return operation.then(value => ({ timedOut: false, value }));
  }

  return new Promise<TimeoutResult<T>>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ timedOut: true });
      }
    }, timeout);

    operation.then(
      value => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ timedOut: false, value });
        }
      },
      error => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      },
    );
  });
}
