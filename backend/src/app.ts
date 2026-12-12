import cors from 'cors';
import { sql } from 'drizzle-orm';
import express from 'express';
import { db } from './config/db';
import { frontendOrigin } from './config/env';
import { aiRouter } from './routes/ai.routes';
import { authRouter } from './routes/auth.routes';
import { executionHistoryRouter } from './routes/execution-history.routes';
import { slackRouter } from './routes/slack.routes';
import { workflowRouter } from './routes/workflow.routes';
import { webhookReceiverRouter, webhookRegistrationsRouter } from './routes/webhook.routes';

const app = express();

app.use(cors({
  origin: (origin, done) => done(null, origin !== undefined && origin === frontendOrigin),
  credentials: true,
}));
app.use('/api/ai', aiRouter);
app.use('/api/integrations/slack', slackRouter);
app.use('/api/workflows', workflowRouter);
app.use('/api/executions', executionHistoryRouter);
app.use('/api/webhooks', webhookReceiverRouter);
app.use('/api/webhook-registrations', webhookRegistrationsRouter);

app.use(['/api/health', '/api/db-health'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/api/db-health', async (_req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  }
});

app.use('/api/auth', authRouter);

export default app;
