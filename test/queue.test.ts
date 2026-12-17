import { describe, expect, it } from 'vitest';
import { JobQueue } from '@/core/queue';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('JobQueue', () => {
  it('runs jobs of one key in order and coalesces pending duplicates', async () => {
    const queue = new JobQueue(4, () => undefined);
    const log: string[] = [];
    const job = (name: string) => async () => {
      log.push(`start ${name}`);
      await sleep(10);
      log.push(`end ${name}`);
    };
    queue.enqueue('pr#1', job('review-1'), 'review');
    queue.enqueue('pr#1', job('review-2'), 'review');
    queue.enqueue('pr#1', job('review-3'), 'review');
    queue.enqueue('pr#1', job('mention'));
    await queue.onIdle();
    expect(log).toEqual(['start review-1', 'end review-1', 'start review-3', 'end review-3', 'start mention', 'end mention']);
  });

  it('runs different keys in parallel up to the limit and reports errors', async () => {
    const errors: string[] = [];
    const queue = new JobQueue(2, (_error, key) => errors.push(key));
    let running = 0;
    let peak = 0;
    for (const key of ['a', 'b', 'c']) {
      queue.enqueue(key, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(10);
        running -= 1;
        if (key === 'c') throw new Error('boom');
      });
    }
    await queue.onIdle();
    expect(peak).toBe(2);
    expect(errors).toEqual(['c']);
  });

  it('debounces jobs', async () => {
    const queue = new JobQueue(1, () => undefined);
    let runs = 0;
    queue.enqueueDebounced('pr', 'ci', 20, async () => void (runs += 1));
    queue.enqueueDebounced('pr', 'ci', 20, async () => void (runs += 1));
    await sleep(5);
    expect(runs).toBe(0);
    await queue.onIdle();
    expect(runs).toBe(1);
  });
});
