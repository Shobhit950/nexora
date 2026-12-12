import app from './app';
import { db } from './config/db';
import { schedulerEnabled, schedulerPollMs } from './config/env';
import { createScheduleRepository } from './scheduling/schedule.repository';
import { runScheduledOccurrence } from './scheduling/schedule-run.service';
import { createScheduler } from './scheduling/scheduler';

const port = 8000;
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
    return;
  }
  console.log(`Nexora backend listening on port ${port}`);
  if (schedulerEnabled) scheduler.start();
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 20_000);
  deadline.unref();
  const closed = new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  try {
    await Promise.all([closed, scheduler.stop()]);
    await db.$client.end();
    clearTimeout(deadline);
  } catch {
    console.error('Nexora shutdown failed.');
    process.exitCode = 1;
  }
}

process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
