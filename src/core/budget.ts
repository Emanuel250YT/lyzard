const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * In-memory daily spending limit in USD, shared by every repository the app serves. 0 means
 * unlimited. Costs are estimates from list prices (see `@/llm/models`).
 */
export class SpendBudget {
  private day = today();
  private spent = 0;

  constructor(private readonly dailyLimitUsd: number) {}

  canSpend(): boolean {
    this.roll();
    return this.dailyLimitUsd === 0 || this.spent < this.dailyLimitUsd;
  }

  record(usd: number): void {
    this.roll();
    this.spent += usd;
  }

  /** Share of today's limit already spent (0 when unlimited). */
  pressure(): number {
    this.roll();
    return this.dailyLimitUsd === 0 ? 0 : this.spent / this.dailyLimitUsd;
  }

  get spentToday(): number {
    this.roll();
    return this.spent;
  }

  private roll(): void {
    const now = today();
    if (now !== this.day) {
      this.day = now;
      this.spent = 0;
    }
  }
}
