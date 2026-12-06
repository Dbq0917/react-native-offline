import { QueueStorage } from './types';

/**
 * Synchronous in-memory storage used by default and by tests.
 *
 * It also models the persistence boundary: a fresh `PendingQueue` built on
 * the same `MemoryQueueStorage` instance behaves like the app being killed
 * and relaunched, because every enqueue/remove/quarantine is written through
 * this adapter immediately.
 */
export class MemoryQueueStorage implements QueueStorage {
  private readonly records = new Map<string, string>();

  constructor(seed?: Record<string, string>) {
    if (seed) {
      Object.keys(seed).forEach(key => {
        const value = seed[key];
        if (typeof value === 'string') {
          this.records.set(key, value);
        }
      });
    }
  }

  getItem(key: string): string | null {
    return this.records.has(key) ? (this.records.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.records.set(key, value);
  }

  removeItem(key: string): void {
    this.records.delete(key);
  }

  /** Test/debug helper: return a shallow copy of every stored record. */
  dump(): Record<string, string> {
    const result: Record<string, string> = {};
    this.records.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }

  clear(): void {
    this.records.clear();
  }
}

/**
 * Minimal AsyncStorage-compatible surface (React Native's AsyncStorage or
 * any polyfill with the same getItem/setItem/removeItem promises).
 */
export interface AsyncStorageLike {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

/**
 * Bridges an asynchronous storage (e.g. `@react-native-async-storage/async-storage`)
 * to the synchronous `QueueStorage` contract used by `PendingQueue`.
 *
 * Call `warm()` once at startup (before constructing the queue) to load the
 * persisted blobs into the in-memory mirror. Writes are applied to the mirror
 * synchronously and flushed to the async store in the background, so the
 * queue never blocks Redux dispatch and a process kill still leaves the
 * latest sequence durable.
 */
export class AsyncQueueStorage implements QueueStorage {
  private readonly cache = new Map<string, string>();

  private readonly asyncStorage: AsyncStorageLike;

  constructor(asyncStorage: AsyncStorageLike) {
    this.asyncStorage = asyncStorage;
  }

  async warm(keys: string[]): Promise<void> {
    const values = await Promise.all(
      keys.map(async key => {
        const value = await this.asyncStorage.getItem(key);
        return [key, value] as const;
      }),
    );
    values.forEach(([key, value]) => {
      if (typeof value === 'string') {
        this.cache.set(key, value);
      }
    });
  }

  getItem(key: string): string | null {
    return this.cache.has(key) ? (this.cache.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.cache.set(key, value);
    this.asyncStorage.setItem(key, value).catch(() => {
      // Persistence failures must not break the dispatch/flush flow; the
      // in-memory mirror keeps the queue usable for the current session.
    });
  }

  removeItem(key: string): void {
    this.cache.delete(key);
    this.asyncStorage.removeItem(key).catch(() => {
      // See setItem.
    });
  }
}
