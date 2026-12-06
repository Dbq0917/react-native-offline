import { QuotaSnapshot } from './types';

/**
 * Budget ledger for sign-off releases.
 *
 * A single sign-off (identified by its idempotency key) reserves quota at
 * most once: duplicate dispatches, concurrent flush attempts and crash
 * recovery replays never charge the same signing twice. When the budget is
 * exhausted `reserve` returns false and the flush stops, leaving the rest
 * of the queue untouched and persisted.
 */
export class QuotaLedger {
  private readonly reserved = new Set<string>();

  private budgetValue: number;

  constructor(
    budget: number = Number.POSITIVE_INFINITY,
    reservedKeys: string[] = [],
  ) {
    this.budgetValue = budget;
    reservedKeys.forEach(key => this.reserved.add(key));
  }

  get budget(): number {
    return this.budgetValue;
  }

  get used(): number {
    return this.reserved.size;
  }

  get remaining(): number {
    if (!Number.isFinite(this.budgetValue)) {
      return Number.POSITIVE_INFINITY;
    }
    return Math.max(0, this.budgetValue - this.reserved.size);
  }

  hasReserved(key: string): boolean {
    return this.reserved.has(key);
  }

  setBudget(budget: number): void {
    this.budgetValue = budget;
  }

  /**
   * Reserve one quota slot for a signing key.
   * Returns false when the budget is exhausted and the key was not already
   * reserved. Already-reserved keys are idempotent (no extra charge).
   */
  reserve(key: string): boolean {
    if (this.reserved.has(key)) {
      return true;
    }
    if (
      Number.isFinite(this.budgetValue) &&
      this.reserved.size >= this.budgetValue
    ) {
      return false;
    }
    this.reserved.add(key);
    return true;
  }

  keys(): string[] {
    return Array.from(this.reserved);
  }

  toSnapshot(): QuotaSnapshot {
    return {
      budget: Number.isFinite(this.budgetValue) ? this.budgetValue : null,
      reservedKeys: this.keys(),
    };
  }

  static fromSnapshot(
    snapshot: QuotaSnapshot | undefined,
    fallbackBudget: number,
  ): QuotaLedger {
    const budget =
      snapshot && typeof snapshot.budget === 'number'
        ? snapshot.budget
        : fallbackBudget;
    const reservedKeys =
      snapshot && Array.isArray(snapshot.reservedKeys)
        ? snapshot.reservedKeys
        : [];
    return new QuotaLedger(
      budget,
      reservedKeys.filter(key => typeof key === 'string'),
    );
  }
}
