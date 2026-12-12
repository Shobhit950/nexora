import app from './app';
import { db } from './config/db';
import { frontendOrigin, isProduction, schedulerEnabled, schedulerPollMs } from './config/env';
import { createScheduleRepository } from './scheduling/schedule.repository';
import { runScheduledOccurrence } from './scheduling/schedule-run.service';
import { createScheduler } from './scheduling/scheduler';

const port = Number(process.env.PORT ?? '8000');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a whole number between 1 and 65535.');
}
if (isProduction && !frontendOrigin) {
  throw new Error('Set FRONTEND_ORIGIN to the public HTTPS frontend origin in production.');
}

const repository = createScheduleRepository();
const scheduler = createScheduler({
  ...repository, pollMs: schedulerPollMs, batchSize: 12, concurrency: 3,
  async run(claim) {
    const started = await repository.begin(claim);
    if (started) await runScheduledOccurrence(claim, started);
  },
  onError(stage) { console.error(`Schedule ${stage} failed.`); },
});

const server = app.listen(port, error => {
  if (error) {
    console.error(`Nexora backend could not listen on port ${port}: ${error.message}`);
    process.exitCode = 1;
    void db.$client.end().catch(() => { console.error('Nexora could not close the database pool.'); });
    return;
  }
  console.log(`Nexora backend listening on port ${port}`);
  if (schedulerEnabled) scheduler.start();
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => {
    console.error('Nexora shutdown timed out.');
    process.exit(1);
  }, 20_000);
  deadline.unref();
  const closed = new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  try {
    const drained = await Promise.allSettled([closed, scheduler.stop()]);
    await db.$client.end();
    clearTimeout(deadline);
    if (drained.some(result => result.status === 'rejected')) {
      console.error('Nexora could not drain all work.');
      process.exitCode = 1;
    }
  } catch {
    console.error('Nexora shutdown failed.');
    process.exitCode = 1;
  }
}

process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
