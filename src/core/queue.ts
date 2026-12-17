type JobFn = () => Promise<void>;

interface Job {
  key: string;
  coalesceId: string | undefined;
  run: JobFn;
}

/**
 * Runs jobs with a global concurrency limit while keeping jobs that share a key (one pull request)
 * strictly sequential. A pending job with the same `coalesceId` is replaced instead of queued twice,
 * so ten quick pushes to one PR produce one review of the latest commit.
 */
export class JobQueue {
  private readonly pending = new Map<string, Job[]>();
  private readonly running = new Set<string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly idleWaiters: Array<() => void> = [];
  private active = 0;

  constructor(
    private readonly concurrency: number,
    private readonly onError: (error: unknown, key: string) => void,
  ) {}

  enqueue(key: string, run: JobFn, coalesceId?: string): void {
    const jobs = this.pending.get(key) ?? [];
    const existing = coalesceId ? jobs.findIndex((job) => job.coalesceId === coalesceId) : -1;
    if (existing === -1) jobs.push({ key, coalesceId, run });
    else jobs[existing] = { key, coalesceId, run };
    this.pending.set(key, jobs);
    this.pump();
  }

  /** Enqueues after `delayMs`; a new call with the same key and coalesce id restarts the timer. */
  enqueueDebounced(key: string, coalesceId: string, delayMs: number, run: JobFn): void {
    const timerKey = `${key}\u0000${coalesceId}`;
    const previous = this.timers.get(timerKey);
    if (previous) clearTimeout(previous);
    this.timers.set(
      timerKey,
      setTimeout(() => {
        this.timers.delete(timerKey);
        this.enqueue(key, run, coalesceId);
      }, delayMs),
    );
  }

  get size(): number {
    let count = this.active + this.timers.size;
    for (const jobs of this.pending.values()) count += jobs.length;
    return count;
  }

  onIdle(): Promise<void> {
    if (this.size === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    for (const [key, jobs] of this.pending) {
      if (this.active >= this.concurrency) return;
      if (this.running.has(key)) continue;
      const job = jobs.shift();
      if (jobs.length === 0) this.pending.delete(key);
      if (job) this.start(job);
    }
  }

  private start(job: Job): void {
    this.active += 1;
    this.running.add(job.key);
    void job
      .run()
      .catch((error: unknown) => this.onError(error, job.key))
      .finally(() => {
        this.active -= 1;
        this.running.delete(job.key);
        this.pump();
        if (this.size === 0) this.idleWaiters.splice(0).forEach((resolve) => resolve());
      });
  }
}
