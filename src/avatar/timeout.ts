export const AVATAR_FETCH_TIMEOUT_MS = 30000;
export class AvatarUnavailableError extends Error {}

interface Waiter { resolve(value: unknown): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout> }
const deadlines = new WeakMap<Promise<unknown>, Set<Waiter>>();

/** A deadline detaches only this waiter, never cancelling the underlying task. */
export function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let waiters = deadlines.get(task);
  if (!waiters) {
    waiters = new Set(); deadlines.set(task, waiters);
    const pending = waiters;
    const settle = (value: unknown, failed: boolean): void => {
      deadlines.delete(task);
      for (const waiter of pending) {
        clearTimeout(waiter.timer);
        if (failed) waiter.reject(value); else waiter.resolve(value);
      }
      pending.clear();
    };
    void task.then(value => settle(value, false), error => settle(error, true));
  }
  const pending = waiters;
  return new Promise<T>((resolve, reject) => {
    const waiter: Waiter = { resolve: value => resolve(value as T), reject, timer: setTimeout(() => {
      pending.delete(waiter); reject(new Error("Content request timed out"));
    }, ms) };
    pending.add(waiter);
  });
}

export async function bounded<T>(task: Promise<T>, ms: number): Promise<T | null> {
  try { return await withTimeout(task, ms); } catch { return null; }
}
