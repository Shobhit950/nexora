import type { ScheduleClaim } from './schedule.repository';

type SchedulerOptions = {
  pollMs: number;
  batchSize: number;
  concurrency: number;
  recoverExpired(limit: number): Promise<void>;
  claimDue(limit: number): Promise<{ examined: number; claims: ScheduleClaim[] }>;
  run(claim: ScheduleClaim): Promise<void>;
  onError(stage: 'poll' | 'execution'): void;
};

export function createScheduler(options: SchedulerOptions) {
  let stopped = false;
  let cycle: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function poll() {
    await options.recoverExpired(options.batchSize);
    for (let processed = 0; processed < options.batchSize && !stopped;) {
      const limit = Math.min(options.concurrency, options.batchSize - processed);
      const { examined, claims } = await options.claimDue(limit);
      if (stopped) return;
      await Promise.all(claims.map(async claim => {
        try {
          await options.run(claim);
        } catch {
          options.onError('execution');
        }
      }));
      if (examined < limit) return;
      processed += examined;
    }
  }

  function tick() {
    if (stopped) return Promise.resolve();
    cycle ??= Promise.resolve().then(poll).catch(() => options.onError('poll')).finally(() => { cycle = undefined; });
    return cycle;
  }

  return {
    tick,
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => { void tick(); }, options.pollMs);
      timer.unref();
      void tick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await cycle;
    },
  };
}
